import { ipcMain, BrowserWindow, dialog, shell } from "electron";
import { createWriteStream, existsSync, mkdirSync, renameSync, statfsSync, statSync, unlinkSync } from "fs";
import { dirname, resolve } from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { getLogger } from "../utils/logger";
import { IPC_CHANNELS } from "../constants";
import type { DownloadedParts, DownloadJob, DownloadMeta, DownloadProgress, DownloadRequest, DownloadState } from "../interfaces/Downloads";
import DownloadLibrary from "../utils/DownloadLibrary";
import { computePartialPreloadBytes } from "../utils/NextEpisodeMatcher";
import { parseTotalSize } from "../utils/PartialMedia";
import { isSameStream } from "../utils/StreamKey";
import TrustedPaths from "../utils/TrustedPaths";
import { importFiles, scanImportable } from "./downloads/downloadImport";
import { baseFolder, downloadsRoot, findFreePath, isFolderAllowed, MEDIA_EXT, requestFolderAccess, resolveTarget, withMediaExtension } from "./downloads/downloadPaths";
import { ACTIVE_OR_PAUSED, readQueue, writeQueue } from "./downloads/downloadQueueFile";
import { extensionFromResponse, librarySource, resolveSource } from "./downloads/downloadSource";
import { countUpTo, downloadTail } from "./downloads/downloadTransfer";

const logger = getLogger("DownloadController");

const PROGRESS_INTERVAL_MS = 500;
// With less than this, playing from the network right away is about as fast.
const MIN_PLAYABLE_PART_BYTES = 4 * 1024 * 1024;
const CONCURRENCY = 2;
const DEFAULT_PRELOAD_FREE_HEADROOM_BYTES = 1_500 * 1024 * 1024;
const MAX_PRELOAD_NON_RANGE_RESTARTS = 3;
// Playlists (HLS and DASH) only list the parts of a video, so saving one doesn't give a playable file.
const PLAYLIST_CONTENT_TYPE_RE = /^(?:(?:application|audio)\/(?:vnd\.apple\.mpegurl|x-mpegurl|mpegurl)|application\/dash\+xml)/i;
const PLAYLIST_ERROR = "This is a live or segmented stream, which can't be downloaded as a file";
const NON_MEDIA_CONTENT_TYPE_RE = /^(?:text\/(?:html|plain|xml)|application\/(?:json|xml|xhtml\+xml))/i;

const jobs = new Map<string, DownloadJob>();
const controllers = new Map<string, AbortController>();
const pausingIds = new Set<string>();
// Jobs that are stopped because the player uses what they downloaded so far, so that has to stay on disk.
const takenOverIds = new Set<string>();
const jobUpdateListeners = new Set<(progress: DownloadProgress) => void>();
let preloadPaused = false;
let shouldRestorePreloadOnlyJobs = true;
let running = 0;
// Files written in this session; showDownload only reveals these (or library entries).
const savedFiles = new Set<string>();

/** The path to save a new download to. With `keepExisting`, one that no file or other download uses. */
function newTarget(job: DownloadJob, path: string, ext: string): string {
    const wanted = withMediaExtension(path, ext);
    if (!job.keepExisting) return wanted;
    return findFreePath(wanted, candidate => [...jobs.values()].some(other => other !== job && other.target === candidate &&
        (ACTIVE_OR_PAUSED.includes(other.state) || other.state === "failed")));
}

function deletePart(job: DownloadJob): void {
    const partPath = job.target ? `${job.target}.part` : null;
    if (!partPath || !existsSync(partPath)) return;
    try {
        unlinkSync(partPath);
    } catch (err) {
        logger.warn(`Could not remove partial file ${partPath}: ${(err as Error).message}`);
    }
}

// ---------- persistence ----------

function isPreloadOnlyJob(job: DownloadRequest): boolean {
    return Boolean(job.isPreload && job.preloadMode === "preload");
}

