import Helpers from "../../utils/Helpers";
import PlaybackState from "../../utils/PlaybackState";
import DiscordPresence from "../../core/DiscordPresence";
import PlayerState from "../../interfaces/PlayerState";
import { isEmbeddedMpvEnabled } from "./mpvShellBridge";
import { getMpvPlaybackState, subscribeMpvPlayback } from "./mpvPlaybackState";

let activeVideoEl: HTMLVideoElement | null = null;
let mpvUnsubscribe: (() => void) | null = null;
let activePlayerState: PlayerState | null = null;
let navEpoch = 0;

function detachPlayerTracking(): void {
    activePlayerState = null;
    if (mpvUnsubscribe) {
        mpvUnsubscribe();
        mpvUnsubscribe = null;
    }
    if (activeVideoEl) {
        activeVideoEl.onplaying = null;
        activeVideoEl.onpause = null;
        activeVideoEl.onseeked = null;
        activeVideoEl = null;
    }
}

function pushPlayingPresence(playerState: PlayerState, currentTime: number, duration: number): void {
    if (!location.href.includes("#/player") || discordTracker._externalPlayerActive) return;

    const { metaDetails, seriesInfoDetails } = playerState;
    const startTimestamp = Math.floor(Date.now() / 1000) - Math.floor(currentTime || 0);
    const hasValidDuration = Number.isFinite(duration) && duration > 0;
    const endTimestamp = hasValidDuration ? startTimestamp + Math.floor(duration) : undefined;

    if (metaDetails.type === "series" && seriesInfoDetails) {
        const { episode, season } = seriesInfoDetails;
        const isKitsu = metaDetails.id.startsWith("kitsu:");
        const stateStr = `Watching ${!isKitsu ? `S${season} E${episode}` : `E${episode}`}`;

        DiscordPresence.setPlaying(metaDetails.name, stateStr, startTimestamp, endTimestamp, metaDetails.poster);
    } else {
        DiscordPresence.setPlaying(metaDetails.name, "Watching", startTimestamp, endTimestamp, metaDetails.poster);
    }
}

function pushPausedPresence(playerState: PlayerState, currentTime: number): void {
    if (!location.href.includes("#/player") || discordTracker._externalPlayerActive) return;

    const { metaDetails, seriesInfoDetails } = playerState;
    const formattedTime = Helpers.formatTime(currentTime || 0);

    if (metaDetails.type === "series" && seriesInfoDetails) {
        const { episode, season } = seriesInfoDetails;
        const isKitsu = metaDetails.id.startsWith("kitsu:");
        const stateStr = `Paused at ${formattedTime} in ${!isKitsu ? `S${season} E${episode}` : `E${episode}`}`;

        DiscordPresence.setPaused(metaDetails.name, stateStr, metaDetails.poster);
    } else {
        DiscordPresence.setPaused(metaDetails.name, `Paused at ${formattedTime}`, metaDetails.poster);
    }
}

