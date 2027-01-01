import { ipcMain } from "electron";
import { IPC_CHANNELS } from "../constants";
import type { TorrentRef } from "../interfaces/Downloads";
import { getLogger } from "../utils/logger";
import { isLocalServerUrl } from "../utils/StreamDownload";
import { downloadController } from "./downloadController";

const logger = getLogger("ClosedTorrentController");

/** Lets the player disconnect and the next one start first, and lets cancelled preloads finish. */
const STOP_DELAY_MS = 1500;
const REQUEST_TIMEOUT_MS = 5000;
/** How long a video that's opening can take until it's known which torrent it plays. */
const OPENING_TIMEOUT_MS = 10_000;

let playing: TorrentRef | null = null;
let openingUntil = 0;
const pendingStops = new Map<string, NodeJS.Timeout>();
/** Torrents opened in an external player. There's no reliable way to know when those are done with one. */
const openedExternally = new Set<string>();

function parseTorrent(value: unknown): TorrentRef | null {
    const { infoHash, serverUrl } = (value ?? {}) as Partial<Record<keyof TorrentRef, unknown>>;
    if (typeof infoHash !== "string" || !/^[a-f0-9]{40}$/i.test(infoHash)) return null;
    // A server on another device may be playing the torrent for someone else
    if (!isLocalServerUrl(serverUrl)) return null;
    return { infoHash: infoHash.toLowerCase(), serverUrl: new URL(serverUrl).origin };
}

async function stopTorrent({ infoHash, serverUrl }: TorrentRef): Promise<void> {
    if (playing?.infoHash === infoHash || openedExternally.has(infoHash) || downloadController.isDownloadingTorrent(infoHash)) return;
    try {
        const res = await fetch(`${serverUrl}/${infoHash}/remove`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        logger.info(`Stopped downloading the closed torrent ${infoHash}`);
    } catch (err) {
        // The server also drops it by itself, a few minutes after it was last used
        logger.warn(`Could not stop the closed torrent ${infoHash}: ${err}`);
    }
}

function scheduleStop(torrent: TorrentRef): void {
    clearTimeout(pendingStops.get(torrent.infoHash));
    pendingStops.set(torrent.infoHash, setTimeout(() => {
        // The video that's opening may be from this torrent, for example if the user closed it and opened it again
        if (Date.now() < openingUntil) return scheduleStop(torrent);
        pendingStops.delete(torrent.infoHash);
        void stopTorrent(torrent);
    }, STOP_DELAY_MS));
}

/**
 * The streaming server keeps downloading a torrent for a while after its video was closed.
 * This tells it to stop right away, unless something else still needs the torrent.
 */
export const closedTorrentController = {
    initIPC: (): void => {
        ipcMain.on(IPC_CHANNELS.PLAYER_OPENING, () => closedTorrentController.setOpening());
        ipcMain.on(IPC_CHANNELS.PLAYING_TORRENT_CHANGED, (_, torrent: unknown, stopPrevious: unknown) => {
            closedTorrentController.setPlaying(torrent, stopPrevious === true);
        });
    },

    /** Call this when a video opens, before it's known what it plays. Nothing is stopped until `setPlaying` is called. */
    setOpening: (): void => {
        openingUntil = Date.now() + OPENING_TIMEOUT_MS;
    },

    setPlaying: (value: unknown, stopPrevious: boolean): void => {
        const previous = playing;
        playing = parseTorrent(value);
        openingUntil = 0;
        if (playing) {
            clearTimeout(pendingStops.get(playing.infoHash));
            pendingStops.delete(playing.infoHash);
        }
        if (!previous || !stopPrevious || previous.infoHash === playing?.infoHash) return;
        scheduleStop(previous);
    },

    /** Call this with the link, or the playlist with links, that an external player gets. */
    keepForExternalPlayer: (linkOrPlaylist: string): void => {
        for (const [, infoHash] of linkOrPlaylist.matchAll(/(?<![a-f0-9])([a-f0-9]{40})(?![a-f0-9])/gi)) {
            openedExternally.add(infoHash.toLowerCase());
        }
    },
};