function persist(): void {
    writeQueue(jobs.values());
}

function restore(): void {
    const saved = readQueue();
    let resumedCount = 0;
    saved.forEach(({ failed, ...job }) => {
        if (isPreloadOnlyJob(job) && !shouldRestorePreloadOnlyJobs) {
            const part = job.target ? `${job.target}.part` : null;
            if (part && existsSync(part)) {
                try { unlinkSync(part); } catch { /* ignore */ }
            }
            return;
        }
        const part = job.target ? `${job.target}.part` : null;
        let received = 0;
        if (part && existsSync(part)) {
            try { received = statSync(part).size; } catch { received = 0; }
        }
        jobs.set(job.id, {
            ...job,
            state: failed ? "failed" : job.userPaused ? "paused" : "queued",
            received,
            total: null,
            sessionResolved: false,
        });
        resumedCount++;
    });
    if (resumedCount !== saved.length) {
        persist();
    }
    if (resumedCount) logger.info(`Resuming ${resumedCount} unfinished download(s)`);
}

// ---------- progress ----------

function progressOf(job: DownloadJob): DownloadProgress {
    return {
        id: job.id,
        name: job.name,
        state: job.state,
        received: job.received,
        total: job.total,
        path: job.parts?.headPath ?? job.target ?? null,
        error: job.error,
        metaId: job.meta?.metaId ?? null,
        season: job.meta?.season ?? null,
        videoId: job.meta?.videoId ?? null,
        isPreload: Boolean(job.isPreload),
        preloadMode: job.preloadMode,
        sourceUrl: job.url ?? job.source?.url ?? null,
        infoHash: job.source?.infoHash ? job.source.infoHash.trim().toLowerCase() : null,
        fileIdx: typeof job.source?.fileIdx === "number" ? job.source.fileIdx : null,
        meta: job.meta ?? null,
        parts: job.parts,
    };
}

function send(job: DownloadJob) {
    const progress = progressOf(job);
    if (!isPreloadOnlyJob(job)) {
        BrowserWindow.getAllWindows().forEach(win => {
            if (!win.isDestroyed()) win.webContents.send(IPC_CHANNELS.DOWNLOAD_PROGRESS, progress);
        });
    }
    for (const listener of jobUpdateListeners) {
        try {
            listener(progress);
        } catch (err) {
            logger.warn(`Download job listener error: ${err}`);
        }
    }
}

function setState(job: DownloadJob, state: DownloadState, error?: string) {
    job.state = state;
    job.error = error;
    persist();
    send(job);
}

// ---------- queue ----------

function pump() {
    for (const job of jobs.values()) {
        if (running >= CONCURRENCY) return;
        if (job.state !== "queued") continue;
        if (job.isPreload && preloadPaused) continue;
        running++;
        run(job).catch((err) => {
            logger.error(`Unexpected download runner error for ${job.id}: ${(err as Error).message}`);
        }).finally(() => {
            running--;
            pump();
        });
    }
}

/**
 * Downloads one job. A partial `.part` file from an earlier attempt (also from before an app
 * restart) is resumed with a Range request when the server supports it.
 */