export const discordTracker = {
    _externalPlayerActive: false,
    lastPlayerState: null as PlayerState | null,

    init: () => {
        window.removeEventListener("hashchange", discordTracker.handleNavigation);
        window.addEventListener("hashchange", discordTracker.handleNavigation);
        DiscordPresence.onReady(() => discordTracker.handleNavigation());
        discordTracker.handleNavigation();
    },

    stop: () => {
        navEpoch += 1;
        window.removeEventListener("hashchange", discordTracker.handleNavigation);
        DiscordPresence.onReady(null);
        detachPlayerTracking();
    },

    handleNavigation: () => {
        navEpoch += 1;
        if (!location.href.includes("#/player")) {
            detachPlayerTracking();
        }
        if (discordTracker._externalPlayerActive) return;
        void discordTracker._checkWatching();
        void discordTracker._checkExploring();
        discordTracker._checkMainMenu();
    },

    _checkWatching: async () => {
        if (!location.href.includes("#/player")) return;
        const myEpoch = navEpoch;
        discordTracker._externalPlayerActive = false;

        if (isEmbeddedMpvEnabled()) {
            await discordTracker._watchEmbeddedMpv(myEpoch);
            return;
        }

        await discordTracker._watchHtml5Fallback(myEpoch);
    },

    _watchEmbeddedMpv: async (myEpoch: number) => {
        detachPlayerTracking();

        const refreshStateAndPush = async () => {
            const playerState = await PlaybackState.getPlayerState();
            if (myEpoch !== navEpoch || !location.href.includes("#/player") || !playerState) return;
            activePlayerState = playerState;

            const mpv = getMpvPlaybackState();
            if (mpv.paused) {
                pushPausedPresence(playerState, mpv.timePos);
            } else {
                pushPlayingPresence(playerState, mpv.timePos, mpv.duration);
            }
        };

        mpvUnsubscribe = subscribeMpvPlayback((event, mpv) => {
            if (myEpoch !== navEpoch || !location.href.includes("#/player") || discordTracker._externalPlayerActive) {
                return;
            }

            if (event === "load") {
                void refreshStateAndPush();
                return;
            }

            if (!activePlayerState) return;

            if (event === "play" || event === "seeked" || event === "duration") {
                if (!mpv.paused && !mpv.ended) {
                    pushPlayingPresence(activePlayerState, mpv.timePos, mpv.duration);
                }
            } else if (event === "pause") {
                if (mpv.paused && !mpv.ended) {
                    pushPausedPresence(activePlayerState, mpv.timePos);
                }
            }
        });

        await refreshStateAndPush();
    },

    _watchHtml5Fallback: async (myEpoch: number) => {
        try {
            await Helpers.waitForElm("video");
            if (myEpoch !== navEpoch || !location.href.includes("#/player")) return;
            const video = document.querySelector<HTMLVideoElement>("video");
            if (!video) return;

            const playerState = await PlaybackState.getPlayerState();
            if (myEpoch !== navEpoch || !location.href.includes("#/player") || !playerState) return;
            activePlayerState = playerState;

            if (activeVideoEl && activeVideoEl !== video) {
                activeVideoEl.onplaying = null;
                activeVideoEl.onpause = null;
                activeVideoEl.onseeked = null;
            }
            activeVideoEl = video;

            video.onplaying = () => {
                if (activePlayerState) {
                    pushPlayingPresence(activePlayerState, video.currentTime, video.duration);
                }
            };
            video.onpause = () => {
                if (activePlayerState && video.paused && !video.ended) {
                    pushPausedPresence(activePlayerState, video.currentTime);
                }
            };
            video.onseeked = () => {
                if (activePlayerState && !video.paused && !video.ended) {
                    pushPlayingPresence(activePlayerState, video.currentTime, video.duration);
                }
            };

            if (!video.paused && !video.ended) {
                pushPlayingPresence(playerState, video.currentTime, video.duration);
            } else {
                pushPausedPresence(playerState, video.currentTime);
            }
        } catch (error) {
            console.error(error);
        }
    },

    _checkExploring: async () => {
        if (!location.href.includes("#/detail")) return;
        const myEpoch = navEpoch;

        // Parse optional item id from #/detail/<type>/<id>[/...] so we wait for the right item
        // straight from Stremio Core instead of depending on brittle detail-page DOM class names.
        const detailMatch = location.hash.match(/^#\/detail\/[^/]+\/([^/?#]+)/);
        let expectedId: string | undefined;
        if (detailMatch?.[1]) {
            try {
                expectedId = decodeURIComponent(detailMatch[1]);
            } catch {
                expectedId = detailMatch[1];
            }
        }

        try {
            const metaDetails = await PlaybackState.getMetaDetails(expectedId);
            if (myEpoch !== navEpoch || !location.href.includes("#/detail") || !metaDetails) return;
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
    },
};
