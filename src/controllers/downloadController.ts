import { app, ipcMain, BrowserWindow, dialog, shell } from "electron";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statfsSync, statSync, unlinkSync, writeFileSync } from "fs";
import { dirname, join, relative, resolve, extname, isAbsolute } from "path";
import { homedir } from "os";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { getLogger } from "../utils/logger";
import { IPC_CHANNELS } from "../constants";
import DownloadLibrary, { DownloadMeta } from "../utils/DownloadLibrary";
import { computePartialPreloadBytes } from "../utils/NextEpisodeMatcher";
import { findTailStart, parseTotalSize } from "../utils/PartialMedia";
import TrustedPaths, { isInsideOrEqual, isPresentablePath } from "../utils/TrustedPaths";

const logger = getLogger("DownloadController");

export type DownloadState = "queued" | "preparing" | "progressing" | "paused" | "completed" | "failed" | "cancelled";

/** What to download, as given by the plugin. Torrents are fetched through Stremio's streaming server. */
export interface DownloadSource {
    url?: string | null;
    infoHash?: string | null;
    fileIdx?: number | null;
    sources?: string[] | null;
    filename?: string | null;
}

export interface DownloadRequest {
    id: string;
    name: string;
    source: DownloadSource;
    relativePath: string;        // folder/name, without extension
    folder?: string | null;      // custom base folder; default downloads folder when empty
    serverUrl?: string | null;   // streaming server, for torrents
    meta?: DownloadMeta | null;  // recorded in the library when finished
    isPreload?: boolean;
    preloadMode?: "preload" | "keep";
    skipLibraryAdd?: boolean;
    minFreeHeadroomBytes?: number;
    /** Only download about this much of the start. For preloads that aren't kept. */
    partial?: { seconds: number; durationSec: number | null } | null;
}

/** The parts of a video that are on disk. */
export interface DownloadedParts {
    fullSize: number;
    headPath: string;
    headBytes: number;
    tailPath: string | null;
    tailStart: number | null;
}

interface DownloadJob extends DownloadRequest {
    state: DownloadState;
    received: number;
    total: number | null;
    error?: string;
    url?: string | null;         // resolved http URL
    target?: string | null;      // resolved file path, with extension
    sessionResolved?: boolean;   // non-persisted: ensures torrent /create runs once per session after restart
    rangeRestartCount?: number;  // non-persisted: guards against infinite non-Range 200 OK restart loops
    fullSize?: number | null;    // non-persisted: size of the whole file, once the server told it
    canSeek?: boolean;           // non-persisted: whether the server can send any part of the file
    parts?: DownloadedParts;     // non-persisted: set when a partial download is finished
}

export interface DownloadProgress {
    id: string;
    name: string;
    state: DownloadState;
    received: number;
    total: number | null;
    path: string | null;
    error?: string;
    metaId: string | null;
    season: number | null;
    videoId?: string | null;
    isPreload?: boolean;
    preloadMode?: "preload" | "keep";
    sourceUrl?: string | null;
    infoHash?: string | null;
    fileIdx?: number | null;
    meta?: DownloadMeta | null;
    parts?: DownloadedParts;
}

const PROGRESS_INTERVAL_MS = 500;
// With less than this, playing from the network right away is about as fast.
const MIN_PLAYABLE_PART_BYTES = 4 * 1024 * 1024;
const CONCURRENCY = 2;
const SERVER_WAIT_MS = 120_000;
const SERVER_RETRY_MS = 3_000;
const DEFAULT_PRELOAD_FREE_HEADROOM_BYTES = 1_500 * 1024 * 1024;
const MAX_PRELOAD_NON_RANGE_RESTARTS = 3;
const VIDEO_EXT = /\.(mkv|mp4|avi|webm|mov|m4v|ts|wmv|flv)$/i;
// The only extensions a download may be saved with. Never let a page or server pick anything else.
const MEDIA_EXT = /\.(mkv|mp4|avi|webm|mov|m4v|ts|m2ts|mts|wmv|flv|mpg|mpeg|ogv|3gp|srt|vtt|ass|ssa|sub)$/i;
const FALLBACK_EXT = ".mkv";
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