async function run(job: DownloadJob): Promise<void> {
    const controller = new AbortController();
    controllers.set(job.id, controller);
    let timer: NodeJS.Timeout | null = null;

    try {
        setState(job, "preparing");
        // Creating the folder again when its drive is missing could fill another drive (e.g. an unmounted path on Linux)
        if (job.folder) baseFolder(job.folder);
        // Unfinished downloads saved by older versions may have a target that isn't allowed anymore
        if (job.target && !MEDIA_EXT.test(job.target)) job.target = null;
        if (job.target && !isFolderAllowed(dirname(job.target))) {
            throw new Error(`Download folder not approved: ${job.folder}`);
        }
        const needsTorrentCreate = Boolean(job.source?.infoHash) && !job.sessionResolved;
        if (!job.url || needsTorrentCreate) {
            const { url, ext } = await resolveSource(job, controller.signal);
            job.url = url;
            job.sessionResolved = true;
            if (!job.target && ext) {
                job.target = newTarget(job, resolveTarget(job.relativePath, job.folder), ext);
            }
            persist();
        }

        let target = job.target || resolveTarget(job.relativePath, job.folder);
        mkdirSync(dirname(target), { recursive: true });
        let partPath = `${target}.part`;
        let resumeFrom = 0;
        if (job.target && existsSync(partPath)) {
            try { resumeFrom = statSync(partPath).size; } catch { resumeFrom = 0; }
        }

        // Asking for a range, even if it's all of it, also tells whether the server supports them.
        const asksForRange = resumeFrom > 0 || isPreloadOnlyJob(job);
        let res = await fetch(job.url, {
            signal: controller.signal,
            headers: asksForRange ? { Range: `bytes=${resumeFrom}-` } : {},
        });
        if (res.status === 416 && resumeFrom > 0) {
            const contentRange = res.headers.get("content-range") || "";
            const totalMatch = contentRange.match(/bytes\s+\*\/(\d+)/i);
            const totalBytes = totalMatch ? Number(totalMatch[1]) : NaN;
            if (Number.isFinite(totalBytes) && totalBytes > 0 && resumeFrom === totalBytes) {
                renameSync(partPath, target);
                savedFiles.add(target);
                job.received = totalBytes;
                job.total = totalBytes;
                if (!job.skipLibraryAdd && job.meta?.videoId && job.meta.metaId) DownloadLibrary.add(job.meta, target, librarySource(job));
                logger.info(`Download ${job.id} already complete on disk, promoted ${target}`);
                setState(job, "completed");
                return;
            }
            resumeFrom = 0;
            res = await fetch(job.url, { signal: controller.signal });
        }
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

        const contentType = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (PLAYLIST_CONTENT_TYPE_RE.test(contentType)) {
            try { await res.body.cancel(); } catch { /* ignore */ }
            throw new Error(PLAYLIST_ERROR);
        }
        if (contentType && NON_MEDIA_CONTENT_TYPE_RE.test(contentType)) {
            try { await res.body.cancel(); } catch { /* ignore */ }
            throw new Error(`Unexpected non-media response (${contentType})`);
        }

        if (!job.target) {
            target = newTarget(job, target, extensionFromResponse(res, job.url));
            partPath = `${target}.part`;
            job.target = target;
            persist();
        }

        const resumed = res.status === 206 && resumeFrom > 0;
        if (!resumed && resumeFrom > 0 && res.status === 200) {
            job.rangeRestartCount = (job.rangeRestartCount || 0) + 1;
            if (job.isPreload && job.rangeRestartCount >= MAX_PRELOAD_NON_RANGE_RESTARTS) {
                try { await res.body.cancel(); } catch { /* ignore */ }
                throw new Error("Server does not support resumable Range downloads");
            }
            logger.warn(`Server ignored Range header for ${job.id} (200 OK); restarting from byte 0 (attempt ${job.rangeRestartCount})`);
        }
        const length = Number(res.headers.get("content-length")) || 0;
        const received = resumed ? resumeFrom : 0;
        job.fullSize = parseTotalSize(res.headers.get("content-range")) ?? (length ? length + received : null);
        job.canSeek = res.status === 206 || /bytes/i.test(res.headers.get("accept-ranges") || "");

        let headBytes: number | null = null;
        if (job.partial && isPreloadOnlyJob(job)) {
            if (!job.fullSize || !job.canSeek) {
                try { await res.body.cancel(); } catch { /* ignore */ }
                throw new Error("This source can only be preloaded in full");
            }
            headBytes = computePartialPreloadBytes(job.fullSize, job.partial.seconds, job.partial.durationSec);
        }
        const bytesToGet = headBytes === null ? length : Math.max(headBytes - received, 0);

        if (job.isPreload && length > 0) {
            const headroom = typeof job.minFreeHeadroomBytes === "number" && job.minFreeHeadroomBytes >= 0
                ? job.minFreeHeadroomBytes
                : DEFAULT_PRELOAD_FREE_HEADROOM_BYTES;
            try {
                const stats = statfsSync(dirname(target));
                const freeBytes = stats.bavail * stats.bsize;
                if (freeBytes < bytesToGet + headroom) {
                    try { await res.body.cancel(); } catch { /* ignore */ }
                    throw new Error(`Insufficient disk space for preload (${Math.round(bytesToGet / 1048576)} MiB needed)`);
                }
            } catch (spaceErr) {
                if (spaceErr instanceof Error && spaceErr.message.startsWith("Insufficient disk space")) {
                    throw spaceErr;
                }
            }
        }
        job.received = received;
        job.total = headBytes ?? (length ? length + received : null);
        if (resumed) logger.info(`Resuming ${job.id} from ${resumeFrom} bytes`);

        setState(job, "progressing");
        timer = setInterval(() => send(job), PROGRESS_INTERVAL_MS);

        if (headBytes !== null && bytesToGet === 0) {
            try { await res.body.cancel(); } catch { /* ignore */ }
        } else {
            await pipeline(
                Readable.fromWeb(res.body as any),
                countUpTo(job, headBytes === null ? Infinity : bytesToGet),
                createWriteStream(partPath, { flags: resumed ? "a" : "w" })
            );
        }

        if (headBytes !== null) {
            const downloaded = statSync(partPath).size;
            if (downloaded < headBytes) throw new Error("The connection closed early");
            const tailPath = `${target}.tail`;
            const tailStart = await downloadTail(job, partPath, downloaded, job.fullSize!, tailPath, controller.signal);
            controller.signal.throwIfAborted();
            const headPath = `${target}.head`;
            renameSync(partPath, headPath);
            job.parts = {
                fullSize: job.fullSize!,
                headPath,
                headBytes: downloaded,
                tailPath: tailStart === null ? null : tailPath,
                tailStart,
            };
            logger.info(`Preloaded the first ${Math.round(downloaded / 1048576)} MiB of ${job.id}`);
            setState(job, "completed");
            return;
        }

        controller.signal.throwIfAborted();
        renameSync(partPath, target);
        savedFiles.add(target);
        if (!job.skipLibraryAdd && job.meta?.videoId && job.meta.metaId) DownloadLibrary.add(job.meta, target, librarySource(job));
        logger.info(`Download ${job.id} saved to ${target}`);
        setState(job, "completed");
    } catch (err) {
        if (controller.signal.aborted) {
            if (takenOverIds.delete(job.id)) {
                setState(job, "cancelled");
            } else if (pausingIds.delete(job.id)) {
                if (job.userPaused || (job.isPreload && preloadPaused)) {
                    // Keep partial `.part` file intact so Range resume picks up cleanly after buffering clears.
                    logger.info(`Paused download ${job.id} at ${job.received} bytes`);
                    setState(job, "paused");
                } else {
                    // Resume arrived before the abort unwound; re-queue immediately so finally's pump() restarts it.
                    logger.info(`Re-queueing ${job.id} immediately (unpaused mid-abort at ${job.received} bytes)`);
                    setState(job, "queued");
                }
            } else {
                deletePart(job);
                setState(job, "cancelled");
            }
        } else {
            logger.error(`Download ${job.id} failed: ${(err as Error).message}`);
            setState(job, "failed", (err as Error).message);
        }
    } finally {
        if (timer) clearInterval(timer);
        controllers.delete(job.id);
    }
}

