import { ipcRenderer } from "electron";
import { IPC_CHANNELS } from "../../constants";
import Helpers from "../../utils/Helpers";
import { getLogger } from "../../utils/logger";
import { getHtml5Video, isHtml5VideoPlaying } from "./html5Video";
import { getMpvPlaybackState, subscribeMpvPlayback } from "./mpvPlaybackState";
import { sendShellMessageToMain } from "./mpvShellBridge";

const logger = getLogger("PauseOnMinimize");

/**
 * Stremio Web pauses MPV from a React effect that can run slightly after the window state event.
 * Waiting a moment on restore makes sure its pause can't land after our resume.
 */
const RESUME_DELAY_MS = 50;

interface PlayerBackend {
    /** True if the player is playing, or is loading and about to play. */
    isPlaying(): boolean;
    pause(): void;
    play(): void;
    /** Calls back when something other than our own play() resumes playback. */
    onPlay(listener: () => void): void;
}

// MPV confirms a resume asynchronously. Until it does, its reported state is still the old one.
let mpvResumePending = false;

const mpvBackend: PlayerBackend = {
    isPlaying: () => mpvResumePending || !getMpvPlaybackState().paused,
    // Stremio Web already pauses MPV itself when the window is minimized.
    pause: () => {},
    play: () => {
        mpvResumePending = true;
        sendShellMessageToMain(JSON.stringify({ type: 6, args: ["mpv-set-prop", ["pause", false]] }));
    },
    onPlay: (listener) => {
        subscribeMpvPlayback((event) => {
            if (event !== "play" && event !== "pause") return;
            const isOwnResume = mpvResumePending;
            mpvResumePending = false;
            if (event === "play" && !isOwnResume) listener();
        });
    },
};

// Stremio Web only learns about window state through the shell bridge, which is off for the
// HTML5 player, so both the pause and the resume have to be done here.
const html5Backend: PlayerBackend = {
    isPlaying: () => {
        // Watching in the browser's Picture-in-Picture window is a good reason to minimize this one.
        if (document.pictureInPictureElement) return false;
        const video = getHtml5Video();
        return video !== null && isHtml5VideoPlaying(video);
    },
    pause: () => getHtml5Video()?.pause(), // Also cancels autoplay if it is still loading
    play: () => {
        getHtml5Video()?.play().catch((err) => logger.warn(`Could not resume playback: ${err}`));
    },
    onPlay: (listener) => {
        // Media events don't bubble, but they can be captured. Stremio Web can replace the <video> element.
        document.addEventListener("play", (e) => {
            const video = getHtml5Video();
            if (video && e.target === video && !video.paused) listener();
        }, true);
    },
};

/** Reads Stremio's own "Pause playback when minimized" setting. */
export function isPauseOnMinimizeEnabled(): boolean {
    try {
        return JSON.parse(localStorage.getItem("profile") || "{}")?.settings?.pauseOnMinimize === true;
    } catch {
        return false;
    }
}

/** Changes Stremio's own setting, for the HTML5 player where Stremio Web hides its toggle. */
export async function setPauseOnMinimizeEnabled(enabled: boolean): Promise<void> {
    const result = await Helpers._eval(`(async () => {
        const ctx = await core.getState('ctx');
        await core.dispatch({
            action: 'Ctx',
            args: {
                action: 'UpdateSettings',
                args: { ...ctx.profile.settings, pauseOnMinimize: ${enabled ? "true" : "false"} },
            },
        });
        return { ok: true };
    })()`) as { ok?: boolean; error?: string } | null;
    if (!result?.ok) throw new Error(result?.error || "Could not update Stremio settings");
}

/**
 * Pauses playback while the window is minimized or hidden to the tray, and resumes it once the
 * window is back. Only resumes what the setting paused: a video the user paused stays paused.
 */
export function setupPauseOnMinimize(embeddedMpv: boolean): void {
    const player = embeddedMpv ? mpvBackend : html5Backend;
    let hidden = false;
    let pausedHref: string | null = null; // Player page to resume, or null if there's nothing to resume.
    let resumeTimer: ReturnType<typeof setTimeout> | null = null;

    // Started again while hidden (e.g. with a media key), so whatever happens next is the user's choice.
    player.onPlay(() => { pausedHref = null; });

    ipcRenderer.on(IPC_CHANNELS.WINDOW_HIDDEN_CHANGED, (_event, nextHidden: boolean) => {
        if (nextHidden === hidden) return;
        hidden = nextHidden;

        if (hidden) {
            if (resumeTimer) {
                // Hidden again before the resume happened: it's still paused from last time.
                clearTimeout(resumeTimer);
                resumeTimer = null;
                return;
            }
            pausedHref = null;
            if (!isPauseOnMinimizeEnabled() || !location.hash.startsWith("#/player") || !player.isPlaying()) return;
            pausedHref = location.href;
            player.pause();
            return;
        }

        if (pausedHref === null) return;
        resumeTimer = setTimeout(() => {
            resumeTimer = null;
            const shouldResume = pausedHref === location.href;
            pausedHref = null;
            if (shouldResume) player.play();
        }, RESUME_DELAY_MS);
    });
}
