import { createSilentWav } from "../../utils/SilentAudio";
import { getLogger } from "../../utils/logger";
import { getMpvPlaybackState, MpvPlaybackSnapshot, subscribeMpvPlayback } from "./mpvPlaybackState";
import { sendShellMessageToMain } from "./mpvShellBridge";

const logger = getLogger("MediaSession");

/** Chromium ignores media of 5 seconds or less when picking what to show in the system's media controls. */
const SILENCE_SECONDS = 10;
/** How far the position shown by the system may be off (e.g. after buffering) before it's corrected. */
const MAX_DRIFT_SECONDS = 2;

let silentAudio: HTMLAudioElement | null = null;
let active = false;
let reported = { position: 0, speed: 1, paused: true, at: 0 };

function getSilentAudio(): HTMLAudioElement {
    if (!silentAudio) {
        // Never added to the page, so plugins looking for media elements won't find it.
        silentAudio = new Audio(URL.createObjectURL(new Blob([createSilentWav(SILENCE_SECONDS)], { type: "audio/wav" })));
        silentAudio.loop = true;
    }
    return silentAudio;
}

function reportPosition(state: Readonly<MpvPlaybackSnapshot>): void {
    // Without a known duration (live streams), Chromium would show the length of the silent audio instead.
    const duration = state.duration > 0 ? state.duration : Infinity;
    const position = Math.min(state.timePos, duration);
    reported = { position, speed: state.speed, paused: state.paused, at: performance.now() };
    try {
        navigator.mediaSession.setPositionState({ duration, position, playbackRate: state.speed });
    } catch (err) {
        logger.warn(`Could not update the media position: ${err}`);
    }
}

function hasDrifted(state: Readonly<MpvPlaybackSnapshot>): boolean {
    const elapsed = reported.paused ? 0 : ((performance.now() - reported.at) / 1000) * reported.speed;
    return Math.abs(state.timePos - (reported.position + elapsed)) > MAX_DRIFT_SECONDS;
}

function syncPlayback(state: Readonly<MpvPlaybackSnapshot>): void {
    const audio = getSilentAudio();
    if (state.paused) {
        audio.pause();
    } else {
        audio.play().catch((err) => {
            // Paused or stopped again before it could start
            if (err?.name !== "AbortError") logger.warn(`Could not start the media session: ${err}`);
        });
    }
    reportPosition(state);
}

function start(state: Readonly<MpvPlaybackSnapshot>): void {
    if (!active) {
        active = true;
        navigator.mediaSession.setActionHandler("seekto", ({ seekTime }) => {
            if (typeof seekTime !== "number") return;
            sendShellMessageToMain(JSON.stringify({ type: 6, args: ["mpv-command", ["seek", String(seekTime), "absolute"]] }));
        });
    }
    syncPlayback(state);
}

function stop(): void {
    if (!active) return;
    active = false;
    navigator.mediaSession.setActionHandler("seekto", null);
    navigator.mediaSession.setPositionState();
    if (silentAudio) {
        // Pausing alone would leave the app listed in Now Playing.
        const { src } = silentAudio;
        silentAudio.removeAttribute("src");
        silentAudio.load();
        URL.revokeObjectURL(src);
        silentAudio = null;
    }
}

/**
 * Shows embedded MPV playback in the system's media controls (Now Playing on macOS, SMTC on Windows,
 * MPRIS on Linux) and makes media keys and headphone buttons work. Stremio Web already sets the
 * title, artwork and play/pause/next handlers through navigator.mediaSession, but Chromium only
 * passes them on to the system while one of its own media elements plays sound. MPV plays outside
 * of Chromium, so a silent audio element follows its playback instead.
 */
export function setupMediaSession(): void {
    subscribeMpvPlayback((event, state) => {
        if (event === "load") {
            start(state);
        } else if (event === "ended") {
            stop();
        } else if (!active) {
            return;
        } else if (event === "play" || event === "pause") {
            syncPlayback(state);
        } else if (event === "duration" || event === "seeked" || event === "ratechange") {
            reportPosition(state);
        } else if (event === "timeupdate" && hasDrifted(state)) {
            reportPosition(state);
        }
    });

    const state = getMpvPlaybackState();
    if (state.path) start(state);
}
