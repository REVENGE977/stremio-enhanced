import { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, screen, sharedTexture } from 'electron';
import { existsSync, readFileSync, statSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, isAbsolute, join, resolve } from 'path';
import MPV from 'electron-libmpv';
import { ENHANCED_API } from '../constants';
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
import { thumbnailController } from './thumbnailController';
import { isSafeExternalUrl, openExternalUrlOrPlaylist } from './externalPlayerController';
import { subtitleProxyController } from './subtitleProxyController';
import { ChapterInfo, PlaybackStats, PlayerEnhancementPrefs } from '../interfaces/PlayerEnhancements';

const logger = getLogger('MpvPlayerController');

const TRANSPORT_NAME = 'transport';
const SHELL_PROTOCOL_VERSION = '5.0.27';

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
const TIME_POS_THROTTLE_MS = 200;
const CACHE_PROP_THROTTLE_MS = 250;
const MIN_SUB_SCALE = 0.05;
const MAX_SUB_SCALE = 10;
const DEFAULT_SUB_SIZE_STEP = 5;
const MIN_SUB_SIZE_STEP = 1;
const MAX_SUB_SIZE_STEP = 50;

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
    private initPromise: Promise<boolean> | null = null;
    private ipcInitialized = false;
    private rendererReady = false;
    private softwareFallbackTriggered = false;
    private backendSharedTexture = false;
    private backendHdrSupported = false;
    private consecutiveGpuErrors = 0;
    private inFlightSharedTransfers = 0;
    private softwareFrameInFlight = false;
    private pendingSoftwareSlot: { slotId: number; generation: number } | null = null;
    private softwareFrameAckTimer: ReturnType<typeof setTimeout> | null = null;
    private persistentPoolDisabled = false;
    private persistentPoolKey = '';
    private persistentSlots = new Map<number, {
        imported: Electron.SharedTextureImported;
        registered: boolean;
    }>();
    private inFlightSlotFrames = new Map<number, {
        slotId: number;
        generation: number;
        sentAt: number;
    }>();
    private inFlightSubtleFrames = new Map<number, {
        imported: Electron.SharedTextureImported;
        sentAt: number;
    }>();
    private subtleFrameWatchdog: ReturnType<typeof setInterval> | null = null;
    private nextSubtleFrameId = 0;
    private lastRenderEnabled: boolean | null = null;

    private viewportWidth = 1280;
    private viewportHeight = 720;
    private lastResizedWidth = 0;
    private lastResizedHeight = 0;
    private lastResizedHdr: boolean | null = null;
    private resizeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    private displaySupportsHdr = false;
    private displayRefreshRate = 0;
    private lastDisplayId: number | null = null;
    private hasUserDisplayFpsOverride = false;
    private streamHdrGamma: 'pq' | 'hlg' | null = null;
    private activeHdrGamma: 'pq' | 'hlg' | null = null;
    private hdrOutputActive = false;

    private windowVisible = true;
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
    private cachedStaticStreamStats: {
        mediaTitle: string | null;
        videoCodec: string | null;
        videoFormat: string | null;
        containerFps: number | null;
        hwdecCurrent: string | null;
        audioCodec: string | null;
    } | null = null;

    private videoReadyState = new VideoReadyState();
    private observedProperties = new Set<string>();
    private lastTimePosSentAt = 0;
    private lastTimePosSentVal = -1;
    private lastCacheTimeSentAt = 0;
    private lastBufferingStateSentAt = 0;
    private mediaEpoch = 0;
    private pendingSubCommands: Array<{ epoch: number; name: string; args: string[] }> = [];
    private subFlushTimer: ReturnType<typeof setTimeout> | null = null;
    private playbackActive = false;
    private pendingMediaUrl: string | null = null;
    private powerSaveBlockerId: number | null = null;
    private pendingDeeplink: string | null = null;
    private windowHooksAttached = false;
    private userDataPath = '';
    private thumbnailPreviewEnabled = true;
    private chapterMarkersEnabled = true;
    private shaderPreset = 'off';
    private frameInterpolationEnabled = false;
    private aspectRatio = 'default';
    private subScale: number | null = null;
    private subSizeStep = DEFAULT_SUB_SIZE_STEP;
    private lastStremioSubScale: number | null = null;
    private mpvConfigLocation = '';
    private loadfileHasIndexArg = true;

    public isAvailable(): boolean {
        return this.available && this.mpv !== null;
    }

    public whenInitialized(): Promise<boolean> {
        if (this.available && this.mpv !== null) return Promise.resolve(true);
        if (this.initPromise) return this.initPromise;
        return Promise.resolve(false);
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

    public init(userDataPath: string): Promise<boolean> {
        if (this.initPromise) return this.initPromise;
        this.initPromise = this.initInternal(userDataPath);
        return this.initPromise;
    }

    private syncRenderEnabled(): void {
        if (!this.mpv || !this.available) return;
        const shouldRender = this.playbackActive && this.windowVisible && !this.windowMinimized;
        if (shouldRender === this.lastRenderEnabled) return;
        this.lastRenderEnabled = shouldRender;
        const mpvWithToggle = this.mpv as MPV & { setRenderEnabled?: (enabled: boolean) => void };
        if (typeof mpvWithToggle.setRenderEnabled === 'function') {
            mpvWithToggle.setRenderEnabled(shouldRender);
        }
    }

    private async initInternal(userDataPath: string): Promise<boolean> {
        this.userDataPath = userDataPath;
        this.loadPlayerPrefs();
        thumbnailController.setEnabled(this.thumbnailPreviewEnabled);
        thumbnailController.setReadyCallback((payload) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send(ENHANCED_API.MPV.THUMBNAIL_READY, payload);
            }
        });

        if (this.mpv) return this.available;

        try {
            const configPath = this.resolveMpvConfigPath();
            const electronGpu = await this.detectElectronActiveGpu();

            const libmpvPath = resolveBundledLibmpvPath();
            // Allocate minimal 16x16 idle surfaces at startup to avoid ~22MB idle VRAM allocation
            // and speed up launch; reconcileHdrMode() resizes to exact viewport dims on playback start.
            const initialW = 16;
            const initialH = 16;
            this.mpv = new MPV({
                libmpvPath,
                configPath,
                appName: 'Stremio Enhanced',
                width: initialW,
                height: initialH,
                deferLoad: true,
                onEvent: (event) => this.handleMpvEvent(event),
                onFrame: (frame) => this.handleMpvFrame(frame),
            } as MPV.MpvOptions);

            const initOpts: MPV.MpvInitOptions & {
                preferredAdapterVendorId?: number;
                preferredAdapterDeviceId?: number;
            } = {
                width: initialW,
                height: initialH,
                hdr: false,
                preferGpu: app.isHardwareAccelerationEnabled(),
            };
            if (electronGpu) {
                initOpts.preferredAdapterVendorId = electronGpu.vendorId;
                initOpts.preferredAdapterDeviceId = electronGpu.deviceId;
            }

            const mpvWithAsync = this.mpv as MPV & {
                initializeAsync?: (opts: MPV.MpvInitOptions) => Promise<MPV.MpvInitResult>;
            };
            const rawRes = typeof mpvWithAsync.initializeAsync === 'function'
                ? await mpvWithAsync.initializeAsync(initOpts)
                : this.mpv.initialize(initOpts);
            const res = rawRes as MPV.MpvInitResult & {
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
            this.lastResizedWidth = initialW;
            this.lastResizedHeight = initialH;
            this.lastResizedHdr = false;
            this.displayRefreshRate = 0;
            this.lastDisplayId = null;
            this.lastRenderEnabled = null;
            if (mainWindow && !mainWindow.isDestroyed()) {
                this.windowVisible = mainWindow.isVisible();
                this.windowMinimized = mainWindow.isMinimized();
            }
            this.syncRenderEnabled();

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
            if (mainWindow && !mainWindow.isDestroyed()) {
                this.syncWindowBounds(mainWindow);
            }
            this.syncDisplayRefreshRate();
            if (this.shaderPreset && this.shaderPreset !== 'off') {
                const shaderPaths = ShaderManager.resolvePresetPaths(this.userDataPath, this.shaderPreset);
                if (shaderPaths.length > 0) {
                    this.setGlslShaders(shaderPaths);
                }
            }
            this.applyFrameInterpolation(Boolean(configPath));
            this.applyAspectRatio(Boolean(configPath));
            this.applySubScale(false);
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
        });
        win.on('show', () => {
            this.windowVisible = true;
            this.syncRenderEnabled();
            this.sendShellEvent('win-visibility-changed', {
                visible: true,
                visibility: 1,
                isFullscreen: isWindowFullscreen(win),
            });
        });
        win.on('hide', () => {
            this.windowVisible = false;
            this.syncRenderEnabled();
            this.sendShellEvent('win-visibility-changed', {
                visible: false,
                visibility: 0,
                isFullscreen: false,
            });
        });
        win.on('minimize', () => {
            this.windowMinimized = true;
            this.syncRenderEnabled();
        });
        win.on('restore', () => {
            this.windowMinimized = false;
            this.syncRenderEnabled();
        });

        win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
            if (isMainFrame && !isInPlace) {
                this.rendererReady = false;
                this.resetSessionState();
                this.stopPlayback();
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
            this.windowMinimized = false;
            this.rendererReady = false;
            this.windowHooksAttached = false;
            this.resetSessionState();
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

    private resolveMpvConfigPath(): string {
        const isRegularFile = (p: string): boolean => {
            try {
                return existsSync(p) && statSync(p).isFile();
            } catch {
                return false;
            }
        };
        const customPath = this.expandMpvConfigPath(this.mpvConfigLocation);
        if (customPath) {
            if (isRegularFile(customPath)) {
                return customPath;
            }
            logger.warn(`Configured custom mpv.conf not found or is not a file: ${customPath}`);
            return '';
        }
        const defaultConfPath = join(this.userDataPath || app.getPath('userData'), 'mpv.conf');
        return isRegularFile(defaultConfPath) ? defaultConfPath : '';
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
            const rawSubScale = parsed.subScale !== undefined ? parsed.subScale : parsed['sub-scale'];
            if (rawSubScale !== undefined) {
                this.subScale = parseSubScale(rawSubScale);
            }
            if (parsed.subSizeStep !== undefined) {
                this.subSizeStep = parseSubSizeStep(parsed.subSizeStep);
            }
            if (typeof parsed.mpvConfigLocation === 'string') {
                this.mpvConfigLocation = parsed.mpvConfigLocation.trim();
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
                        subScale: this.subScale,
                        subSizeStep: this.subSizeStep,
                        mpvConfigLocation: this.mpvConfigLocation,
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
            subScale: this.subScale,
            subSizeStep: this.subSizeStep,
            mpvConfigLocation: this.mpvConfigLocation,
        };
    }

    public applyPlayerPrefsFromBackup(raw: unknown): void {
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
        if (parsed.subScale !== undefined) {
            this.subScale = parseSubScale(parsed.subScale);
            this.applySubScale(true);
        }
        if (parsed.subSizeStep !== undefined) {
            this.subSizeStep = parseSubSizeStep(parsed.subSizeStep);
        }
        if (typeof parsed.mpvConfigLocation === 'string') {
            this.mpvConfigLocation = parsed.mpvConfigLocation.trim();
        }
        this.savePlayerPrefs();
    }

    public getPlayerPrefs(): PlayerEnhancementPrefs {
        const baseDir = this.userDataPath || app.getPath('userData');
        return {
            thumbnailPreview: this.thumbnailPreviewEnabled,
            chapterMarkers: this.chapterMarkersEnabled,
            shaderPreset: this.shaderPreset,
            shaderPresets: ShaderManager.getUiPresets(baseDir),
            frameInterpolation: this.frameInterpolationEnabled,
            aspectRatio: this.aspectRatio,
            subScale: this.subScale,
            subSizeStep: this.subSizeStep,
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
        const mpv = this.mpv as MPV & {
            getProperties?: (specs: Array<string | [string, MPV.MpvObserveFormat]>) => Record<string, unknown>;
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
        const asBool = (val: unknown): boolean => {
            return val === true || val === 'yes' || val === 'true';
        };

        // Build a single batch query containing only dynamic stats + any uncached static stream stats.
        const specs: Array<[string, MPV.MpvObserveFormat]> = [
            ['estimated-vf-fps', 'double'],
            ['display-fps', 'double'],
            ['video-bitrate', 'double'],
            ['audio-bitrate', 'double'],
            ['frame-drop-count', 'int64'],
            ['decoder-frame-drop-count', 'int64'],
            ['mistimed-frame-count', 'int64'],
            ['avsync', 'double'],
            ['demuxer-cache-duration', 'double'],
            ['cache-speed', 'double'],
        ];

        const needStatic = this.cachedStaticStreamStats === null;
        if (needStatic) {
            specs.push(
                ['media-title', 'string'],
                ['video-codec', 'string'],
                ['video-format', 'string'],
                ['container-fps', 'double'],
                ['hwdec-current', 'string'],
                ['audio-codec-name', 'string'],
            );
        }
        if (this.cachedPath === null) specs.push(['path', 'string']);
        if (this.cachedVideoParams === null) specs.push(['video-params', 'node']);
        if (this.cachedAudioParams === null) specs.push(['audio-params', 'node']);
        if (this.cachedActiveShaders === null) specs.push(['glsl-shaders', 'node']);
        if (this.cachedPausedForCache === null) specs.push(['paused-for-cache', 'flag']);
        if (this.cachedSpeed === null) specs.push(['speed', 'double']);
        if (this.cachedVolume === null) specs.push(['volume', 'double']);
        if (this.cachedTimePos === null) specs.push(['time-pos', 'double']);
        if (this.cachedDuration === null) specs.push(['duration', 'double']);

        let batch: Record<string, unknown>;
        if (typeof mpv.getProperties === 'function') {
            batch = mpv.getProperties(specs);
        } else {
            batch = {};
            for (const [prop, fmt] of specs) {
                batch[prop] = mpv.getRawProperty(prop, fmt === 'node' ? 'node' : 'string');
            }
        }

        if (this.cachedActiveShaders === null) {
            const rawShaders = batch['glsl-shaders'] ?? mpv.getRawProperty('glsl-shaders');
            this.cachedActiveShaders = ShaderManager.parseActiveShaderList(rawShaders);
        }

        let vp = this.cachedVideoParams;
        if (!vp) {
            const rawVp = batch['video-params'];
            if (rawVp && typeof rawVp === 'object' && !Array.isArray(rawVp)) {
                vp = rawVp as Record<string, unknown>;
                this.cachedVideoParams = vp;
            }
        }

        let ap = this.cachedAudioParams;
        if (!ap) {
            const rawAp = batch['audio-params'];
            if (rawAp && typeof rawAp === 'object' && !Array.isArray(rawAp)) {
                ap = rawAp as Record<string, unknown>;
                this.cachedAudioParams = ap;
            }
        }

        let staticStats = this.cachedStaticStreamStats;
        if (needStatic) {
            const nextStatic = {
                mediaTitle: asStr(batch['media-title']),
                videoCodec: asStr(batch['video-codec']),
                videoFormat: asStr(batch['video-format']),
                containerFps: asNum(batch['container-fps']),
                hwdecCurrent: asStr(batch['hwdec-current']),
                audioCodec: asStr(batch['audio-codec-name']),
            };
            // Only lock in the cache once video codec metadata has actually settled on the stream.
            if (nextStatic.videoCodec) {
                this.cachedStaticStreamStats = nextStatic;
            }
            staticStats = nextStatic;
        }

        const outputWidth: number | null = this.viewportWidth > 0 ? this.viewportWidth : null;
        const outputHeight: number | null = this.viewportHeight > 0 ? this.viewportHeight : null;

        return {
            mediaTitle: staticStats?.mediaTitle ?? null,
            path: this.cachedPath ?? asStr(batch['path']),
            videoCodec: staticStats?.videoCodec ?? null,
            videoFormat: staticStats?.videoFormat ?? null,
            width: asInt(vp?.w),
            height: asInt(vp?.h),
            dwidth: asInt(vp?.dw),
            dheight: asInt(vp?.dh),
            outputWidth,
            outputHeight,
            containerFps: staticStats?.containerFps ?? null,
            estimatedVfFps: asNum(batch['estimated-vf-fps']),
            displayFps: asNum(batch['display-fps']),
            hwdecCurrent: staticStats?.hwdecCurrent ?? null,
            videoBitrate: asNum(batch['video-bitrate']),
            colorPrimaries: asStr(vp?.primaries),
            colorGamma: asStr(vp?.gamma),
            colorMatrix: asStr(vp?.colormatrix),
            sigPeak: asNum(vp?.['sig-peak']),
            pixelFormat: asStr(vp?.pixelformat),
            audioCodec: staticStats?.audioCodec ?? null,
            audioChannels: asStr(ap?.['hr-channels']) ?? asStr(ap?.channels),
            audioSampleRate: asInt(ap?.samplerate),
            audioBitrate: asNum(batch['audio-bitrate']),
            droppedFrames: asInt(batch['frame-drop-count']),
            decoderDroppedFrames: asInt(batch['decoder-frame-drop-count']),
            mistimedFrames: asInt(batch['mistimed-frame-count']),
            avsync: asNum(batch['avsync']),
            cacheDuration: asNum(batch['demuxer-cache-duration']),
            cacheSpeed: asNum(batch['cache-speed']),
            pausedForCache: this.cachedPausedForCache ?? asBool(batch['paused-for-cache']),
            speed: this.cachedSpeed ?? asNum(batch['speed']),
            volume: this.cachedVolume ?? asNum(batch['volume']),
            timePos: this.cachedTimePos ?? asNum(batch['time-pos']),
            duration: this.cachedDuration ?? asNum(batch['duration']),
            activeShaders: this.cachedActiveShaders ?? [],
        };
    }

    private clearSoftwareFrameInFlight(): void {
        this.softwareFrameInFlight = false;
        if (this.softwareFrameAckTimer) {
            clearTimeout(this.softwareFrameAckTimer);
            this.softwareFrameAckTimer = null;
        }
        if (this.pendingSoftwareSlot) {
            const slot = this.pendingSoftwareSlot;
            this.pendingSoftwareSlot = null;
            this.mpv?.releaseFrame(slot.slotId, slot.generation);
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
        this.cachedStaticStreamStats = null;
        this.cachedPath = null;
        this.cachedDuration = null;
        this.cachedTimePos = null;
        this.cachedPausedForCache = null;
    }

    private resetSessionState(): void {
        this.mediaEpoch += 1;
        this.pendingMediaUrl = null;
        this.clearCachedStreamStats();
        this.cachedActiveShaders = null;
        this.clearPendingSubCommands();
        this.clearPersistentPool(true);
        this.clearInFlightSubtleFrames();
        this.clearSoftwareFrameInFlight();
        this.videoReadyState.reset();
        this.observedProperties.clear();
        this.lastTimePosSentAt = 0;
        this.lastTimePosSentVal = -1;
        this.lastCacheTimeSentAt = 0;
        this.lastBufferingStateSentAt = 0;
        this.streamHdrGamma = null;
        this.syncRenderEnabled();
        if (this.mpv && this.available) {
            this.mpv.unobserveAll();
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
        this.streamHdrGamma = null;
        this.syncRenderEnabled();
        this.clearPersistentPool(true);
        this.clearInFlightSubtleFrames();
        this.clearSoftwareFrameInFlight();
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
        this.clearPendingSubCommands();
        this.videoReadyState.reset();
        this.observedProperties.clear();
        this.clearPersistentPool(false);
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
        this.initPromise = null;
        this.lastRenderEnabled = null;
        this.loadfileHasIndexArg = true;
    }

    public initIPC(): void {
        if (this.ipcInitialized) return;
        this.ipcInitialized = true;

        ipcMain.on(ENHANCED_API.MPV.IS_AVAILABLE, (event) => {
            if (this.available) {
                event.returnValue = true;
                return;
            }
            if (this.initPromise) {
                this.initPromise.then(
                    (ok) => { event.returnValue = Boolean(ok && this.isAvailable()); },
                    () => { event.returnValue = false; }
                );
                return;
            }
            event.returnValue = this.isAvailable();
        });

        ipcMain.handle(ENHANCED_API.MPV.BACKEND_INFO, async () => {
            if (this.initPromise) {
                await this.initPromise.catch(() => false);
            }
            return this.getBackendInfo();
        });

        ipcMain.on(ENHANCED_API.MPV.RENDERER_READY, (_event, ready: boolean) => {
            const next = Boolean(ready);
            if (this.rendererReady !== next || next) {
                // Renderer navigated/reloaded; clear cached persistent slots so the new renderer re-registers cleanly.
                this.clearPersistentPool(false);
            }
            this.rendererReady = next;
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

        ipcMain.handle(ENHANCED_API.MPV.SET_MPV_CONFIG_LOCATION, (_event, location: unknown) => {
            this.mpvConfigLocation = typeof location === 'string' ? location.trim() : '';
            this.savePlayerPrefs();
            return this.mpvConfigLocation;
        });

        ipcMain.handle(ENHANCED_API.MPV.BROWSE_MPV_CONFIG_FILE, async () => {
            const expanded = this.expandMpvConfigPath(this.mpvConfigLocation);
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

        ipcMain.on(
            ENHANCED_API.MPV.SHARED_TEXTURE_SLOT_ACK,
            (_event, poolKey: string, slotId: number, syncToken?: Electron.SharedTextureSyncToken | null) => {
                if (poolKey !== this.persistentPoolKey) return;
                const slot = this.persistentSlots.get(slotId);
                if (!slot) return;
                slot.registered = true;
                if (syncToken) {
                    try {
                        slot.imported.subtle.setReleaseSyncToken(syncToken);
                    } catch {
                        // Ignore sync token errors during teardown
                    }
                }
            }
        );

        ipcMain.on(ENHANCED_API.MPV.SHARED_TEXTURE_ACK, (_event, frameId: number, syncToken?: Electron.SharedTextureSyncToken | null) => {
            this.consecutiveGpuErrors = 0;
            const slotFrame = this.inFlightSlotFrames.get(frameId);
            if (slotFrame) {
                this.inFlightSlotFrames.delete(frameId);
                this.inFlightSharedTransfers = Math.max(0, this.inFlightSharedTransfers - 1);
                this.mpv?.releaseFrame(slotFrame.slotId, slotFrame.generation);
                return;
            }
            this.completeSubtleFrameTransfer(frameId, syncToken);
        });

        ipcMain.on(ENHANCED_API.MPV.SHARED_TEXTURE_ERROR, (_event, frameId: number, reason: string, isPersistentError?: boolean) => {
            if (typeof frameId === 'number') {
                const slotFrame = this.inFlightSlotFrames.get(frameId);
                if (slotFrame) {
                    this.inFlightSlotFrames.delete(frameId);
                    this.inFlightSharedTransfers = Math.max(0, this.inFlightSharedTransfers - 1);
                    this.mpv?.releaseFrame(slotFrame.slotId, slotFrame.generation);
                } else {
                    this.completeSubtleFrameTransfer(frameId, null);
                }
            }
            if (isPersistentError && !this.persistentPoolDisabled) {
                logger.warn(`Disabling persistent sharedTexture pool after renderer error (${reason || 'unknown'}); falling back to per-frame transfer`);
                this.persistentPoolDisabled = true;
                this.clearPersistentPool(true);
                return;
            }
            this.recordGpuTransferError(`Renderer sharedTexture error: ${reason || 'unknown'}`);
        });
    }

    private clearPersistentPool(notifyRenderer: boolean): void {
        for (const [, entry] of this.inFlightSlotFrames) {
            this.mpv?.releaseFrame(entry.slotId, entry.generation);
        }
        this.inFlightSlotFrames.clear();
        this.inFlightSharedTransfers = this.inFlightSubtleFrames.size;

        if (this.persistentSlots.size > 0) {
            for (const [, slot] of this.persistentSlots) {
                try {
                    slot.imported.release();
                } catch {
                    // Already released
                }
            }
            this.persistentSlots.clear();
        }
        this.persistentPoolKey = '';

        if (notifyRenderer && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(ENHANCED_API.MPV.SHARED_TEXTURE_POOL_CLEAR);
        }
    }

    private clearInFlightSubtleFrames(): void {
        for (const [frameId] of this.inFlightSubtleFrames) {
            this.completeSubtleFrameTransfer(frameId, null);
        }
        if (this.subtleFrameWatchdog && !this.playbackActive) {
            clearInterval(this.subtleFrameWatchdog);
            this.subtleFrameWatchdog = null;
        }
    }

    private ensureSubtleFrameWatchdog(): void {
        if (this.subtleFrameWatchdog) return;
        this.subtleFrameWatchdog = setInterval(() => {
            const now = Date.now();
            for (const [frameId, entry] of this.inFlightSlotFrames) {
                if (now - entry.sentAt >= SHARED_TEXTURE_ACK_TIMEOUT_MS) {
                    this.inFlightSlotFrames.delete(frameId);
                    this.inFlightSharedTransfers = Math.max(0, this.inFlightSharedTransfers - 1);
                    this.mpv?.releaseFrame(entry.slotId, entry.generation);
                }
            }
            for (const [frameId, entry] of this.inFlightSubtleFrames) {
                if (now - entry.sentAt >= SHARED_TEXTURE_ACK_TIMEOUT_MS) {
                    this.completeSubtleFrameTransfer(frameId, null);
                }
            }
            if (!this.playbackActive && this.inFlightSlotFrames.size === 0 && this.inFlightSubtleFrames.size === 0 && this.subtleFrameWatchdog) {
                clearInterval(this.subtleFrameWatchdog);
                this.subtleFrameWatchdog = null;
            }
        }, 1500);
    }

    private completeSubtleFrameTransfer(frameId: number, syncToken?: Electron.SharedTextureSyncToken | null): void {
        const entry = this.inFlightSubtleFrames.get(frameId);
        if (!entry) return;
        this.inFlightSubtleFrames.delete(frameId);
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
                            ['', 'nativeAssSubtitles', '', 'true'],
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
                }
                if (this.pendingDeeplink) {
                    this.sendShellEvent('open-media', this.pendingDeeplink);
                    this.pendingDeeplink = null;
                }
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
                        this.mpv.unobserveAll();
                        this.observedProperties.clear();
                        this.sendShellEvent('mpv-observers-reset', null);
                    }
                    this.observedProperties.add(data);
                    this.mpv.observeProperty(data, observeFormatForProperty(data));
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
        if (cmdName === 'loadfile') {
            this.mediaEpoch += 1;
            this.clearPendingSubCommands();
            this.clearCachedStreamStats();
            const loadId = this.videoReadyState.beginTransition(true);
            startedLoadId = loadId;
            this.playbackActive = true;
            this.pendingMediaUrl = cmdArgs[0] || null;
            this.streamHdrGamma = null;
            this.reconcileHdrMode();
            this.syncRenderEnabled();
            this.preventDisplaySleep();
            thumbnailController.setSource(cmdArgs[0] || null);
            this.emitChaptersUpdate([]);
            this.sendShellEvent('mpv-event-video-ready', { loadId, ready: false });
        } else if (cmdName === 'stop') {
            this.mediaEpoch += 1;
            this.clearPendingSubCommands();
            this.clearCachedStreamStats();
            const loadId = this.videoReadyState.beginTransition(false);
            this.playbackActive = false;
            this.pendingMediaUrl = null;
            this.streamHdrGamma = null;
            this.syncRenderEnabled();
            this.clearPersistentPool(true);
            this.reconcileHdrMode();
            this.allowDisplaySleep();
            thumbnailController.setSource(null);
            this.emitChaptersUpdate([]);
            this.sendShellEvent('mpv-event-video-ready', { loadId, ready: false });
        }

        const rc = this.mpv.command(cmdName, ...cmdArgs);
        if (rc < 0) {
            logger.warn(`mpv command '${cmdName}' failed with rc=${rc}`);
            if (startedLoadId !== null) {
                this.videoReadyState.cancelPendingLoad(startedLoadId);
                this.playbackActive = false;
                this.pendingMediaUrl = null;
                this.syncRenderEnabled();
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
            } else {
                const target = value === 'auto-copy' ? 'auto-safe' : value;
                this.mpv.property('hwdec', target);
            }
            return;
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

    private handleMpvEvent(event: MPV.MpvEvent): void {
        switch (event.type) {
            case 'start-file':
                this.videoReadyState.startFile();
                this.playbackActive = true;
                this.clearCachedStreamStats();
                this.reconcileHdrMode();
                this.syncRenderEnabled();
                this.preventDisplaySleep();
                if (this.pendingMediaUrl) {
                    thumbnailController.setSource(this.pendingMediaUrl);
                }
                break;

            case 'file-loaded':
                this.videoReadyState.fileLoaded();
                this.playbackActive = true;
                this.cachedStaticStreamStats = null;
                this.cachedAudioParams = null;
                this.syncRenderEnabled();
                this.emitChaptersUpdate();
                break;

            case 'playback-restart':
                this.emitVideoReadyIfPending();
                break;

            case 'end-file': {
                if (event.reason === 'redirect') {
                    this.videoReadyState.requeueCurrentForRedirect();
                    break;
                }
                if (this.videoReadyState.hasPendingLoads()) {
                    this.streamHdrGamma = null;
                    this.reconcileHdrMode();
                    break;
                }
                this.playbackActive = false;
                this.pendingMediaUrl = null;
                this.clearCachedStreamStats();
                this.streamHdrGamma = null;
                this.syncRenderEnabled();
                this.clearPersistentPool(true);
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
                } else if (event.name === 'paused-for-cache') {
                    this.cachedPausedForCache = data === true || data === 'yes' || data === 'true';
                } else if (event.name === 'seeking' || event.name === 'pause') {
                    // Force next time-pos update immediately after seek or pause toggle.
                    this.lastTimePosSentAt = 0;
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
                } else if (event.name === 'track-list' && Array.isArray(data)) {
                    this.cachedStaticStreamStats = null;
                    this.cachedAudioParams = null;
                    for (const track of data) {
                        if (track && typeof track === 'object' && typeof (track as Record<string, unknown>)['external-filename'] === 'string') {
                            (track as Record<string, unknown>)['external-filename'] =
                                subtitleProxyController.unwrapUrl((track as Record<string, unknown>)['external-filename'] as string);
                        }
                    }
                } else if (event.name === 'aid' || event.name === 'vid') {
                    this.cachedStaticStreamStats = null;
                    this.cachedAudioParams = null;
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

    private reconcileHdrMode(): void {
        if (!this.mpv || !this.available) return;

        // Avoid reallocating full-resolution GPU surfaces while browsing outside playback.
        if (!this.playbackActive) return;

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
                this.pendingSoftwareSlot = { slotId: frame.slotId, generation: frame.generation };
                this.softwareFrameAckTimer = setTimeout(() => {
                    this.clearSoftwareFrameInFlight();
                }, SOFTWARE_FRAME_ACK_TIMEOUT_MS);
                mainWindow.webContents.send(ENHANCED_API.MPV.SOFTWARE_FRAME, {
                    width: frame.width,
                    height: frame.height,
                    stride: frame.stride ?? frame.width * 4,
                    buffer: frame.buffer,
                });
                return;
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

        const hdrTransferKey = frame.hdr
            ? ((this.activeHdrGamma ?? this.streamHdrGamma) === 'hlg' ? 'hlg' : 'pq')
            : 'sdr';
        const colorSpace: Electron.ColorSpace = hdrTransferKey === 'hlg'
            ? HDR_HLG_COLOR_SPACE
            : hdrTransferKey === 'pq'
                ? HDR_PQ_COLOR_SPACE
                : SDR_COLOR_SPACE;

        // Fast path: persistent 3-slot shared texture pool!
        // Imports each triple-buffer slot into Chromium's GPU process ONCE per surface generation
        // instead of opening & destroying GPU shared handles 60-144 times per second.
        if (!this.persistentPoolDisabled) {
            const poolKey = `${frame.generation}|${hdrTransferKey}`;
            if (poolKey !== this.persistentPoolKey) {
                this.clearPersistentPool(true);
                this.persistentPoolKey = poolKey;
            }

            if (!this.persistentSlots.has(frame.slotId)) {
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
                    });
                } catch (err) {
                    this.mpv.releaseFrame(frame.slotId, frame.generation);
                    this.recordGpuTransferError(`sharedTexture.importSharedTexture failed: ${err}`);
                    return;
                }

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

                this.persistentSlots.set(frame.slotId, { imported, registered: false });
                mainWindow.webContents.send(ENHANCED_API.MPV.SHARED_TEXTURE_SLOT_REGISTER, {
                    poolKey,
                    generation: frame.generation,
                    slotId: frame.slotId,
                    transfer,
                    meta: { hdr: frame.hdr, width: frame.width, height: frame.height },
                });
            }

            const frameId = ++this.nextSubtleFrameId;
            this.inFlightSharedTransfers += 1;
            this.inFlightSlotFrames.set(frameId, {
                slotId: frame.slotId,
                generation: frame.generation,
                sentAt: Date.now(),
            });
            this.ensureSubtleFrameWatchdog();
            mainWindow.webContents.send(ENHANCED_API.MPV.SHARED_TEXTURE_FRAME_SLOT, {
                frameId,
                poolKey,
                slotId: frame.slotId,
                hdr: frame.hdr,
                width: frame.width,
                height: frame.height,
            });
            return;
        }

        // Legacy per-frame fallback transfer path if persistent pool was disabled.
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

    private triggerSoftwareFallback(reason: string): void {
        if (this.softwareFallbackTriggered || !this.mpv) return;
        this.softwareFallbackTriggered = true;
        this.backendSharedTexture = false;
        this.backendHdrSupported = false;
        this.hdrOutputActive = false;
        this.activeHdrGamma = null;
        this.clearPersistentPool(true);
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
