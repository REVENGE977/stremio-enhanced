import { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, screen, sharedTexture } from 'electron';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, isAbsolute, join, resolve } from 'path';
import MPV from 'electron-libmpv';
import { ENHANCED_API, IPC_CHANNELS } from '../constants';
import { mainWindow } from '../main';
import { getLogger } from '../utils/logger';
import { resolveBundledLibmpvPath } from '../utils/LibmpvResolver';
import { ShaderManager } from '../utils/ShaderManager';
import {
    isAllowedMpvReadProperty,
    supportsLoadfileIndexArg,
    validateMpvCommand,
    validateMpvSetProperty,
} from '../utils/mpvSecurity';
import { isWindowFullscreen, onWindowFullscreenChange, setWindowFullscreen } from '../utils/WindowFullscreen';
import { trayController } from './trayController';
import { pipController } from './pipController';
import { thumbnailController } from './thumbnailController';
import { isSafeExternalUrl, openExternalUrlOrPlaylist } from './externalPlayerController';
import { subtitleProxyController } from './subtitleProxyController';
import { preloadController } from './preloadController';
import TrustedPaths, { isNetworkPath, isPresentablePath } from '../utils/TrustedPaths';
import { ChapterInfo, isVideoPlayer, PlaybackStats, PlayerEnhancementPrefs, SetMpvConfigResult, VideoPlayer } from '../interfaces/PlayerEnhancements';
import {
    AUDIO_MODE_FILTER_LABEL,
    AudioMode,
    AudioModeChangeResult,
    buildAudioModeFilterPlan,
    parseAudioMode,
} from '../utils/AudioMode';
import {
    clampSubtitleDelay,
    cleanObservedSubtitleText,
    isImageSubtitleCodec,
    parseSubtitleText,
    SubtitleCue,
    SubtitleSlot,
    SubtitleSyncSnapshot,
    SubtitleTrackSummary,
} from '../utils/SubtitleSync';
import { sanitizeSubFont } from '../utils/SubtitleFont';
import { getSystemFontsFallback } from '../utils/SystemFonts';
import { interfaceZoom } from '../utils/InterfaceZoom';
import { isWindowHidden, markWindowShown } from '../utils/WindowHide';

const logger = getLogger('MpvPlayerController');

const TRANSPORT_NAME = 'transport';
const SHELL_PROTOCOL_VERSION = '5.0.27';
const LOCAL_SERVER_URL = 'http://127.0.0.1:11470/';
// Stremio Web and server.js only support choosing a cache folder on these platforms.
const SUPPORTS_CACHE_DIRECTORY_PICKER = process.platform === 'win32' || process.platform === 'darwin';

// Matches Qt::WindowState bitflags expected by Stremio Web's `win-state-changed` event.
// Stremio Web (`useShell.ts`) specifically checks `data.state === 9` (MINIMIZED | ACTIVE)
// to set `windowHidden = true` and trigger `pauseOnMinimize`.
const WINDOW_STATE_MINIMIZED = 0x01;
const WINDOW_STATE_MAXIMIZED = 0x02;
const WINDOW_STATE_FULL_SCREEN = 0x04;
const WINDOW_STATE_ACTIVE = 0x08;
const WINDOW_STATE_HIDDEN = WINDOW_STATE_MINIMIZED | WINDOW_STATE_ACTIVE; // 9

const FLOAT_PROPERTIES = new Set([
    'time-pos',
    'duration',
    'volume',
    'speed',
    'sub-pos',
    'sub-scale',
    'sub-delay',
    'secondary-sub-delay',
    'secondary-sub-pos',
    'cache-buffering-state',
    'demuxer-cache-time',
    'panscan',
]);

const BOOL_PROPERTIES = new Set([
    'pause',
    'buffering',
    'seeking',
    'osc',
    'input-default-bindings',
    'input-vo-keyboard',
    'eof-reached',
    'paused-for-cache',
    'keepaspect',
    'sub-ass-force-margins',
    'sub-bold',
    'secondary-sub-visibility',
]);

const NODE_PROPERTIES = new Set([
    'track-list',
    'video-params',
    'audio-params',
    'metadata',
]);

// Properties that ShellVideo expects as raw strings (or boolean for mute) instead of JSON-parsed numbers.
const PLAIN_STRING_PROPERTIES = new Set([
    'path',
    'mpv-version',
    'ffmpeg-version',
    'aid',
    'vid',
    'sid',
    'secondary-sid',
    'mute',
    'hwdec',
    'sub-color',
    'sub-back-color',
    'sub-border-color',
    'sub-ass-override',
    'secondary-sub-ass-override',
    'sub-text',
    'secondary-sub-text',
]);

const GPU_ERROR_FALLBACK_THRESHOLD = 5;
const SHARED_TEXTURE_ACK_TIMEOUT_MS = 3000;
const SOFTWARE_FRAME_ACK_TIMEOUT_MS = 1000;
const RESIZE_DEBOUNCE_MS = 50;
// After playback, the window-sized video surfaces are swapped for small ones once they've been idle this long.
const IDLE_SURFACE_DELAY_MS = 30_000;
const IDLE_SURFACE_WIDTH = 640;
const IDLE_SURFACE_HEIGHT = 360;
const TIME_POS_THROTTLE_MS = 200;
const CACHE_PROP_THROTTLE_MS = 250;
const MIN_SUB_SCALE = 0.05;
const MAX_SUB_SCALE = 10;
const DEFAULT_SUB_SIZE_STEP = 5;
const MIN_SUB_SIZE_STEP = 1;
const MAX_SUB_SIZE_STEP = 50;
const SUB_RING_BUFFER_MAX_CUES = 250;
const MAX_LOCAL_SUB_FILE_BYTES = 10 * 1024 * 1024;

function parseSubScale(raw: unknown): number | null {
    if (raw === null || raw === undefined || raw === '' || raw === 'default') {
        return null;
    }
    const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
    if (!Number.isFinite(num) || num < MIN_SUB_SCALE || num > MAX_SUB_SCALE) {
        return null;
    }
    return Math.round(num * 1000000) / 1000000;
}

function parseSubSizeStep(raw: unknown): number {
    const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
    if (!Number.isFinite(num)) return DEFAULT_SUB_SIZE_STEP;
    const rounded = Math.round(num);
    if (rounded < MIN_SUB_SIZE_STEP || rounded > MAX_SUB_SIZE_STEP) {
        return DEFAULT_SUB_SIZE_STEP;
    }
    return rounded;
}

function observeFormatForProperty(name: string): MPV.MpvObserveFormat {
    if (FLOAT_PROPERTIES.has(name)) return 'double';
    if (BOOL_PROPERTIES.has(name)) return 'flag';
    if (NODE_PROPERTIES.has(name)) return 'node';
    // aid, vid, sid, mute must be observed as 'string' because when unselected in mpv
    // their value is "no", which fails MPV_FORMAT_INT64 / MPV_FORMAT_FLAG and returns MPV_FORMAT_NONE.
    return 'string';
}

function parseShellPropertyValue(name: string, value: unknown): unknown {
    if (typeof value !== 'string') return value;
    if (PLAIN_STRING_PROPERTIES.has(name)) {
        if (name === 'mute') {
            if (value === 'yes' || value === 'true') return true;
            if (value === 'no' || value === 'false') return false;
        }
        return value;
    }
    if (BOOL_PROPERTIES.has(name)) {
        if (value === 'yes' || value === 'true') return true;
        if (value === 'no' || value === 'false') return false;
    }
    if (FLOAT_PROPERTIES.has(name)) {
        const num = Number(value);
        if (Number.isFinite(num)) return num;
    }
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
}

/**
 * Matches stremio-shell-ng's VideoReadyState state machine so interleaved stop / loadfile
 * transitions never desync ShellVideo's loadId tracking and leave the loading screen stuck on top.
 */
class VideoReadyState {
    private nextLoadId = 0;
    private currentLoadId: number | null = null;
    private pendingLoadIds: number[] = [];
    private activeLoadId: number | null = null;
    private fileLoadedId: number | null = null;
    private readySentId: number | null = null;

    public beginTransition(loadsFile: boolean): number {
        this.nextLoadId += 1;
        this.currentLoadId = this.nextLoadId;
        this.fileLoadedId = null;
        this.readySentId = null;
        if (loadsFile) {
            this.pendingLoadIds.push(this.nextLoadId);
        }
        return this.nextLoadId;
    }

    public startFile(): void {
        this.activeLoadId = this.pendingLoadIds.shift() ?? null;
        this.fileLoadedId = null;
    }

    public fileLoaded(): void {
        if (this.activeLoadId !== null && this.activeLoadId === this.currentLoadId) {
            this.fileLoadedId = this.activeLoadId;
        }
    }

    public markReady(): number | null {
        if (this.currentLoadId === null) return null;
        if (this.fileLoadedId !== this.currentLoadId || this.readySentId === this.currentLoadId) {
            return null;
        }
        this.readySentId = this.currentLoadId;
        return this.currentLoadId;
    }

    public hasPendingLoads(): boolean {
        return this.pendingLoadIds.length > 0;
    }

    public cancelPendingLoad(loadId: number): void {
        const idx = this.pendingLoadIds.lastIndexOf(loadId);
        if (idx !== -1) {
            this.pendingLoadIds.splice(idx, 1);
        }
        if (this.currentLoadId === loadId) {
            this.currentLoadId = null;
        }
    }

    public requeueCurrentForRedirect(): void {
        if (this.currentLoadId !== null && this.pendingLoadIds.length === 0) {
            this.pendingLoadIds.push(this.currentLoadId);
            this.fileLoadedId = null;
            this.readySentId = null;
        }
    }

    public reset(): void {
        this.currentLoadId = null;
        this.pendingLoadIds = [];
        this.activeLoadId = null;
        this.fileLoadedId = null;
        this.readySentId = null;
    }
}

const SDR_COLOR_SPACE: Electron.ColorSpace = {
    primaries: 'bt709',
    transfer: 'srgb',
    matrix: 'rgb',
    range: 'full',
};
const HDR_PQ_COLOR_SPACE: Electron.ColorSpace = {
    primaries: 'bt2020',
    transfer: 'pq',
    matrix: 'rgb',
    range: 'full',
};
const HDR_HLG_COLOR_SPACE: Electron.ColorSpace = {
    primaries: 'bt2020',
    transfer: 'hlg',
    matrix: 'rgb',
    range: 'full',
};

const MAX_SW_WIDTH = 1920;
const MAX_SW_HEIGHT = 1080;

class MpvPlayerController {
    private mpv: MPV | null = null;
    private available = false;
    private ipcInitialized = false;
    private rendererReady = false;
    private softwareFallbackTriggered = false;
    private backendSharedTexture = false;
    private backendHdrSupported = false;
    private consecutiveGpuErrors = 0;
    private inFlightSharedTransfers = 0;
    private softwareFrameInFlight = false;
    private softwareFrameAckTimer: ReturnType<typeof setTimeout> | null = null;
    private inFlightSubtleFrames = new Map<number, {
        imported: Electron.SharedTextureImported;
        sentAt: number;
    }>();
    private subtleFrameWatchdog: ReturnType<typeof setInterval> | null = null;
    private nextSubtleFrameId = 0;

    private viewportWidth = 1280;
    private viewportHeight = 720;
    private lastResizedWidth = 0;
    private lastResizedHeight = 0;
    private lastResizedHdr: boolean | null = null;
    private resizeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    private idleSurfaceTimer: ReturnType<typeof setTimeout> | null = null;
    private displaySupportsHdr = false;
    private displayRefreshRate = 0;
    private lastDisplayId: number | null = null;
    private hasUserDisplayFpsOverride = false;
    private streamHdrGamma: 'pq' | 'hlg' | null = null;
    private activeHdrGamma: 'pq' | 'hlg' | null = null;
    private hdrOutputActive = false;

    private windowVisible = true; // On macOS, also false while the window is covered by another one
    private windowHidden = false;
    private windowMinimized = false;

    private cachedVideoParams: Record<string, unknown> | null = null;
    private cachedAudioParams: Record<string, unknown> | null = null;
    private cachedPath: string | null = null;
    private cachedDuration: number | null = null;
    private cachedTimePos: number | null = null;
    private cachedSpeed: number | null = null;
    private cachedVolume: number | null = null;
    private cachedPausedForCache: boolean | null = null;
    private cachedActiveShaders: string[] | null = null;

    private videoReadyState = new VideoReadyState();
    private observedProperties = new Set<string>();
    private pluginObservedProperties = new Set<string>();
    private registeredMpvObservers = new Set<string>();
    private pendingInitialProperties = new Set<string>();
    private readonly internalObservedProperties = new Set<string>([
        'audio-params',
        'paused-for-cache',
        'sub-text',
        'secondary-sub-text',
        'sid',
        'secondary-sid',
        'mute',
    ]);
    private observedSubCues = new Map<number, SubtitleCue[]>();
    private syncedPrimarySubTrackId: number | null = null;
    private syncedSecondarySubTrackId: number | null = null;
    private activeLocalFallback: {
        originalArgs: string[];
        localUrl: string;
        videoId: string;
    } | null = null;
    private lastTimePosSentAt = 0;
    private lastTimePosSentVal = -1;
    private lastSeekingSent: boolean | null = null;
    private hasPlaybackStarted = false;
    private lastCacheTimeSentAt = 0;
    private lastBufferingStateSentAt = 0;
    private mediaEpoch = 0;
    private pendingSubCommands: Array<{ epoch: number; name: string; args: string[] }> = [];
    private subFlushTimer: ReturnType<typeof setTimeout> | null = null;
    private playbackActive = false;
    private pendingMediaUrl: string | null = null;
    private powerSaveBlockerId: number | null = null;
    private pendingDeeplink: string | null = null;
    private cacheDirectoryPickerOpen = false;
    private windowHooksAttached = false;
    private userDataPath = '';
    private thumbnailPreviewEnabled = true;
    private chapterMarkersEnabled = true;
    private shaderPreset = 'off';
    private frameInterpolationEnabled = false;
    private aspectRatio = 'default';
    private audioMode: AudioMode = 'off';
    private appliedAudioFilterSpec: string | null = null;
    private appliedAudioFilterIsSurround = false;
    private appliedAudioFilterDetail: string | null = null;
    private subScale: number | null = null;
    private subSizeStep = DEFAULT_SUB_SIZE_STEP;
    private lastStremioSubScale: number | null = null;
    private subFont: string | null = null;
    private subFontOverrideAss = false;
    private initialMpvSubFont: string | null = null;
    private lastStremioSubFont: string | null = null;
    private initialMpvSubAssOverride: string | null = null;
    private lastStremioSubAssOverride: string | null = null;
    private initialMpvSecondarySubAssOverride: string | null = null;
    private lastStremioSecondarySubAssOverride: string | null = null;
    private initialMpvAssStyleOverrides: string[] = [];
    private assFontOverrideApplied = false;
    private mpvConfigLocation = '';
    private isConfirmingMpvConfig = false;
    private videoPlayer: VideoPlayer = 'mpv';
    private videoPlayerAtLaunch: VideoPlayer = 'mpv';
    private loadfileHasIndexArg = true;

    public isAvailable(): boolean {
        return this.available && this.mpv !== null;
    }

    public getBackendInfo() {
        return this.mpv?.getBackendInfo() ?? {
            libmpvLoaded: false,
            libmpvPath: '',
            libmpvError: 'MPV not initialized',
            initialized: false,
            backend: 'none',
            sharedTexture: false,
            hdrSupported: false,
        };
    }

    private async detectElectronActiveGpu(): Promise<{ vendorId: number; deviceId: number } | null> {
        if (process.platform !== 'win32' || !app.isHardwareAccelerationEnabled()) return null;
        try {
            const info = await app.getGPUInfo('basic') as {
                gpuDevice?: Array<{ vendorId?: number; deviceId?: number; active?: boolean }>;
            } | null;
            const devices = Array.isArray(info?.gpuDevice) ? info.gpuDevice : [];
            const hardwareDevices = devices.filter(
                (d) => typeof d?.vendorId === 'number' && d.vendorId > 0 && d.vendorId !== 0x1414
            );
            const active = hardwareDevices.find((d) => d.active) ?? hardwareDevices[0];
            if (active && typeof active.vendorId === 'number') {
                return {
                    vendorId: active.vendorId >>> 0,
                    deviceId: typeof active.deviceId === 'number' ? (active.deviceId >>> 0) : 0,
                };
            }
        } catch (err) {
            logger.warn(`Failed to query Electron active GPU info: ${err}`);
        }
        return null;
    }

