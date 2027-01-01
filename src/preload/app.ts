import { contextBridge, ipcRenderer, webFrame } from "electron";
import DiscordPresence from "../core/DiscordPresence";
import { discordTracker } from "./ui/discordTracker";
import EmbeddedSubtitles from "./ui/EmbeddedSubtitles";
import AudioTracks from "./ui/AudioTracks";
import VolumePersistency from "../utils/VolumePersistency";
import { STORAGE_KEYS, IPC_CHANNELS } from "../constants";

// plugin API bridges
import { alertAPI } from './api/alert';
import { claimPluginApi, sharedDataAPI } from './ui/mod/pluginScopeBridge';

// controllers
import { initializeUserSettings, connectServerOnStartup, reloadServer, applyUserTheme, loadEnabledPlugins } from "./setup/initialization";
import { addTitleBar, getTransparencyStatus } from "./ui/titleBar";
import { checkSettings } from "./ui/settings/settingsInjector";
import { checkClientUpdate } from "./ui/settings/updatesSettings";
import { offerFasterTorrents } from "./ui/settings/serverSettings";
import { checkExternalPlayer, initExternalPlayerSync } from "./ui/externalPlayerInterceptor";
import { mpvPlayerAPI } from "./api/mpvPlayer";
import { pluginPlayerAPI, setupPluginPlayerApi } from "./api/pluginPlayerApi";
import { downloadsAPI } from "./api/downloads";
import Helpers from "../utils/Helpers";
import { setupMpvShellBridge, isEmbeddedMpvEnabled } from "./ui/mpvShellBridge";
import { setupMpvPlaybackState } from "./ui/mpvPlaybackState";
import { installProfileStorageSyncBridge, setupEscExitFullscreenSync } from "./ui/profileSyncBridge";
import { setupTransparencyBridge } from "./ui/transparencyBridge";
import { setupPauseOnMinimize } from "./ui/pauseOnMinimize";
import { setupCloseVideoAction } from "./ui/player/closeVideoAction";
import { setupMediaSession } from "./ui/mediaSession";
import { createHtml5MpvAdapter } from "./ui/html5MpvAdapter";
import { setupHtml5PictureInPicture } from "./ui/html5PictureInPicture";
import { setupVideoBridge, ensureBridgeVideo, exposePipBridge } from "./ui/videoBridge";
import { setupChapterMarkers, setChapterMarkersEnabledState } from "./ui/player/chapterMarkers";
import { setupShaderControls, setShaderControlsState } from "./ui/player/shaderControls";
import { setupAudioControls, setAudioModeState } from "./ui/player/audioControls";
import { setupNextEpisodePreloader } from "./ui/player/nextEpisodePreloader";
import { setupDownloadMenus } from "./ui/downloads/downloadMenus";
import { setupDownloadMarks } from "./ui/downloads/downloadMarks";
import { setupStatsOverlay } from "./ui/player/statsOverlay";
import { setupThumbnailPreview, setThumbnailPreviewEnabledState } from "./ui/player/thumbnailPreview";
import { setupSubtitleSizeControl, setSubtitleScaleState, setSubtitleSizeStepState } from "./ui/player/subtitleSizeControl";
import { setupSubtitleFontControl, setSubtitleFontState, setSubtitleFontOverrideAssState } from "./ui/player/subtitleFontControl";
import { setupSubtitleSyncControl, installSubSyncPageBridge } from "./ui/player/subtitleSyncControl";
import { installStremioToastBridge } from "./ui/stremioToastBridge";
import { setupPreloadTestBridge } from "./ui/testBridgePreload";
import { setupKeyboardNavigationFix } from "./ui/keyboardNavFix";
import { setupSpotlightPerformanceFix } from "./ui/spotlightPerformanceFix";
import { setupControllerShim, setNativeGamepadSuppressed } from "./ui/controller/controllerShim";
import { controllerEngine } from "./ui/controller/controllerEngine";
import { setupControllerBadges } from "./ui/controller/controllerBadges";
import { isTrustedUserEvent } from "./utils/trustedEvents";
import { ControllerHostAdapter, HostControllerEvent } from "../interfaces/ControllerTypes";

// Install Stremio Native Shell IPC + Zero-Copy SharedTexture Canvas receiver BEFORE Stremio Web boots.
installProfileStorageSyncBridge();
const embeddedMpvActive = setupMpvShellBridge();
if (embeddedMpvActive) {
    setupMpvPlaybackState();
    exposePipBridge();
    installSubSyncPageBridge();
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setupTransparencyBridge(), { once: true });
    } else {
        setupTransparencyBridge();
    }
} else {
    setupHtml5PictureInPicture();
}