const MIME_EXTENSIONS: Record<string, string> = {
    "video/mp4": ".mp4",
    "video/x-matroska": ".mkv",
    "video/webm": ".webm",
    "video/x-msvideo": ".avi",
    "video/quicktime": ".mov",
    "video/mp2t": ".ts",
};

// Electron returns the home folder itself when the system has no XDG "Downloads" entry
// (e.g. no ~/.config/user-dirs.dirs); never drop files straight into the home folder.
function downloadsRoot(): string {
    const dir = resolve(app.getPath("downloads"));
    return dir === resolve(homedir()) ? join(dir, "Downloads") : dir;
}

// Keeps every path segment free of characters that are invalid on common filesystems.
function sanitizeSegment(segment: string): string {
    return segment
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
        .replace(/^\.+/, "_")
        .trim()
        .slice(0, 180) || "_";
}

function isFolderAllowed(folder: string): boolean {
    return (
        isInsideOrEqual(folder, downloadsRoot()) ||
        isInsideOrEqual(folder, join(app.getPath("userData"), "preload-cache")) ||
        TrustedPaths.isDownloadFolderTrusted(folder)
    );
}

// A folder approved by the user (absolute and existing) or the default downloads folder.
function baseFolder(folder?: string | null): string {
    if (!folder) return downloadsRoot();
    if (typeof folder !== "string" || !isAbsolute(folder)) throw new Error(`Download folder not found: ${folder}`);
    const dir = resolve(folder);
    // Checked before touching the disk: looking up a network path already contacts its server.
    if (!isFolderAllowed(dir)) throw new Error(`Download folder not approved: ${folder}`);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
        throw new Error(`Download folder not found: ${folder}`);
    }
    return dir;
}

function resolveTarget(relativePath: string, folder?: string | null): string {
    const root = resolve(baseFolder(folder));
    const segments = relativePath.split(/[\\/]+/).filter(Boolean).map(sanitizeSegment);
    const target = resolve(root, ...segments);
    const rel = relative(root, target);
    if (!rel || rel === ".." || rel.startsWith("..") || isAbsolute(rel)) {
        throw new Error("Download path escapes the downloads folder");
    }
    return target;
}

function withMediaExtension(path: string, ext: string): string {
    if (MEDIA_EXT.test(ext)) return `${path}${ext}`;
    return MEDIA_EXT.test(path) ? path : `${path}${FALLBACK_EXT}`;
}

const refusedFolders = new Set<string>(); // for this session, so a page can't keep asking
let folderPrompts: Promise<void> = Promise.resolve();

/** Asks the user about custom folders they haven't chosen in the app's own folder dialog. */
function requestFolderAccess(folders: unknown[], sender: Electron.WebContents): Promise<void> {
    const ask = async () => {
        for (const folder of new Set(folders)) {
            if (!isPresentablePath(folder)) continue;
            const dir = resolve(folder);
            if (isFolderAllowed(dir) || refusedFolders.has(dir)) continue;
            const win = BrowserWindow.fromWebContents(sender);
            const options: Electron.MessageBoxOptions = {
                type: "question",
                title: "Download folder",
                message: "Allow downloads to be saved in this folder?",
                detail: `${dir}\n\nOnly allow this if you chose this folder yourself.`,
                buttons: ["Allow", "Cancel"],
                defaultId: 1,
                cancelId: 1,
                noLink: true,
            };
            const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
            if (response === 0) TrustedPaths.trustDownloadFolder(dir);
            else refusedFolders.add(dir);
        }
    };
    // One at a time, so simultaneous requests for the same folder only ask once
    const result = folderPrompts.then(ask);
    folderPrompts = result.catch(() => {});
    return result;
}