function enqueue(requests: DownloadRequest[]): { id: string; success: boolean; error?: string }[] {
    const results = requests.map(request => {
        const existing = jobs.get(request.id);
        if (existing && ACTIVE_OR_PAUSED.includes(existing.state)) {
            return { id: request.id, success: false, error: "Already downloading" };
        }
        // Also deduplicate by videoId across manual and preload jobs. Only the download manager offers several
        // versions of a video, so there it has to be the same stream.
        const allowsVersions = request.keepExisting && !request.isPreload;
        const reqVideoId = request.meta?.videoId;
        const replacedPreloads: string[] = [];
        if (reqVideoId) {
            for (const other of jobs.values()) {
                if (allowsVersions && !isSameStream(request.source, other.source)) continue;
                if (other.id !== request.id && other.meta?.videoId === reqVideoId && ACTIVE_OR_PAUSED.includes(other.state)) {
                    // Temporary preloads aren't in the download list, so they can't stand in for a real download.
                    if (isPreloadOnlyJob(other) && !request.isPreload) {
                        replacedPreloads.push(other.id);
                        continue;
                    }
                    return { id: request.id, success: false, error: "Already downloading" };
                }
            }
        }
        try {
            // Validate early so a bad folder is reported to the caller instead of as a failed download.
            resolveTarget(request.relativePath, request.folder);
        } catch (err) {
            return { id: request.id, success: false, error: (err as Error).message };
        }
        replacedPreloads.forEach(cancel);
        // Its partial file may come from another source, which must not be continued with this one.
        if (existing?.state === "failed" && request.keepExisting) deletePart(existing);
        const initialState: DownloadState = request.isPreload && preloadPaused ? "paused" : "queued";
        const job: DownloadJob = {
            ...request,
            state: initialState,
            received: 0,
            total: null,
            url: null,
            target: null,
            userPaused: false,
            sessionResolved: false,
        };
        jobs.delete(request.id); // re-insert at the end of the queue
        jobs.set(request.id, job);
        send(job);
        return { id: request.id, success: true };
    });
    persist();
    pump();
    return results;
}

