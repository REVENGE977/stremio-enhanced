import { contextBridge, ipcRenderer, webFrame } from "electron";
import DiscordPresence from "../core/DiscordPresence";
import { discordTracker } from "./ui/discordTracker";
import EmbeddedSubtitles from "./ui/EmbeddedSubtitles";
import AudioTracks from "./ui/AudioTracks";
import VolumePersistency from "../utils/VolumePersistency";
import { STORAGE_KEYS, IPC_CHANNELS } from "../constants";

// plugin API bridges
import { alertAPI } from './api/alert';
import { settingsAPI } from './api/settings';

// controllers
import { initializeUserSettings, reloadServer, applyUserTheme, loadEnabledPlugins } from "./setup/initialization";
import { addTitleBar, getTransparencyStatus } from "./ui/titleBar";
import { checkSettings } from "./ui/settings/settingsInjector";
import { checkClientUpdate } from "./ui/settings/updatesSettings";
import { checkExternalPlayer, initExternalPlayerSync } from "./ui/externalPlayerInterceptor";
import { applyThemeAPI } from "./api/applyTheme";
import { mpvPlayerAPI } from "./api/mpvPlayer";
import { pluginPlayerAPI, setupPluginPlayerApi } from "./api/pluginPlayerApi";
import { downloadsAPI } from "./api/downloads";
import { pluginLogger } from "./api/pluginLogger";
import Helpers from "../utils/Helpers";
import { setupMpvShellBridge, isEmbeddedMpvEnabled } from "./ui/mpvShellBridge";
import { setupTransparencyBridge } from "./ui/transparencyBridge";
import { setupVideoBridge, ensureBridgeVideo, exposePipBridge } from "./ui/videoBridge";
import { setupChapterMarkers, setChapterMarkersEnabledState } from "./ui/player/chapterMarkers";
import { setupShaderControls, setShaderControlsState } from "./ui/player/shaderControls";
import { setupStatsOverlay } from "./ui/player/statsOverlay";
import { setupThumbnailPreview, setThumbnailPreviewEnabledState } from "./ui/player/thumbnailPreview";
import { setupSubtitleSizeControl, setSubtitleScaleState, setSubtitleSizeStepState } from "./ui/player/subtitleSizeControl";
import { setupKeyboardNavigationFix } from "./ui/keyboardNavFix";
import { setupControllerShim, setNativeGamepadSuppressed } from "./ui/controller/controllerShim";
import { controllerEngine } from "./ui/controller/controllerEngine";
import { setupControllerBadges } from "./ui/controller/controllerBadges";
import { ControllerHostAdapter, HostControllerEvent } from "../interfaces/ControllerTypes";

// Install Stremio Native Shell IPC + Zero-Copy SharedTexture Canvas receiver BEFORE Stremio Web boots.
const embeddedMpvActive = setupMpvShellBridge();
if (embeddedMpvActive) {
    exposePipBridge();
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setupTransparencyBridge(), { once: true });
    } else {
        setupTransparencyBridge();
    }
}

export const stremioEnhancedAPI = {
    ...alertAPI,
    ...settingsAPI,
    ...pluginLogger,
    ...applyThemeAPI,
    ...pluginPlayerAPI,
    ...downloadsAPI,
};

// Patch the history methods to trigger a hashchange event when they are called
webFrame.executeJavaScript(`
    ['pushState', 'replaceState'].forEach(method => {
        const original = history[method];
        history[method] = function (...args) {
            const result = original.apply(this, args);
            window.dispatchEvent(new Event('hashchange'));
            return result;
        };
    });
`);

setupKeyboardNavigationFix();
setupControllerShim();

contextBridge.exposeInMainWorld('StremioEnhancedAPI', stremioEnhancedAPI);

function parseRuntime(runtime: string | undefined): number | undefined {
    if (!runtime) return undefined;
    const match = runtime.match(/(\d+)/);
    return match ? parseInt(match[1]) * 60 : undefined;
}

function syncEscExitFullscreenSetting(): void {
    try {
        const raw = localStorage.getItem('profile');
        if (!raw) {
            ipcRenderer.send(IPC_CHANNELS.SET_ESC_EXIT_FULLSCREEN, true);
            return;
        }
        const parsed = JSON.parse(raw);
        const enabled = parsed?.settings?.escExitFullscreen !== false;
        ipcRenderer.send(IPC_CHANNELS.SET_ESC_EXIT_FULLSCREEN, enabled);
    } catch {
        ipcRenderer.send(IPC_CHANNELS.SET_ESC_EXIT_FULLSCREEN, true);
    }
}