function extensionFromResponse(res: Response, url: string): string {
    const disposition = res.headers.get("content-disposition") || "";
    const named = disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
    if (named) {
        try {
            const ext = extname(decodeURIComponent(named[1]));
            if (MEDIA_EXT.test(ext)) return ext;
        } catch {
            // Ignore malformed percent-encoding in Content-Disposition
        }
    }
    try {
        const fromUrl = extname(new URL(res.url || url).pathname);
        if (MEDIA_EXT.test(fromUrl)) return fromUrl;
    } catch {
        // Ignore malformed URL
    }
    const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    return MIME_EXTENSIONS[type] || "";
}

// ---------- persistence ----------

const ACTIVE_OR_PAUSED: DownloadState[] = ["queued", "preparing", "progressing", "paused"];

function isPreloadOnlyJob(job: DownloadRequest): boolean {
    return Boolean(job.isPreload && job.preloadMode === "preload");
}

function queueFile(): string {
    return join(app.getPath("userData"), "downloads-queue.json");
}

/** Saves unfinished jobs so they continue after a reload or an app restart. */
function persist(): void {
    const unfinished = [...jobs.values()]
        .filter(j => ACTIVE_OR_PAUSED.includes(j.state))
        .map(({ id, name, source, relativePath, folder, serverUrl, meta, isPreload, preloadMode, skipLibraryAdd, partial, url, target }) =>
            ({ id, name, source, relativePath, folder, serverUrl, meta, isPreload, preloadMode, skipLibraryAdd, partial, url, target }));
    try {
        writeFileSync(queueFile(), JSON.stringify(unfinished, null, 2));
    } catch (err) {
        logger.error(`Could not save the download queue: ${err}`);
    }
}

function restore(): void {
    let saved: (DownloadRequest & { url?: string | null; target?: string | null })[] = [];
    try {
        if (existsSync(queueFile())) {
            const parsed = JSON.parse(readFileSync(queueFile(), "utf-8"));
            if (Array.isArray(parsed)) saved = parsed;
        }
    } catch (err) {
        logger.error(`Could not read the download queue: ${err}`);
    }
    let resumedCount = 0;
    saved.forEach(job => {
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
            state: "queued",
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

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((done, fail) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); fail(new Error("aborted")); }, { once: true });
});

/** Turns the job's source into an http URL and, when it can be known, the file extension. */
async function resolveSource(job: DownloadJob, signal: AbortSignal): Promise<{ url: string; ext: string }> {
    const { source } = job;
    if (!source.infoHash) {
        if (!source.url || !/^https?:\/\//i.test(source.url)) throw new Error("Only http(s) URLs can be downloaded");
        const fromName = (source.filename || new URL(source.url).pathname).match(VIDEO_EXT)?.[0] || "";
        return { url: source.url, ext: fromName };
    }

    const rawServer = (job.serverUrl || "http://127.0.0.1:11470/").replace(/\/?$/, "/");
    let parsedServer: URL;
    try {
        parsedServer = new URL(rawServer);
    } catch {
        throw new Error("Invalid streaming server URL");
    }
    if (parsedServer.protocol !== "http:" && parsedServer.protocol !== "https:") {
        throw new Error("Streaming server URL must use http or https");
    }
    const server = parsedServer.toString();
    const hash = source.infoHash.trim().toLowerCase();
    if (!/^[a-f0-9]{40,64}$/.test(hash)) {
        throw new Error("Invalid torrent infoHash");
    }
    const trackers = (source.sources || []).filter(s => s.startsWith("tracker:"));
    const started = Date.now();
    let res: Response | null = null;
    // Right after the app starts the streaming server may not be up yet: keep trying for a while.
    while (!res) {
        try {
            res = await fetch(`${server}${hash}/create`, {
                method: "POST",
                signal,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    torrent: { infoHash: hash },
                    peerSearch: { sources: [`dht:${hash}`, ...trackers], min: 40, max: 150 },
                }),
            });
        } catch (err) {
            if (signal.aborted) throw err;
            if (Date.now() - started > SERVER_WAIT_MS) throw new Error("Stremio streaming server is not running");
            await sleep(SERVER_RETRY_MS, signal);
        }
    }
    if (!res.ok) throw new Error(`Streaming server error (HTTP ${res.status})`);
    const files: { name: string; length: number }[] = (await res.json()).files || [];

    let fileIdx = typeof source.fileIdx === "number" ? source.fileIdx : -1;
    if (!files[fileIdx]) {
        fileIdx = files.reduce((best, f, i) =>
            VIDEO_EXT.test(f.name) && (best < 0 || f.length > files[best].length) ? i : best, -1);
    }
    if (fileIdx < 0) throw new Error("No video file found in the torrent");
    const ext = files[fileIdx].name.match(MEDIA_EXT)?.[0] || "";
    return { url: `${server}${hash}/${fileIdx}`, ext };
}