function retry(id: string): boolean {
    const job = jobs.get(id);
    if (!job || job.state !== "failed") return false;
    job.url = null; // resolve the source again; keep the target so a .part is resumed
    job.received = 0;
    job.total = null;
    jobs.delete(id);
    jobs.set(id, job);
    setState(job, "queued");
    pump();
    return true;
}

/** Stops a download but keeps what it has so far, also across restarts, until the user resumes it. */
function pause(id: string): boolean {
    const job = jobs.get(id);
    if (!job || job.userPaused || !ACTIVE_OR_PAUSED.includes(job.state)) return false;
    job.userPaused = true;
    const controller = controllers.get(id);
    if (controller) {
        pausingIds.add(id);
        controller.abort();
    } else {
        setState(job, "paused");
    }
    return true;
}

function resume(id: string): boolean {
    const job = jobs.get(id);
    if (!job?.userPaused || !ACTIVE_OR_PAUSED.includes(job.state)) return false;
    job.userPaused = false;
    // Otherwise it's still stopping, and queues itself again once it has.
    if (job.state === "paused" && !(job.isPreload && preloadPaused)) {
        setState(job, "queued");
        pump();
    }
    return true;
}

/** Takes a failed download off the list and deletes what it had downloaded. */
function removeFailed(id: string): boolean {
    const job = jobs.get(id);
    if (!job || job.state !== "failed") return false;
    deletePart(job);
    jobs.delete(id);
    persist();
    return true;
}

function cancel(id: string): boolean {
    const job = jobs.get(id);
    if (!job || !ACTIVE_OR_PAUSED.includes(job.state)) return false;
    pausingIds.delete(id);
    const controller = controllers.get(id);
    if (controller) {
        controller.abort();
    } else {
        deletePart(job);
        setState(job, "cancelled"); // still waiting in the queue or paused
    }
    return true;
}

/**
 * Stops a preload that's still running and returns what it downloaded so far, for the player to start with.
 * Returns null, and changes nothing, if that isn't enough or if the rest can't be loaded separately.
 */
