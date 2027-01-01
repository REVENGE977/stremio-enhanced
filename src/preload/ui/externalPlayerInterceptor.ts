import { ipcRenderer } from 'electron';
import { IPC_CHANNELS, PLAYER_PATH_STORAGE_KEY } from '../../constants';
import { externalPlayerAPI } from '../api/externalPlayer';
import { mpvPlayerAPI } from '../api/mpvPlayer';
import { type ExternalPlayer } from '../../interfaces/ExternalPlayerTypes';
import PlaybackState from '../../utils/PlaybackState';
import Helpers from '../../utils/Helpers';
import { getLogger } from '../../utils/logger';
import { discordTracker } from '../ui/discordTracker';
import { getExternalPlayerChoice, loadExternalPlayerChoice, resolveExternalPlayer } from './externalPlayerChoice';

const logger = getLogger("ExternalPlayerInterceptor");

let isLaunching = false;
let lastLaunchTime = 0;
const LAUNCH_COOLDOWN = 3000;

interface SavedExternalPlaybackContext {
    selected: unknown;
    runtimeSeconds?: number;
    savedDurationMs?: number;
}

let activeExternalContext: SavedExternalPlaybackContext | null = null;
let syncListenerRegistered = false;

function parseRuntimeSeconds(runtime: string | undefined): number | undefined {
    if (!runtime) return undefined;
    const match = runtime.match(/(\d+)/);
    return match ? parseInt(match[1], 10) * 60 : undefined;
}

async function syncProgressToStremio(positionSec: number, durationSec: number | null, ctx: SavedExternalPlaybackContext): Promise<void> {
    if (!ctx.selected) {
        logger.warn("No saved player selection context available to sync watch progress.");
        return;
    }

    const timeMs = Math.max(0, Math.round(positionSec * 1000));
    let durationMs = durationSec && durationSec > 0 ? Math.round(durationSec * 1000) : 0;
    if (durationMs <= 0 && ctx.savedDurationMs && ctx.savedDurationMs > 0) {
        durationMs = ctx.savedDurationMs;
    }
    if (durationMs <= 0 && ctx.runtimeSeconds && ctx.runtimeSeconds > 0) {
        durationMs = ctx.runtimeSeconds * 1000;
    }
    if (durationMs <= 0) {
        // Fallback so Stremio Core accepts TimeChanged even if duration was unknown
        durationMs = Math.max(timeMs + 60_000, 3_600_000);
    }

    const isCompleted = durationMs > 0 && timeMs / durationMs >= 0.9;
    const selectedJson = JSON.stringify(ctx.selected);

    try {
        await Helpers._eval(`
            (async () => {
                const selected = ${selectedJson};
                core.dispatch({
                    action: 'Load',
                    args: {
                        model: 'Player',
                        args: selected
                    }
                });
                await new Promise(r => setTimeout(r, 350));
                core.dispatch({
                    action: 'Player',
                    args: {
                        action: 'TimeChanged',
                        args: {
                            time: ${timeMs},
                            duration: ${durationMs},
                            device: 'stremio-enhanced'
                        }
                    }
                });
                ${isCompleted ? `
                core.dispatch({
                    action: 'Player',
                    args: {
                        action: 'Ended'
                    }
                });` : ''}
                await new Promise(r => setTimeout(r, 150));
                core.dispatch({ action: 'Unload' }, 'player');
            })()
        `);

        logger.info(`Synced external player progress to Stremio: ${Helpers.formatTime(positionSec)} / ${Helpers.formatTime(durationMs / 1000)}`);
        Helpers.createToast(
            "extPlayerSync",
            "Watch Progress Synced",
            `Saved position: ${Helpers.formatTime(positionSec)}`,
            "success"
        );
    } catch (err) {
        logger.error(`Failed to sync external player progress to Stremio: ${err}`);
    }
}

export function initExternalPlayerSync(): void {
    if (syncListenerRegistered) return;
    syncListenerRegistered = true;

    void loadExternalPlayerChoice();
    ipcRenderer.on(
        IPC_CHANNELS.EXTERNAL_PLAYER_CLOSED,
        async (_, payload?: { player?: string; position?: number | null; duration?: number | null }) => {
            const ctx = activeExternalContext;
            activeExternalContext = null;

            if (!ctx || !payload) return;
            const pos = typeof payload.position === 'number' && Number.isFinite(payload.position) ? payload.position : null;
            const dur = typeof payload.duration === 'number' && Number.isFinite(payload.duration) ? payload.duration : null;

            if (pos !== null && pos > 5) {
                await syncProgressToStremio(pos, dur, ctx);
            }
        }
    );
}

