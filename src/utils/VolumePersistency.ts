import Helpers from "./Helpers";
import { getLogger } from "./logger";
import { isEmbeddedMpvEnabled, sendShellMessageToMain } from "../preload/ui/mpvShellBridge";
import { subscribeMpvPlayback } from "../preload/ui/mpvPlaybackState";

const logger = getLogger("VolumePersistency");
const VOLUME_KEY = "stremio_enhanced_volume_state";

interface SavedVolumeState {
    volume?: number; // 0..1
    muted?: boolean;
}

function readSavedVolume(): SavedVolumeState | null {
    try {
        const raw = localStorage.getItem(VOLUME_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as SavedVolumeState;
        return parsed && typeof parsed === "object" ? parsed : null;
    } catch (e) {
        logger.error(`Error reading saved volume: ${e}`);
        return null;
    }
}

function saveVolumeState(volume01: number, muted: boolean): void {
    try {
        localStorage.setItem(VOLUME_KEY, JSON.stringify({ volume: volume01, muted }));
    } catch {
        // Ignore storage errors
    }
}

function sendMpvProp(name: string, value: unknown): void {
    sendShellMessageToMain(JSON.stringify({
        type: 6,
        args: ["mpv-set-prop", [name, value]],
    }));
}

class VolumePersistency {
    private static mpvInitialized = false;
    private static mpvRestored = false;
    private static restoreTimer: ReturnType<typeof setTimeout> | null = null;

    /**
     * Subscribes directly to MPV volume/mute updates (zero <video> DOM scraping).
     * Ignores pre-restore startup/default volume notifications so saved volume is never clobbered,
     * then restores saved volume/mute once on first stream load after a brief settle window so
     * Stremio Web's initial default volume handshake does not overwrite the user's saved level.
     */
    public static initMpv(): void {
        if (this.mpvInitialized || !isEmbeddedMpvEnabled()) return;
        this.mpvInitialized = true;

        subscribeMpvPlayback((event, mpv) => {
            if (event === "load" && !this.mpvRestored) {
                const saved = readSavedVolume();
                if (!saved) {
                    this.mpvRestored = true;
                    return;
                }

                if (this.restoreTimer) clearTimeout(this.restoreTimer);
                this.restoreTimer = setTimeout(() => {
                    this.restoreTimer = null;
                    if (this.mpvRestored) return;

                    if (typeof saved.volume === "number" && saved.volume >= 0 && saved.volume <= 1) {
                        sendMpvProp("volume", Math.round(saved.volume * 100));
                    }
                    if (typeof saved.muted === "boolean") {
                        sendMpvProp("mute", saved.muted ? "yes" : "no");
                    }
                    this.mpvRestored = true;
                    logger.info(`Restored MPV volume to ${saved.volume}, muted: ${saved.muted}`);
                }, 250);
                return;
            }

            if (event === "volume") {
                if (!this.mpvRestored) return;
                if (mpv.volume === null && mpv.muted === null) return;
                const prev = readSavedVolume();
                const vol01 = mpv.volume !== null
                    ? Math.max(0, Math.min(1, mpv.volume / 100))
                    : (typeof prev?.volume === "number" ? prev.volume : 1);
                const muted = mpv.muted !== null
                    ? mpv.muted
                    : Boolean(prev?.muted);
                saveVolumeState(vol01, muted);
            }
        });
    }

    public static async checkWatching() {
        if (isEmbeddedMpvEnabled()) {
            this.initMpv();
            return;
        }

        if (!location.href.includes("#/player")) {
            return;
        }

        try {
            await Helpers.waitForElm("video");
        } catch {
            return;
        }
        const video = document.querySelector("video") as HTMLVideoElement;
        if (!video) return;

        if (video.dataset.volumePersisted === "true") {
            return;
        }
        video.dataset.volumePersisted = "true";

        const saved = readSavedVolume();
        if (saved) {
            if (typeof saved.volume === "number" && saved.volume >= 0 && saved.volume <= 1) {
                video.volume = saved.volume;
            }
            if (typeof saved.muted === "boolean") {
                video.muted = saved.muted;
            }
            logger.info(`Restored volume to ${saved.volume}, muted: ${saved.muted}`);
        }

        video.addEventListener("volumechange", () => {
            saveVolumeState(video.volume, video.muted);
        });
    }
}

export default VolumePersistency;