function takeOverPreload(id: string): DownloadedParts | null {
    const job = jobs.get(id);
    if (!job || !isPreloadOnlyJob(job) || !ACTIVE_OR_PAUSED.includes(job.state)) return null;
    if (!job.target || !job.fullSize || !job.canSeek) return null;
    const headPath = `${job.target}.part`;
    let headBytes = 0;
    try { headBytes = statSync(headPath).size; } catch { /* not started yet */ }
    if (headBytes < MIN_PLAYABLE_PART_BYTES) return null;

    const controller = controllers.get(id);
    if (controller) {
        pausingIds.delete(id);
        takenOverIds.add(id);
        controller.abort();
    } else {
        setState(job, "cancelled");
    }
    return { fullSize: job.fullSize, headPath, headBytes, tailPath: null, tailStart: null };
}

function pausePreloadDownloads(): void {
    preloadPaused = true;
    for (const job of jobs.values()) {
        if (!job.isPreload) continue;
        if (job.state === "queued") {
            setState(job, "paused");
        } else if (job.state === "preparing" || job.state === "progressing") {
            const controller = controllers.get(job.id);
            if (controller) {
                pausingIds.add(job.id);
                controller.abort();
            }
        }
    }
}

function resumePreloadDownloads(): void {
    preloadPaused = false;
    let resumedAny = false;
    for (const job of jobs.values()) {
        if (!job.isPreload || job.userPaused) continue;
        if (job.state === "paused") {
            setState(job, "queued");
            resumedAny = true;
        }
    }
    if (resumedAny) {
        pump();
    }
}

function cancelPreloadJobs(onlyPreloadMode = false): void {
    for (const job of jobs.values()) {
        if (!job.isPreload) continue;
        if (onlyPreloadMode && job.preloadMode !== "preload") continue;
        if (ACTIVE_OR_PAUSED.includes(job.state)) {
            cancel(job.id);
        }
    }
}

function hasActiveJobForVideoId(videoId: string): DownloadProgress | null {
    if (!videoId) return null;
    for (const job of jobs.values()) {
        if (job.meta?.videoId === videoId && ACTIVE_OR_PAUSED.includes(job.state)) {
            return progressOf(job);
        }
    }
    return null;
}

function getActivePartPaths(): Set<string> {
    const out = new Set<string>();
    for (const job of jobs.values()) {
        if (ACTIVE_OR_PAUSED.includes(job.state) && job.target) {
            out.add(`${job.target}.part`);
            out.add(`${job.target}.tail`);
        }
    }
    return out;
}

