import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { randomBytes } from 'crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { basename, isAbsolute, join } from 'path';
import { IPC_CHANNELS } from '../constants';
import { getLogger } from '../utils/logger';
import type { DownloadedParts, DownloadMeta, DownloadProgress, DownloadRequest, DownloadSource, LibraryItem } from '../interfaces/Downloads';
import DownloadLibrary from '../utils/DownloadLibrary';
import { isSameStream } from '../utils/StreamKey';
import TrustedPaths from '../utils/TrustedPaths';
import { downloadController } from './downloadController';
import {
    AutoPreloadMode,
    AutoPreloadPrefs,
    CandidateStream,
    computePartialPreloadBytes,
    DEFAULT_AUTO_PRELOAD_PREFS,
    extractTorrentFromServerUrl,
    findNextEpisodeFileInTorrent,
    formatEpisodeCode,
    parseAutoPreloadPrefs,
    preloadAmountSeconds,
    PreloadCacheInfo,
    PreloadStatusPayload,
    selectBestMatchingStream,
    TorrentFileInfo,
} from '../utils/NextEpisodeMatcher';

const logger = getLogger('PreloadController');

const BUFFER_RESUME_COOLDOWN_MS = 5000;
const STALE_PRELOAD_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_CACHED_PRELOAD_EPISODES = 3;
const MIN_FREE_DISK_BYTES = 1_500 * 1024 * 1024; // 1.5 GB headroom
const ADDON_FETCH_TIMEOUT_MS = 12_000;
const TORRENT_INSPECT_TIMEOUT_MS = 8_000;
const MAX_FALLBACK_ADDONS = 4;
// Unreferenced files in this folder get deleted, so in a location the user chose it needs a name nothing else uses.
const CUSTOM_LOCATION_SUBFOLDER = 'stremio-enhanced-preload-cache';

interface PreloadCacheEntry {
    videoId: string;
    metaId: string;
    type: string;
    name: string;
    season: number | null;
    episode: number | null;
    title: string | null;
    poster: string | null;
    path: string;
    /** Set if only parts of the episode are on disk. `path` is the file with the start then. */
    parts?: Omit<DownloadedParts, 'headPath'> | null;
    size: number;
    token: string;
    sourceUrl: string | null;
    infoHash: string | null;
    fileIdx: number | null;
    completedAt: string;
    watched: boolean;
}

/** Every file an entry has on disk. */
function entryFiles(entry: PreloadCacheEntry): string[] {
    return entry.parts?.tailPath ? [entry.path, entry.parts.tailPath] : [entry.path];
}

function entrySize(entry: PreloadCacheEntry): number {
    return entryFiles(entry).reduce((sum, path) => sum + (existsSync(path) ? statSync(path).size : 0), 0);
}

function deleteEntryFiles(entry: PreloadCacheEntry): void {
    for (const path of entryFiles(entry)) {
        try { if (existsSync(path)) unlinkSync(path); } catch { /* ignore */ }
    }
}

interface SeriesOriginHint {
    metaId: string;
    addonTransportUrl: string | null;
    fallbackAddons: string[];
    stream: CandidateStream | null;
    serverUrl: string;
    updatedAt: number;
}

export interface PreloadTriggerPayload {
    metaId: string;
    type: string;
    seriesName: string;
    poster?: string | null;
    currentVideoId: string;
    currentSeason: number | null;
    currentEpisode: number | null;
    /** Used to guess how long the next episode is. */
    currentDurationSec?: number | null;
    currentPlaybackUrl?: string | null;
    currentStream?: CandidateStream | null;
    addonTransportUrl?: string | null;
    fallbackAddons?: string[];
    streamingServerUrl?: string | null;
    nextVideo: {
        id: string;
        season: number | null;
        episode: number | null;
        title?: string | null;
    };
    nextStreams?: CandidateStream[] | null;
}

export interface ActiveEpisodeContextPayload {
    metaId: string | null;
    type?: string | null;
    videoId: string | null;
    seriesName?: string | null;
    season?: number | null;
    episode?: number | null;
    addonTransportUrl?: string | null;
    fallbackAddons?: string[];
    currentStream?: CandidateStream | null;
    streamingServerUrl?: string | null;
}

export interface LocalPlaybackMatch {
    localUrl: string;
    videoId: string;
    isPreloadOnly: boolean;
    /** Only the start is on disk. The rest is loaded from the original source during playback. */
    isPartial?: boolean;
    label: string;
}

interface PendingJobMeta {
    videoId: string;
    meta: DownloadMeta;
    mode: AutoPreloadMode;
    sourceUrl: string | null;
    infoHash: string | null;
    fileIdx: number | null;
    sourceLabel: string;
}

interface ActiveLocalPlayback {
    videoId: string;
    localUrl: string;
    isPreloadOnly: boolean;
    watched: boolean;
}

function sanitizeFilenamePart(raw: string): string {
    return raw
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
        .replace(/^\.+/, '_')
        .trim()
        .slice(0, 120) || 'episode';
}