export function checkExternalPlayer(): void {
    if (isLaunching) return;
    if (Date.now() - lastLaunchTime < LAUNCH_COOLDOWN) return;
    if (getExternalPlayerChoice() === 'disabled' || !location.href.includes('#/player')) return;

    isLaunching = true; // Set this before waiting for anything, so that a second call can't launch the player again
    resolveExternalPlayer()
        .then(async (player) => {
            if (player !== 'disabled' && location.href.includes('#/player')) await launchExternal(player);
        })
        .catch((err) => logger.error(`Failed to open the external player: ${err}`))
        .finally(() => { isLaunching = false; });
}

/** Older versions kept custom player paths in localStorage. Hand them to the main process, which asks the user once. */
async function migrateLegacyPlayerPath(player: ExternalPlayer): Promise<void> {
    const storageKey = PLAYER_PATH_STORAGE_KEY[player];
    const legacyPath = storageKey ? localStorage.getItem(storageKey) : null;
    if (!legacyPath) return;

    localStorage.removeItem(storageKey);
    const saved = await externalPlayerAPI.getCustomPlayerPaths();
    if (saved[player as keyof typeof saved]) return;

    const result = await externalPlayerAPI.setCustomPlayerPath(player, legacyPath);
    if (result.status === "invalid") {
        Helpers.createToast("extPlayerPath", "External Player", "Your custom player path can't be used anymore. Set it again in settings.", "fail");
    }
}

async function launchExternal(player: ExternalPlayer): Promise<void> {
    lastLaunchTime = Date.now();
    initExternalPlayerSync();
    logger.info(`External player interceptor triggered for ${player}`);

    const playerState = await PlaybackState.getPlayerState();
    if (!playerState?.stream?.content?.url) {
        logger.error("Could not retrieve stream URL for external player.");
        Helpers.createToast("extPlayerError", "External Player", "Could not get stream URL.", "fail");
        return;
    }

    // Use Stremio's player selection & libraryItem captured in the same core.getState("player") call
    const savedOffsetMs = playerState.libraryItem?.state?.timeOffset ?? 0;
    const savedDurationMs = playerState.libraryItem?.state?.duration ?? 0;
    const startTimeSec =
        savedOffsetMs > 5000 && (savedDurationMs <= 0 || savedOffsetMs / savedDurationMs < 0.9)
            ? savedOffsetMs / 1000
            : undefined;

    activeExternalContext = {
        selected: playerState.selected ?? null,
        runtimeSeconds: parseRuntimeSeconds(playerState.metaDetails?.runtime),
        savedDurationMs: savedDurationMs > 0 ? savedDurationMs : undefined,
    };

    const streamUrl = playerState.stream.content.url;
    const streamSubs = playerState.stream.content.subtitles || [];
    const externalSubs = playerState.subtitles || [];
    const allSubs = [...streamSubs, ...externalSubs];

    // Prioritize the user's preferred subtitle language from Stremio profile so external players
    // like VLC load it as the primary --sub-file track.
    let prefLang = '';
    try {
        const profile = JSON.parse(localStorage.getItem('profile') || '{}');
        prefLang = String(profile?.settings?.subtitlesLanguage || '').toLowerCase();
    } catch {
        // Ignore profile parse errors
    }
    if (prefLang && allSubs.length > 1) {
        const pref2 = prefLang.slice(0, 2);
        allSubs.sort((a, b) => {
            const aLang = String(a?.lang || '').toLowerCase();
            const bLang = String(b?.lang || '').toLowerCase();
            const aScore = aLang === prefLang ? 2 : (aLang.startsWith(pref2) ? 1 : 0);
            const bScore = bLang === prefLang ? 2 : (bLang.startsWith(pref2) ? 1 : 0);
            return bScore - aScore;
        });
    }

    logger.info(`Launching ${player} with stream URL: ${streamUrl}`);

    discordTracker.lastPlayerState = playerState;
    discordTracker._externalPlayerActive = true;

    await migrateLegacyPlayerPath(player);

    const result = await externalPlayerAPI.launchExternalPlayer(
        player,
        streamUrl,
        allSubs,
        startTimeSec
    );

    if (result.success) {
        mpvPlayerAPI.stop();
        history.back();
        const displayName = player === 'potplayer' ? 'PotPlayer' : player.toUpperCase();
        Helpers.createToast("extPlayerLaunch", "External Player", `Opening stream in ${displayName}...`, "success");
    } else {
        discordTracker._externalPlayerActive = false;
        activeExternalContext = null;
        Helpers.createToast("extPlayerError", "External Player", result.error ?? "Failed to launch player.", "fail");
    }
}