    public async init(userDataPath: string): Promise<boolean> {
        this.userDataPath = userDataPath;
        this.loadPlayerPrefs();
        this.videoPlayerAtLaunch = this.videoPlayer;
        thumbnailController.setEnabled(this.thumbnailPreviewEnabled);
        thumbnailController.setReadyCallback((payload) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send(ENHANCED_API.MPV.THUMBNAIL_READY, payload);
            }
        });

        preloadController.setPartialFailureListener((videoId) => {
            if (this.activeLocalFallback?.videoId === videoId) this.fallBackToOriginalStream(true);
        });

        if (this.mpv) return this.available;

        if (this.videoPlayer === 'html5') {
            logger.info('HTML5 player selected in settings; embedded libmpv will not be loaded.');
            this.available = false;
            return false;
        }

        try {
            await this.confirmSavedMpvConfig();
            const configPath = this.resolveMpvConfigPath();
            const electronGpu = await this.detectElectronActiveGpu();

            const libmpvPath = resolveBundledLibmpvPath();
            this.mpv = new MPV({
                libmpvPath,
                configPath: this.writeEmbeddedConfig(configPath),
                appName: 'Stremio Enhanced',
                width: this.viewportWidth,
                height: this.viewportHeight,
                onEvent: (event) => this.handleMpvEvent(event),
                onFrame: (frame) => this.handleMpvFrame(frame),
            });

            const initOpts: MPV.MpvInitOptions & {
                preferredAdapterVendorId?: number;
                preferredAdapterDeviceId?: number;
            } = {
                width: this.viewportWidth,
                height: this.viewportHeight,
                hdr: false,
                preferGpu: app.isHardwareAccelerationEnabled(),
            };
            if (electronGpu) {
                initOpts.preferredAdapterVendorId = electronGpu.vendorId;
                initOpts.preferredAdapterDeviceId = electronGpu.deviceId;
            }

            const res = this.mpv.initialize(initOpts) as MPV.MpvInitResult & {
                adapterVendorId?: number;
                adapterDeviceId?: number;
                adapterDescription?: string;
                crossAdapterBridge?: boolean;
            };

            if (!res.ok) {
                logger.warn(`Embedded libmpv unavailable, falling back to HTML5 video: ${res.error}`);
                this.mpv.destroy();
                this.mpv = null;
                this.available = false;
                return false;
            }

            this.available = true;
            this.backendSharedTexture = Boolean(res.sharedTexture);
            this.backendHdrSupported = Boolean(res.hdrSupported);
            this.lastResizedWidth = this.viewportWidth;
            this.lastResizedHeight = this.viewportHeight;
            this.lastResizedHdr = false;
            this.displayRefreshRate = 0;
            this.lastDisplayId = null;

            let mpvVersion: string | null = null;
            try {
                const rawVersion = this.mpv.getRawProperty('mpv-version');
                mpvVersion = typeof rawVersion === 'string' && rawVersion.trim().length > 0
                    ? rawVersion.trim()
                    : null;
                const commandList = this.mpv.getRawProperty('command-list', 'node');
                this.loadfileHasIndexArg = supportsLoadfileIndexArg(commandList, mpvVersion);
            } catch (err) {
                logger.warn(`Failed to detect libmpv loadfile syntax capability: ${err}`);
                this.loadfileHasIndexArg = true;
            }
            if (configPath) {
                const existingFps = Number(this.mpv.getRawProperty('display-fps-override'));
                this.hasUserDisplayFpsOverride = Number.isFinite(existingFps) && existingFps > 0;
            } else {
                this.hasUserDisplayFpsOverride = false;
            }
            this.syncDisplayRefreshRate();
            if (this.shaderPreset && this.shaderPreset !== 'off') {
                const shaderPaths = ShaderManager.resolvePresetPaths(this.userDataPath, this.shaderPreset);
                if (shaderPaths.length > 0) {
                    this.setGlslShaders(shaderPaths);
                }
            }
            try {
                const rawInitFont = this.mpv.getRawProperty('sub-font');
                this.initialMpvSubFont = typeof rawInitFont === 'string' && rawInitFont.trim().length > 0
                    ? rawInitFont.trim()
                    : null;
                const rawInitAssOverride = this.mpv.getRawProperty('sub-ass-override');
                this.initialMpvSubAssOverride = typeof rawInitAssOverride === 'string' && rawInitAssOverride.trim().length > 0
                    ? rawInitAssOverride.trim()
                    : null;
                const rawInitSecAssOverride = this.mpv.getRawProperty('secondary-sub-ass-override');
                this.initialMpvSecondarySubAssOverride = typeof rawInitSecAssOverride === 'string' && rawInitSecAssOverride.trim().length > 0
                    ? rawInitSecAssOverride.trim()
                    : null;
                const rawStyleOverrides = this.mpv.getRawProperty('sub-ass-style-overrides', 'node');
                this.initialMpvAssStyleOverrides = Array.isArray(rawStyleOverrides)
                    ? rawStyleOverrides.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
                    : [];
                this.assFontOverrideApplied = false;
            } catch {
                this.initialMpvSubFont = null;
                this.initialMpvSubAssOverride = null;
                this.initialMpvSecondarySubAssOverride = null;
                this.initialMpvAssStyleOverrides = [];
                this.assFontOverrideApplied = false;
            }
            this.applyFrameInterpolation(Boolean(configPath));
            this.applyAspectRatio(Boolean(configPath));
            this.applySubScale(false);
            this.applySubFont(false);
            this.ensureInternalObservers();
            this.applyAudioMode();
            const adapterSummary = res.adapterVendorId
                ? `, adapter=${res.adapterDescription || 'unknown'} (0x${res.adapterVendorId.toString(16)}:0x${(res.adapterDeviceId ?? 0).toString(16)}), crossAdapterBridge=${Boolean(res.crossAdapterBridge)}`
                : '';
            logger.info(
                `Embedded libmpv initialized (backend=${res.backend}, sharedTexture=${res.sharedTexture}, hdrSupported=${res.hdrSupported}${adapterSummary}, mpvVersion=${mpvVersion || 'unknown'}, loadfileIndexArg=${this.loadfileHasIndexArg}, lib=${res.libmpvPath})`
            );
            if (res.gpuError) {
                logger.warn(`GPU backend init error (fell back to ${res.backend}): ${res.gpuError}`);
            }

            // Safety net for dual-GPU Windows laptops: if libmpv's exported D3D11 shared texture still
            // lives on a different GPU than Electron's GPU process (e.g. cross-adapter bridge failed),
            // switch to software fallback instead of letting Chromium silently render black frames.
            if (
                process.platform === 'win32' &&
                res.sharedTexture &&
                electronGpu &&
                res.adapterVendorId &&
                (
                    res.adapterVendorId !== electronGpu.vendorId ||
                    (electronGpu.deviceId !== 0 && res.adapterDeviceId && res.adapterDeviceId !== electronGpu.deviceId)
                )
            ) {
                this.triggerSoftwareFallback(
                    `GPU adapter mismatch (libmpv=0x${res.adapterVendorId.toString(16)}:0x${(res.adapterDeviceId ?? 0).toString(16)}, electron=0x${electronGpu.vendorId.toString(16)}:0x${electronGpu.deviceId.toString(16)})`
                );
            }
            return true;
        } catch (err) {
            logger.error(`Failed to initialize embedded libmpv: ${err}`);
            this.mpv = null;
            this.available = false;
            return false;
        }
    }

    public syncWindowBounds(win: BrowserWindow): void {
        if (!this.available || !this.mpv || !win || win.isDestroyed()) return;
        const bounds = win.getContentBounds();
        if (bounds.width > 0 && bounds.height > 0) {
            const display = screen.getDisplayMatching(bounds);
            const scaleFactor = display?.scaleFactor || 1;
            this.updateSurfaceTarget(
                Math.round(bounds.width * scaleFactor),
                Math.round(bounds.height * scaleFactor),
                this.displaySupportsHdr
            );
            const displayId = display?.id ?? null;
            if (displayId !== this.lastDisplayId) {
                this.lastDisplayId = displayId;
                this.syncDisplayRefreshRate(win);
            }
        }
    }

    public scheduleWindowBoundsSync(win: BrowserWindow): void {
        if (this.resizeDebounceTimer) clearTimeout(this.resizeDebounceTimer);
        this.resizeDebounceTimer = setTimeout(() => {
            this.resizeDebounceTimer = null;
            this.syncWindowBounds(win);
        }, RESIZE_DEBOUNCE_MS);
    }

    public attachWindow(win: BrowserWindow): void {
        if (this.windowHooksAttached) return;
        this.windowHooksAttached = true;

        this.windowVisible = win.isVisible();
        this.windowMinimized = win.isMinimized();

        const syncBounds = () => {
            this.syncWindowBounds(win);
        };

        const scheduleResizeSync = () => {
            this.scheduleWindowBoundsSync(win);
        };

        const onDisplayMetricsChanged = () => {
            this.lastDisplayId = null;
            syncBounds();
        };
        screen.on('display-metrics-changed', onDisplayMetricsChanged);

        win.on('moved', scheduleResizeSync);
        win.on('resize', scheduleResizeSync);
        const unsubscribeFullscreen = onWindowFullscreenChange(win, (isFullscreen) => {
            syncBounds();
            this.sendShellEvent('win-visibility-changed', {
                visible: true,
                visibility: 1,
                isFullscreen,
            });
            this.sendWindowStateChanged(win);
        });
        const onShown = () => {
            markWindowShown(win);
            this.windowVisible = true;
            this.windowHidden = false;
            if (!win.isMinimized()) {
                this.windowMinimized = false;
            }
            this.sendShellEvent('win-visibility-changed', {
                visible: true,
                visibility: 1,
                isFullscreen: isWindowFullscreen(win),
            });
            this.sendWindowStateChanged(win);
        };
        win.on('show', onShown);
        win.on('hide', () => {
            this.windowVisible = false;
            if (!isWindowHidden(win)) return; // Only covered (macOS), which must not pause playback
            this.windowHidden = true;
            this.sendShellEvent('win-visibility-changed', {
                visible: false,
                visibility: 0,
                isFullscreen: false,
            });
            this.sendWindowStateChanged(win);
        });
        win.on('minimize', () => {
            this.windowMinimized = true;
            this.sendWindowStateChanged(win);
        });
        win.on('restore', () => {
            this.windowMinimized = false;
            this.sendWindowStateChanged(win);
        });
        // Windows reports restoring a minimized fullscreen window as entering fullscreen, not as a restore.
        win.on('enter-full-screen', () => {
            if (this.windowMinimized && !win.isMinimized()) {
                this.windowMinimized = false;
                this.sendWindowStateChanged(win);
            }
        });
        win.on('maximize', () => {
            this.windowMinimized = false;
            this.sendWindowStateChanged(win);
        });
        win.on('unmaximize', () => {
            this.sendWindowStateChanged(win);
        });
        win.on('focus', () => {
            // A focused window can't be hidden, even if its 'show' event never came.
            if (this.windowHidden) onShown();
            if (this.windowMinimized && !win.isMinimized()) {
                this.windowMinimized = false;
            }
            this.sendWindowStateChanged(win);
        });
        win.on('blur', () => {
            this.sendWindowStateChanged(win);
        });

        win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
            if (isMainFrame && !isInPlace) {
                this.rendererReady = false;
                interfaceZoom.onMainFrameNavigation();
                this.resetSessionState(false);
                this.stopPlayback();
            }
        });

        win.webContents.on('did-navigate', () => {
            if (this.pluginObservedProperties.size > 0) {
                this.pluginObservedProperties.clear();
                this.resetMpvObservers();
            }
        });

        win.on('closed', () => {
            unsubscribeFullscreen();
            screen.removeListener('display-metrics-changed', onDisplayMetricsChanged);
            if (this.resizeDebounceTimer) {
                clearTimeout(this.resizeDebounceTimer);
                this.resizeDebounceTimer = null;
            }
            this.windowVisible = false;
            this.windowHidden = false;
            this.windowMinimized = false;
            this.rendererReady = false;
            this.windowHooksAttached = false;
            this.resetSessionState(true);
            this.stopPlayback();
        });

        syncBounds();
    }

    private getPlayerPrefsPath(): string {
        return join(this.userDataPath || app.getPath('userData'), 'player-settings.json');
    }

    private getShadersDir(): string {
        return join(this.userDataPath || app.getPath('userData'), 'shaders');
    }

    private expandMpvConfigPath(raw: string): string {
        const trimmed = raw.trim();
        if (!trimmed) return '';
        if (trimmed === '~') return homedir();
        if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
            return join(homedir(), trimmed.slice(2));
        }
        return trimmed;
    }

    private isRegularFile(path: string): boolean {
        try {
            return existsSync(path) && statSync(path).isFile();
        } catch {
            return false;
        }
    }

    /**
     * Saves a custom mpv.conf once the user confirms it in a native dialog, which page scripts can't answer.
     * A config can make mpv run scripts, and any script on the page can fill in the setting.
     */
    public async setMpvConfigLocation(raw: unknown): Promise<SetMpvConfigResult> {
        const location = typeof raw === 'string' ? raw.trim() : '';
        const done = (status: SetMpvConfigResult['status']) => ({ status, location: this.mpvConfigLocation });

        if (location) {
            const path = this.expandMpvConfigPath(location);
            if (!isPresentablePath(path)) return done('invalid');
            if (!TrustedPaths.isMpvConfigTrusted(path)) {
                // Looking up a network path already contacts its server, so that waits until it's confirmed.
                const isNetwork = isNetworkPath(path) || isNetworkPath(resolve(path));
                if (!isNetwork && !this.isRegularFile(path)) return done('invalid');
                if (!await this.confirmMpvConfig(resolve(path))) return done('declined');
            }
        } else {
            TrustedPaths.setMpvConfigPath(null);
        }
        this.mpvConfigLocation = location;
        this.savePlayerPrefs();
        return done('saved');
    }

    private async confirmMpvConfig(path: string): Promise<boolean> {
        if (this.isConfirmingMpvConfig) return false;
        this.isConfirmingMpvConfig = true;
        try {
            const options: Electron.MessageBoxOptions = {
                type: 'question',
                title: 'Custom MPV config',
                message: 'Use this file as your MPV config?',
                detail: `${path}\n\nAn MPV config can run scripts on your computer. Only allow this if you chose the file yourself.`,
                buttons: ['Allow', "Don't Allow"],
                defaultId: 1,
                cancelId: 1,
                noLink: true,
            };
            const { response } = mainWindow && !mainWindow.isDestroyed()
                ? await dialog.showMessageBox(mainWindow, options)
                : await dialog.showMessageBox(options);
            if (response !== 0) return false;
            TrustedPaths.setMpvConfigPath(path);
            return true;
        } finally {
            this.isConfirmingMpvConfig = false;
        }
    }

    /** Asks once about a config that was set before the app asked for confirmation. Runs before the page loads. */
    private async confirmSavedMpvConfig(): Promise<void> {
        if (!this.mpvConfigLocation) return;
        const { status } = await this.setMpvConfigLocation(this.mpvConfigLocation);
        if (status === 'declined') await this.setMpvConfigLocation('');
    }

    private resolveMpvConfigPath(): string {
        const customPath = this.expandMpvConfigPath(this.mpvConfigLocation);
        if (customPath) {
            if (!TrustedPaths.isMpvConfigTrusted(customPath)) {
                logger.warn(`Custom mpv.conf not used, because it's missing or was never confirmed: ${customPath}`);
                return '';
            }
            if (this.isRegularFile(customPath)) {
                return customPath;
            }
            logger.warn(`Configured custom mpv.conf not found or is not a file: ${customPath}`);
            return '';
        }
        const defaultConfPath = join(this.userDataPath || app.getPath('userData'), 'mpv.conf');
        return this.isRegularFile(defaultConfPath) ? defaultConfPath : '';
    }

    /**
     * Writes the mpv config the embedded player starts with, and returns its path. libmpv only saves compiled
     * shaders if it's given a folder before it starts. The user's own config is included last, so it wins.
     */
    private writeEmbeddedConfig(userConfigPath: string): string {
        // %n% tells mpv the value's length in bytes, so any character in the path is taken literally.
        const quote = (value: string) => `%${Buffer.byteLength(value)}%${value}`;
        const configPath = join(this.userDataPath, 'mpv-embedded.conf');
        const shaderCacheDir = join(this.userDataPath, 'mpv-shader-cache');
        try {
            mkdirSync(shaderCacheDir, { recursive: true });
            const lines = [
                '# Written by Stremio Enhanced on every start. Put your own options in mpv.conf instead.',
                `gpu-shader-cache-dir=${quote(shaderCacheDir)}`,
            ];
            if (userConfigPath) lines.push(`include=${quote(userConfigPath)}`);
            writeFileSync(configPath, `${lines.join('\n')}\n`, 'utf8');
            return configPath;
        } catch (err) {
            logger.warn(`Failed to write the embedded mpv config: ${err}`);
            return userConfigPath;
        }
    }

    private loadPlayerPrefs(): void {
        const prefsPath = this.getPlayerPrefsPath();
        if (!existsSync(prefsPath)) return;
        try {
            const parsed = JSON.parse(readFileSync(prefsPath, 'utf8'));
            if (typeof parsed.thumbnailPreview === 'boolean') {
                this.thumbnailPreviewEnabled = parsed.thumbnailPreview;
            }
            if (typeof parsed.chapterMarkers === 'boolean') {
                this.chapterMarkersEnabled = parsed.chapterMarkers;
            }
            if (typeof parsed.shaderPreset === 'string' && ShaderManager.findPreset(parsed.shaderPreset)) {
                this.shaderPreset = parsed.shaderPreset;
            }
            if (typeof parsed.frameInterpolation === 'boolean') {
                this.frameInterpolationEnabled = parsed.frameInterpolation;
            }
            if (typeof parsed.aspectRatio === 'string') {
                this.aspectRatio = parsed.aspectRatio;
            }
            if (parsed.audioMode !== undefined) {
                this.audioMode = parseAudioMode(parsed.audioMode);
            }
            const rawSubScale = parsed.subScale !== undefined ? parsed.subScale : parsed['sub-scale'];
            if (rawSubScale !== undefined) {
                this.subScale = parseSubScale(rawSubScale);
            }
            if (parsed.subSizeStep !== undefined) {
                this.subSizeStep = parseSubSizeStep(parsed.subSizeStep);
            }
            const rawSubFont = parsed.subFont !== undefined ? parsed.subFont : parsed['sub-font'];
            if (rawSubFont !== undefined) {
                this.subFont = sanitizeSubFont(rawSubFont);
            }
            if (typeof parsed.subFontOverrideAss === 'boolean') {
                this.subFontOverrideAss = parsed.subFontOverrideAss;
            }
            if (typeof parsed.mpvConfigLocation === 'string') {
                this.mpvConfigLocation = parsed.mpvConfigLocation.trim();
            }
            if (isVideoPlayer(parsed.videoPlayer)) {
                this.videoPlayer = parsed.videoPlayer;
            }
        } catch (err) {
            logger.warn(`Failed to read player-settings.json: ${err}`);
        }
    }

    private savePlayerPrefs(): void {
        try {
            writeFileSync(
                this.getPlayerPrefsPath(),
                JSON.stringify(
                    {
                        thumbnailPreview: this.thumbnailPreviewEnabled,
                        chapterMarkers: this.chapterMarkersEnabled,
                        shaderPreset: this.shaderPreset,
                        frameInterpolation: this.frameInterpolationEnabled,
                        aspectRatio: this.aspectRatio,
                        audioMode: this.audioMode,
                        subScale: this.subScale,
                        subSizeStep: this.subSizeStep,
                        subFont: this.subFont,
                        subFontOverrideAss: this.subFontOverrideAss,
                        mpvConfigLocation: this.mpvConfigLocation,
                        videoPlayer: this.videoPlayer,
                    },
                    null,
                    2
                ),
                'utf8'
            );
        } catch (err) {
            logger.warn(`Failed to save player-settings.json: ${err}`);
        }
    }

    public getPlayerPrefsForBackup(): Record<string, unknown> {
        return {
            thumbnailPreview: this.thumbnailPreviewEnabled,
            chapterMarkers: this.chapterMarkersEnabled,
            shaderPreset: this.shaderPreset,
            frameInterpolation: this.frameInterpolationEnabled,
            aspectRatio: this.aspectRatio,
            audioMode: this.audioMode,
            subScale: this.subScale,
            subSizeStep: this.subSizeStep,
            subFont: this.subFont,
            subFontOverrideAss: this.subFontOverrideAss,
            mpvConfigLocation: this.mpvConfigLocation,
            videoPlayer: this.videoPlayer,
        };
    }

    public async applyPlayerPrefsFromBackup(raw: unknown): Promise<void> {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
        const parsed = raw as Record<string, unknown>;
        if (typeof parsed.thumbnailPreview === 'boolean') {
            this.thumbnailPreviewEnabled = parsed.thumbnailPreview;
            thumbnailController.setEnabled(this.thumbnailPreviewEnabled);
        }
        if (typeof parsed.chapterMarkers === 'boolean') {
            this.chapterMarkersEnabled = parsed.chapterMarkers;
        }
        if (typeof parsed.shaderPreset === 'string' && ShaderManager.findPreset(parsed.shaderPreset)) {
            this.shaderPreset = parsed.shaderPreset;
            if (this.mpv && this.available) {
                const shaderPaths = this.shaderPreset !== 'off'
                    ? ShaderManager.resolvePresetPaths(this.userDataPath, this.shaderPreset)
                    : [];
                this.setGlslShaders(shaderPaths);
            }
        }
        if (typeof parsed.frameInterpolation === 'boolean') {
            this.frameInterpolationEnabled = parsed.frameInterpolation;
            this.applyFrameInterpolation();
        }
        const validRatios = new Set(['default', '16:9', '16:10', '21:9', '4:3', 'fill']);
        if (typeof parsed.aspectRatio === 'string' && validRatios.has(parsed.aspectRatio)) {
            this.aspectRatio = parsed.aspectRatio;
            this.applyAspectRatio();
        }
        if (parsed.audioMode !== undefined) {
            this.audioMode = parseAudioMode(parsed.audioMode);
            this.applyAudioMode();
        }
        if (parsed.subScale !== undefined) {
            this.subScale = parseSubScale(parsed.subScale);
            this.applySubScale(true);
        }
        if (parsed.subSizeStep !== undefined) {
            this.subSizeStep = parseSubSizeStep(parsed.subSizeStep);
        }
        if (parsed.subFont !== undefined) {
            this.subFont = sanitizeSubFont(parsed.subFont);
        }
        if (typeof parsed.subFontOverrideAss === 'boolean') {
            this.subFontOverrideAss = parsed.subFontOverrideAss;
        }
        if (parsed.subFont !== undefined || typeof parsed.subFontOverrideAss === 'boolean') {
            this.applySubFont(true);
        }
        // Takes effect on the next launch, like the settings toggle.
        if (isVideoPlayer(parsed.videoPlayer)) {
            this.videoPlayer = parsed.videoPlayer;
        }
        this.savePlayerPrefs();
        if (typeof parsed.mpvConfigLocation === 'string') {
            const { status } = await this.setMpvConfigLocation(parsed.mpvConfigLocation);
            if (status === 'invalid') logger.warn('Skipped the imported mpv.conf location: file not found.');
        }
    }

    public getPlayerPrefs(): PlayerEnhancementPrefs {
        const baseDir = this.userDataPath || app.getPath('userData');
        return {
            videoPlayer: this.videoPlayer,
            videoPlayerAtLaunch: this.videoPlayerAtLaunch,
            thumbnailPreview: this.thumbnailPreviewEnabled,
            chapterMarkers: this.chapterMarkersEnabled,
            shaderPreset: this.shaderPreset,
            shaderPresets: ShaderManager.getUiPresets(baseDir),
            frameInterpolation: this.frameInterpolationEnabled,
            aspectRatio: this.aspectRatio,
            audioMode: this.audioMode,
            subScale: this.subScale,
            subSizeStep: this.subSizeStep,
            subFont: this.subFont,
            subFontOverrideAss: this.subFontOverrideAss,
            mpvConfigLocation: this.mpvConfigLocation,
        };
    }

    private detectDisplayRefreshRate(win?: BrowserWindow | null): number {
        try {
            const targetWin = win && !win.isDestroyed()
                ? win
                : (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);
            const display = targetWin
                ? screen.getDisplayMatching(targetWin.getBounds())
                : screen.getPrimaryDisplay();
            const freq = display?.displayFrequency;
            if (typeof freq === 'number' && Number.isFinite(freq) && freq >= 10 && freq <= 1000) {
                if (process.platform === 'win32') {
                    if (freq === 59) return 60000 / 1001;
                    if (freq === 119) return 120000 / 1001;
                    if (freq === 239) return 240000 / 1001;
                }
                return freq;
            }
        } catch (err) {
            logger.warn(`Failed to query display refresh rate: ${err}`);
        }
        return 60;
    }

    private syncDisplayRefreshRate(win?: BrowserWindow | null): void {
        if (!this.mpv || !this.available || this.hasUserDisplayFpsOverride) return;
        const nextRate = this.detectDisplayRefreshRate(win);
        if (Math.abs(nextRate - this.displayRefreshRate) < 0.001) return;
        this.displayRefreshRate = nextRate;
        try {
            this.mpv.property('display-fps-override', nextRate);
        } catch (err) {
            logger.warn(`Failed to set display-fps-override=${nextRate}: ${err}`);
        }
    }

    private applyFrameInterpolation(respectUserConfigOnDefault = false): void {
        if (!this.mpv || !this.available) return;
        const canInterpolate = this.frameInterpolationEnabled && this.backendSharedTexture && !this.softwareFallbackTriggered;
        if (!canInterpolate && respectUserConfigOnDefault && !this.frameInterpolationEnabled) {
            return;
        }
        try {
            if (canInterpolate) {
                this.syncDisplayRefreshRate();
                this.mpv.property('video-sync', 'display-resample');
                this.mpv.property('interpolation', 'yes');
                this.mpv.property('tscale', 'oversample');
            } else {
                this.mpv.property('interpolation', 'no');
                this.mpv.property('video-sync', 'audio');
            }
        } catch (err) {
            logger.warn(`Failed to apply frame interpolation=${this.frameInterpolationEnabled}: ${err}`);
        }
    }

    private applyAspectRatio(respectUserConfigOnDefault = false): void {
        if (!this.mpv || !this.available) return;
        try {
            if (this.aspectRatio === 'fill') {
                this.mpv.property('video-aspect-override', 'no');
                this.mpv.property('video-aspect-mode', 'container');
                this.mpv.property('panscan', 1);
            } else if (this.aspectRatio && this.aspectRatio !== 'default') {
                this.mpv.property('panscan', 0);
                this.mpv.property('video-aspect-override', this.aspectRatio);
            } else if (!respectUserConfigOnDefault) {
                this.mpv.property('panscan', 0);
                this.mpv.property('video-aspect-override', 'no');
                this.mpv.property('video-aspect-mode', 'container');
            }
        } catch (err) {
            logger.warn(`Failed to apply aspect ratio=${this.aspectRatio}: ${err}`);
        }
    }

    private applySubScale(restoreDefault = false): void {
        if (!this.mpv || !this.available) return;
        try {
            if (this.subScale !== null) {
                this.mpv.property('sub-scale', this.subScale);
            } else if (restoreDefault) {
                this.mpv.property('sub-scale', this.lastStremioSubScale ?? 1);
            }
        } catch (err) {
            logger.warn(`Failed to apply sub-scale=${this.subScale}: ${err}`);
        }
    }

    private isAssFontOverrideActive(): boolean {
        return this.subFont !== null && this.subFontOverrideAss;
    }

    private applySubAssStyleOverridesList(entries: readonly string[]): void {
        if (!this.mpv || !this.available) return;
        this.mpv.command('change-list', 'sub-ass-style-overrides', 'clr', '');
        for (const entry of entries) {
            if (!entry) continue;
            // Use 'append' (not 'add') so font names containing commas are never split into separate items.
            this.mpv.command('change-list', 'sub-ass-style-overrides', 'append', entry);
        }
    }

    private applySubAssFontOverride(restoreDefault = false): void {
        if (!this.mpv || !this.available) return;
        try {
            if (this.isAssFontOverrideActive() && this.subFont) {
                const preserved = this.initialMpvAssStyleOverrides.filter(
                    (entry) => !/^fontname\s*=/i.test(entry.trim())
                );
                this.applySubAssStyleOverridesList([...preserved, `FontName=${this.subFont}`]);

                // sub-ass-style-overrides requires sub-ass-override != 'no'. Promote 'no' -> 'scale'
                // so FontName takes effect while keeping colors, borders, positioning, and effects intact.
                const curPrimary = String(this.mpv.getRawProperty('sub-ass-override') ?? '').trim().toLowerCase();
                if (curPrimary === 'no') {
                    this.mpv.property('sub-ass-override', 'scale');
                }
                const curSecondary = String(this.mpv.getRawProperty('secondary-sub-ass-override') ?? '').trim().toLowerCase();
                if (curSecondary === 'no') {
                    this.mpv.property('secondary-sub-ass-override', 'scale');
                }
                this.assFontOverrideApplied = true;
            } else if (this.assFontOverrideApplied || restoreDefault) {
                if (this.assFontOverrideApplied) {
                    this.applySubAssStyleOverridesList(this.initialMpvAssStyleOverrides);
                    const restoredPrimary = this.lastStremioSubAssOverride ?? this.initialMpvSubAssOverride ?? 'scale';
                    this.mpv.property('sub-ass-override', restoredPrimary);
                    if (this.lastStremioSecondarySubAssOverride !== null || this.initialMpvSecondarySubAssOverride !== null) {
                        const restoredSecondary =
                            this.lastStremioSecondarySubAssOverride ?? this.initialMpvSecondarySubAssOverride ?? 'scale';
                        this.mpv.property('secondary-sub-ass-override', restoredSecondary);
                    }
                    this.assFontOverrideApplied = false;
                }
            }
        } catch (err) {
            logger.warn(`Failed to apply ASS subtitle font override: ${err}`);
        }
    }

    private applySubFont(restoreDefault = false): void {
        if (!this.mpv || !this.available) return;
        try {
            if (this.subFont !== null) {
                this.mpv.property('sub-font', this.subFont);
            } else if (restoreDefault) {
                const fallback = this.lastStremioSubFont ?? this.initialMpvSubFont ?? 'sans-serif';
                this.mpv.property('sub-font', fallback);
            }
        } catch (err) {
            logger.warn(`Failed to apply sub-font='${this.subFont}': ${err}`);
        }
        this.applySubAssFontOverride(restoreDefault);
    }

    private observeMpvPropertyOnce(name: string): void {
        if (!this.mpv || !this.available || this.registeredMpvObservers.has(name)) return;
        const rc = this.mpv.observeProperty(name, observeFormatForProperty(name));
        if (typeof rc === 'number' && rc < 0) return;
        this.registeredMpvObservers.add(name);
        this.pendingInitialProperties.add(name);
    }

    private ensureInternalObservers(): void {
        for (const prop of this.internalObservedProperties) {
            this.observeMpvPropertyOnce(prop);
        }
    }

    private resetMpvObservers(): void {
        this.observedProperties.clear();
        this.registeredMpvObservers.clear();
        this.pendingInitialProperties.clear();
        if (this.mpv && this.available) {
            this.mpv.unobserveAll();
            this.ensureInternalObservers();
            for (const prop of this.pluginObservedProperties) {
                this.observeMpvPropertyOnce(prop);
            }
        }
    }

    private isForwardedProperty(name: string): boolean {
        return this.observedProperties.has(name) || this.pluginObservedProperties.has(name);
    }

    private observeForwardedProperty(
        name: string,
        observers: Set<string>,
        syncEvent: 'mpv-prop-change' | 'mpv-plugin-prop-sync'
    ): void {
        const alreadyRegistered = this.registeredMpvObservers.has(name);
        const isNewObserver = !observers.has(name);
        observers.add(name);
        this.observeMpvPropertyOnce(name);
        // mpv only reports the initial value when a property is first registered, so a later
        // observer of the same property has to be sent the current value explicitly—unless
        // mpv's initial property-change for that registration is still in flight.
        if (alreadyRegistered && isNewObserver && !this.pendingInitialProperties.has(name)) {
            this.sendCurrentPropertyValue(name, syncEvent);
        }
    }

    private sendCurrentPropertyValue(name: string, eventName: 'mpv-prop-change' | 'mpv-plugin-prop-sync'): void {
        if (!this.mpv || !this.available) return;
        let data: unknown;
        if (name === 'audio-params') {
            data = this.cachedAudioParams;
        } else if (name === 'paused-for-cache') {
            if (this.cachedPausedForCache === null) return;
            data = this.cachedPausedForCache;
        } else {
            let raw: unknown;
            try {
                raw = this.mpv.getRawProperty(name, NODE_PROPERTIES.has(name) ? 'node' : 'string') ?? null;
            } catch {
                return;
            }
            data = raw === null ? null : parseShellPropertyValue(name, raw);
            if (name === 'time-pos' && data === null) return;
            if (data === null && (name === 'sub-text' || name === 'secondary-sub-text')) data = '';
            if (name === 'track-list') this.unwrapTrackListUrls(data);
        }
        this.sendShellEvent(eventName, { name, data });
    }

    private unwrapTrackListUrls(trackList: unknown): void {
        if (!Array.isArray(trackList)) return;
        for (const track of trackList) {
            if (track && typeof track === 'object' && typeof (track as Record<string, unknown>)['external-filename'] === 'string') {
                (track as Record<string, unknown>)['external-filename'] =
                    subtitleProxyController.unwrapUrl((track as Record<string, unknown>)['external-filename'] as string);
            }
        }
    }

    private readAudioParamsFromMpv(): Record<string, unknown> | null {
        if (!this.mpv || !this.available) return null;
        try {
            const raw = this.mpv.getRawProperty('audio-params', 'node');
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                this.cachedAudioParams = raw as Record<string, unknown>;
                return this.cachedAudioParams;
            }
        } catch {
            // Ignore property read errors while idle
        }
        return null;
    }

    private applyAudioMode(): AudioModeChangeResult {
        if (!this.mpv || !this.available) {
            const offlinePlan = buildAudioModeFilterPlan(this.audioMode, null);
            this.appliedAudioFilterDetail = offlinePlan.detail;
            return { mode: this.audioMode, detail: offlinePlan.detail };
        }

        if (this.audioMode === 'off') {
            if (this.appliedAudioFilterSpec !== null) {
                try {
                    const rc = this.mpv.command('af', 'remove', `@${AUDIO_MODE_FILTER_LABEL}`);
                    if (rc < 0) {
                        logger.warn(`Failed to remove audio mode filter (rc=${rc})`);
                    }
                } catch (err) {
                    logger.warn(`Failed to remove audio mode filter: ${err}`);
                }
                this.appliedAudioFilterSpec = null;
                this.appliedAudioFilterIsSurround = false;
                this.appliedAudioFilterDetail = null;
            }
            return { mode: 'off', detail: null };
        }

        const audioParams = this.playbackActive
            ? (this.cachedAudioParams ?? this.readAudioParamsFromMpv())
            : null;
        const plan = buildAudioModeFilterPlan(this.audioMode, audioParams);

        if (!plan.filterSpec) {
            if (this.appliedAudioFilterSpec !== null) {
                try {
                    this.mpv.command('af', 'remove', `@${AUDIO_MODE_FILTER_LABEL}`);
                } catch (err) {
                    logger.warn(`Failed to remove audio mode filter for passthrough: ${err}`);
                }
                this.appliedAudioFilterSpec = null;
                this.appliedAudioFilterIsSurround = false;
            }
            this.appliedAudioFilterDetail = plan.detail;
            return {
                mode: this.audioMode,
                detail: this.appliedAudioFilterDetail,
            };
        }

        if (plan.filterSpec !== this.appliedAudioFilterSpec) {
            try {
                const rc = this.mpv.command('af', 'pre', plan.filterSpec);
                if (rc >= 0) {
                    this.appliedAudioFilterSpec = plan.filterSpec;
                    this.appliedAudioFilterIsSurround = plan.isSurroundDownmix;
                    this.appliedAudioFilterDetail = plan.detail;
                } else {
                    logger.warn(`Failed to apply audio mode '${this.audioMode}' filter (rc=${rc})`);
                }
            } catch (err) {
                logger.warn(`Failed to apply audio mode '${this.audioMode}': ${err}`);
            }
        } else if (plan.filterSpec === this.appliedAudioFilterSpec) {
            this.appliedAudioFilterIsSurround = plan.isSurroundDownmix;
            this.appliedAudioFilterDetail = plan.detail;
        }

        return {
            mode: this.audioMode,
            detail: this.appliedAudioFilterDetail,
        };
    }

    private resetAudioFilterForTransition(): void {
        if (!this.mpv || !this.available) return;
        if (this.audioMode !== 'dialogue' || !this.appliedAudioFilterIsSurround) return;

        const safePlan = buildAudioModeFilterPlan('dialogue', null);
        if (safePlan.filterSpec && safePlan.filterSpec !== this.appliedAudioFilterSpec) {
            try {
                const rc = this.mpv.command('af', 'pre', safePlan.filterSpec);
                if (rc >= 0) {
                    this.appliedAudioFilterSpec = safePlan.filterSpec;
                    this.appliedAudioFilterIsSurround = false;
                    this.appliedAudioFilterDetail = safePlan.detail;
                }
            } catch (err) {
                logger.warn(`Failed to reset dialogue audio filter for transition: ${err}`);
            }
        }
    }

    private reconcileAudioModeForStream(): void {
        if (this.audioMode === 'off') return;
        this.applyAudioMode();
    }

    private parsePositiveTrackId(raw: unknown): number | null {
        if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw;
        if (typeof raw === 'string') {
            const trimmed = raw.trim();
            if (/^[1-9]\d*$/.test(trimmed)) return Number(trimmed);
        }
        return null;
    }

    private readMpvNumber(prop: string): number | null {
        if (!this.mpv || !this.available) return null;
        try {
            const raw = this.mpv.getRawProperty(prop);
            if (raw === null || raw === undefined || raw === '') return null;
            const num = Number(raw);
            return Number.isFinite(num) ? num : null;
        } catch {
            return null;
        }
    }

    private recordObservedSubtitleCue(slot: SubtitleSlot, rawText: unknown): void {
        if (!this.mpv || !this.available || !this.playbackActive) return;
        if (typeof rawText !== 'string') return;
        const cleaned = cleanObservedSubtitleText(rawText);
        if (!cleaned) return;

        const sidProp = slot === 'secondary' ? 'secondary-sid' : 'sid';
        const startProp = slot === 'secondary' ? 'secondary-sub-start' : 'sub-start';
        const endProp = slot === 'secondary' ? 'secondary-sub-end' : 'sub-end';
        const delayProp = slot === 'secondary' ? 'secondary-sub-delay' : 'sub-delay';

        const trackId = this.parsePositiveTrackId(this.mpv.getRawProperty(sidProp));
        if (trackId === null) return;

        // mpv's `sub-start` / `secondary-sub-start` report raw native (undelayed) timestamps.
        let nativeStart = this.readMpvNumber(startProp);
        if (nativeStart === null) {
            const nowPos = this.cachedTimePos ?? this.readMpvNumber('time-pos');
            const delay = this.readMpvNumber(delayProp) ?? 0;
            if (nowPos === null) return;
            nativeStart = nowPos - delay;
        }
        const rawEnd = this.readMpvNumber(endProp);
        const nativeEnd = rawEnd !== null && rawEnd >= nativeStart ? rawEnd : nativeStart + 2;

        let list = this.observedSubCues.get(trackId);
        if (!list) {
            list = [];
            this.observedSubCues.set(trackId, list);
        }

        const normalizedLower = cleaned.toLowerCase();
        const existing = list.find(
            (c) => c.text.toLowerCase() === normalizedLower && Math.abs(c.start - nativeStart!) < 0.35
        );
        if (existing) {
            if (nativeEnd > existing.end) existing.end = nativeEnd;
            return;
        }

        list.push({ start: nativeStart, end: nativeEnd, text: cleaned });
        if (list.length > SUB_RING_BUFFER_MAX_CUES) {
            list.splice(0, list.length - SUB_RING_BUFFER_MAX_CUES);
        }
    }

    private buildTrackSummary(rawTrack: Record<string, unknown>): SubtitleTrackSummary | null {
        const id = this.parsePositiveTrackId(rawTrack.id);
        if (id === null || rawTrack.type !== 'sub') return null;

        const lang = typeof rawTrack.lang === 'string' && rawTrack.lang.trim() ? rawTrack.lang.trim() : null;
        const rawTitle = typeof rawTrack.title === 'string' && rawTrack.title.trim() ? rawTrack.title.trim() : null;
        const codec = typeof rawTrack.codec === 'string' && rawTrack.codec.trim() ? rawTrack.codec.trim() : null;
        const external = Boolean(rawTrack.external);
        const isImage = Boolean(rawTrack.image) || isImageSubtitleCodec(codec);
        const rawExt = typeof rawTrack['external-filename'] === 'string' ? rawTrack['external-filename'].trim() : '';
        const externalUrl = rawExt ? subtitleProxyController.unwrapUrl(rawExt) : null;
        const title = rawTitle || (lang ? lang.toUpperCase() : `Track #${id}`);

        return { id, title, lang, codec, external, isImage, externalUrl };
    }

    private async loadExternalSubtitleText(externalUrl: string): Promise<string | null> {
        const cached = subtitleProxyController.getCachedSubtitleText(externalUrl);
        if (cached !== null) return cached;

        if (/^https?:\/\//i.test(externalUrl)) {
            return subtitleProxyController.fetchSubtitleText(externalUrl);
        }

        // Checked before touching the disk: looking up a Windows network path already contacts its server.
        if (!isPresentablePath(externalUrl) || isNetworkPath(externalUrl) || isNetworkPath(resolve(externalUrl))) {
            return null;
        }

        try {
            if (existsSync(externalUrl)) {
                const stats = statSync(externalUrl);
                if (stats.isFile() && stats.size <= MAX_LOCAL_SUB_FILE_BYTES) {
                    return readFileSync(externalUrl, 'utf8');
                }
            }
        } catch {
            // Ignore unreadable local subtitle path
        }
        return null;
    }

    public async getSubtitleSyncData(requestedSlot?: SubtitleSlot): Promise<SubtitleSyncSnapshot> {
        const empty: SubtitleSyncSnapshot = {
            anchorTimePos: this.cachedTimePos ?? 0,
            paused: false,
            activeSlot: 'primary',
            primaryTrack: null,
            secondaryTrack: null,
            primaryDelay: 0,
            secondaryDelay: 0,
            currentDelay: 0,
            source: 'none',
            cues: [],
        };
        if (!this.mpv || !this.available) return empty;

        const anchorTimePos = this.readMpvNumber('time-pos') ?? this.cachedTimePos ?? 0;
        const rawPause = this.mpv.getRawProperty('pause');
        const paused = rawPause === true || rawPause === 'yes' || rawPause === 'true';
        const primarySid = this.parsePositiveTrackId(this.mpv.getRawProperty('sid'));
        const secondarySid = this.parsePositiveTrackId(this.mpv.getRawProperty('secondary-sid'));
        const primaryDelay = clampSubtitleDelay(this.readMpvNumber('sub-delay') ?? 0);
        const secondaryDelay = clampSubtitleDelay(this.readMpvNumber('secondary-sub-delay') ?? 0);

        let rawTrackList = this.mpv.getRawProperty('track-list', 'node');
        if (typeof rawTrackList === 'string') {
            try { rawTrackList = JSON.parse(rawTrackList); } catch { rawTrackList = null; }
        }
        const subTracks = Array.isArray(rawTrackList)
            ? rawTrackList
                .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
                .map((t) => this.buildTrackSummary(t))
                .filter((t): t is SubtitleTrackSummary => t !== null)
            : [];

        const primaryTrack = primarySid !== null ? (subTracks.find((t) => t.id === primarySid) ?? null) : null;
        const secondaryTrack = secondarySid !== null ? (subTracks.find((t) => t.id === secondarySid) ?? null) : null;

        let activeSlot: SubtitleSlot = requestedSlot === 'secondary' ? 'secondary' : 'primary';
        if (activeSlot === 'secondary' && !secondaryTrack && primaryTrack) {
            activeSlot = 'primary';
        } else if (activeSlot === 'primary' && !primaryTrack && secondaryTrack) {
            activeSlot = 'secondary';
        }

        const activeTrack = activeSlot === 'secondary' ? secondaryTrack : primaryTrack;
        const currentDelay = activeSlot === 'secondary' ? secondaryDelay : primaryDelay;

        if (!activeTrack) {
            return {
                ...empty,
                anchorTimePos,
                paused,
                activeSlot,
                primaryTrack,
                secondaryTrack,
                primaryDelay,
                secondaryDelay,
                currentDelay,
            };
        }

        if (activeTrack.isImage) {
            return {
                anchorTimePos,
                paused,
                activeSlot,
                primaryTrack,
                secondaryTrack,
                primaryDelay,
                secondaryDelay,
                currentDelay,
                source: 'bitmap',
                cues: [],
            };
        }

        // For external subtitles, parse full file for full ±60s / wider-range / search coverage.
        if (activeTrack.external && activeTrack.externalUrl) {
            try {
                const rawText = await this.loadExternalSubtitleText(activeTrack.externalUrl);
                if (rawText) {
                    const parsed = parseSubtitleText(rawText);
                    if (parsed.length > 0) {
                        return {
                            anchorTimePos,
                            paused,
                            activeSlot,
                            primaryTrack,
                            secondaryTrack,
                            primaryDelay,
                            secondaryDelay,
                            currentDelay,
                            source: 'parsed',
                            cues: parsed,
                        };
                    }
                }
            } catch (err) {
                logger.warn(`Failed to parse external subtitle for sync: ${err}`);
            }
        }

        // Graceful fallback for embedded MKV/MP4 tracks (or unfetchable external URLs):
        // capture the currently visible cue right now in case it wasn't recorded yet, then return ring buffer.
        const currentTextProp = activeSlot === 'secondary' ? 'secondary-sub-text' : 'sub-text';
        this.recordObservedSubtitleCue(activeSlot, this.mpv.getRawProperty(currentTextProp));

        const ringCues = (this.observedSubCues.get(activeTrack.id) ?? [])
            .slice()
            .sort((a, b) => a.start - b.start || a.end - b.end);

        return {
            anchorTimePos,
            paused,
            activeSlot,
            primaryTrack,
            secondaryTrack,
            primaryDelay,
            secondaryDelay,
            currentDelay,
            source: 'ring-buffer',
            cues: ringCues,
        };
    }

    public applySubtitleDelay(slot: SubtitleSlot, delaySec: number): { ok: boolean; slot: SubtitleSlot; delay: number } {
        const cleanSlot: SubtitleSlot = slot === 'secondary' ? 'secondary' : 'primary';
        const clamped = clampSubtitleDelay(delaySec);
        if (!this.mpv || !this.available) {
            return { ok: false, slot: cleanSlot, delay: clamped };
        }
        const propName = cleanSlot === 'secondary' ? 'secondary-sub-delay' : 'sub-delay';
        const sidProp = cleanSlot === 'secondary' ? 'secondary-sid' : 'sid';
        try {
            const rc = this.mpv.property(propName, clamped);
            if (rc >= 0) {
                const activeTrackId = this.parsePositiveTrackId(this.mpv.getRawProperty(sidProp));
                const nextTracked = clamped !== 0 ? activeTrackId : null;
                if (cleanSlot === 'secondary') {
                    this.syncedSecondarySubTrackId = nextTracked;
                } else {
                    this.syncedPrimarySubTrackId = nextTracked;
                }
            }
            return { ok: rc >= 0, slot: cleanSlot, delay: clamped };
        } catch (err) {
            logger.warn(`Failed to set ${propName}=${clamped}: ${err}`);
            return { ok: false, slot: cleanSlot, delay: clamped };
        }
    }

    private handleSubtitleTrackChange(slot: SubtitleSlot, rawSid: unknown): void {
        if (!this.mpv || !this.available) return;
        const nextSid = this.parsePositiveTrackId(rawSid);
        const syncedTrackId = slot === 'secondary' ? this.syncedSecondarySubTrackId : this.syncedPrimarySubTrackId;
        if (syncedTrackId === null || nextSid === syncedTrackId) return;

        if (slot === 'secondary') {
            this.syncedSecondarySubTrackId = null;
        } else {
            this.syncedPrimarySubTrackId = null;
        }

        const delayProp = slot === 'secondary' ? 'secondary-sub-delay' : 'sub-delay';
        const currentDelay = this.readMpvNumber(delayProp) ?? 0;
        if (Math.abs(currentDelay) > 0.001) {
            try {
                this.mpv.property(delayProp, 0);
                logger.info(`Auto-reset ${delayProp} to 0 after subtitle track switch (${syncedTrackId} -> ${nextSid ?? 'none'})`);
            } catch (err) {
                logger.warn(`Failed to auto-reset ${delayProp} on track switch: ${err}`);
            }
        }
    }

    public setGlslShaders(paths: string[]): void {
        if (!this.mpv || !this.available) return;
        if (paths.length === 0) {
            const rc = this.mpv.command('change-list', 'glsl-shaders', 'clr', '');
            if (rc < 0) {
                this.mpv.property('glsl-shaders', '');
            }
            this.cachedActiveShaders = [];
            return;
        }
        const sep = process.platform === 'win32' ? ';' : ':';
        const joined = paths.join(sep);
        const rc = this.mpv.command('change-list', 'glsl-shaders', 'set', joined);
        if (rc < 0) {
            this.mpv.property('glsl-shaders', joined);
        }
        this.cachedActiveShaders = paths.slice();
    }

    public getChapters(): ChapterInfo[] {
        if (!this.mpv || !this.available) return [];
        let raw = this.mpv.getRawProperty('chapter-list', 'node');
        if (typeof raw === 'string') {
            try { raw = JSON.parse(raw); } catch { raw = null; }
        }
        if (!Array.isArray(raw)) return [];

        const chapters: ChapterInfo[] = [];
        for (let idx = 0; idx < raw.length; idx++) {
            const item = raw[idx];
            const time = Number(item?.time);
            if (!Number.isFinite(time) || time < 0) continue;
            const rawTitle = typeof item?.title === 'string' ? item.title.trim() : '';
            chapters.push({
                title: rawTitle || `Chapter ${idx + 1}`,
                time,
            });
        }
        chapters.sort((a, b) => a.time - b.time);
        return chapters;
    }

    private emitChaptersUpdate(chapters?: ChapterInfo[]): void {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        mainWindow.webContents.send(ENHANCED_API.MPV.CHAPTERS_UPDATED, chapters ?? this.getChapters());
    }

    public getPlaybackStats(): PlaybackStats {
        if (!this.mpv || !this.available) return {};
        const mpv = this.mpv;

        const getStr = (prop: string): string | null => {
            const val = mpv.getRawProperty(prop);
            if (typeof val !== 'string') return null;
            const trimmed = val.trim();
            return trimmed.length > 0 ? trimmed : null;
        };
        const getNum = (prop: string): number | null => {
            const val = mpv.getRawProperty(prop);
            if (val === null || val === undefined || val === '') return null;
            const num = Number(val);
            return Number.isFinite(num) ? num : null;
        };
        const getInt = (prop: string): number | null => {
            const num = getNum(prop);
            return num !== null ? Math.round(num) : null;
        };
        const getBool = (prop: string): boolean => {
            const val = mpv.getRawProperty(prop);
            return val === true || val === 'yes' || val === 'true';
        };
        const asStr = (val: unknown): string | null => {
            if (typeof val !== 'string') return null;
            const trimmed = val.trim();
            return trimmed.length > 0 ? trimmed : null;
        };
        const asNum = (val: unknown): number | null => {
            if (val === null || val === undefined || val === '') return null;
            const num = Number(val);
            return Number.isFinite(num) ? num : null;
        };
        const asInt = (val: unknown): number | null => {
            const num = asNum(val);
            return num !== null ? Math.round(num) : null;
        };

        let activeShaders = this.cachedActiveShaders;
        if (activeShaders === null) {
            const rawShaders = mpv.getRawProperty('glsl-shaders', 'node') ?? mpv.getRawProperty('glsl-shaders');
            activeShaders = ShaderManager.parseActiveShaderList(rawShaders);
            this.cachedActiveShaders = activeShaders;
        }

        let vp = this.cachedVideoParams;
        if (!vp) {
            const rawVp = mpv.getRawProperty('video-params', 'node');
            if (rawVp && typeof rawVp === 'object' && !Array.isArray(rawVp)) {
                vp = rawVp as Record<string, unknown>;
                this.cachedVideoParams = vp;
            }
        }

        let ap = this.cachedAudioParams;
        if (!ap) {
            const rawAudioParams = mpv.getRawProperty('audio-params', 'node');
            if (rawAudioParams && typeof rawAudioParams === 'object' && !Array.isArray(rawAudioParams)) {
                ap = rawAudioParams as Record<string, unknown>;
                this.cachedAudioParams = ap;
            }
        }

        let outputWidth: number | null = this.viewportWidth > 0 ? this.viewportWidth : null;
        let outputHeight: number | null = this.viewportHeight > 0 ? this.viewportHeight : null;
        if (outputWidth === null || outputHeight === null) {
            const osdW = getInt('osd-width');
            const osdH = getInt('osd-height');
            if (outputWidth === null && osdW && osdW > 0) outputWidth = osdW;
            if (outputHeight === null && osdH && osdH > 0) outputHeight = osdH;
        }

        return {
            mediaTitle: getStr('media-title'),
            path: this.cachedPath ?? getStr('path'),
            videoCodec: getStr('video-codec'),
            videoFormat: getStr('video-format'),
            width: asInt(vp?.w) ?? getInt('width'),
            height: asInt(vp?.h) ?? getInt('height'),
            dwidth: asInt(vp?.dw) ?? getInt('dwidth'),
            dheight: asInt(vp?.dh) ?? getInt('dheight'),
            outputWidth,
            outputHeight,
            containerFps: getNum('container-fps'),
            estimatedVfFps: getNum('estimated-vf-fps'),
            displayFps: getNum('display-fps'),
            hwdecCurrent: getStr('hwdec-current'),
            videoBitrate: getNum('video-bitrate'),
            colorPrimaries: asStr(vp?.primaries),
            colorGamma: asStr(vp?.gamma),
            colorMatrix: asStr(vp?.colormatrix),
            sigPeak: asNum(vp?.['sig-peak']),
            // With zero-copy hwdec, pixelformat is only the surface type (vaapi, d3d11, ...);
            // hw-pixelformat holds the real format (nv12, p010) and is absent otherwise.
            pixelFormat: asStr(vp?.['hw-pixelformat']) ?? asStr(vp?.pixelformat),
            audioCodec: getStr('audio-codec-name'),
            audioChannels: asStr(ap?.['hr-channels']) ?? asStr(ap?.channels),
            audioSampleRate: asInt(ap?.samplerate),
            audioBitrate: getNum('audio-bitrate'),
            audioMode: this.audioMode,
            audioModeDetail: this.appliedAudioFilterDetail,
            playbackSource: preloadController.getActiveLocalPlaybackKind(),
            droppedFrames: getInt('frame-drop-count'),
            decoderDroppedFrames: getInt('decoder-frame-drop-count'),
            mistimedFrames: getInt('mistimed-frame-count'),
            avsync: getNum('avsync'),
            cacheDuration: getNum('demuxer-cache-duration'),
            cacheSpeed: getNum('cache-speed'),
            pausedForCache: this.cachedPausedForCache ?? getBool('paused-for-cache'),
            speed: this.cachedSpeed ?? getNum('speed'),
            volume: this.cachedVolume ?? getNum('volume'),
            timePos: this.cachedTimePos ?? getNum('time-pos'),
            duration: this.cachedDuration ?? getNum('duration'),
            activeShaders,
        };
    }

    private clearSoftwareFrameInFlight(): void {
        this.softwareFrameInFlight = false;
        if (this.softwareFrameAckTimer) {
            clearTimeout(this.softwareFrameAckTimer);
            this.softwareFrameAckTimer = null;
        }
    }

    private clearPendingSubCommands(): void {
        this.pendingSubCommands = [];
        if (this.subFlushTimer) {
            clearTimeout(this.subFlushTimer);
            this.subFlushTimer = null;
        }
    }

    private clearCachedStreamStats(): void {
        this.cachedVideoParams = null;
        this.cachedAudioParams = null;
        this.cachedPath = null;
        this.cachedDuration = null;
        this.cachedTimePos = null;
        this.cachedPausedForCache = null;
        this.observedSubCues.clear();
        if (this.mpv && this.available) {
            if (this.syncedPrimarySubTrackId !== null) {
                try { this.mpv.property('sub-delay', 0); } catch { /* ignore */ }
            }
            if (this.syncedSecondarySubTrackId !== null) {
                try { this.mpv.property('secondary-sub-delay', 0); } catch { /* ignore */ }
            }
        }
        this.syncedPrimarySubTrackId = null;
        this.syncedSecondarySubTrackId = null;
    }

    private resetSessionState(clearPluginObservers = false): void {
        this.mediaEpoch += 1;
        this.pendingMediaUrl = null;
        this.clearCachedStreamStats();
        this.cachedActiveShaders = null;
        this.clearPendingSubCommands();
        this.clearInFlightSubtleFrames();
        this.clearSoftwareFrameInFlight();
        this.videoReadyState.reset();
        this.lastTimePosSentAt = 0;
        this.lastTimePosSentVal = -1;
        this.lastSeekingSent = null;
        this.hasPlaybackStarted = false;
        this.lastCacheTimeSentAt = 0;
        this.lastBufferingStateSentAt = 0;
        this.streamHdrGamma = null;
        this.resetAudioFilterForTransition();
        if (clearPluginObservers) {
            this.pluginObservedProperties.clear();
        }
        this.resetMpvObservers();
        if (this.mpv && this.available) {
            this.reconcileHdrMode();
        }
    }

    public setPendingDeeplink(url: string): void {
        this.pendingDeeplink = url;
        if (this.available && this.rendererReady) {
            this.sendShellEvent('open-media', url);
            this.pendingDeeplink = null;
        }
    }

    public stopPlayback(): void {
        this.mediaEpoch += 1;
        this.clearPendingSubCommands();
        this.clearCachedStreamStats();
        const loadId = this.videoReadyState.beginTransition(false);
        this.playbackActive = false;
        this.pendingMediaUrl = null;
        this.activeLocalFallback = null;
        this.streamHdrGamma = null;
        preloadController.onPlaybackStopped();
        this.resetAudioFilterForTransition();
        this.reconcileHdrMode();
        this.allowDisplaySleep();
        thumbnailController.setSource(null);
        if (this.mpv && this.available) {
            this.mpv.command('stop');
        }
        this.emitChaptersUpdate([]);
        this.sendShellEvent('mpv-event-video-ready', { loadId, ready: false });
        this.sendShellEvent('mpv-prop-change', { name: 'path', data: null });
    }

    public destroy(): void {
        this.rendererReady = false;
        this.playbackActive = false;
        this.mediaEpoch += 1;
        if (this.resizeDebounceTimer) {
            clearTimeout(this.resizeDebounceTimer);
            this.resizeDebounceTimer = null;
        }
        this.cancelIdleSurfaceRelease();
        this.clearPendingSubCommands();
        this.videoReadyState.reset();
        this.observedProperties.clear();
        this.pluginObservedProperties.clear();
        this.registeredMpvObservers.clear();
        this.pendingInitialProperties.clear();
        this.observedSubCues.clear();
        this.cachedAudioParams = null;
        this.appliedAudioFilterSpec = null;
        this.appliedAudioFilterIsSurround = false;
        this.appliedAudioFilterDetail = null;
        this.clearInFlightSubtleFrames();
        this.clearSoftwareFrameInFlight();
        this.allowDisplaySleep();
        thumbnailController.destroy();
        if (this.mpv) {
            try {
                this.mpv.destroy();
            } catch (err) {
                logger.error(`Error destroying libmpv: ${err}`);
            }
            this.mpv = null;
        }
        this.available = false;
        this.loadfileHasIndexArg = true;
    }

    public initIPC(): void {
        if (this.ipcInitialized) return;
        this.ipcInitialized = true;

        ipcMain.on(ENHANCED_API.MPV.IS_AVAILABLE, (event) => {
            event.returnValue = this.isAvailable();
        });

        ipcMain.handle(ENHANCED_API.MPV.BACKEND_INFO, () => {
            return this.getBackendInfo();
        });

        ipcMain.on(ENHANCED_API.MPV.RENDERER_READY, (_event, ready: boolean) => {
            this.rendererReady = Boolean(ready);
        });

        ipcMain.on(ENHANCED_API.MPV.RESIZE, (_event, width: number, height: number, displayHdr?: boolean) => {
            if (!this.available || !this.mpv) return;
            const nextHdr = typeof displayHdr === 'boolean' ? displayHdr : this.displaySupportsHdr;
            if (mainWindow && !mainWindow.isDestroyed()) {
                const bounds = mainWindow.getContentBounds();
                if (bounds.width > 0 && bounds.height > 0) {
                    const display = screen.getDisplayMatching(bounds);
                    const scaleFactor = display?.scaleFactor || 1;
                    this.updateSurfaceTarget(
                        Math.round(bounds.width * scaleFactor),
                        Math.round(bounds.height * scaleFactor),
                        nextHdr
                    );
                    const displayId = display?.id ?? null;
                    if (displayId !== this.lastDisplayId) {
                        this.lastDisplayId = displayId;
                        this.syncDisplayRefreshRate(mainWindow);
                    }
                    return;
                }
            }
            this.updateSurfaceTarget(width, height, nextHdr);
        });

        ipcMain.on(ENHANCED_API.MPV.SHELL_IPC_TO_MAIN, (_event, rawMessage: unknown) => {
            this.handleShellIpcMessage(rawMessage);
        });

        ipcMain.on(ENHANCED_API.MPV.COMMAND, (_event, ...args: unknown[]) => {
            if (args.length >= 1) {
                this.executeValidatedCommand(args[0], args.slice(1));
            }
        });

        ipcMain.on(ENHANCED_API.MPV.SET_PROPERTY, (_event, name: unknown, value: unknown) => {
            this.applyMpvProperty(name, value);
        });

        ipcMain.on(ENHANCED_API.MPV.GET_PROPERTY, (event, name: unknown) => {
            if (!isAllowedMpvReadProperty(name)) {
                logger.warn(`Blocked disallowed mpv property read: '${String(name)}'`);
                event.returnValue = null;
                return;
            }
            event.returnValue = this.mpv?.getRawProperty(name as string) ?? null;
        });

        ipcMain.on(ENHANCED_API.MPV.STOP, () => {
            this.stopPlayback();
        });

        ipcMain.handle(ENHANCED_API.MPV.GET_PLAYBACK_STATS, () => {
            return this.getPlaybackStats();
        });

        ipcMain.handle(ENHANCED_API.MPV.GET_CHAPTERS, () => {
            return this.getChapters();
        });

        ipcMain.handle(ENHANCED_API.MPV.GET_PLAYER_PREFS, () => {
            return this.getPlayerPrefs();
        });

        ipcMain.handle(ENHANCED_API.MPV.SET_SHADER_PRESET, async (_event, presetId: string) => {
            const baseDir = this.userDataPath || app.getPath('userData');
            try {
                const paths = await ShaderManager.ensurePresetDownloaded(baseDir, presetId);
                this.shaderPreset = presetId;
                this.savePlayerPrefs();
                this.setGlslShaders(paths);
                return {
                    success: true,
                    preset: presetId,
                    shaderPresets: ShaderManager.getUiPresets(baseDir),
                    error: null,
                };
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                logger.error(`Failed to set shader preset '${presetId}': ${message}`);
                return {
                    success: false,
                    preset: this.shaderPreset,
                    shaderPresets: ShaderManager.getUiPresets(baseDir),
                    error: message,
                };
            }
        });

        ipcMain.handle(ENHANCED_API.MPV.SET_THUMBNAIL_PREVIEW, (_event, enabled: boolean) => {
            this.thumbnailPreviewEnabled = Boolean(enabled);
            this.savePlayerPrefs();
            thumbnailController.setEnabled(this.thumbnailPreviewEnabled);
            return this.thumbnailPreviewEnabled;
        });

        ipcMain.handle(ENHANCED_API.MPV.SET_CHAPTER_MARKERS, (_event, enabled: boolean) => {
            this.chapterMarkersEnabled = Boolean(enabled);
            this.savePlayerPrefs();
            return this.chapterMarkersEnabled;
        });

        ipcMain.handle(ENHANCED_API.MPV.SET_FRAME_INTERPOLATION, (_event, enabled: boolean) => {
            this.frameInterpolationEnabled = Boolean(enabled);
            this.savePlayerPrefs();
            this.applyFrameInterpolation();
            return this.frameInterpolationEnabled;
        });

        ipcMain.handle(ENHANCED_API.MPV.SET_ASPECT_RATIO, (_event, ratio: string) => {
            const validRatios = new Set(['default', '16:9', '16:10', '21:9', '4:3', 'fill']);
            this.aspectRatio = validRatios.has(ratio) ? ratio : 'default';
            this.savePlayerPrefs();
            this.applyAspectRatio();
            return this.aspectRatio;
        });

        ipcMain.handle(ENHANCED_API.MPV.SET_AUDIO_MODE, (_event, mode: unknown) => {
            return this.setAudioMode(mode);
        });

        ipcMain.handle(ENHANCED_API.MPV.SET_SUB_SCALE, (_event, scale: number | null) => {
            this.subScale = parseSubScale(scale);
            this.savePlayerPrefs();
            this.applySubScale(true);
            return this.subScale;
        });

        ipcMain.handle(ENHANCED_API.MPV.SET_SUB_SIZE_STEP, (_event, step: number) => {
            this.subSizeStep = parseSubSizeStep(step);
            this.savePlayerPrefs();
            return this.subSizeStep;
        });

        ipcMain.handle(ENHANCED_API.MPV.SET_SUB_FONT, (_event, rawFont: unknown) => {
            return this.setSubFont(rawFont);
        });

        ipcMain.handle(ENHANCED_API.MPV.SET_SUB_FONT_OVERRIDE_ASS, (_event, enabled: unknown) => {
            return this.setSubFontOverrideAss(enabled);
        });

        ipcMain.handle(ENHANCED_API.MPV.GET_SYSTEM_FONTS, () => {
            return getSystemFontsFallback();
        });

        ipcMain.handle(ENHANCED_API.MPV.GET_SUBTITLE_SYNC_DATA, (_event, slot?: SubtitleSlot) => {
            return this.getSubtitleSyncData(slot);
        });

        ipcMain.handle(ENHANCED_API.MPV.APPLY_SUBTITLE_DELAY, (_event, slot: SubtitleSlot, delaySec: number) => {
            return this.applySubtitleDelay(slot, delaySec);
        });

        ipcMain.handle(ENHANCED_API.MPV.FETCH_SUBTITLE_CUES, async (_event, rawUrl: unknown) => {
            if (typeof rawUrl !== 'string') return [];
            const trimmed = rawUrl.trim();
            if (!trimmed) return [];
            let parsed: URL;
            try {
                parsed = new URL(trimmed);
            } catch {
                return [];
            }
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                logger.warn(`Blocked non-HTTP subtitle cue fetch: '${trimmed.slice(0, 120)}'`);
                return [];
            }
            try {
                const rawText = await subtitleProxyController.fetchSubtitleText(trimmed);
                return rawText ? parseSubtitleText(rawText) : [];
            } catch (err) {
                logger.warn(`Failed to fetch/parse addon subtitle cues: ${err}`);
                return [];
            }
        });

        ipcMain.handle(ENHANCED_API.MPV.SET_VIDEO_PLAYER, (_event, player: unknown) => {
            if (isVideoPlayer(player)) {
                this.videoPlayer = player;
                this.savePlayerPrefs();
                logger.info(`Video player set to ${player}. Requires restart.`);
            }
            return this.videoPlayer;
        });

        ipcMain.handle(ENHANCED_API.MPV.SET_MPV_CONFIG_LOCATION, (_event, location: unknown) =>
            this.setMpvConfigLocation(location));

        ipcMain.handle(ENHANCED_API.MPV.BROWSE_MPV_CONFIG_FILE, async () => {
            const current = this.expandMpvConfigPath(this.mpvConfigLocation);
            const expanded = TrustedPaths.isMpvConfigTrusted(current) ? current : '';
            const fallbackDir = this.userDataPath || app.getPath('userData');
            const resolvedExpanded = expanded
                ? (isAbsolute(expanded) ? expanded : resolve(fallbackDir, expanded))
                : '';
            const candidateDir = resolvedExpanded ? dirname(resolvedExpanded) : '';
            const defaultPath = candidateDir && existsSync(candidateDir)
                ? candidateDir
                : fallbackDir;
            const options: Electron.OpenDialogOptions = {
                title: 'Choose MPV Configuration File',
                defaultPath,
                properties: ['openFile'],
                filters: [
                    { name: 'MPV Config', extensions: ['conf'] },
                    { name: 'All Files', extensions: ['*'] },
                ],
            };
            const result = mainWindow && !mainWindow.isDestroyed()
                ? await dialog.showOpenDialog(mainWindow, options)
                : await dialog.showOpenDialog(options);
            if (result.canceled || result.filePaths.length === 0) {
                return null;
            }
            const selected = result.filePaths[0].trim();
            TrustedPaths.setMpvConfigPath(selected);
            this.mpvConfigLocation = selected;
            this.savePlayerPrefs();
            return this.mpvConfigLocation;
        });

        ipcMain.on(ENHANCED_API.MPV.REQUEST_THUMBNAIL, (_event, time: number, maxWidth?: number) => {
            thumbnailController.requestThumbnail(time, maxWidth);
        });

        ipcMain.on(ENHANCED_API.MPV.SOFTWARE_FRAME_ACK, () => {
            this.clearSoftwareFrameInFlight();
        });

        ipcMain.on(ENHANCED_API.MPV.SHARED_TEXTURE_ACK, (_event, frameId: number, syncToken?: Electron.SharedTextureSyncToken | null) => {
            this.consecutiveGpuErrors = 0;
            this.completeSubtleFrameTransfer(frameId, syncToken);
        });

        ipcMain.on(ENHANCED_API.MPV.SHARED_TEXTURE_ERROR, (_event, frameId: number, reason: string) => {
            if (typeof frameId === 'number') {
                this.completeSubtleFrameTransfer(frameId, null);
            }
            this.recordGpuTransferError(`Renderer sharedTexture error: ${reason || 'unknown'}`);
        });
    }

    private clearInFlightSubtleFrames(): void {
        for (const [frameId] of this.inFlightSubtleFrames) {
            this.completeSubtleFrameTransfer(frameId, null);
        }
        if (this.subtleFrameWatchdog) {
            clearInterval(this.subtleFrameWatchdog);
            this.subtleFrameWatchdog = null;
        }
    }

    private ensureSubtleFrameWatchdog(): void {
        if (this.subtleFrameWatchdog) return;
        this.subtleFrameWatchdog = setInterval(() => {
            const now = Date.now();
            for (const [frameId, entry] of this.inFlightSubtleFrames) {
                if (now - entry.sentAt >= SHARED_TEXTURE_ACK_TIMEOUT_MS) {
                    this.completeSubtleFrameTransfer(frameId, null);
                }
            }
            if (this.inFlightSubtleFrames.size === 0 && this.subtleFrameWatchdog) {
                clearInterval(this.subtleFrameWatchdog);
                this.subtleFrameWatchdog = null;
            }
        }, 1000);
    }

    private completeSubtleFrameTransfer(frameId: number, syncToken?: Electron.SharedTextureSyncToken | null): void {
        const entry = this.inFlightSubtleFrames.get(frameId);
        if (!entry) return;
        this.inFlightSubtleFrames.delete(frameId);
        if (this.inFlightSubtleFrames.size === 0 && this.subtleFrameWatchdog) {
            clearInterval(this.subtleFrameWatchdog);
            this.subtleFrameWatchdog = null;
        }
        this.inFlightSharedTransfers = Math.max(0, this.inFlightSharedTransfers - 1);
        if (syncToken) {
            try {
                entry.imported.subtle.setReleaseSyncToken(syncToken);
            } catch {
                // Ignore sync token errors if frame/GPU context is torn down
            }
        }
        try {
            entry.imported.release();
        } catch {
            // Already released
        }
    }

    private preventDisplaySleep(): void {
        if (this.powerSaveBlockerId === null || !powerSaveBlocker.isStarted(this.powerSaveBlockerId)) {
            this.powerSaveBlockerId = powerSaveBlocker.start('prevent-display-sleep');
        }
    }

    private allowDisplaySleep(): void {
        if (this.powerSaveBlockerId !== null) {
            if (powerSaveBlocker.isStarted(this.powerSaveBlockerId)) {
                powerSaveBlocker.stop(this.powerSaveBlockerId);
            }
            this.powerSaveBlockerId = null;
        }
    }

    private getWindowStateFlags(win: BrowserWindow): number {
        const minimized = this.windowMinimized || win.isMinimized();
        if (minimized) {
            return WINDOW_STATE_HIDDEN;
        }
        let state = 0;
        if (win.isMaximized()) state |= WINDOW_STATE_MAXIMIZED;
        if (isWindowFullscreen(win)) state |= WINDOW_STATE_FULL_SCREEN;
        if (this.windowVisible && win.isVisible() && win.isFocused()) {
            state |= WINDOW_STATE_ACTIVE;
        }
        return state;
    }

    private sendWindowStateChanged(win: BrowserWindow): void {
        if (!win || win.isDestroyed()) return;
        // Sent for both players: the HTML5 player has no shell bridge to receive win-state-changed.
        win.webContents.send(
            IPC_CHANNELS.WINDOW_HIDDEN_CHANGED,
            this.windowHidden || this.windowMinimized || win.isMinimized()
        );
        this.sendShellEvent('win-state-changed', {
            state: this.getWindowStateFlags(win),
        });
    }

    private sendRawShellPayload(payload: object): void {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        mainWindow.webContents.send(ENHANCED_API.MPV.SHELL_IPC_TO_RENDERER, JSON.stringify(payload));
    }

    private sendShellEvent(name: string, data: unknown): void {
        this.sendRawShellPayload({
            id: 1,
            type: 1,
            object: TRANSPORT_NAME,
            args: [name, data],
        });
    }

    /** Keeps Stremio Web's picture-in-picture button in sync, also when a plugin or fullscreen changed the mode. */
    public sendPipChanged(enabled: boolean): void {
        this.sendShellEvent('win-pip-changed', { enabled });
    }

    /** Stremio Web saves the chosen folder through the streaming server, which also checks it. */
    private async pickCacheDirectory(request: any): Promise<void> {
        if (!SUPPORTS_CACHE_DIRECTORY_PICKER || typeof request?.requestId !== 'number') return;

        const reply = (path: string | null, error: string | null) =>
            this.sendShellEvent('cache-directory-selected', { requestId: request.requestId, path, error });

        if (request.serverUrl !== LOCAL_SERVER_URL) {
            reply(null, 'The folder picker is only available for the local streaming server.');
            return;
        }
        if (this.cacheDirectoryPickerOpen) {
            reply(null, 'A folder picker is already open.');
            return;
        }

        this.cacheDirectoryPickerOpen = true;
        try {
            const current = request.directory;
            const safeDefaultPath =
                isPresentablePath(current) &&
                !isNetworkPath(current) &&
                !isNetworkPath(resolve(current)) &&
                existsSync(current)
                    ? current
                    : undefined;
            const options: Electron.OpenDialogOptions = {
                title: 'Choose Cache Folder',
                properties: ['openDirectory', 'createDirectory'],
                ...(safeDefaultPath ? { defaultPath: safeDefaultPath } : {}),
            };
            const result = mainWindow && !mainWindow.isDestroyed()
                ? await dialog.showOpenDialog(mainWindow, options)
                : await dialog.showOpenDialog(options);
            reply(result.canceled ? null : result.filePaths[0] ?? null, null);
        } catch (err) {
            logger.error(`Failed to open the cache folder picker: ${err}`);
            reply(null, 'Could not open the folder picker.');
        } finally {
            this.cacheDirectoryPickerOpen = false;
        }
    }

    private handleShellIpcMessage(rawMessage: unknown): void {
        let msg: any = rawMessage;
        if (typeof rawMessage === 'string') {
            try {
                msg = JSON.parse(rawMessage);
            } catch {
                return;
            }
        }
        if (!msg || typeof msg !== 'object') return;

        // Qt WebChannel Init handshake (type === 3)
        if (msg.type === 3) {
            this.sendRawShellPayload({
                id: typeof msg.id === 'number' ? msg.id : 0,
                type: 3,
                object: TRANSPORT_NAME,
                data: {
                    transport: {
                        properties: [
                            [],
                            ['', 'shellVersion', '', SHELL_PROTOCOL_VERSION],
                            ['', 'nativeInterfaceScale', '', 'true'],
                            ['', 'nativeAssSubtitles', '', 'true'],
                            // Makes Stremio Web show its own picture-in-picture button in the player.
                            ['', 'pictureInPicture', '', 'true'],
                            // Both are needed for Stremio Web to show its streaming cache location setting.
                            ...(SUPPORTS_CACHE_DIRECTORY_PICKER
                                ? [
                                    ['', 'cacheDirectoryPicker', '', 'true'],
                                    ['', 'streamingServerUrl', '', LOCAL_SERVER_URL],
                                ]
                                : []),
                        ],
                        signals: [],
                        methods: [['onEvent', '']],
                    },
                },
            });
            return;
        }

        // Method invocation (type === 6)
        if (msg.type !== 6 || !Array.isArray(msg.args) || msg.args.length === 0) return;

        const method = msg.args[0];
        const data = msg.args[1];

        switch (method) {
            case 'app-ready': {
                if (mainWindow && !mainWindow.isDestroyed()) {
                    const visible = mainWindow.isVisible();
                    this.sendShellEvent('win-visibility-changed', {
                        visible,
                        visibility: visible ? 1 : 0,
                        isFullscreen: isWindowFullscreen(mainWindow),
                    });
                    this.sendWindowStateChanged(mainWindow);
                }
                if (this.pendingDeeplink) {
                    this.sendShellEvent('open-media', this.pendingDeeplink);
                    this.pendingDeeplink = null;
                }
                break;
            }
            case 'win-set-interface-scale': {
                interfaceZoom.handleShellInterfaceScale(mainWindow, data?.scale);
                break;
            }
            case 'pick-cache-directory': {
                void this.pickCacheDirectory(data);
                break;
            }
            case 'quit': {
                // When close-to-tray is enabled, mainWindow.on('close') already hides the window.
                // Ignoring Stremio Web's 'quit' IPC prevents it from re-hiding/quitting when restoring from tray.
                if (!trayController.isCloseToTrayEnabled()) {
                    trayController.markQuitting();
                    app.quit();
                }
                break;
            }
            case 'win-set-visibility': {
                if (mainWindow && !mainWindow.isDestroyed() && data && typeof data.fullscreen === 'boolean') {
                    if (isWindowFullscreen(mainWindow) === data.fullscreen) {
                        this.sendShellEvent('win-visibility-changed', {
                            visible: true,
                            visibility: 1,
                            isFullscreen: data.fullscreen,
                        });
                    } else {
                        // Let onWindowFullscreenChange emit the authoritative state
                        // once the OS transition finishes (or immediately for macOS simpleFullscreen).
                        setWindowFullscreen(mainWindow, data.fullscreen);
                    }
                }
                break;
            }
            case 'win-set-pip': {
                if (mainWindow && typeof data?.enabled === 'boolean') {
                    pipController.setPip(mainWindow, data.enabled);
                }
                break;
            }
            case 'media.status': {
                if (data && typeof data.paused === 'boolean') {
                    if (data.paused) this.allowDisplaySleep();
                    else this.preventDisplaySleep();
                }
                break;
            }
            case 'media.metadata':
            case 'mpv-set-gpu-video-processing':
                break;

            case 'open-external': {
                if (typeof data === 'string' && /^(https?|rtsps?):\/\//i.test(data)) {
                    openExternalUrlOrPlaylist(data);
                }
                break;
            }

            case 'play-external': {
                if (isSafeExternalUrl(data)) {
                    if (this.playbackActive) {
                        this.stopPlayback();
                    }
                    openExternalUrlOrPlaylist(data);
                } else if (typeof data === 'string' && data.length > 0) {
                    logger.warn(`Blocked unsafe play-external URL: '${data.slice(0, 120)}'`);
                }
                break;
            }

            case 'mpv-observe-prop': {
                if (typeof data === 'string' && this.mpv) {
                    if (!isAllowedMpvReadProperty(data)) {
                        logger.warn(`Blocked disallowed mpv property observe: '${data}'`);
                        break;
                    }
                    // When a new ShellVideo instance mounts in Stremio Web, it re-observes 'path'
                    // (which is already in observedProperties). Reset observers only on re-mount so
                    // we never wipe properties observed before 'path'.
                    if (data === 'path' && this.observedProperties.has('path')) {
                        this.resetMpvObservers();
                    }
                    this.observeForwardedProperty(data, this.observedProperties, 'mpv-prop-change');
                }
                break;
            }

            // Plugin observers are tracked apart from Stremio Web's, so a plugin observing 'path'
            // is never mistaken for a ShellVideo re-mount (#158). Initial value syncs use a
            // plugin-only event so observing a property mid-playback never broadcasts a spurious
            // mpv-prop-change to Stremio Web, videoBridge, or mpvPlaybackState.
            case 'mpv-observe-plugin-prop': {
                if (typeof data === 'string' && this.mpv) {
                    if (!isAllowedMpvReadProperty(data)) {
                        logger.warn(`Blocked disallowed mpv property observe: '${data}'`);
                        break;
                    }
                    this.observeForwardedProperty(data, this.pluginObservedProperties, 'mpv-plugin-prop-sync');
                }
                break;
            }
            case 'mpv-set-prop': {
                if (Array.isArray(data) && data.length >= 2 && typeof data[0] === 'string') {
                    this.applyMpvProperty(data[0], data[1], true);
                }
                break;
            }
            case 'mpv-command': {
                if (Array.isArray(data) && data.length >= 1) {
                    this.executeValidatedCommand(data[0], data.slice(1));
                }
                break;
            }
            default:
                break;
        }
    }

    private executeValidatedCommand(rawName: unknown, rawArgs: unknown[]): void {
        if (!this.mpv) return;

        const validated = validateMpvCommand(rawName, rawArgs, this.getShadersDir(), {
            loadfileHasIndexArg: this.loadfileHasIndexArg,
        });
        if (!validated.ok) {
            logger.warn(`Blocked disallowed mpv command '${String(rawName)}': ${validated.reason}`);
            return;
        }

        const { name: cmdName, args: cmdArgs } = validated;

        if (cmdName === 'sub-add' || cmdName === 'sub-remove') {
            this.enqueueSubtitleCommand(cmdName, cmdArgs);
            return;
        }

        if (cmdName === 'change-list' && cmdArgs[0] === 'glsl-shaders') {
            this.cachedActiveShaders = null;
        }

        let startedLoadId: number | null = null;
        let effectiveArgs = cmdArgs;
        if (cmdName === 'loadfile') {
            this.mediaEpoch += 1;
            this.clearPendingSubCommands();
            this.clearCachedStreamStats();
            this.resetAudioFilterForTransition();
            this.activeLocalFallback = null;

            const requestedUrl = cmdArgs[0] || '';
            const localMatch = requestedUrl ? preloadController.resolveLocalPlaybackForLoadfile(requestedUrl) : null;
            if (localMatch) {
                effectiveArgs = [localMatch.localUrl, ...cmdArgs.slice(1)];
                this.activeLocalFallback = {
                    originalArgs: cmdArgs.slice(),
                    localUrl: localMatch.localUrl,
                    videoId: localMatch.videoId,
                };
                preloadController.onLocalPlaybackStarted(localMatch);
                const source = localMatch.isPartial ? 'preloaded start' : localMatch.isPreloadOnly ? 'preloaded cache' : 'downloads library';
                logger.info(`Instant local playback for ${localMatch.videoId} (${source})`);
            } else {
                preloadController.onPlaybackSwitchedToRemote(requestedUrl);
            }

            const loadId = this.videoReadyState.beginTransition(true);
            startedLoadId = loadId;
            this.playbackActive = true;
            this.pendingMediaUrl = effectiveArgs[0] || null;
            this.streamHdrGamma = null;
            this.reconcileHdrMode();
            this.preventDisplaySleep();
            thumbnailController.setSource(effectiveArgs[0] || null);
            this.emitChaptersUpdate([]);
            this.sendShellEvent('mpv-event-video-ready', { loadId, ready: false });
        } else if (cmdName === 'stop') {
            this.mediaEpoch += 1;
            this.clearPendingSubCommands();
            this.clearCachedStreamStats();
            this.resetAudioFilterForTransition();
            this.activeLocalFallback = null;
            preloadController.onPlaybackStopped();
            const loadId = this.videoReadyState.beginTransition(false);
            this.playbackActive = false;
            this.pendingMediaUrl = null;
            this.streamHdrGamma = null;
            this.reconcileHdrMode();
            this.allowDisplaySleep();
            thumbnailController.setSource(null);
            this.emitChaptersUpdate([]);
            this.sendShellEvent('mpv-event-video-ready', { loadId, ready: false });
        }

        const rc = this.mpv.command(cmdName, ...effectiveArgs);
        if (rc < 0) {
            logger.warn(`mpv command '${cmdName}' failed with rc=${rc}`);
            if (startedLoadId !== null) {
                this.videoReadyState.cancelPendingLoad(startedLoadId);
                this.playbackActive = false;
                this.pendingMediaUrl = null;
                this.allowDisplaySleep();
                thumbnailController.setSource(null);
            }
        }
    }

    private enqueueSubtitleCommand(name: string, args: string[]): void {
        const effectiveArgs =
            name === 'sub-add' && args.length >= 1
                ? [subtitleProxyController.wrapUrl(args[0]), ...args.slice(1)]
                : args;
        this.pendingSubCommands.push({ epoch: this.mediaEpoch, name, args: effectiveArgs });
        if (!this.subFlushTimer) {
            this.flushNextSubtitleCommand();
        }
    }

    private flushNextSubtitleCommand(): void {
        this.subFlushTimer = null;
        while (this.pendingSubCommands.length > 0) {
            const next = this.pendingSubCommands.shift()!;
            if (next.epoch !== this.mediaEpoch) continue;
            if (!this.mpv || !this.available) return;
            const rc = this.mpv.command(next.name, ...next.args);
            if (rc < 0) {
                logger.warn(`mpv subtitle command '${next.name}' failed with rc=${rc}`);
            }
            if (this.pendingSubCommands.length > 0) {
                this.subFlushTimer = setTimeout(() => this.flushNextSubtitleCommand(), 10);
            }
            return;
        }
    }

    private applyMpvProperty(rawName: unknown, rawValue: unknown, fromShell = false): void {
        if (!this.mpv) return;

        const validated = validateMpvSetProperty(rawName, rawValue, this.getShadersDir());
        if (!validated.ok) {
            logger.warn(`Blocked disallowed mpv property set '${String(rawName)}': ${validated.reason}`);
            return;
        }

        const { name, value } = validated;

        if (name === 'sub-scale' && typeof value === 'number' && fromShell) {
            this.lastStremioSubScale = value;
            if (this.subScale !== null) {
                this.mpv.property('sub-scale', this.subScale);
                return;
            }
        }

        if (name === 'sub-font' && typeof value === 'string' && fromShell) {
            this.lastStremioSubFont = value;
            if (this.subFont !== null) {
                this.mpv.property('sub-font', this.subFont);
                return;
            }
        }

        if (name === 'sub-ass-override' && typeof value === 'string' && fromShell) {
            this.lastStremioSubAssOverride = value;
            if (this.isAssFontOverrideActive() && value === 'no') {
                this.mpv.property('sub-ass-override', 'scale');
                return;
            }
        }

        if (name === 'secondary-sub-ass-override' && typeof value === 'string' && fromShell) {
            this.lastStremioSecondarySubAssOverride = value;
            if (this.isAssFontOverrideActive() && value === 'no') {
                this.mpv.property('secondary-sub-ass-override', 'scale');
                return;
            }
        }

        // Prefer zero-copy hardware decoding when Stremio enables HW decoding (avoids 25 MB/frame
        // 4K 10-bit P010 GPU->CPU->GPU readback/upload stalls on integrated GPUs).
        if (name === 'hwdec' && typeof value === 'string') {
            if (value === 'no' || !app.isHardwareAccelerationEnabled()) {
                this.mpv.property('hwdec', 'no');
            } else if (!this.backendSharedTexture || this.softwareFallbackTriggered) {
                this.mpv.property('hwdec', 'auto-copy');
            } else if (process.platform === 'linux') {
                const target = (value === 'auto-copy' || value === 'auto' || value === 'yes')
                    ? 'vaapi,nvdec,vaapi-copy,nvdec-copy,auto-copy'
                    : value;
                this.mpv.property('hwdec', target);
            } else if (process.platform === 'win32') {
                const target = (value === 'auto-copy' || value === 'auto' || value === 'yes' || value === 'auto-safe')
                    ? 'd3d11va,nvdec,d3d11va-copy,nvdec-copy,auto-copy'
                    : value;
                this.mpv.property('hwdec', target);
            } else {
                const target = value === 'auto-copy' ? 'auto-safe' : value;
                this.mpv.property('hwdec', target);
            }
            return;
        }

        if (name === 'aid') {
            this.cachedAudioParams = null;
            this.resetAudioFilterForTransition();
        }

        if (name === 'glsl-shaders') {
            this.cachedActiveShaders = null;
        }

        this.mpv.property(name, value);
    }

    private emitVideoReadyIfPending(): void {
        const loadId = this.videoReadyState.markReady();
        if (loadId !== null) {
            this.sendShellEvent('mpv-event-video-ready', { loadId, ready: true });
        }
    }

    /**
     * Continues with the stream Stremio asked for when the local copy of it can't be played (any further).
     * `isPlaying` tells whether mpv still has the local copy open.
     */
    private fallBackToOriginalStream(isPlaying: boolean): boolean {
        const fallback = this.activeLocalFallback;
        if (!fallback || !this.mpv) return false;
        this.activeLocalFallback = null;
        preloadController.handleLocalPlaybackError(fallback.videoId);

        let args = fallback.originalArgs;
        // Continue at the current position, unless playback had barely started
        const position = this.cachedTimePos ?? 0;
        if (position > 5) {
            const start = `start=+${position.toFixed(3)}`;
            args = this.loadfileHasIndexArg ? [args[0], 'replace', '-1', start] : [args[0], 'replace', start];
        }

        if (isPlaying) {
            const loadId = this.videoReadyState.beginTransition(true);
            this.sendShellEvent('mpv-event-video-ready', { loadId, ready: false });
        } else {
            this.videoReadyState.requeueCurrentForRedirect();
        }
        this.pendingMediaUrl = args[0] || null;
        thumbnailController.setSource(this.pendingMediaUrl);
        return this.mpv.command('loadfile', ...args) >= 0;
    }

    /** mpv only reports the latest "seeking" value, so a seek that finishes right away would go unnoticed. */
    private reportFastSeek(): void {
        const report = (name: string, value: unknown) => this.handleMpvEvent({ type: 'property-change', name, value });
        report('seeking', true);
        const position = this.readMpvNumber('time-pos');
        if (position !== null) report('time-pos', position);
        report('seeking', false);
    }

    private handleMpvEvent(event: MPV.MpvEvent): void {
        switch (event.type) {
            case 'start-file':
                this.videoReadyState.startFile();
                this.playbackActive = true;
                this.hasPlaybackStarted = false;
                this.preventDisplaySleep();
                if (this.pendingMediaUrl) {
                    thumbnailController.setSource(this.pendingMediaUrl);
                }
                break;

            case 'file-loaded':
                this.videoReadyState.fileLoaded();
                this.playbackActive = true;
                this.reconcileAudioModeForStream();
                this.emitChaptersUpdate();
                break;

            case 'playback-restart':
                this.emitVideoReadyIfPending();
                // Also sent when a file starts playing, which isn't a seek
                if (this.hasPlaybackStarted && !this.lastSeekingSent && this.isForwardedProperty('seeking')) this.reportFastSeek();
                this.hasPlaybackStarted = true;
                break;

            case 'end-file': {
                if (event.reason === 'redirect') {
                    this.videoReadyState.requeueCurrentForRedirect();
                    break;
                }
                if (event.reason === 'error' && this.fallBackToOriginalStream(false)) {
                    break;
                }
                if (this.videoReadyState.hasPendingLoads()) {
                    this.streamHdrGamma = null;
                    this.reconcileHdrMode();
                    break;
                }
                if (event.reason === 'eof') {
                    preloadController.onPlaybackEof();
                } else {
                    preloadController.onPlaybackStopped();
                }
                this.activeLocalFallback = null;
                this.playbackActive = false;
                this.pendingMediaUrl = null;
                this.clearCachedStreamStats();
                this.streamHdrGamma = null;
                this.resetAudioFilterForTransition();
                this.reconcileHdrMode();
                this.allowDisplaySleep();
                thumbnailController.setSource(null);
                this.emitChaptersUpdate([]);

                const reason = event.reason || 'other';
                const error = reason === 'error'
                    ? { message: event.error || 'Stream failed to load', critical: true }
                    : null;
                this.sendShellEvent('mpv-event-ended', { reason, error });
                break;
            }
            case 'log-message': {
                const text = (event.text || '').trimEnd();
                if (!text) break;
                const level = event.level || 'warn';
                const line = `MPV[${level}][${event.prefix || 'mpv'}] ${text}`;
                if (level === 'error' || level === 'fatal') {
                    logger.error(line);
                } else if (level === 'warn') {
                    logger.warn(line);
                }
                break;
            }
            case 'property-change': {
                if (!event.name || event.value === undefined) return;
                this.pendingInitialProperties.delete(event.name);

                const data = event.value === null ? null : parseShellPropertyValue(event.name, event.value);
                // mpv clears time-pos as a file ends, before end-file; Stremio would read it as 0 and ignore the end.
                if (event.name === 'time-pos' && data === null) break;
                if (event.name === 'time-pos' && typeof data === 'number' && Number.isFinite(data)) {
                    this.cachedTimePos = data;
                    const now = Date.now();
                    const isJump = this.lastTimePosSentVal < 0 || Math.abs(data - this.lastTimePosSentVal) > 1.0;
                    if (!isJump && now - this.lastTimePosSentAt < TIME_POS_THROTTLE_MS) {
                        break;
                    }
                    this.lastTimePosSentAt = now;
                    this.lastTimePosSentVal = data;
                } else if (event.name === 'demuxer-cache-time' && typeof data === 'number') {
                    const now = Date.now();
                    if (now - this.lastCacheTimeSentAt < CACHE_PROP_THROTTLE_MS) {
                        break;
                    }
                    this.lastCacheTimeSentAt = now;
                } else if (event.name === 'cache-buffering-state' && typeof data === 'number') {
                    const now = Date.now();
                    if (data > 0 && data < 100 && now - this.lastBufferingStateSentAt < CACHE_PROP_THROTTLE_MS) {
                        break;
                    }
                    this.lastBufferingStateSentAt = now;
                } else if (event.name === 'path') {
                    this.cachedPath = typeof data === 'string' && data.trim().length > 0 ? data.trim() : null;
                    this.lastTimePosSentAt = 0;
                    this.lastTimePosSentVal = -1;
                    this.lastCacheTimeSentAt = 0;
                    this.lastBufferingStateSentAt = 0;
                } else if (event.name === 'duration') {
                    this.cachedDuration = typeof data === 'number' && Number.isFinite(data) ? data : null;
                } else if (event.name === 'speed') {
                    this.cachedSpeed = typeof data === 'number' && Number.isFinite(data) ? data : null;
                } else if (event.name === 'volume') {
                    this.cachedVolume = typeof data === 'number' && Number.isFinite(data) ? data : null;
                } else if (event.name === 'sub-text' || event.name === 'secondary-sub-text') {
                    this.recordObservedSubtitleCue(event.name === 'secondary-sub-text' ? 'secondary' : 'primary', data);
                    if (!this.isForwardedProperty(event.name)) {
                        break;
                    }
                } else if (event.name === 'sid' || event.name === 'secondary-sid') {
                    this.handleSubtitleTrackChange(event.name === 'secondary-sid' ? 'secondary' : 'primary', data);
                    if (!this.isForwardedProperty(event.name)) {
                        break;
                    }
                } else if (event.name === 'paused-for-cache') {
                    const isBuffering = data === true || data === 'yes' || data === 'true';
                    this.cachedPausedForCache = isBuffering;
                    preloadController.setPlaybackBuffering(isBuffering);
                    if (!this.isForwardedProperty('paused-for-cache')) {
                        break;
                    }
                } else if (event.name === 'seeking' || event.name === 'pause') {
                    if (event.name === 'seeking') {
                        if (data === false && this.lastSeekingSent === false) break; // Already sent by reportFastSeek
                        this.lastSeekingSent = typeof data === 'boolean' ? data : null;
                    }
                    // Force next time-pos update immediately after seek or pause toggle.
                    this.lastTimePosSentAt = 0;
                    // There is no next update once paused: send the last position if the throttle held it back.
                    if (
                        event.name === 'pause' && data === true &&
                        this.lastTimePosSentVal >= 0 && this.cachedTimePos !== null &&
                        this.cachedTimePos !== this.lastTimePosSentVal
                    ) {
                        this.lastTimePosSentVal = this.cachedTimePos;
                        this.sendShellEvent('mpv-prop-change', { name: 'time-pos', data: this.cachedTimePos });
                    }
                } else if (event.name === 'audio-params') {
                    if (data && typeof data === 'object' && !Array.isArray(data)) {
                        this.cachedAudioParams = data as Record<string, unknown>;
                        this.reconcileAudioModeForStream();
                    } else if (!this.playbackActive) {
                        this.cachedAudioParams = null;
                    }
                    if (!this.isForwardedProperty('audio-params')) {
                        break;
                    }
                } else if (event.name === 'video-params') {
                    if (data && typeof data === 'object' && !Array.isArray(data)) {
                        this.cachedVideoParams = data as Record<string, unknown>;
                        const gamma = typeof (data as Record<string, unknown>).gamma === 'string'
                            ? String((data as Record<string, unknown>).gamma).toLowerCase()
                            : null;
                        this.streamHdrGamma = (gamma === 'pq' || gamma === 'hlg') ? gamma : null;
                    } else {
                        this.cachedVideoParams = null;
                        this.streamHdrGamma = null;
                    }
                    this.reconcileHdrMode();
                } else if (event.name === 'track-list') {
                    this.unwrapTrackListUrls(data);
                }

                this.sendShellEvent('mpv-prop-change', {
                    name: event.name,
                    data,
                });
                break;
            }
        }
    }

    private updateSurfaceTarget(width: number, height: number, displayHdr: boolean): void {
        if (!Number.isFinite(width) || !Number.isFinite(height)) return;
        const clampedW = Math.max(16, Math.min(7680, Math.round(width)));
        const clampedH = Math.max(16, Math.min(4320, Math.round(height)));
        this.viewportWidth = clampedW;
        this.viewportHeight = clampedH;
        this.displaySupportsHdr = displayHdr;
        this.reconcileHdrMode();
    }

    private cancelIdleSurfaceRelease(): void {
        if (!this.idleSurfaceTimer) return;
        clearTimeout(this.idleSurfaceTimer);
        this.idleSurfaceTimer = null;
    }

    /** Frees the video memory of the last playback if nothing else is played soon. The next one resizes it back. */
    private scheduleIdleSurfaceRelease(): void {
        this.cancelIdleSurfaceRelease();
        this.idleSurfaceTimer = setTimeout(() => {
            this.idleSurfaceTimer = null;
            if (!this.mpv || !this.available || this.playbackActive) return;
            if (this.hdrOutputActive) {
                this.hdrOutputActive = false;
                this.activeHdrGamma = null;
                this.mpv.property('target-prim', 'auto');
                this.mpv.property('target-trc', 'auto');
            }
            if (this.lastResizedWidth <= IDLE_SURFACE_WIDTH && !this.lastResizedHdr) return;
            this.lastResizedWidth = IDLE_SURFACE_WIDTH;
            this.lastResizedHeight = IDLE_SURFACE_HEIGHT;
            this.lastResizedHdr = false;
            this.mpv.resize(IDLE_SURFACE_WIDTH, IDLE_SURFACE_HEIGHT, false);
        }, IDLE_SURFACE_DELAY_MS);
    }

    private reconcileHdrMode(): void {
        if (!this.mpv || !this.available) return;

        // Avoid reallocating full-resolution GPU surfaces while browsing outside playback.
        if (!this.playbackActive) {
            this.scheduleIdleSurfaceRelease();
            return;
        }
        this.cancelIdleSurfaceRelease();

        // True HDR extended-range WebGPU presentation works zero-copy on Windows.
        // On macOS (where Electron 45 fails to composite rgbaf16 IOSurfaces), SDR displays, or Linux
        // (where Electron SharedImage uses Raster/GLES2), mpv tone-maps HDR->SDR on GPU.
        const shouldUseHdrSurface =
            process.platform === 'win32' &&
            this.backendSharedTexture &&
            this.backendHdrSupported &&
            !this.softwareFallbackTriggered &&
            this.displaySupportsHdr &&
            this.streamHdrGamma !== null;

        let targetW = this.viewportWidth;
        let targetH = this.viewportHeight;
        if (!this.backendSharedTexture || this.softwareFallbackTriggered) {
            const scale = Math.min(1, MAX_SW_WIDTH / targetW, MAX_SW_HEIGHT / targetH);
            if (scale < 1) {
                targetW = Math.max(16, Math.round(targetW * scale) & ~1);
                targetH = Math.max(16, Math.round(targetH * scale) & ~1);
            }
        }

        const desiredGamma = shouldUseHdrSurface ? this.streamHdrGamma : null;
        if (shouldUseHdrSurface !== this.hdrOutputActive || desiredGamma !== this.activeHdrGamma) {
            this.hdrOutputActive = shouldUseHdrSurface;
            this.activeHdrGamma = desiredGamma;
            if (this.hdrOutputActive) {
                // Resize to 16-bit float first so mpv switches target-trc alongside/after HDR surface creation.
                this.mpv.resize(targetW, targetH, true);
                this.lastResizedWidth = targetW;
                this.lastResizedHeight = targetH;
                this.lastResizedHdr = true;
                this.mpv.property('target-prim', 'bt.2020');
                this.mpv.property('target-trc', this.activeHdrGamma === 'hlg' ? 'hlg' : 'pq');
                logger.info(`Enabled 16-bit float HDR passthrough pipeline (${this.activeHdrGamma})`);
                return;
            } else {
                this.mpv.property('target-prim', 'auto');
                this.mpv.property('target-trc', 'auto');
            }
        }

        if (
            targetW !== this.lastResizedWidth ||
            targetH !== this.lastResizedHeight ||
            this.hdrOutputActive !== this.lastResizedHdr
        ) {
            this.lastResizedWidth = targetW;
            this.lastResizedHeight = targetH;
            this.lastResizedHdr = this.hdrOutputActive;
            this.mpv.resize(targetW, targetH, this.hdrOutputActive);
        }
    }

    private handleMpvFrame(frame: MPV.MpvFrame): void {
        if (!this.mpv || !mainWindow || mainWindow.isDestroyed() || !this.rendererReady || !this.playbackActive) {
            this.mpv?.releaseFrame(frame.slotId, frame.generation);
            return;
        }

        this.emitVideoReadyIfPending();

        if (frame.kind === 'software') {
            if (
                frame.buffer &&
                !this.windowMinimized &&
                this.windowVisible &&
                !this.softwareFrameInFlight
            ) {
                this.softwareFrameInFlight = true;
                this.softwareFrameAckTimer = setTimeout(() => {
                    this.clearSoftwareFrameInFlight();
                }, SOFTWARE_FRAME_ACK_TIMEOUT_MS);
                mainWindow.webContents.send(ENHANCED_API.MPV.SOFTWARE_FRAME, {
                    width: frame.width,
                    height: frame.height,
                    stride: frame.stride ?? frame.width * 4,
                    buffer: frame.buffer,
                });
            }
            this.mpv.releaseFrame(frame.slotId, frame.generation);
            return;
        }

        if (!frame.handle || !sharedTexture || typeof sharedTexture.importSharedTexture !== 'function') {
            this.mpv.releaseFrame(frame.slotId, frame.generation);
            this.triggerSoftwareFallback('Electron sharedTexture API is unavailable');
            return;
        }

        // Prevent IPC transfer queue buildup if the renderer is paused/minimized/hidden.
        if (this.inFlightSharedTransfers >= 2 || this.windowMinimized || !this.windowVisible) {
            this.mpv.releaseFrame(frame.slotId, frame.generation);
            return;
        }

        const colorSpace: Electron.ColorSpace = frame.hdr
            ? ((this.activeHdrGamma ?? this.streamHdrGamma) === 'hlg' ? HDR_HLG_COLOR_SPACE : HDR_PQ_COLOR_SPACE)
            : SDR_COLOR_SPACE;

        let imported: Electron.SharedTextureImported;
        try {
            imported = sharedTexture.importSharedTexture({
                textureInfo: {
                    pixelFormat: frame.pixelFormat,
                    codedSize: { width: frame.width, height: frame.height },
                    visibleRect: { x: 0, y: 0, width: frame.width, height: frame.height },
                    colorSpace,
                    timestamp: frame.timestamp,
                    handle: frame.handle,
                },
                allReferencesReleased: () => {
                    this.mpv?.releaseFrame(frame.slotId, frame.generation);
                },
            });
        } catch (err) {
            this.mpv.releaseFrame(frame.slotId, frame.generation);
            this.recordGpuTransferError(`sharedTexture.importSharedTexture failed: ${err}`);
            return;
        }

        // Transfer via sharedTexture.subtle + standard WebContents IPC instead of sharedTexture.sendSharedTexture():
        // in Electron 45 on Windows, sendSharedTexture stops subsequent webContents.send delivery to the preload.
        if (typeof imported.subtle?.startTransferSharedTexture !== 'function') {
            try {
                imported.release();
            } catch {
                // Already released
            }
            this.triggerSoftwareFallback('sharedTexture.subtle transfer API is unavailable');
            return;
        }

        let transfer: Electron.SharedTextureTransfer;
        try {
            transfer = imported.subtle.startTransferSharedTexture();
        } catch (err) {
            try {
                imported.release();
            } catch {
                // Already released
            }
            this.recordGpuTransferError(`startTransferSharedTexture failed: ${err}`);
            return;
        }

        const frameId = ++this.nextSubtleFrameId;
        this.inFlightSharedTransfers += 1;
        this.inFlightSubtleFrames.set(frameId, { imported, sentAt: Date.now() });
        this.ensureSubtleFrameWatchdog();
        mainWindow.webContents.send(ENHANCED_API.MPV.SHARED_TEXTURE_FRAME, {
            frameId,
            transfer,
            meta: { hdr: frame.hdr, width: frame.width, height: frame.height },
        });
    }

    private recordGpuTransferError(reason: string): void {
        this.consecutiveGpuErrors += 1;
        logger.warn(`Shared texture error (${this.consecutiveGpuErrors}/${GPU_ERROR_FALLBACK_THRESHOLD}): ${reason}`);
        if (this.consecutiveGpuErrors >= GPU_ERROR_FALLBACK_THRESHOLD) {
            this.triggerSoftwareFallback(reason);
        }
    }

    /**
     * Dev-only diagnostic snapshot consumed exclusively by `testBridgeController`
     * when launched with `--test-bridge`.
     */
    public setAudioMode(mode: unknown): AudioModeChangeResult {
        this.audioMode = parseAudioMode(mode);
        this.savePlayerPrefs();
        return this.applyAudioMode();
    }

    public setSubFont(rawFont: unknown): string | null {
        this.subFont = sanitizeSubFont(rawFont);
        this.savePlayerPrefs();
        this.applySubFont(true);
        return this.subFont;
    }

    public setSubFontOverrideAss(enabled: unknown): boolean {
        this.subFontOverrideAss = Boolean(enabled);
        this.savePlayerPrefs();
        this.applySubAssFontOverride(true);
        return this.subFontOverrideAss;
    }

    public getTestDebugSnapshot(): Record<string, unknown> {
        const readStr = (prop: string): unknown => {
            if (!this.mpv || !this.available) return null;
            try { return this.mpv.getRawProperty(prop); } catch { return null; }
        };
        const readNode = (prop: string): unknown => {
            if (!this.mpv || !this.available) return null;
            try { return this.mpv.getRawProperty(prop, 'node'); } catch { return null; }
        };
        return {
            available: this.available,
            playbackActive: this.playbackActive,
            prefs: this.getPlayerPrefs(),
            audioModeDetail: this.appliedAudioFilterDetail,
            appliedAudioFilterSpec: this.appliedAudioFilterSpec,
            assFontOverrideApplied: this.assFontOverrideApplied,
            mpvProps: {
                af: readStr('af'),
                afNode: readNode('af'),
                'sub-font': readStr('sub-font'),
                'sub-ass-style-overrides': readNode('sub-ass-style-overrides') ?? readStr('sub-ass-style-overrides'),
                'sub-ass-override': readStr('sub-ass-override'),
                'secondary-sub-ass-override': readStr('secondary-sub-ass-override'),
                'sub-delay': readStr('sub-delay'),
                'secondary-sub-delay': readStr('secondary-sub-delay'),
                sid: readStr('sid'),
                'secondary-sid': readStr('secondary-sid'),
                aid: readStr('aid'),
                pause: readStr('pause'),
                'time-pos': readStr('time-pos'),
                duration: readStr('duration'),
                'audio-params': readNode('audio-params'),
                'track-list': readNode('track-list'),
            },
        };
    }

    /** Dev-only helper used by `--test-bridge` E2E tests to verify custom `mpv.conf` filter preservation. */
    public testAddRawAfFilter(spec: string): number {
        if (!this.mpv || !this.available || typeof spec !== 'string' || !spec.trim()) return -1;
        return this.mpv.command('af', 'add', spec.trim());
    }

    /** Dev-only helper used by `--test-bridge` E2E tests to remove a synthetic test filter. */
    public testRemoveRawAfFilter(labelOrSpec: string): number {
        if (!this.mpv || !this.available || typeof labelOrSpec !== 'string' || !labelOrSpec.trim()) return -1;
        return this.mpv.command('af', 'remove', labelOrSpec.trim());
    }

    private triggerSoftwareFallback(reason: string): void {
        if (this.softwareFallbackTriggered || !this.mpv) return;
        this.softwareFallbackTriggered = true;
        this.backendSharedTexture = false;
        this.backendHdrSupported = false;
        this.hdrOutputActive = false;
        this.activeHdrGamma = null;
        logger.warn(`Switching embedded libmpv to software frame fallback: ${reason}`);
        try {
            this.mpv.property('target-prim', 'auto');
            this.mpv.property('target-trc', 'auto');
            this.setGlslShaders([]);
            this.mpv.property('hwdec', app.isHardwareAccelerationEnabled() ? 'auto-copy' : 'no');
            if (this.frameInterpolationEnabled) {
                this.mpv.property('interpolation', 'no');
                this.mpv.property('video-sync', 'audio');
            }
        } catch {
            // Ignore property errors during fallback transition
        }
        this.mpv.enableSoftwareFallback();
        this.reconcileHdrMode();
    }
}

export const mpvPlayerController = new MpvPlayerController();