function normalizeAddonBaseUrl(rawUrl: string | null | undefined): string | null {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
    try {
        const parsed = new URL(rawUrl.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        const cleanPath = parsed.pathname.replace(/\/manifest\.json$/i, '').replace(/\/+$/, '');
        return `${parsed.origin}${cleanPath}`;
    } catch {
        return null;
    }
}

function isLocalLibraryAddon(rawUrl: string | null | undefined): boolean {
    const libBase = DownloadLibrary.getBoundServerUrl();
    if (!libBase || !rawUrl) return false;
    return rawUrl.startsWith(libBase);
}

class PreloadController {
    private userDataPath = '';
    private initialized = false;
    private ipcInitialized = false;
    private prefs: AutoPreloadPrefs = { ...DEFAULT_AUTO_PRELOAD_PREFS };
    private cacheEntries: PreloadCacheEntry[] = [];
    // Next episodes kept by auto-preload in this session. Their stream may have got a new link since then.
    private keptVideoIds = new Set<string>();
    private seriesOriginMap = new Map<string, SeriesOriginHint>();
    private pendingJobs = new Map<string, PendingJobMeta>();
    private resolvingVideoIds = new Set<string>();
    private unsubscribeDownloadUpdates: (() => void) | null = null;
    private partialFailureListener: ((videoId: string) => void) | null = null;

    private hintedVideoId: string | null = null;
    private hintedVideoAt = 0;
    private activeContext: ActiveEpisodeContextPayload | null = null;
    private activeLocalPlayback: ActiveLocalPlayback | null = null;
    private lastPlayedLocalVideoId: string | null = null;
    private bypassedVideoIds = new Set<string>();

    private playbackBuffering = false;
    private resumeTimer: ReturnType<typeof setTimeout> | null = null;
    private cleanupTimers = new Set<ReturnType<typeof setTimeout>>();

    private status: PreloadStatusPayload = {
        state: 'idle',
        videoId: null,
        metaId: null,
        seriesName: null,
        season: null,
        episode: null,
        episodeTitle: null,
        mode: 'preload',
        progress: null,
        receivedBytes: 0,
        totalBytes: null,
        reason: null,
        sourceLabel: null,
    };

    private get settingsFilePath(): string {
        return join(this.userDataPath || app.getPath('userData'), 'preload-settings.json');
    }

    private get indexFilePath(): string {
        return join(this.userDataPath || app.getPath('userData'), 'preload-index.json');
    }

    private get preloadCacheDir(): string {
        if (this.prefs.location) return join(this.prefs.location, CUSTOM_LOCATION_SUBFOLDER);
        return join(this.userDataPath || app.getPath('userData'), 'preload-cache');
    }

    /** Whether the user picked this folder in chooseLocation(). Downloads to any other folder are refused. */
    private isLocationApproved(location: string): boolean {
        if (!location) return true;
        return isAbsolute(location) && TrustedPaths.isDownloadFolderTrusted(join(location, CUSTOM_LOCATION_SUBFOLDER));
    }

    private isLocationAvailable(): boolean {
        const { location } = this.prefs;
        if (!location) return true;
        // Checked before touching the disk: looking up a network path already contacts its server.
        if (!this.isLocationApproved(location)) return false;
        try {
            return statSync(location).isDirectory();
        } catch {
            return false;
        }
    }

    public init(userDataPath: string): void {
        if (this.initialized) return;
        this.initialized = true;
        this.userDataPath = userDataPath;

        this.loadPrefs();
        this.loadCacheIndex();
        downloadController.setRestorePreloadOnlyJobs(this.prefs.enabled);

        // Warm the loopback file server early so loadfile interception is synchronous.
        DownloadLibrary.serverUrl().catch((err) => {
            logger.warn(`Failed to pre-warm DownloadLibrary server: ${err}`);
        });

        this.unsubscribeDownloadUpdates = downloadController.onJobUpdate((progress) => {
            this.handleDownloadJobUpdate(progress);
        });
    }

    public onDownloadsRestored(): void {
        this.cleanupStaleCache();
    }

    public destroy(): void {
        if (this.resumeTimer) {
            clearTimeout(this.resumeTimer);
            this.resumeTimer = null;
        }
        for (const t of this.cleanupTimers) {
            clearTimeout(t);
        }
        this.cleanupTimers.clear();
        if (this.unsubscribeDownloadUpdates) {
            this.unsubscribeDownloadUpdates();
            this.unsubscribeDownloadUpdates = null;
        }
    }

    private loadPrefs(): void {
        try {
            if (existsSync(this.settingsFilePath)) {
                const parsed = JSON.parse(readFileSync(this.settingsFilePath, 'utf8'));
                this.prefs = parseAutoPreloadPrefs(parsed);
            }
        } catch (err) {
            logger.warn(`Failed to read preload-settings.json: ${err}`);
            this.prefs = { ...DEFAULT_AUTO_PRELOAD_PREFS };
        }
    }

    private savePrefs(): void {
        try {
            writeFileSync(this.settingsFilePath, JSON.stringify(this.prefs, null, 2), 'utf8');
        } catch (err) {
            logger.warn(`Failed to save preload-settings.json: ${err}`);
        }
    }

    private loadCacheIndex(): void {
        try {
            if (!existsSync(this.indexFilePath)) {
                this.cacheEntries = [];
                return;
            }
            const parsed = JSON.parse(readFileSync(this.indexFilePath, 'utf8'));
            if (!Array.isArray(parsed)) {
                this.cacheEntries = [];
                return;
            }
            this.cacheEntries = parsed.map((e) => (e?.parts && e.headPath ? { ...e, path: e.headPath } : e)).filter(
                (e): e is PreloadCacheEntry =>
                    Boolean(e && typeof e === 'object' && typeof e.videoId === 'string' && typeof e.path === 'string' && typeof e.token === 'string' && existsSync(e.path))
            );
            for (const entry of this.cacheEntries) {
                if (!entry.parts) DownloadLibrary.registerTempFile(entry.token, entry.path);
            }
            if (this.cacheEntries.length !== parsed.length) {
                this.saveCacheIndex();
            }
        } catch (err) {
            logger.warn(`Failed to read preload-index.json: ${err}`);
            this.cacheEntries = [];
        }
    }

    private saveCacheIndex(): void {
        try {
            // Older versions would play a partial episode as if it was complete. They skip entries without a path.
            const entries = this.cacheEntries.map(({ path, ...entry }) =>
                entry.parts ? { ...entry, headPath: path } : { path, ...entry }
            );
            writeFileSync(this.indexFilePath, JSON.stringify(entries, null, 2), 'utf8');
        } catch (err) {
            logger.warn(`Failed to save preload-index.json: ${err}`);
        }
    }

    public getPrefs(): AutoPreloadPrefs {
        return { ...this.prefs };
    }

    public setPrefs(partial: Partial<AutoPreloadPrefs>): AutoPreloadPrefs {
        const prevEnabled = this.prefs.enabled;
        const next = parseAutoPreloadPrefs({ ...this.prefs, ...partial });
        if (!this.isLocationApproved(next.location)) next.location = this.prefs.location;
        if (next.location !== this.prefs.location) {
            // Finished episodes stay in the old folder and are still cleaned up through the index.
            // Leftover partial files are not in it, and nothing looks in that folder again.
            this.cleanupOrphanedCacheFiles();
        }
        this.prefs = next;
        this.savePrefs();
        downloadController.setRestorePreloadOnlyJobs(this.prefs.enabled);

        if (prevEnabled && !this.prefs.enabled) {
            downloadController.cancelPreloadJobs(true);
            this.updateStatus({
                state: 'idle',
                videoId: null,
                metaId: null,
                seriesName: null,
                season: null,
                episode: null,
                episodeTitle: null,
                mode: this.prefs.mode,
                progress: null,
                receivedBytes: 0,
                totalBytes: null,
                reason: null,
                sourceLabel: null,
            });
        }
        return this.getPrefs();
    }

    public getPrefsForBackup(): AutoPreloadPrefs {
        return this.getPrefs();
    }

    public applyPrefsFromBackup(raw: unknown): void {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
        const restored = parseAutoPreloadPrefs(raw);
        // The backup may be from before this setting, or from another computer. Only a folder picked on this one is used.
        const hasLocation = typeof (raw as Record<string, unknown>).location === 'string';
        if (!hasLocation || !this.isLocationApproved(restored.location) || (restored.location && !existsSync(restored.location))) {
            restored.location = this.prefs.location;
        }
        this.setPrefs(restored);
    }

    /** Lets the user pick where preloads are saved. Resolves with null when cancelled, throws if it can't be used. */
    public async chooseLocation(win: BrowserWindow | null): Promise<AutoPreloadPrefs | null> {
        const { location } = this.prefs;
        const options: Electron.OpenDialogOptions = {
            title: 'Choose Preload Location',
            properties: ['openDirectory', 'createDirectory'],
            ...(location && this.isLocationAvailable() ? { defaultPath: location } : {}),
        };
        const result = win && !win.isDestroyed()
            ? await dialog.showOpenDialog(win, options)
            : await dialog.showOpenDialog(options);
        const chosen = result.canceled ? null : result.filePaths[0];
        if (!chosen) return null;

        try {
            const folder = join(chosen, CUSTOM_LOCATION_SUBFOLDER);
            mkdirSync(folder, { recursive: true });
            rmdirSync(mkdtempSync(join(folder, 'write-check-')));
            TrustedPaths.trustDownloadFolder(folder);
        } catch (err) {
            logger.warn(`Can't use ${chosen} for preloads: ${err}`);
            throw new Error('The app can\'t save files in that folder.');
        }
        return this.setPrefs({ location: chosen });
    }

    public getStatus(): PreloadStatusPayload {
        return { ...this.status };
    }

    public getCacheInfo(): PreloadCacheInfo {
        let count = 0;
        let totalBytes = 0;
        for (const entry of this.cacheEntries) {
            if (!existsSync(entry.path)) continue;
            try {
                totalBytes += entrySize(entry);
                count += 1;
            } catch {
                // Ignore missing file
            }
        }
        return { count, totalBytes, folder: this.preloadCacheDir, available: this.isLocationAvailable() };
    }

    public clearPreloadCache(): { removedCount: number; freedBytes: number } {
        downloadController.cancelPreloadJobs(true);
        let removedCount = 0;
        let freedBytes = 0;
        const activeVideoId = this.activeLocalPlayback?.isPreloadOnly ? this.activeLocalPlayback.videoId : null;
        const remaining: PreloadCacheEntry[] = [];

        for (const entry of this.cacheEntries) {
            if (activeVideoId && entry.videoId === activeVideoId) {
                remaining.push(entry);
                continue;
            }
            DownloadLibrary.unregisterTempFile(entry.token);
            if (existsSync(entry.path)) {
                try {
                    const size = entrySize(entry);
                    unlinkSync(entry.path);
                    deleteEntryFiles(entry);
                    freedBytes += size;
                    removedCount += 1;
                } catch (err) {
                    logger.warn(`Could not delete cached preload file ${entry.path}: ${err}`);
                    remaining.push(entry);
                    continue;
                }
            }
        }

        this.cacheEntries = remaining;
        this.saveCacheIndex();
        this.cleanupOrphanedCacheFiles();
        return { removedCount, freedBytes };
    }

    private updateStatus(next: PreloadStatusPayload): void {
        this.status = next;
        BrowserWindow.getAllWindows().forEach((win) => {
            if (!win.isDestroyed()) {
                win.webContents.send(IPC_CHANNELS.PRELOAD_STATUS_CHANGED, next);
            }
        });
    }

    public setPlaybackBuffering(buffering: boolean): void {
        if (buffering) {
            if (this.resumeTimer) {
                clearTimeout(this.resumeTimer);
                this.resumeTimer = null;
            }
            if (!this.playbackBuffering) {
                this.playbackBuffering = true;
                downloadController.pausePreloadDownloads();
                if (this.status.state === 'downloading' || this.status.state === 'queued' || this.status.state === 'resolving') {
                    this.updateStatus({
                        ...this.status,
                        state: 'paused',
                        reason: 'Paused while active playback buffers',
                    });
                }
            }
            return;
        }

        if (this.playbackBuffering) {
            this.playbackBuffering = false;
            if (this.resumeTimer) clearTimeout(this.resumeTimer);
            this.resumeTimer = setTimeout(() => {
                this.resumeTimer = null;
                if (!this.playbackBuffering) {
                    downloadController.resumePreloadDownloads();
                }
            }, BUFFER_RESUME_COOLDOWN_MS);
        }
    }

    public setLoadHintVideoId(videoId: string | null): void {
        this.hintedVideoId = typeof videoId === 'string' && videoId.trim() ? videoId.trim() : null;
        this.hintedVideoAt = Date.now();
    }

    public updateActiveContext(ctx: ActiveEpisodeContextPayload | null): void {
        this.activeContext = ctx;
        if (!ctx?.metaId) return;

        // Remember original addon/stream origin per series so Episode 1 -> 2 -> 3 -> 4 chains
        // smoothly even after Episode 2 plays from a local preloaded file.
        const addonUrl = ctx.addonTransportUrl && !isLocalLibraryAddon(ctx.addonTransportUrl)
            ? ctx.addonTransportUrl
            : null;
        const stream = ctx.currentStream && !isLocalLibraryAddon(ctx.currentStream.url)
            ? ctx.currentStream
            : null;

        if (addonUrl || stream) {
            const existing = this.seriesOriginMap.get(ctx.metaId);
            this.seriesOriginMap.set(ctx.metaId, {
                metaId: ctx.metaId,
                addonTransportUrl: addonUrl ?? existing?.addonTransportUrl ?? null,
                fallbackAddons: (ctx.fallbackAddons && ctx.fallbackAddons.length > 0)
                    ? ctx.fallbackAddons
                    : (existing?.fallbackAddons ?? []),
                stream: stream ?? existing?.stream ?? null,
                serverUrl: ctx.streamingServerUrl || existing?.serverUrl || 'http://127.0.0.1:11470/',
                updatedAt: Date.now(),
            });
        }

        if (ctx.videoId && this.activeLocalPlayback?.videoId !== ctx.videoId) {
            this.handleStartedRemotePlaybackForVideo(ctx.videoId, null);
        }
    }

    public markVideoWatched(videoId: string): void {
        if (!videoId) return;
        const entry = this.cacheEntries.find((e) => e.videoId === videoId);
        if (entry && !entry.watched) {
            entry.watched = true;
            this.saveCacheIndex();
        }
        if (this.activeLocalPlayback && this.activeLocalPlayback.videoId === videoId) {
            this.activeLocalPlayback.watched = true;
        }
    }

    public getActiveLocalPlaybackKind(): 'local-preload' | 'local-download' | null {
        if (!this.activeLocalPlayback) return null;
        return this.activeLocalPlayback.isPreloadOnly ? 'local-preload' : 'local-download';
    }

    /**
     * Synchronously checks if `requestedUrl` (or the synchronously hinted/active `videoId`)
     * already has a completed local preloaded or downloaded file ready for instant playback.
     */
    public resolveLocalPlaybackForLoadfile(requestedUrl: string): LocalPlaybackMatch | null {
        const libBase = DownloadLibrary.getBoundServerUrl();
        // Never intercept URLs that already point to our own local DownloadLibrary/preload server.
        if (libBase && requestedUrl.startsWith(libBase)) {
            return null;
        }

        const torrentFromUrl = extractTorrentFromServerUrl(requestedUrl);
        const freshHintVideoId =
            this.hintedVideoId && Date.now() - this.hintedVideoAt < 15_000
                ? this.hintedVideoId
                : null;
        const candidateVideoIds: string[] = [];
        if (freshHintVideoId) candidateVideoIds.push(freshHintVideoId);
        if (this.activeContext?.videoId && !candidateVideoIds.includes(this.activeContext.videoId)) {
            candidateVideoIds.push(this.activeContext.videoId);
        }

        // 1. The stream the user downloaded. Other streams of the same video are left alone.
        const downloaded = DownloadLibrary.getByStreamUrlSync(requestedUrl);
        if (downloaded) {
            const epCode = formatEpisodeCode(downloaded.season ?? null, downloaded.episode ?? null);
            return {
                localUrl: downloaded.playUrl,
                videoId: downloaded.videoId,
                isPreloadOnly: false,
                label: epCode ? `${downloaded.name} ${epCode}` : downloaded.name,
            };
        }

        // 2. Check Preload-only cache entries (when auto-preload is enabled)
        if (this.prefs.enabled) {
            const matchedEntry =
                this.findMatchingPreloadEntry(requestedUrl, torrentFromUrl, candidateVideoIds) ??
                this.takeOverRunningPreload(requestedUrl, torrentFromUrl, candidateVideoIds);
            if (matchedEntry && existsSync(matchedEntry.path)) {
                const localUrl = this.getEntryUrl(matchedEntry, requestedUrl, torrentFromUrl);
                if (localUrl) {
                    const epCode = formatEpisodeCode(matchedEntry.season, matchedEntry.episode);
                    return {
                        localUrl,
                        videoId: matchedEntry.videoId,
                        isPreloadOnly: true,
                        isPartial: Boolean(matchedEntry.parts),
                        label: epCode ? `${matchedEntry.name} ${epCode}` : matchedEntry.name,
                    };
                }
            }
        }

        // 3. Next episodes that auto-preload kept, also when Stremio picked another link for them
        if (this.prefs.enabled) {
            // Skip when user explicitly switched streams for this videoId
            for (const vid of candidateVideoIds) {
                if (!this.keptVideoIds.has(vid) || this.shouldBypassVideoIdFallback(vid)) continue;
                const item = DownloadLibrary.getByVideoIdSync(vid);
                if (item) {
                    const epCode = formatEpisodeCode(item.season, item.episode);
                    return {
                        localUrl: item.playUrl,
                        videoId: item.videoId,
                        isPreloadOnly: false,
                        label: epCode ? `${item.name} ${epCode}` : item.name,
                    };
                }
            }
        }

        return null;
    }

    /** Called when the rest of a partly preloaded episode can't be loaded while it's playing. */
    public setPartialFailureListener(listener: (videoId: string) => void): void {
        this.partialFailureListener = listener;
    }

    private getEntryUrl(
        entry: PreloadCacheEntry,
        requestedUrl: string,
        requestedTorrent: { infoHash: string; fileIdx: number } | null
    ): string | null {
        if (!entry.parts) return DownloadLibrary.getTempFileUrlSync(entry.token, entry.path);

        // The requested URL can be a different video of the same episode, so only use it if it's the same file.
        const isSameFile = requestedUrl === entry.sourceUrl || Boolean(
            requestedTorrent && requestedTorrent.infoHash === entry.infoHash && requestedTorrent.fileIdx === entry.fileIdx
        );
        const sourceUrls = [...new Set([isSameFile ? requestedUrl : null, entry.sourceUrl])]
            .filter((url): url is string => Boolean(url));
        if (sourceUrls.length === 0) return null;
        const { videoId, parts, path } = entry;
        return DownloadLibrary.getPartialFileUrlSync(entry.token, {
            ...parts,
            headPath: path,
            sourceUrls,
            onSourceFailed: () => this.partialFailureListener?.(videoId),
        }, basename(path).replace(/\.(?:head|part)$/, ''));
    }

    /** If the requested episode is still being preloaded, stops that and returns what's there so far to start with. */
    private takeOverRunningPreload(
        requestedUrl: string,
        requestedTorrent: { infoHash: string; fileIdx: number } | null,
        candidateVideoIds: readonly string[]
    ): PreloadCacheEntry | null {
        const job = downloadController.getActivePreloadJobs().find((candidate) =>
            candidate.sourceUrl === requestedUrl ||
            (requestedTorrent &&
                candidate.infoHash === requestedTorrent.infoHash &&
                candidate.fileIdx === requestedTorrent.fileIdx) ||
            (candidate.videoId &&
                candidateVideoIds.includes(candidate.videoId) &&
                !this.shouldBypassVideoIdFallback(candidate.videoId))
        );
        const meta = job && (this.pendingJobs.get(job.id)?.meta ?? job.meta);
        const videoId = job && (job.videoId ?? meta?.videoId);
        if (!job || !meta || !videoId || !job.sourceUrl) return null;

        const parts = downloadController.takeOverPreload(job.id);
        if (!parts) return null;
        logger.info(`Playing ${videoId} from the ${Math.round(parts.headBytes / 1048576)} MiB preloaded so far`);
        return this.addCacheEntry(videoId, meta, parts.headPath, parts, {
            sourceUrl: job.sourceUrl,
            infoHash: job.infoHash ?? null,
            fileIdx: job.fileIdx ?? null,
        });
    }

    /** Adds a preloaded episode, replacing an earlier preload of the same one. */
    private addCacheEntry(
        videoId: string,
        meta: DownloadMeta,
        path: string,
        parts: DownloadedParts | undefined,
        source: { sourceUrl: string | null; infoHash: string | null; fileIdx: number | null }
    ): PreloadCacheEntry {
        const entry: PreloadCacheEntry = {
            videoId,
            metaId: meta.metaId,
            type: meta.type,
            name: meta.name,
            season: meta.season ?? null,
            episode: meta.episode ?? null,
            title: meta.title ?? null,
            poster: meta.poster ?? null,
            path,
            parts: parts && {
                fullSize: parts.fullSize,
                headBytes: parts.headBytes,
                tailPath: parts.tailPath,
                tailStart: parts.tailStart,
            },
            size: 0,
            token: randomBytes(16).toString('hex'),
            ...source,
            completedAt: new Date().toISOString(),
            watched: false,
        };
        try { entry.size = statSync(path).size; } catch { /* ignore */ }

        const previous = this.cacheEntries.find((e) => e.videoId === videoId);
        if (previous) {
            DownloadLibrary.unregisterTempFile(previous.token);
            const keep = new Set(entryFiles(entry));
            for (const file of entryFiles(previous)) {
                if (!keep.has(file)) try { unlinkSync(file); } catch { /* ignore */ }
            }
        }
        this.cacheEntries = this.cacheEntries.filter((e) => e.videoId !== videoId);
        this.cacheEntries.push(entry);
        this.bypassedVideoIds.delete(videoId);
        if (this.lastPlayedLocalVideoId === videoId) {
            this.lastPlayedLocalVideoId = null;
        }
        if (!entry.parts) DownloadLibrary.registerTempFile(entry.token, entry.path);
        this.saveCacheIndex();
        return entry;
    }

    private shouldBypassVideoIdFallback(videoId: string): boolean {
        if (!videoId) return false;
        return (
            this.bypassedVideoIds.has(videoId) ||
            this.activeLocalPlayback?.videoId === videoId ||
            this.lastPlayedLocalVideoId === videoId
        );
    }

    private findMatchingPreloadEntry(
        requestedUrl: string,
        torrentFromUrl: { infoHash: string; fileIdx: number } | null,
        candidateVideoIds: readonly string[]
    ): PreloadCacheEntry | null {
        // Priority 1: Exact source URL match
        for (const entry of this.cacheEntries) {
            if (entry.sourceUrl && entry.sourceUrl === requestedUrl && existsSync(entry.path)) {
                return entry;
            }
        }
        // Priority 2: Exact torrent infoHash + fileIdx match
        if (torrentFromUrl) {
            for (const entry of this.cacheEntries) {
                if (
                    entry.infoHash &&
                    entry.infoHash === torrentFromUrl.infoHash &&
                    entry.fileIdx === torrentFromUrl.fileIdx &&
                    existsSync(entry.path)
                ) {
                    return entry;
                }
            }
        }
        // Priority 3: Matching videoId (only on initial entry / Next-Episode advance, never on manual stream switch)
        for (const vid of candidateVideoIds) {
            if (this.shouldBypassVideoIdFallback(vid)) continue;
            const entry = this.cacheEntries.find((e) => e.videoId === vid && existsSync(e.path));
            if (entry) return entry;
        }
        return null;
    }

    public onLocalPlaybackStarted(match: LocalPlaybackMatch): void {
        // Clean up any previously watched preload-only file before replacing activeLocalPlayback.
        this.cleanupFinishedActivePreload(match.videoId);

        this.activeLocalPlayback = {
            videoId: match.videoId,
            localUrl: match.localUrl,
            isPreloadOnly: match.isPreloadOnly,
            watched: false,
        };
        this.lastPlayedLocalVideoId = match.videoId;
        this.bypassedVideoIds.delete(match.videoId);

        const entry = this.cacheEntries.find((e) => e.videoId === match.videoId);
        this.updateStatus({
            state: 'playing-local',
            videoId: match.videoId,
            metaId: entry?.metaId ?? this.activeContext?.metaId ?? null,
            seriesName: entry?.name ?? this.activeContext?.seriesName ?? match.label,
            season: entry?.season ?? null,
            episode: entry?.episode ?? null,
            episodeTitle: entry?.title ?? null,
            mode: match.isPreloadOnly ? 'preload' : 'keep',
            progress: 100,
            receivedBytes: entry?.size ?? 0,
            totalBytes: entry?.size ?? null,
            reason: null,
            sourceLabel: match.isPreloadOnly ? 'Preloaded cache' : 'Downloads library',
        });
    }

    public onPlaybackSwitchedToRemote(url: string): void {
        const libBase = DownloadLibrary.getBoundServerUrl();
        if (libBase && url.startsWith(libBase)) return;
        const prevLocalVideoId = this.activeLocalPlayback?.videoId ?? this.lastPlayedLocalVideoId;
        this.cleanupFinishedActivePreload(null);
        this.activeLocalPlayback = null;

        const freshHintVideoId =
            this.hintedVideoId && Date.now() - this.hintedVideoAt < 15_000
                ? this.hintedVideoId
                : null;
        const switchedVideoId = freshHintVideoId ?? this.activeContext?.videoId ?? null;
        if (switchedVideoId && prevLocalVideoId && switchedVideoId === prevLocalVideoId) {
            // User explicitly chose a different remote stream for the same episode; keep Priority 3 bypassed.
            this.bypassedVideoIds.add(switchedVideoId);
        } else if (switchedVideoId && prevLocalVideoId && switchedVideoId !== prevLocalVideoId) {
            this.lastPlayedLocalVideoId = null;
        }
        this.handleStartedRemotePlaybackForVideo(freshHintVideoId, url);
    }

    private isCurrentlyPlayingVideo(videoId: string): boolean {
        if (!videoId) return false;
        if (this.activeContext?.videoId === videoId) return true;
        if (this.hintedVideoId === videoId && Date.now() - this.hintedVideoAt < 15_000) return true;
        return false;
    }

    /**
     * When the user manually skips into an episode that is still actively preloading:
     * - In "preload" mode: cancel the background preload immediately so Stremio gets full bandwidth
     *   and status resets to idle until the next episode's trigger point is reached.
     * - In "keep" mode: keep downloading in the normal Downloads queue (still respecting buffering
     *   backoff), but clear the player's next-episode status so it waits cleanly for the episode after.
     */
    private handleStartedRemotePlaybackForVideo(videoId: string | null, remoteUrl: string | null): void {
        const torrentFromUrl = remoteUrl ? extractTorrentFromServerUrl(remoteUrl) : null;
        const activeJobs = downloadController.getActivePreloadJobs();

        for (const job of activeJobs) {
            const matchesVideoId = Boolean(videoId && job.videoId === videoId);
            const matchesUrl = Boolean(remoteUrl && job.sourceUrl && job.sourceUrl === remoteUrl);
            const matchesTorrent = Boolean(
                torrentFromUrl &&
                job.infoHash &&
                job.infoHash === torrentFromUrl.infoHash &&
                job.fileIdx === torrentFromUrl.fileIdx
            );
            if (!matchesVideoId && !matchesUrl && !matchesTorrent) continue;

            const pct = job.total && job.total > 0
                ? Math.min(99, Math.round((job.received / job.total) * 100))
                : 0;
            const jobMeta = this.pendingJobs.get(job.id);
            const resolvedMeta = jobMeta?.meta ?? job.meta ?? null;
            const partialPayload: PreloadStatusPayload = {
                state: 'partial-skip',
                videoId: job.videoId ?? resolvedMeta?.videoId ?? null,
                metaId: job.metaId ?? resolvedMeta?.metaId ?? null,
                seriesName: resolvedMeta?.name ?? job.name,
                season: job.season ?? resolvedMeta?.season ?? null,
                episode: resolvedMeta?.episode ?? null,
                episodeTitle: resolvedMeta?.title ?? null,
                mode: job.preloadMode ?? this.prefs.mode,
                progress: pct,
                receivedBytes: job.received,
                totalBytes: job.total,
                reason: null,
                sourceLabel: jobMeta?.sourceLabel ?? null,
            };

            if (job.preloadMode === 'preload') {
                logger.info(`Cancelling in-progress preload for ${job.videoId || job.id} (${pct}% preloaded) because playback switched directly to it`);
                this.updateStatus(partialPayload);
                downloadController.cancelJob(job.id);
            } else {
                this.updateStatus(partialPayload);
            }
        }

        // Also notify if the user jumped into an episode while stream resolution was still in progress (0%)
        if (videoId && this.status.state === 'resolving' && this.status.videoId === videoId) {
            this.updateStatus({
                ...this.status,
                state: 'partial-skip',
                progress: 0,
                reason: null,
            });
        }
    }

    public onPlaybackEof(): void {
        if (this.activeLocalPlayback) {
            this.markVideoWatched(this.activeLocalPlayback.videoId);
            this.cleanupFinishedActivePreload(null);
            this.activeLocalPlayback = null;
        }
    }

    public onPlaybackStopped(): void {
        this.setPlaybackBuffering(false);
        this.cleanupFinishedActivePreload(null);
        this.activeLocalPlayback = null;
        if (this.status.state === 'partial-skip' || this.status.state === 'playing-local') {
            this.updateStatus({
                ...this.status,
                state: 'idle',
                videoId: null,
                progress: null,
                reason: null,
            });
        }
    }

    public handleLocalPlaybackError(videoId: string): void {
        logger.warn(`Local preloaded playback failed for ${videoId}; removing broken preload entry and falling back to stream.`);
        if (this.activeLocalPlayback?.videoId === videoId) {
            this.activeLocalPlayback = null;
        }
        this.scheduleDeletePreloadEntry(videoId);
    }

    private cleanupFinishedActivePreload(nextVideoId: string | null): void {
        const prev = this.activeLocalPlayback;
        if (!prev || !prev.isPreloadOnly) return;
        if (nextVideoId && prev.videoId === nextVideoId) return;
        if (prev.watched) {
            this.scheduleDeletePreloadEntry(prev.videoId);
        }
    }

    private scheduleDeletePreloadEntry(videoId: string): void {
        const entry = this.cacheEntries.find((e) => e.videoId === videoId);
        if (!entry) return;

        DownloadLibrary.unregisterTempFile(entry.token);
        this.cacheEntries = this.cacheEntries.filter((e) => e.videoId !== videoId);
        this.saveCacheIndex();

        const targetPath = entry.path;
        const tryDelete = (attempt: number) => {
            const remaining = entryFiles(entry).filter((path) => existsSync(path));
            if (remaining.length === 0) return;
            try {
                remaining.forEach((path) => unlinkSync(path));
                logger.info(`Cleaned up watched preloaded file: ${targetPath}`);
            } catch (err) {
                if (attempt < 3) {
                    const retryTimer = setTimeout(() => {
                        this.cleanupTimers.delete(retryTimer);
                        tryDelete(attempt + 1);
                    }, 1500 * attempt);
                    this.cleanupTimers.add(retryTimer);
                } else {
                    logger.warn(`Failed to delete watched preload file ${targetPath}: ${err}`);
                }
            }
        };

        const timer = setTimeout(() => {
            this.cleanupTimers.delete(timer);
            tryDelete(1);
        }, 600);
        this.cleanupTimers.add(timer);
    }

    private cleanupStaleCache(): void {
        const now = Date.now();
        const activeVid = this.activeLocalPlayback?.isPreloadOnly ? this.activeLocalPlayback.videoId : null;
        const kept: PreloadCacheEntry[] = [];

        for (const entry of this.cacheEntries) {
            if (activeVid && entry.videoId === activeVid) {
                kept.push(entry);
                continue;
            }
            const ageMs = now - new Date(entry.completedAt || 0).getTime();
            const isExpired = Number.isFinite(ageMs) && ageMs > STALE_PRELOAD_MAX_AGE_MS;
            if (entry.watched || isExpired || !existsSync(entry.path)) {
                DownloadLibrary.unregisterTempFile(entry.token);
                deleteEntryFiles(entry);
                continue;
            }
            kept.push(entry);
        }

        // Enforce cache cap (newest first)
        kept.sort((a, b) => b.completedAt.localeCompare(a.completedAt));
        while (kept.length > MAX_CACHED_PRELOAD_EPISODES) {
            const evicted = kept.pop()!;
            if (activeVid && evicted.videoId === activeVid) {
                kept.unshift(evicted);
                break;
            }
            DownloadLibrary.unregisterTempFile(evicted.token);
            deleteEntryFiles(evicted);
        }

        if (kept.length !== this.cacheEntries.length) {
            this.cacheEntries = kept;
            this.saveCacheIndex();
        }
        this.cleanupOrphanedCacheFiles();
    }

    private cleanupOrphanedCacheFiles(): void {
        if (!this.isLocationAvailable() || !existsSync(this.preloadCacheDir)) return;
        // The same folder can be chosen again with different casing on Windows
        const key = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path);
        const inUse = new Set(
            [...this.cacheEntries.flatMap(entryFiles), ...downloadController.getActivePartPaths()].map(key)
        );
        try {
            for (const file of readdirSync(this.preloadCacheDir)) {
                const full = join(this.preloadCacheDir, file);
                if (inUse.has(key(full))) continue;
                try {
                    if (statSync(full).isFile()) {
                        unlinkSync(full);
                    }
                } catch {
                    // Ignore locked or already deleted file
                }
            }
        } catch {
            // Ignore directory read errors
        }
    }

    private handleDownloadJobUpdate(progress: DownloadProgress): void {
        if (!progress.isPreload) {
            if (progress.state === 'completed' && progress.videoId) this.keptVideoIds.delete(progress.videoId);
            return;
        }
        const jobMeta = this.pendingJobs.get(progress.id);
        const resolvedMeta = jobMeta?.meta ?? progress.meta ?? null;
        const videoId = progress.videoId || resolvedMeta?.videoId || null;

        if (progress.state === 'completed') {
            this.pendingJobs.delete(progress.id);
            const resolvedInfoHash = jobMeta?.infoHash ?? progress.infoHash ?? null;
            const resolvedFileIdx = jobMeta?.fileIdx ?? progress.fileIdx ?? null;
            if (progress.preloadMode === 'preload' && progress.path && videoId && resolvedMeta) {
                this.addCacheEntry(videoId, resolvedMeta, progress.path, progress.parts, {
                    sourceUrl: progress.sourceUrl || jobMeta?.sourceUrl || null,
                    infoHash: resolvedInfoHash,
                    fileIdx: resolvedFileIdx,
                });
                this.cleanupStaleCache();
            } else if (progress.preloadMode === 'keep' && videoId) {
                this.bypassedVideoIds.delete(videoId);
                if (this.lastPlayedLocalVideoId === videoId) {
                    this.lastPlayedLocalVideoId = null;
                }
                this.keptVideoIds.add(videoId);
            }

            if (progress.preloadMode === 'keep' && videoId && this.isCurrentlyPlayingVideo(videoId)) {
                return;
            }

            this.updateStatus({
                state: 'ready',
                videoId,
                metaId: progress.metaId ?? resolvedMeta?.metaId ?? null,
                seriesName: resolvedMeta?.name ?? progress.name,
                season: progress.season ?? resolvedMeta?.season ?? null,
                episode: resolvedMeta?.episode ?? null,
                episodeTitle: resolvedMeta?.title ?? null,
                mode: progress.preloadMode ?? this.prefs.mode,
                progress: 100,
                receivedBytes: progress.received,
                totalBytes: progress.total ?? progress.received,
                isPartial: Boolean(progress.parts),
                reason: null,
                sourceLabel: jobMeta?.sourceLabel ?? null,
            });
            return;
        }

        if (progress.state === 'failed') {
            this.pendingJobs.delete(progress.id);
            this.updateStatus({
                state: 'error',
                videoId,
                metaId: progress.metaId ?? resolvedMeta?.metaId ?? null,
                seriesName: resolvedMeta?.name ?? progress.name,
                season: progress.season ?? resolvedMeta?.season ?? null,
                episode: resolvedMeta?.episode ?? null,
                episodeTitle: resolvedMeta?.title ?? null,
                mode: progress.preloadMode ?? this.prefs.mode,
                progress: null,
                receivedBytes: progress.received,
                totalBytes: progress.total,
                reason: progress.error || 'Preload failed',
                sourceLabel: jobMeta?.sourceLabel ?? null,
            });
            return;
        }

        if (progress.state === 'cancelled') {
            this.pendingJobs.delete(progress.id);
            if (this.status.videoId === videoId && this.status.state !== 'partial-skip') {
                this.updateStatus({
                    ...this.status,
                    state: 'idle',
                    reason: null,
                });
            }
            return;
        }

        if (progress.preloadMode === 'keep' && videoId && this.isCurrentlyPlayingVideo(videoId)) {
            return;
        }

        const pct = progress.total && progress.total > 0
            ? Math.min(99, Math.round((progress.received / progress.total) * 100))
            : null;
        const mappedState: PreloadStatusPayload['state'] =
            progress.state === 'paused'
                ? 'paused'
                : progress.state === 'progressing'
                    ? 'downloading'
                    : 'queued';

        this.updateStatus({
            state: mappedState,
            videoId,
            metaId: progress.metaId ?? resolvedMeta?.metaId ?? null,
            seriesName: resolvedMeta?.name ?? progress.name,
            season: progress.season ?? resolvedMeta?.season ?? null,
            episode: resolvedMeta?.episode ?? null,
            episodeTitle: resolvedMeta?.title ?? null,
            mode: progress.preloadMode ?? this.prefs.mode,
            progress: pct,
            receivedBytes: progress.received,
            totalBytes: progress.total,
            reason: mappedState === 'paused' ? 'Paused while active playback buffers' : null,
            sourceLabel: jobMeta?.sourceLabel ?? null,
        });
    }

    private async fetchAddonStreams(
        addonTransportUrl: string,
        type: string,
        videoId: string
    ): Promise<CandidateStream[]> {
        const base = normalizeAddonBaseUrl(addonTransportUrl);
        if (!base || isLocalLibraryAddon(base)) return [];

        const url = `${base}/stream/${encodeURIComponent(type)}/${encodeURIComponent(videoId)}.json`;
        const ctrl = new AbortController();
        const timeout = setTimeout(() => ctrl.abort(), ADDON_FETCH_TIMEOUT_MS);
        try {
            const res = await fetch(url, {
                signal: ctrl.signal,
                headers: { Accept: 'application/json' },
            });
            if (!res.ok) return [];
            const data = await res.json() as { streams?: unknown };
            return Array.isArray(data?.streams) ? (data.streams as CandidateStream[]) : [];
        } catch {
            return [];
        } finally {
            clearTimeout(timeout);
        }
    }

    private async tryResolveFromTorrentSeasonPack(
        infoHash: string,
        serverUrl: string,
        sources: string[] | null | undefined,
        nextSeason: number | null,
        nextEpisode: number | null,
        currentFileIdx: number | null
    ): Promise<{ source: DownloadSource; sourceUrl: string; sourceLabel: string; expectedBytes: number | null } | null> {
        const cleanHash = infoHash.trim().toLowerCase();
        if (!/^[a-f0-9]{40,64}$/.test(cleanHash)) return null;

        let parsedServer: URL;
        try {
            parsedServer = new URL((serverUrl || 'http://127.0.0.1:11470/').replace(/\/?$/, '/'));
            if (parsedServer.protocol !== 'http:' && parsedServer.protocol !== 'https:') return null;
        } catch {
            return null;
        }

        const trackers = (sources || []).filter((s) => typeof s === 'string' && s.startsWith('tracker:'));
        const ctrl = new AbortController();
        const timeout = setTimeout(() => ctrl.abort(), TORRENT_INSPECT_TIMEOUT_MS);
        try {
            const res = await fetch(`${parsedServer.toString()}${cleanHash}/create`, {
                method: 'POST',
                signal: ctrl.signal,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    torrent: { infoHash: cleanHash },
                    peerSearch: { sources: [`dht:${cleanHash}`, ...trackers], min: 40, max: 150 },
                }),
            });
            if (!res.ok) return null;
            const data = await res.json() as { files?: TorrentFileInfo[] };
            const files = Array.isArray(data?.files) ? data.files : [];
            const matched = findNextEpisodeFileInTorrent(files, nextSeason, nextEpisode, currentFileIdx);
            if (!matched) return null;

            return {
                source: {
                    infoHash: cleanHash,
                    fileIdx: matched.fileIdx,
                    sources: sources ?? null,
                    filename: matched.filename,
                },
                sourceUrl: `${parsedServer.toString()}${cleanHash}/${matched.fileIdx}`,
                sourceLabel: 'Same torrent season pack',
                expectedBytes: matched.length > 0 ? matched.length : null,
            };
        } catch {
            return null;
        } finally {
            clearTimeout(timeout);
        }
    }

    public async triggerPreloadNext(req: PreloadTriggerPayload): Promise<{ started: boolean; status: string }> {
        if (!this.prefs.enabled) {
            return { started: false, status: 'disabled' };
        }
        const nextVideoId = req?.nextVideo?.id?.trim();
        if (!nextVideoId || !req.metaId || nextVideoId === req.currentVideoId) {
            return { started: false, status: 'invalid' };
        }

        // 1. Deduplicate against existing ready files (Preload cache & Downloads library)
        const existingCache = this.cacheEntries.find((e) => e.videoId === nextVideoId && existsSync(e.path));
        const wantsFullEpisode = this.prefs.mode === 'keep' || this.prefs.amount === 'full';
        if (existingCache && this.prefs.mode === 'preload' && !(existingCache.parts && wantsFullEpisode)) {
            this.updateStatus({
                state: 'ready',
                videoId: nextVideoId,
                metaId: req.metaId,
                seriesName: req.seriesName,
                season: req.nextVideo.season,
                episode: req.nextVideo.episode,
                episodeTitle: req.nextVideo.title ?? null,
                mode: 'preload',
                progress: 100,
                receivedBytes: existingCache.size,
                totalBytes: existingCache.size,
                isPartial: Boolean(existingCache.parts),
                reason: null,
                sourceLabel: 'Preloaded cache',
            });
            return { started: false, status: 'already-ready' };
        }

        const useDownloaded = (item: LibraryItem) => {
            this.updateStatus({
                state: 'ready',
                videoId: nextVideoId,
                metaId: req.metaId,
                seriesName: req.seriesName,
                season: req.nextVideo.season,
                episode: req.nextVideo.episode,
                episodeTitle: req.nextVideo.title ?? null,
                mode: 'keep',
                progress: 100,
                receivedBytes: item.size,
                totalBytes: item.size,
                reason: null,
                sourceLabel: 'Downloads library',
            });
            return { started: false, status: 'already-downloaded' };
        };
        // Other downloads only play for their own stream, which is checked once the next one is known
        const kept = this.keptVideoIds.has(nextVideoId) ? await DownloadLibrary.getByVideoId(nextVideoId) : null;
        if (kept) return useDownloaded(kept);

        // 2. Deduplicate against active/paused jobs or concurrent resolution
        const existingJob = downloadController.hasActiveJobForVideoId(nextVideoId);
        if (existingJob || this.resolvingVideoIds.has(nextVideoId)) {
            return { started: false, status: 'already-in-progress' };
        }

        if (this.prefs.mode === 'preload' && !this.isLocationAvailable()) {
            // Don't fall back to the default folder: it may be on a drive the user is keeping free
            logger.warn(`Skipping auto-preload for ${nextVideoId}: location not found: ${this.prefs.location}`);
            return { started: false, status: 'location-unavailable' };
        }

        this.resolvingVideoIds.add(nextVideoId);
        this.updateStatus({
            state: this.playbackBuffering ? 'paused' : 'resolving',
            videoId: nextVideoId,
            metaId: req.metaId,
            seriesName: req.seriesName,
            season: req.nextVideo.season,
            episode: req.nextVideo.episode,
            episodeTitle: req.nextVideo.title ?? null,
            mode: this.prefs.mode,
            progress: null,
            receivedBytes: 0,
            totalBytes: null,
            reason: this.playbackBuffering ? 'Waiting for active playback buffering to finish' : null,
            sourceLabel: null,
        });

        try {
            const origin = this.seriesOriginMap.get(req.metaId);
            const serverUrl = req.streamingServerUrl || origin?.serverUrl || 'http://127.0.0.1:11470/';
            const refStream: CandidateStream | null =
                (req.currentStream && !isLocalLibraryAddon(req.currentStream.url) ? req.currentStream : null) ??
                origin?.stream ??
                null;
            const addonUrl =
                (req.addonTransportUrl && !isLocalLibraryAddon(req.addonTransportUrl) ? req.addonTransportUrl : null) ??
                origin?.addonTransportUrl ??
                null;
            const fallbackAddons = (req.fallbackAddons && req.fallbackAddons.length > 0)
                ? req.fallbackAddons
                : (origin?.fallbackAddons ?? []);

            // Check free disk space before resolving/downloading
            const targetFolder = this.prefs.mode === 'preload' ? this.preloadCacheDir : null;
            if (targetFolder) {
                mkdirSync(targetFolder, { recursive: true });
            }
            const space = downloadController.getDiskSpace(targetFolder);
            if (space && space.free < MIN_FREE_DISK_BYTES) {
                logger.warn(`Skipping auto-preload for ${nextVideoId}: low disk space (${Math.round(space.free / 1048576)} MiB free)`);
                this.updateStatus({
                    ...this.status,
                    state: 'idle',
                    reason: 'Skipped due to low disk space',
                });
                return { started: false, status: 'low-disk-space' };
            }

            let resolved: { source: DownloadSource; sourceUrl: string | null; sourceLabel: string; expectedBytes: number | null } | null = null;

            // Strategy 1: Reuse the currently active torrent season pack if it contains the next episode
            const torrentFromPlayback = extractTorrentFromServerUrl(req.currentPlaybackUrl);
            const currentInfoHash = refStream?.infoHash?.trim().toLowerCase() || torrentFromPlayback?.infoHash || null;
            const currentFileIdx =
                typeof refStream?.fileIdx === 'number'
                    ? refStream.fileIdx
                    : (torrentFromPlayback?.fileIdx ?? null);

            if (currentInfoHash) {
                resolved = await this.tryResolveFromTorrentSeasonPack(
                    currentInfoHash,
                    torrentFromPlayback?.serverUrl || serverUrl,
                    refStream?.sources,
                    req.nextVideo.season,
                    req.nextVideo.episode,
                    currentFileIdx
                );
            }

            // Strategy 2: Use Stremio Core's already-loaded nextStreams if present
            if (!resolved && Array.isArray(req.nextStreams) && req.nextStreams.length > 0) {
                const matched = selectBestMatchingStream(req.nextStreams, refStream);
                if (matched) {
                    resolved = this.streamToDownloadSource(matched, serverUrl, 'Same addon');
                }
            }

            // Strategy 3: Query the same addon directly
            if (!resolved && addonUrl) {
                const addonStreams = await this.fetchAddonStreams(addonUrl, req.type || 'series', nextVideoId);
                const matched = selectBestMatchingStream(addonStreams, refStream);
                if (matched) {
                    resolved = this.streamToDownloadSource(matched, serverUrl, 'Same addon');
                }
            }

            // Strategy 4: Try fallback installed stream addons
            if (!resolved && fallbackAddons.length > 0) {
                const triedBase = normalizeAddonBaseUrl(addonUrl);
                let triedCount = 0;
                for (const candidateAddon of fallbackAddons) {
                    if (triedCount >= MAX_FALLBACK_ADDONS) break;
                    const base = normalizeAddonBaseUrl(candidateAddon);
                    if (!base || base === triedBase || isLocalLibraryAddon(base)) continue;
                    triedCount++;
                    const streams = await this.fetchAddonStreams(candidateAddon, req.type || 'series', nextVideoId);
                    const matched = selectBestMatchingStream(streams, refStream);
                    if (matched) {
                        resolved = this.streamToDownloadSource(matched, serverUrl, 'Installed addon');
                        break;
                    }
                }
            }

            if (!resolved) {
                logger.info(`No downloadable stream found to preload for ${nextVideoId}`);
                this.updateStatus({
                    ...this.status,
                    state: 'idle',
                    reason: null,
                });
                return { started: false, status: 'no-stream-found' };
            }

            if (!this.prefs.enabled) {
                return { started: false, status: 'disabled' };
            }

            const { source } = resolved;
            const downloaded = (await DownloadLibrary.listAll()).find((item) =>
                item.videoId === nextVideoId && item.source && isSameStream(item.source, source));
            if (downloaded) return useDownloaded(downloaded);

            const seconds = this.prefs.mode === 'keep' ? null : preloadAmountSeconds(this.prefs.amount);
            const durationSec = req.currentDurationSec ?? null;

            // Re-check disk space against known episode size + headroom before starting download
            if (resolved.expectedBytes && resolved.expectedBytes > 0) {
                const partialBytes = seconds === null
                    ? null
                    : computePartialPreloadBytes(resolved.expectedBytes, seconds, durationSec);
                const latestSpace = downloadController.getDiskSpace(targetFolder);
                if (latestSpace && latestSpace.free < (partialBytes ?? resolved.expectedBytes) + MIN_FREE_DISK_BYTES) {
                    logger.warn(
                        `Skipping auto-preload for ${nextVideoId}: file (${Math.round(resolved.expectedBytes / 1048576)} MiB) + headroom exceeds free space (${Math.round(latestSpace.free / 1048576)} MiB)`
                    );
                    this.updateStatus({
                        ...this.status,
                        state: 'idle',
                        reason: 'Skipped due to insufficient disk space for episode size',
                    });
                    return { started: false, status: 'low-disk-space' };
                }
            }

            if (
                this.prefs.mode === 'preload' &&
                (
                    !this.activeContext ||
                    this.isCurrentlyPlayingVideo(nextVideoId) ||
                    (req.currentVideoId && this.activeContext.videoId && this.activeContext.videoId !== req.currentVideoId)
                )
            ) {
                logger.info(`Skipping preload for ${nextVideoId}: playback context changed while resolving`);
                this.updateStatus({
                    ...this.status,
                    state: 'idle',
                    videoId: null,
                    progress: null,
                    reason: null,
                });
                return { started: false, status: 'context-changed' };
            }

            const epCode = formatEpisodeCode(req.nextVideo.season, req.nextVideo.episode);
            const displayName = epCode ? `${req.seriesName} - ${epCode}` : req.seriesName;
            const jobId = `preload:${nextVideoId}`;
            const meta: DownloadMeta = {
                videoId: nextVideoId,
                metaId: req.metaId,
                type: req.type || 'series',
                name: req.seriesName,
                season: req.nextVideo.season,
                episode: req.nextVideo.episode,
                title: req.nextVideo.title ?? null,
                poster: req.poster ?? null,
            };

            const relativePath = this.prefs.mode === 'preload'
                ? sanitizeFilenamePart(`${nextVideoId}_${displayName}`)
                : (typeof req.nextVideo.season === 'number' && Number.isFinite(req.nextVideo.season)
                    ? `${sanitizeFilenamePart(req.seriesName)}/Season ${req.nextVideo.season}/${sanitizeFilenamePart(displayName)}`
                    : `${sanitizeFilenamePart(req.seriesName)}/${sanitizeFilenamePart(displayName)}`);

            this.pendingJobs.set(jobId, {
                videoId: nextVideoId,
                meta,
                mode: this.prefs.mode,
                sourceUrl: resolved.sourceUrl,
                infoHash: resolved.source.infoHash ? resolved.source.infoHash.trim().toLowerCase() : null,
                fileIdx: typeof resolved.source.fileIdx === 'number' ? resolved.source.fileIdx : null,
                sourceLabel: resolved.sourceLabel,
            });

            const downloadReq: DownloadRequest = {
                keepExisting: this.prefs.mode === 'keep', // the user may have downloaded another version
                id: jobId,
                name: displayName,
                source: resolved.source,
                relativePath,
                folder: targetFolder,
                serverUrl,
                meta,
                isPreload: true,
                preloadMode: this.prefs.mode,
                skipLibraryAdd: this.prefs.mode === 'preload',
                minFreeHeadroomBytes: MIN_FREE_DISK_BYTES,
                partial: seconds === null ? null : { seconds, durationSec },
            };

            const [enqueued] = downloadController.enqueueRequests([downloadReq]);
            if (!enqueued?.success) {
                this.pendingJobs.delete(jobId);
                return { started: false, status: enqueued?.error || 'enqueue-failed' };
            }

            logger.info(`Started background preload (${this.prefs.mode}) for ${displayName} [${nextVideoId}] via ${resolved.sourceLabel}`);
            return { started: true, status: 'started' };
        } catch (err) {
            logger.error(`Auto-preload failed for ${nextVideoId}: ${err}`);
            this.updateStatus({
                ...this.status,
                state: 'error',
                reason: err instanceof Error ? err.message : String(err),
            });
            return { started: false, status: 'error' };
        } finally {
            this.resolvingVideoIds.delete(nextVideoId);
        }
    }

    private streamToDownloadSource(
        stream: CandidateStream,
        serverUrl: string,
        sourceLabel: string
    ): { source: DownloadSource; sourceUrl: string | null; sourceLabel: string; expectedBytes: number | null } {
        const expectedBytes =
            typeof stream.behaviorHints?.videoSize === 'number' &&
            Number.isFinite(stream.behaviorHints.videoSize) &&
            stream.behaviorHints.videoSize > 0
                ? stream.behaviorHints.videoSize
                : null;
        if (stream.infoHash) {
            const cleanHash = stream.infoHash.trim().toLowerCase();
            const fileIdx = typeof stream.fileIdx === 'number' ? stream.fileIdx : null;
            const cleanServer = (serverUrl || 'http://127.0.0.1:11470/').replace(/\/?$/, '/');
            return {
                source: {
                    infoHash: cleanHash,
                    fileIdx,
                    sources: stream.sources ?? null,
                    filename: stream.behaviorHints?.filename ?? null,
                },
                sourceUrl: fileIdx !== null ? `${cleanServer}${cleanHash}/${fileIdx}` : null,
                sourceLabel,
                expectedBytes,
            };
        }
        return {
            source: {
                url: stream.url ?? null,
                filename: stream.behaviorHints?.filename ?? null,
            },
            sourceUrl: stream.url ?? null,
            sourceLabel,
            expectedBytes,
        };
    }

    public initIPC(): void {
        if (this.ipcInitialized) return;
        this.ipcInitialized = true;

        ipcMain.handle(IPC_CHANNELS.PRELOAD_GET_PREFS, () => this.getPrefs());
        ipcMain.handle(IPC_CHANNELS.PRELOAD_SET_PREFS, (_event, partial: Partial<AutoPreloadPrefs>) =>
            this.setPrefs(partial)
        );
        ipcMain.handle(IPC_CHANNELS.PRELOAD_GET_STATUS, () => this.getStatus());
        ipcMain.handle(IPC_CHANNELS.PRELOAD_GET_CACHE_INFO, () => this.getCacheInfo());
        ipcMain.handle(IPC_CHANNELS.PRELOAD_CHOOSE_LOCATION, async (event) => {
            try {
                const prefs = await this.chooseLocation(BrowserWindow.fromWebContents(event.sender));
                return { prefs };
            } catch (err) {
                return { prefs: null, error: (err as Error).message };
            }
        });
        ipcMain.handle(IPC_CHANNELS.PRELOAD_CLEAR_CACHE, () => this.clearPreloadCache());
        ipcMain.handle(IPC_CHANNELS.PRELOAD_TRIGGER_NEXT, (_event, payload: PreloadTriggerPayload) =>
            this.triggerPreloadNext(payload)
        );
        ipcMain.on(IPC_CHANNELS.PRELOAD_UPDATE_CONTEXT, (_event, payload: ActiveEpisodeContextPayload | null) => {
            this.updateActiveContext(payload);
        });
        ipcMain.on(IPC_CHANNELS.PRELOAD_LOAD_HINT, (_event, videoId: string | null) => {
            this.setLoadHintVideoId(videoId);
        });
        ipcMain.on(IPC_CHANNELS.PRELOAD_MARK_WATCHED, (_event, videoId: string) => {
            this.markVideoWatched(videoId);
        });
    }
}

export const preloadController = new PreloadController();