/** Passes on the first `limit` bytes, and counts every byte as received. */
function countUpTo(job: DownloadJob, limit: number) {
    return async function* (source: AsyncIterable<Buffer>) {
        let remaining = limit;
        for await (const data of source) {
            const chunk = data.subarray(0, remaining);
            remaining -= chunk.length;
            job.received += chunk.length;
            yield chunk;
            if (remaining <= 0) return;
        }
    };
}

/** Downloads the last part of a video if players need it before they can start. Returns null if there's none. */
async function downloadTail(
    job: DownloadJob,
    headPath: string,
    headBytes: number,
    fullSize: number,
    path: string,
    signal: AbortSignal
): Promise<number | null> {
    const tailStart = findTailStart(headPath, headBytes, fullSize);
    if (tailStart === null) return null;
    try {
        const res = await fetch(job.url!, { signal, headers: { Range: `bytes=${tailStart}-` } });
        if (res.status !== 206 || !res.body) {
            void res.body?.cancel().catch(() => {});
            throw new Error(`HTTP ${res.status}`);
        }
        await pipeline(Readable.fromWeb(res.body as any), createWriteStream(path));
        if (statSync(path).size !== fullSize - tailStart) throw new Error("incomplete response");
        return tailStart;
    } catch (err) {
        if (signal.aborted) throw err;
        // Not needed: the player gets it from the network then
        logger.warn(`Could not preload the end of ${job.id}: ${(err as Error).message}`);
        return null;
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
        if (job.isPreload && job.folder) baseFolder(job.folder);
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
                job.target = withMediaExtension(resolveTarget(job.relativePath, job.folder), ext);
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
                if (!job.skipLibraryAdd && job.meta?.videoId && job.meta.metaId) DownloadLibrary.add(job.meta, target);
                logger.info(`Download ${job.id} already complete on disk, promoted ${target}`);
                setState(job, "completed");
                return;
            }
            resumeFrom = 0;
            res = await fetch(job.url, { signal: controller.signal });
        }
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

        const contentType = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (contentType && NON_MEDIA_CONTENT_TYPE_RE.test(contentType)) {
            try { await res.body.cancel(); } catch { /* ignore */ }
            throw new Error(`Unexpected non-media response (${contentType})`);
        }

        if (!job.target) {
            target = withMediaExtension(target, extensionFromResponse(res, job.url));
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
        if (!job.skipLibraryAdd && job.meta?.videoId && job.meta.metaId) DownloadLibrary.add(job.meta, target);
        logger.info(`Download ${job.id} saved to ${target}`);
        setState(job, "completed");
    } catch (err) {
        if (controller.signal.aborted) {
            if (takenOverIds.delete(job.id)) {
                setState(job, "cancelled");
            } else if (pausingIds.delete(job.id)) {
                if (preloadPaused) {
                    // Keep partial `.part` file intact so Range resume picks up cleanly after buffering clears.
                    logger.info(`Paused download ${job.id} at ${job.received} bytes`);
                    setState(job, "paused");
                } else {
                    // Resume arrived before the abort unwound; re-queue immediately so finally's pump() restarts it.
                    logger.info(`Re-queueing ${job.id} immediately (unpaused mid-abort at ${job.received} bytes)`);
                    setState(job, "queued");
                }
            } else {
                const partPath = job.target ? `${job.target}.part` : null;
                if (partPath && existsSync(partPath)) {
                    try {
                        unlinkSync(partPath);
                    } catch (unlinkErr) {
                        logger.warn(`Could not remove cancelled partial file ${partPath}: ${(unlinkErr as Error).message}`);
                    }
                }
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
        // Also deduplicate by videoId across manual and preload jobs
        const reqVideoId = request.meta?.videoId;
        if (reqVideoId) {
            for (const other of jobs.values()) {
                if (other.id !== request.id && other.meta?.videoId === reqVideoId && ACTIVE_OR_PAUSED.includes(other.state)) {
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
        const initialState: DownloadState = request.isPreload && preloadPaused ? "paused" : "queued";
        const job: DownloadJob = {
            ...request,
            state: initialState,
            received: 0,
            total: null,
            url: null,
            target: null,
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

// ---------- import of files downloaded before the library existed ----------

export interface ImportCandidate {
    path: string;
    size: number;
    type: "series" | "movie";
    name: string;             // series or movie name, from the folder/file names
    season: number | null;
    episode: number | null;
}

/**
 * Finds video files under the download folder(s) that are not in the library yet, using the
 * layout the plugin writes: "<Series>/Season N/<Series> - S01E02.ext" and "<Movie>/<Movie>.ext".
 * Other files named like "Some.Show.S01E02.mkv" inside "<Series>/..." are recognised too.
 */
function scanImportable(folders: (string | null | undefined)[]): ImportCandidate[] {
    const known = DownloadLibrary.paths();
    const roots = [...new Set(folders.map(f => {
        try { return baseFolder(f); } catch { return null; }
    }).filter((f): f is string => !!f))];
    const found: ImportCandidate[] = [];

    const walk = (dir: string, depth: number, trail: string[]) => {
        let entries;
        try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                if (depth < 3) walk(full, depth + 1, [...trail, entry.name]);
                continue;
            }
            if (!entry.isFile() || !VIDEO_EXT.test(entry.name) || known.has(full)) continue;
            const stem = entry.name.slice(0, -extname(entry.name).length);
            const ep = stem.match(/^(.*?)[\s._-]*S(\d{1,2})E(\d{1,3})/i);
            let size = 0;
            try { size = statSync(full).size; } catch { continue; }
            if (ep && trail.length) {
                found.push({ path: full, size, type: "series", name: trail[0], season: Number(ep[2]), episode: Number(ep[3]) });
            } else if (!ep && trail.length === 1 && trail[0] === stem) {
                found.push({ path: full, size, type: "movie", name: stem, season: null, episode: null });
            }
        }
    };
    roots.forEach(root => walk(root, 0, []));
    return found;
}

function importFiles(items: { path: string; meta: DownloadMeta }[], folders: (string | null | undefined)[]): number {
    // Only files the scan would offer: video files inside the download folders, not yet in the library.
    const allowed = new Set(scanImportable(folders).map(c => c.path));
    let imported = 0;
    items.forEach(({ path, meta }) => {
        if (!allowed.has(path) || !meta?.videoId || !meta.metaId) return;
        DownloadLibrary.add(meta, path);
        imported++;
    });
    logger.info(`Imported ${imported} existing file(s) into the library`);
    return imported;
}

function cancel(id: string): boolean {
    const job = jobs.get(id);
    if (!job || !ACTIVE_OR_PAUSED.includes(job.state)) return false;
    pausingIds.delete(id);
    const controller = controllers.get(id);
    if (controller) {
        controller.abort();
    } else {
        if (job.target) {
            const partPath = `${job.target}.part`;
            try {
                if (existsSync(partPath)) unlinkSync(partPath);
            } catch {
                // Ignore cleanup errors
            }
        }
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
        if (!job.isPreload) continue;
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
        ipcMain.handle(IPC_CHANNELS.DELETE_DOWNLOADED, (_, videoId: string) => DownloadLibrary.remove(videoId));
        ipcMain.handle(IPC_CHANNELS.GET_LIBRARY_SERVER_URL, () => DownloadLibrary.serverUrl());

        ipcMain.handle(IPC_CHANNELS.GET_DOWNLOADS_PATH, () => downloadsRoot());
    },
};