export const downloadController = {
    setRestorePreloadOnlyJobs: (allow: boolean) => {
        shouldRestorePreloadOnlyJobs = Boolean(allow);
    },
    enqueueRequests: (requests: DownloadRequest[]) => enqueue(requests),
    cancelJob: (id: string) => cancel(id),
    pauseJob: pause,
    resumeJob: resume,
    removeFailedJob: removeFailed,
    takeOverPreload,
    pausePreloadDownloads,
    resumePreloadDownloads,
    cancelPreloadJobs,
    hasActiveJobForVideoId,
    getActivePreloadJobs: (): DownloadProgress[] =>
        [...jobs.values()]
            .filter(j => j.isPreload && ACTIVE_OR_PAUSED.includes(j.state))
            .map(progressOf),
    getActivePartPaths,
    getJobById: (id: string): DownloadProgress | null => {
        const job = jobs.get(id);
        return job ? progressOf(job) : null;
    },
    onJobUpdate: (cb: (progress: DownloadProgress) => void): (() => void) => {
        jobUpdateListeners.add(cb);
        return () => jobUpdateListeners.delete(cb);
    },
    getDiskSpace: (folder?: string | null): { free: number; total: number } | null => {
        try {
            const stats = statfsSync(baseFolder(folder));
            return { free: stats.bavail * stats.bsize, total: stats.blocks * stats.bsize };
        } catch {
            return null;
        }
    },
    initIPC: () => {
        restore();
        pump();

        ipcMain.handle(IPC_CHANNELS.ENQUEUE_DOWNLOADS, async (event, requests: DownloadRequest[]) => {
            await requestFolderAccess(requests.map(r => r.folder), event.sender);
            return enqueue(requests);
        });
        // Running, queued, paused and failed downloads (excluding silent preload-only jobs).
        // Finished ones are reported by the library, which also knows when a file was deleted afterwards.
        ipcMain.handle(IPC_CHANNELS.GET_DOWNLOADS, () =>
            [...jobs.values()]
                .filter(j => !isPreloadOnlyJob(j) && (ACTIVE_OR_PAUSED.includes(j.state) || j.state === "failed"))
                .map(progressOf));
        ipcMain.handle(IPC_CHANNELS.CANCEL_DOWNLOAD, (_, id: string) => cancel(id));
        ipcMain.handle(IPC_CHANNELS.PAUSE_DOWNLOAD, (_, id: string) => pause(id));
        ipcMain.handle(IPC_CHANNELS.RESUME_DOWNLOAD, (_, id: string) => resume(id));
        ipcMain.handle(IPC_CHANNELS.REMOVE_FAILED_DOWNLOAD, (_, id: string) => removeFailed(id));
        ipcMain.handle(IPC_CHANNELS.RETRY_DOWNLOAD, async (event, id: string) => {
            await requestFolderAccess([jobs.get(id)?.folder], event.sender);
            return retry(id);
        });
        ipcMain.handle(IPC_CHANNELS.GET_ALL_DOWNLOADED, () => DownloadLibrary.listAll());
        ipcMain.handle(IPC_CHANNELS.SCAN_IMPORTABLE, (_, folders: (string | null)[]) => scanImportable(folders));
        ipcMain.handle(IPC_CHANNELS.IMPORT_DOWNLOADED, (_, items: { path: string; meta: DownloadMeta }[], folders: (string | null)[]) =>
            importFiles(items, folders));
        ipcMain.handle(IPC_CHANNELS.GET_DISK_SPACE, (_, folder?: string | null) => {
            try {
                const stats = statfsSync(baseFolder(folder));
                return { free: stats.bavail * stats.bsize, total: stats.blocks * stats.bsize };
            } catch (err) {
                return null;
            }
        });

        ipcMain.handle(IPC_CHANNELS.SHOW_DOWNLOAD, (_, path: string) => {
            const target = resolve(path);
            if ((!savedFiles.has(target) && !DownloadLibrary.has(target)) || !existsSync(target)) return false;
            shell.showItemInFolder(target);
            return true;
        });

        ipcMain.handle(IPC_CHANNELS.CHOOSE_DOWNLOAD_FOLDER, async (event, current?: string | null) => {
            const win = BrowserWindow.fromWebContents(event.sender);
            const options: Electron.OpenDialogOptions = {
                title: "Choose download folder",
                defaultPath: current && isFolderAllowed(current) && existsSync(current) ? current : downloadsRoot(),
                properties: ["openDirectory", "createDirectory"],
            };
            const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
            if (result.canceled || !result.filePaths.length) return null;
            TrustedPaths.trustDownloadFolder(result.filePaths[0]);
            return result.filePaths[0];
        });

        ipcMain.handle(IPC_CHANNELS.GET_DOWNLOADED, (_, metaId: string) => DownloadLibrary.list(metaId));
        ipcMain.handle(IPC_CHANNELS.DELETE_DOWNLOADED, (_, videoId: string, token?: string | null) => DownloadLibrary.remove(videoId, token));
        ipcMain.handle(IPC_CHANNELS.GET_LIBRARY_SERVER_URL, () => DownloadLibrary.serverUrl());

        ipcMain.handle(IPC_CHANNELS.GET_DOWNLOADS_PATH, () => downloadsRoot());
    },
};
