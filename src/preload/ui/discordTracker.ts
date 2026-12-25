import Helpers from "../../utils/Helpers";
import PlaybackState from "../../utils/PlaybackState";
import DiscordPresence from "../../core/DiscordPresence";
import { SELECTORS } from "../../constants";

let activeVideoEl: HTMLVideoElement | null = null;
let activeSourceChangeListener: (() => void) | null = null;
let navEpoch = 0;

function detachPlayerTracking(): void {
    if (activeVideoEl) {
        activeVideoEl.onplaying = null;
        activeVideoEl.onpause = null;
        activeVideoEl.onseeked = null;
        if (activeSourceChangeListener) {
            activeVideoEl.removeEventListener('loadstart', activeSourceChangeListener);
            activeVideoEl.removeEventListener('loadedmetadata', activeSourceChangeListener);
            activeSourceChangeListener = null;
        }
        activeVideoEl = null;
    }
}

export const discordTracker = {
    _externalPlayerActive: false,
    lastPlayerState: null as any,

    init: () => {
        window.removeEventListener('hashchange', discordTracker.handleNavigation);
        window.addEventListener('hashchange', discordTracker.handleNavigation);
        DiscordPresence.onReady(() => discordTracker.handleNavigation());
        discordTracker.handleNavigation();
    },

    stop: () => {
        navEpoch += 1;
        window.removeEventListener('hashchange', discordTracker.handleNavigation);
        DiscordPresence.onReady(null);
        detachPlayerTracking();
    },

    handleNavigation: () => {
        navEpoch += 1;
        if (!location.href.includes('#/player')) {
            detachPlayerTracking();
        }
        if (discordTracker._externalPlayerActive) return;
        discordTracker._checkWatching();
        discordTracker._checkExploring();
        discordTracker._checkMainMenu();
    },

    _checkWatching: async () => {
        if (!location.href.includes('#/player')) return;
        const myEpoch = navEpoch;
        discordTracker._externalPlayerActive = false; // new stream started in built-in player

        try {
            await Helpers.waitForElm('video');
            if (myEpoch !== navEpoch || !location.href.includes('#/player')) return;
            const video = document.getElementsByTagName('video')[0] as HTMLVideoElement;
            if (!video) return;

            const playerState = await PlaybackState.getPlayerState();
            if (myEpoch !== navEpoch || !location.href.includes('#/player') || !playerState) return;
            const { metaDetails } = playerState;

            const episodeKey =
                metaDetails.id +
                (playerState.seriesInfoDetails
                    ? `${playerState.seriesInfoDetails.season}-${playerState.seriesInfoDetails.episode}`
                    : '');

            const sourceKey = video.currentSrc || video.src;

            const handlePlaying = () => {
                if (!location.href.includes('#/player') || discordTracker._externalPlayerActive) return;
                const startTimestamp =
                    Math.floor(Date.now() / 1000) -
                    Math.floor(video.currentTime || 0);

                const hasValidDuration = Number.isFinite(video.duration) && video.duration > 0;
                const endTimestamp = hasValidDuration
                    ? startTimestamp + Math.floor(video.duration)
                    : undefined;

                if (metaDetails.type === "series" && playerState.seriesInfoDetails) {
                    const { episode, season } = playerState.seriesInfoDetails;
                    const isKitsu = metaDetails.id.startsWith("kitsu:");
                    const stateStr = `Watching ${!isKitsu ? `S${season} E${episode}` : `E${episode}`}`;

                    DiscordPresence.setPlaying(
                        metaDetails.name,
                        stateStr,
                        startTimestamp,
                        endTimestamp,
                        metaDetails.poster
                    );
                } else {
                    DiscordPresence.setPlaying(
                        metaDetails.name,
                        "Watching",
                        startTimestamp,
                        endTimestamp,
                        metaDetails.poster
                    );
                }
            };

            const handlePausing = async () => {
                if (!location.href.includes('#/player') || discordTracker._externalPlayerActive) return;
                const pauseEpoch = navEpoch;
                const currentState = await PlaybackState.getPlayerState();
                if (
                    pauseEpoch !== navEpoch ||
                    !location.href.includes('#/player') ||
                    discordTracker._externalPlayerActive ||
                    !video.paused ||
                    video.ended ||
                    !currentState
                ) {
                    return;
                }

                const pausedMeta = currentState.metaDetails;
                const formattedTime = Helpers.formatTime(video.currentTime);

                if (pausedMeta.type === "series" && currentState.seriesInfoDetails) {
                    const { episode, season } = currentState.seriesInfoDetails;
                    const isKitsu = pausedMeta.id.startsWith("kitsu:");
                    const stateStr = `Paused at ${formattedTime} in ${!isKitsu ? `S${season} E${episode}` : `E${episode}`}`;

                    DiscordPresence.setPaused(
                        pausedMeta.name,
                        stateStr,
                        pausedMeta.poster
                    );
                } else {
                    DiscordPresence.setPaused(
                        pausedMeta.name,
                        `Paused at ${formattedTime}`,
                        pausedMeta.poster
                    );
                }
            };

            if (activeVideoEl && activeVideoEl !== video) {
                activeVideoEl.onplaying = null;
                activeVideoEl.onpause = null;
                activeVideoEl.onseeked = null;
                if (activeSourceChangeListener) {
                    activeVideoEl.removeEventListener('loadstart', activeSourceChangeListener);
                    activeVideoEl.removeEventListener('loadedmetadata', activeSourceChangeListener);
                    activeSourceChangeListener = null;
                }
            } else if (activeVideoEl && activeSourceChangeListener) {
                activeVideoEl.removeEventListener('loadstart', activeSourceChangeListener);
                activeVideoEl.removeEventListener('loadedmetadata', activeSourceChangeListener);
                activeSourceChangeListener = null;
            }
            activeVideoEl = video;
            video.onplaying = handlePlaying;
            video.onpause = handlePausing;
            video.onseeked = () => {
                if (!video.paused && !video.ended) {
                    handlePlaying();
                }
            };

            const prev = (window as any).__rpc_state || {};

            (window as any).__rpc_state = {
                episodeKey,
                sourceKey
            };

            if (
                prev.episodeKey !== episodeKey ||
                prev.sourceKey !== sourceKey
            ) {
                handlePlaying();
            }

            // Event-driven source change detection (replaces 2s setInterval DOM polling).
            activeSourceChangeListener = () => {
                if (!location.href.includes('#/player')) {
                    detachPlayerTracking();
                    return;
                }
                const currentSource = video.currentSrc || video.src;
                const state = (window as any).__rpc_state || {};
                if (state.sourceKey && currentSource && state.sourceKey !== currentSource) {
                    (window as any).__rpc_state = { ...state, sourceKey: currentSource };
                    discordTracker._checkWatching();
                } else if (currentSource && state.sourceKey !== currentSource) {
                    (window as any).__rpc_state = { ...state, sourceKey: currentSource };
                }
            };
            video.addEventListener('loadstart', activeSourceChangeListener);
            video.addEventListener('loadedmetadata', activeSourceChangeListener);

            if (!video.paused && !video.ended) {
                handlePlaying();
            } else {
                handlePausing();
            }

        } catch (error) {
            console.error(error);
        }
    },

    _checkExploring: async () => {
        if (!location.href.includes("#/detail")) return;
        const myEpoch = navEpoch;

        try {
            await Helpers.waitForElm(SELECTORS.META_DETAILS_CONTAINER);
            if (myEpoch !== navEpoch || !location.href.includes("#/detail")) return;
            const metaDetails = await PlaybackState.getMetaDetails();
            if (myEpoch !== navEpoch || !location.href.includes("#/detail") || !metaDetails) return;

            await Helpers.waitForElm(SELECTORS.DESCRIPTION_CONTAINER);
            if (myEpoch !== navEpoch || !location.href.includes("#/detail")) return;
            DiscordPresence.setExploring(metaDetails.name, metaDetails.poster);
        } catch (error) {
            console.error(error);
        }
    },

    _checkMainMenu: () => {
        const hash = location.hash || "";
        if (hash === "" || hash === "#/") {
            DiscordPresence.setMainMenu("Home");
            return;
        }
        const prefixToActivity: Array<[string, string]> = [
            ["#/discover", "Discover"],
            ["#/library", "Library"],
            ["#/calendar", "Calendar"],
            ["#/addons", "Addons"],
            ["#/settings", "Settings"],
            ["#/search", "Search"],
        ];

        for (const [prefix, activity] of prefixToActivity) {
            if (hash === prefix || hash.startsWith(`${prefix}/`) || hash.startsWith(`${prefix}?`)) {
                DiscordPresence.setMainMenu(activity);
                return;
            }
        }
    }
};