const ASPECT_RATIO_CYCLE: Array<{ id: string; label: string }> = [
    { id: 'default', label: 'Default (Auto)' },
    { id: '16:9', label: '16:9' },
    { id: '16:10', label: '16:10' },
    { id: '21:9', label: '21:9 (Ultrawide)' },
    { id: '4:3', label: '4:3' },
    { id: 'fill', label: 'Crop to Fill' },
];
let currentAspectRatioId = 'default';

window.addEventListener("load", () => {
    Helpers.patchReactDom();
    initializeUserSettings();
    initExternalPlayerSync();
    const electronControllerAdapter: ControllerHostAdapter = {
        setEnabled: (enabled) => ipcRenderer.invoke(IPC_CHANNELS.CONTROLLER_SET_ENABLED, enabled),
        getConnectedControllers: () => ipcRenderer.invoke(IPC_CHANNELS.CONTROLLER_GET_CONNECTED),
        onEvent: (cb) => {
            const handler = (_event: Electron.IpcRendererEvent, payload: HostControllerEvent) => cb(payload);
            ipcRenderer.on(IPC_CHANNELS.CONTROLLER_EVENT, handler);
            return () => ipcRenderer.removeListener(IPC_CHANNELS.CONTROLLER_EVENT, handler);
        },
        sendMouseEvent: (ev) => ipcRenderer.send(IPC_CHANNELS.CONTROLLER_MOUSE_EVENT, ev),
        sendKeyEvent: (ev) => ipcRenderer.send(IPC_CHANNELS.CONTROLLER_KEY_EVENT, ev),
        toggleFullscreen: () => ipcRenderer.send(IPC_CHANNELS.CONTROLLER_TOGGLE_FULLSCREEN),
    };
    controllerEngine.init(electronControllerAdapter, setNativeGamepadSuppressed);
    setupControllerBadges();
    syncEscExitFullscreenSetting();
    ipcRenderer.send(IPC_CHANNELS.SET_AUTOKILL_SERVICE, localStorage.getItem(STORAGE_KEYS.AUTOKILL_SERVICE) !== "false");
    reloadServer();
    applyUserTheme();

    window.addEventListener("storage", (e) => {
        if (!e.key || e.key === "profile") {
            syncEscExitFullscreenSetting();
        }
    });
    document.addEventListener("click", () => {
        if (location.href.includes("#/settings")) {
            setTimeout(syncEscExitFullscreenSetting, 150);
        }
    }, true);

    if (embeddedMpvActive) {
        setupTransparencyBridge();
        setupVideoBridge();
        setupPluginPlayerApi();
        setupChapterMarkers();
        setupShaderControls();
        setupStatsOverlay();
        setupThumbnailPreview();
        setupSubtitleSizeControl();
        mpvPlayerAPI.getPlayerPrefs().then((prefs) => {
            setThumbnailPreviewEnabledState(prefs.thumbnailPreview);
            setChapterMarkersEnabledState(prefs.chapterMarkers);
            setShaderControlsState(prefs.shaderPreset, prefs.shaderPresets);
            setSubtitleScaleState(prefs.subScale ?? null);
            setSubtitleSizeStepState(prefs.subSizeStep);
            if (prefs.aspectRatio) {
                currentAspectRatioId = prefs.aspectRatio;
            }
        }).catch(() => {});

        window.addEventListener('keydown', (e: KeyboardEvent) => {
            if (!location.hash.startsWith('#/player')) return;
            const target = e.target as HTMLElement | null;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
                return;
            }
            if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'a') {
                e.preventDefault();
                const idx = ASPECT_RATIO_CYCLE.findIndex(r => r.id === currentAspectRatioId);
                const next = ASPECT_RATIO_CYCLE[(idx + 1) % ASPECT_RATIO_CYCLE.length];
                currentAspectRatioId = next.id;
                mpvPlayerAPI.setAspectRatio(next.id).catch(() => {});
                const selectEl = document.getElementById('aspectratioSelect') as HTMLSelectElement | null;
                if (selectEl) selectEl.value = next.id;
                Helpers.createToast('aspectRatioToast', 'Aspect Ratio', next.label, 'info', 2000);
            }
        });
    }

    loadEnabledPlugins();

    let isTransparencyEnabled = false;

    if (location.href.includes("#/settings"))
        checkSettings();

    window.addEventListener("hashchange", () => {
        syncEscExitFullscreenSetting();
        if (isTransparencyEnabled) addTitleBar();
        checkSettings();
        checkExternalPlayer();
        if (isEmbeddedMpvEnabled()) {
            ensureBridgeVideo();
        } else {
            // HTML5 fallback workarounds when libmpv is unavailable
            EmbeddedSubtitles.checkWatching();
            AudioTracks.checkWatching();
        }
        VolumePersistency.checkWatching();
    });

    window.addEventListener('popstate', () => {
        if (isEmbeddedMpvEnabled()) {
            ensureBridgeVideo();
        }
    });

    // Auto update check
    if (localStorage.getItem(STORAGE_KEYS.CHECK_UPDATES_ON_STARTUP) === "true") {
        checkClientUpdate(false).catch(console.error);
    }

    // Always bind external player Discord IPC listeners so runtime Discord RPC toggles
    // work without restart and _externalPlayerActive is always cleared on player close.
    ipcRenderer.on(IPC_CHANNELS.EXTERNAL_PLAYER_POSITION, (_, { position, duration: reportedDuration, state }: { position: number, duration?: number | null, state: string }) => {
        if (localStorage.getItem(STORAGE_KEYS.DISCORD_RPC) !== "true") return;
        if (!discordTracker.lastPlayerState) return;

        const { metaDetails, seriesInfoDetails } = discordTracker.lastPlayerState;

        const now = Math.floor(Date.now() / 1000);
        const startTimestamp = now - Math.floor(position);
        const duration = (typeof reportedDuration === "number" && Number.isFinite(reportedDuration) && reportedDuration > 0)
            ? Math.floor(reportedDuration)
            : parseRuntime(metaDetails.runtime);
        const endTimestamp = duration ? startTimestamp + duration : undefined;

        if (metaDetails.type === "series" && seriesInfoDetails) {
            const isKitsu = metaDetails.id.startsWith("kitsu:");
            const stateStr = `Watching ${!isKitsu ? `S${seriesInfoDetails.season} E${seriesInfoDetails.episode}` : `E${seriesInfoDetails.episode}`}`;

            if (state === "playing") {
                DiscordPresence.setPlaying(metaDetails.name, stateStr, startTimestamp, endTimestamp, metaDetails.poster);
            } else if (state === "paused") {
                DiscordPresence.setPaused(metaDetails.name, stateStr, metaDetails.poster);
            }
        } else {
            if (state === "playing") {
                DiscordPresence.setPlaying(metaDetails.name, 'Watching', startTimestamp, endTimestamp, metaDetails.poster);
            } else if (state === "paused") {
                DiscordPresence.setPaused(metaDetails.name, "Watching", metaDetails.poster);
            }
        }
    });

    ipcRenderer.on(IPC_CHANNELS.EXTERNAL_PLAYER_CLOSED, () => {
        discordTracker._externalPlayerActive = false;
        discordTracker.lastPlayerState = null;
        if (localStorage.getItem(STORAGE_KEYS.DISCORD_RPC) === "true") {
            discordTracker.handleNavigation();
        }
    });

    // Discord RPC
    if (localStorage.getItem(STORAGE_KEYS.DISCORD_RPC) === "true") {
        DiscordPresence.start();
        discordTracker.init();
    }

    // UI Hooks (Transparency)
    getTransparencyStatus().then((status) => {
        isTransparencyEnabled = status;
        if (isTransparencyEnabled) {
            let titleBarRaf: number | null = null;
            let cachedTitleBar: Element | null = null;
            const observer = new MutationObserver(() => {
                if (location.hash.startsWith('#/player')) {
                    if (cachedTitleBar && cachedTitleBar.isConnected) return;
                    cachedTitleBar = document.querySelector('.title-bar');
                    if (cachedTitleBar) return;
                }
                if (titleBarRaf !== null) return;
                titleBarRaf = requestAnimationFrame(() => {
                    titleBarRaf = null;
                    addTitleBar();
                    cachedTitleBar = document.querySelector('.title-bar');
                });
            });
            const root = document.getElementById('app') || document.body;
            observer.observe(root, { childList: true, subtree: true });
            addTitleBar();
            cachedTitleBar = document.querySelector('.title-bar');
        }
    }).catch(console.error);
});