export const stremioEnhancedAPI = {
    ...alertAPI,
    ...pluginPlayerAPI,
    ...downloadsAPI,
    ...sharedDataAPI,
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
setupSpotlightPerformanceFix();
setupControllerShim();

contextBridge.exposeInMainWorld('StremioEnhancedAPI', stremioEnhancedAPI);
contextBridge.exposeInMainWorld('__stremioEnhancedClaimPluginApi', claimPluginApi);

function parseRuntime(runtime: string | undefined): number | undefined {
    if (!runtime) return undefined;
    const match = runtime.match(/(\d+)/);
    return match ? parseInt(match[1]) * 60 : undefined;
}

/**
 * Fills the gaps in Stremio Web's HTML5 player: embedded subtitles, audio tracks, and saved volume.
 * Stremio Web can replace the <video> element between videos, so listen on the document (media events
 * don't bubble, but they can be captured) instead of binding to one element.
 */
function setupHtml5Player(): void {
    Helpers.patchReactDom();
    void VolumePersistency.checkWatching();

    document.addEventListener("loadedmetadata", (e) => {
        const video = document.querySelector("video");
        if (!video || e.target !== video || !location.hash.startsWith("#/player")) return;
        void VolumePersistency.checkWatching();
        void EmbeddedSubtitles.handleMetadata(video);
        AudioTracks.handleMetadata(video);
    }, true);

    let playerHref = location.href;
    window.addEventListener("hashchange", () => {
        void VolumePersistency.checkWatching();
        if (location.href === playerHref) return;
        playerHref = location.href;
        EmbeddedSubtitles.reset();
        AudioTracks.reset();
    });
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
    void installStremioToastBridge();
    setupPreloadTestBridge();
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
    setupEscExitFullscreenSync();
    ipcRenderer.send(IPC_CHANNELS.SET_AUTOKILL_SERVICE, localStorage.getItem(STORAGE_KEYS.AUTOKILL_SERVICE) !== "false");
    connectServerOnStartup()
        .then(offerFasterTorrents)
        .catch((err) => console.error("Failed to connect to the streaming server:", err));
    ipcRenderer.on(IPC_CHANNELS.SERVER_RESTARTED, () => void reloadServer());
    applyUserTheme();
    setupPauseOnMinimize(embeddedMpvActive);
    setupDownloadMenus();
    setupDownloadMarks();
    setupCloseVideoAction();

    if (embeddedMpvActive) {
        VolumePersistency.initMpv();
        setupTransparencyBridge();
        setupVideoBridge();
        setupMediaSession();
        setupPluginPlayerApi();
        setupChapterMarkers();
        setupShaderControls();
        setupAudioControls();
        setupNextEpisodePreloader();
        setupStatsOverlay();
        setupThumbnailPreview();
        setupSubtitleSizeControl();
        setupSubtitleFontControl();
        setupSubtitleSyncControl();
        mpvPlayerAPI.getPlayerPrefs().then((prefs) => {
            setThumbnailPreviewEnabledState(prefs.thumbnailPreview);
            setChapterMarkersEnabledState(prefs.chapterMarkers);
            setShaderControlsState(prefs.shaderPreset, prefs.shaderPresets);
            setAudioModeState(prefs.audioMode);
            setSubtitleScaleState(prefs.subScale ?? null);
            setSubtitleSizeStepState(prefs.subSizeStep);
            setSubtitleFontState(prefs.subFont ?? null);
            setSubtitleFontOverrideAssState(Boolean(prefs.subFontOverrideAss));
            if (prefs.aspectRatio) {
                currentAspectRatioId = prefs.aspectRatio;
            }
        }).catch(() => {});

        window.addEventListener('keydown', (e: KeyboardEvent) => {
            if (!isTrustedUserEvent(e)) return;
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
    } else {
        setupHtml5Player();
        setupPluginPlayerApi(createHtml5MpvAdapter);
        setupSubtitleFontControl();
        mpvPlayerAPI.getPlayerPrefs()
            .then((prefs) => setSubtitleFontState(prefs.subFont ?? null))
            .catch(() => {});
    }

    loadEnabledPlugins();

    let isTransparencyEnabled = false;

    if (location.href.includes("#/settings"))
        checkSettings();

    window.addEventListener("hashchange", () => {
        if (isTransparencyEnabled) addTitleBar();
        checkSettings();
        checkExternalPlayer();
        if (isEmbeddedMpvEnabled()) {
            ensureBridgeVideo();
        }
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
            const observer = new MutationObserver(() => {
                if (location.hash.startsWith('#/player') && document.querySelector('.title-bar')) {
                    return;
                }
                if (titleBarRaf !== null) return;
                titleBarRaf = requestAnimationFrame(() => {
                    titleBarRaf = null;
                    addTitleBar();
                });
            });
            const root = document.getElementById('app') || document.body;
            observer.observe(root, { childList: true, subtree: true });
            addTitleBar();
        }
    }).catch(console.error);
});
