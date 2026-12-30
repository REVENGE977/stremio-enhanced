export type AutoPreloadMode = 'preload' | 'keep';

/** How much of the next episode to preload: about this many seconds, or all of it. */
export type PreloadAmount = 'seconds:30' | 'seconds:120' | 'seconds:300' | 'full';

export interface AutoPreloadPrefs {
    enabled: boolean;
    mode: AutoPreloadMode;
    /** Only used by the "preload" mode. "keep" always downloads the whole episode. */
    amount: PreloadAmount;
    /** Trigger rule: "percent:<10-95>" or "remaining:<1-60>" (minutes remaining). */
    trigger: string;
    notifyReady: boolean;
    /** Folder chosen for "preload" mode, or empty for the app's data folder. */
    location: string;
}

export interface PreloadCacheInfo {
    count: number;
    totalBytes: number;
    /** Folder new preloads are saved in. */
    folder: string;
    /** False when the chosen location is missing, e.g. an unplugged drive. */
    available: boolean;
}

export interface PreloadTriggerOption {
    id: string;
    label: string;
}

export const DEFAULT_AUTO_PRELOAD_PREFS: AutoPreloadPrefs = {
    enabled: false,
    mode: 'preload',
    amount: 'seconds:120',
    trigger: 'percent:50',
    notifyReady: true,
    location: '',
};

export const PRELOAD_AMOUNT_OPTIONS: readonly { id: PreloadAmount; label: string }[] = [
    { id: 'seconds:30', label: 'Start only (about 30 seconds)' },
    { id: 'seconds:120', label: 'About 2 minutes' },
    { id: 'seconds:300', label: 'About 5 minutes' },
    { id: 'full', label: 'Full episode' },
] as const;

export const PRELOAD_TRIGGER_OPTIONS: readonly PreloadTriggerOption[] = [
    { id: 'percent:25', label: 'At 25% watched' },
    { id: 'percent:50', label: 'At 50% watched (Default)' },
    { id: 'percent:70', label: 'At 70% watched' },
    { id: 'percent:80', label: 'At 80% watched' },
    { id: 'remaining:15', label: '15 minutes remaining' },
    { id: 'remaining:10', label: '10 minutes remaining' },
    { id: 'remaining:5', label: '5 minutes remaining' },
    { id: 'remaining:2', label: '2 minutes remaining' },
] as const;

export interface TorrentFileInfo {
    name: string;
    path?: string;
    length: number;
}

export interface CandidateStream {
    url?: string | null;
    infoHash?: string | null;
    fileIdx?: number | null;
    sources?: string[] | null;
    name?: string | null;
    title?: string | null;
    description?: string | null;
    externalUrl?: string | null;
    behaviorHints?: {
        bingeGroup?: string | null;
        filename?: string | null;
        videoSize?: number | null;
        videoHash?: string | null;
        notWebReady?: boolean;
    } | null;
}

export interface PreloadStatusPayload {
    state: 'idle' | 'resolving' | 'queued' | 'downloading' | 'paused' | 'ready' | 'playing-local' | 'partial-skip' | 'error';
    videoId: string | null;
    metaId: string | null;
    seriesName: string | null;
    season: number | null;
    episode: number | null;
    episodeTitle: string | null;
    mode: AutoPreloadMode;
    progress: number | null; // 0..100
    receivedBytes: number;
    totalBytes: number | null;
    /** Only the start of the episode is preloaded. */
    isPartial?: boolean;
    reason?: string | null;
    sourceLabel?: string | null;
}

export interface ParsedEpisodeInfo {
    season: number | null;
    episodes: number[];
}

const VIDEO_EXT_RE = /\.(mkv|mp4|avi|webm|mov|m4v|ts|wmv|flv)$/i;
const EXCLUDED_FILE_RE = /(?:^|[\\/._\-\s])(sample|trailer|teaser|preview|featurette|deleted[\s._-]?scenes?|extras?|bonus|ncop|nced|pv\d*|cm\d*|creditless|clean[\s._-]?(?:op|ed)|menu)(?:$|[\\/._\-\s])/i;
const EXCLUDED_SPECIAL_RE = /(?:^|[\\/._\-\s])(ova\d*|oad\d*|specials?|recap|opening\d*|ending\d*|sp\d+)(?:$|[\\/._\-\s])/i;

export function parseAutoPreloadMode(raw: unknown): AutoPreloadMode {
    if (typeof raw === 'string' && raw.trim().toLowerCase() === 'keep') {
        return 'keep';
    }
    return 'preload';
}

export function parsePreloadAmount(raw: unknown): PreloadAmount | null {
    return PRELOAD_AMOUNT_OPTIONS.find((option) => option.id === raw)?.id ?? null;
}

/** How many seconds an amount stands for, or null for the full episode. */
export function preloadAmountSeconds(amount: PreloadAmount): number | null {
    return amount === 'full' ? null : Number(amount.slice('seconds:'.length));
}

const MIN_PARTIAL_PRELOAD_BYTES = 16 * 1024 * 1024;
const FALLBACK_EPISODE_SECONDS = 45 * 60;

/**
 * How many bytes hold about `seconds` of a video, or null if that's (nearly) all of it.
 * `durationSec` is the expected length of the video, if known.
 */
export function computePartialPreloadBytes(
    fullSize: number,
    seconds: number,
    durationSec: number | null | undefined
): number | null {
    const duration = durationSec && durationSec >= 60 ? durationSec : FALLBACK_EPISODE_SECONDS;
    // The start can need far more than the average bitrate, so fetch some more than that.
    const bytes = Math.ceil((fullSize / duration) * seconds * 1.5);
    const wanted = Math.max(bytes, MIN_PARTIAL_PRELOAD_BYTES);
    return wanted < fullSize * 0.8 ? wanted : null;
}

export function parsePreloadTrigger(raw: unknown): string {
    if (typeof raw !== 'string') return DEFAULT_AUTO_PRELOAD_PREFS.trigger;
    const trimmed = raw.trim().toLowerCase();
    const pctMatch = trimmed.match(/^percent:(\d{1,3})$/);
    if (pctMatch) {
        const val = Number(pctMatch[1]);
        if (Number.isFinite(val) && val >= 5 && val <= 95) {
            return `percent:${Math.round(val)}`;
        }
    }
    const remMatch = trimmed.match(/^remaining:(\d{1,3})$/);
    if (remMatch) {
        const val = Number(remMatch[1]);
        if (Number.isFinite(val) && val >= 1 && val <= 120) {
            return `remaining:${Math.round(val)}`;
        }
    }
    return DEFAULT_AUTO_PRELOAD_PREFS.trigger;
}

export function parseAutoPreloadPrefs(raw: unknown): AutoPreloadPrefs {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ...DEFAULT_AUTO_PRELOAD_PREFS };
    }
    const obj = raw as Record<string, unknown>;
    return {
        enabled: Boolean(obj.enabled),
        mode: parseAutoPreloadMode(obj.mode),
        // Before this could be chosen, preloading always fetched the full episode. Keep that for whoever uses it.
        amount: parsePreloadAmount(obj.amount) ?? (obj.enabled ? 'full' : DEFAULT_AUTO_PRELOAD_PREFS.amount),
        trigger: parsePreloadTrigger(obj.trigger),
        notifyReady: obj.notifyReady !== false,
        location: typeof obj.location === 'string' ? obj.location.trim() : '',
    };
}

export function shouldTriggerPreload(timePosSec: number, durationSec: number, trigger: string): boolean {
    if (!Number.isFinite(timePosSec) || !Number.isFinite(durationSec)) return false;
    // Guard against bogus/uninitialized durations or the first few seconds of playback.
    if (durationSec < 60 || timePosSec < 5) return false;

    const normalized = parsePreloadTrigger(trigger);
    if (normalized.startsWith('percent:')) {
        const threshold = Number(normalized.slice('percent:'.length));
        return (timePosSec / durationSec) * 100 >= threshold;
    }
    if (normalized.startsWith('remaining:')) {
        const remainingMinutes = Number(normalized.slice('remaining:'.length));
        return durationSec - timePosSec <= remainingMinutes * 60;
    }
    return (timePosSec / durationSec) * 100 >= 50;
}

export function formatEpisodeCode(season?: number | null, episode?: number | null): string {
    if (typeof episode !== 'number' || !Number.isFinite(episode)) return '';
    const epStr = String(Math.max(0, Math.round(episode))).padStart(2, '0');
    if (typeof season === 'number' && Number.isFinite(season) && season >= 0) {
        const sStr = String(Math.round(season)).padStart(2, '0');
        return `S${sStr}E${epStr}`;
    }
    return `E${epStr}`;
}

export function extractTorrentFromServerUrl(
    rawUrl: unknown
): { serverUrl: string; infoHash: string; fileIdx: number } | null {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        const match = parsed.pathname.match(/^\/([a-f0-9]{40,64})\/(\d+)(?:\/.*)?$/i);
        if (!match) return null;
        const fileIdx = Number(match[2]);
        if (!Number.isInteger(fileIdx) || fileIdx < 0) return null;
        return {
            serverUrl: `${parsed.origin}/`,
            infoHash: match[1].toLowerCase(),
            fileIdx,
        };
    } catch {
        return null;
    }
}

/**
 * Parses Stremio Web's player route hash:
 * `#/player/<stream>/<streamTransportUrl>/<metaTransportUrl>/<type>/<metaId>/<videoId>`
 */
export function parsePlayerHashVideoId(
    rawHash: unknown
): { type: string; metaId: string; videoId: string } | null {
    if (typeof rawHash !== 'string') return null;
    const idx = rawHash.indexOf('#/player/');
    if (idx === -1) return null;
    const body = rawHash.slice(idx + '#/player/'.length).split('?')[0];
    const parts = body.split('/').filter((p) => p.length > 0);
    if (parts.length < 6) return null;
    try {
        const type = decodeURIComponent(parts[3]);
        const metaId = decodeURIComponent(parts[4]);
        const videoId = decodeURIComponent(parts[5]);
        if (!type || !metaId || !videoId) return null;
        return { type, metaId, videoId };
    } catch {
        return null;
    }
}

function expandEpisodeRange(start: number, end: number): number[] {
    if (!Number.isInteger(start) || !Number.isInteger(end) || end < start || end - start > 6) {
        return [start];
    }
    const out: number[] = [];
    for (let e = start; e <= end; e++) out.push(e);
    return out;
}

function parseSeasonFromFolderPath(fullPath: string): number | null {
    const normalized = fullPath.replace(/\\/g, '/');
    const dirPart = normalized.includes('/') ? normalized.slice(0, normalized.lastIndexOf('/')) : '';
    if (!dirPart) return null;
    const m = dirPart.match(/(?:^|\/|\b)(?:season|saison|temporada|staffel|stagione|s)[\s._-]*0*(\d{1,2})(?:\b|\/|$)/i);
    return m ? Number(m[1]) : null;
}

/**
 * Extracts season and episode number(s) from a video filename or torrent path.
 */
export function parseEpisodeFromFilename(fullPath: string): ParsedEpisodeInfo | null {
    const normalized = fullPath.replace(/\\/g, '/');
    const basename = normalized.slice(normalized.lastIndexOf('/') + 1);
    const stem = basename.replace(/\.[^.]+$/, '');
    const folderSeason = parseSeasonFromFolderPath(normalized);

    // 1. Standard S01E02, S01E02E03, S01E02-E03, S01.E02, S01_E02
    const seMatch = stem.match(/(?:^|[\s._\-[(\]])S0*(\d{1,2})[\s._-]*E0*(\d{1,4})(?:(?:[\s._-]*E|-)0*(\d{1,4}))?(?=$|[\s._\-\])v])/i);
    if (seMatch) {
        const season = Number(seMatch[1]);
        const firstEp = Number(seMatch[2]);
        const secondEp = seMatch[3] ? Number(seMatch[3]) : null;
        return {
            season,
            episodes: secondEp !== null ? expandEpisodeRange(firstEp, secondEp) : [firstEp],
        };
    }

    // 2. 1x02, 01x02-03
    const xMatch = stem.match(/(?:^|[\s._\-[(\]])0*(\d{1,2})x0*(\d{1,4})(?:-0*(\d{1,4}))?(?=$|[\s._\-\])v])/i);
    if (xMatch) {
        const season = Number(xMatch[1]);
        const firstEp = Number(xMatch[2]);
        const secondEp = xMatch[3] ? Number(xMatch[3]) : null;
        return {
            season,
            episodes: secondEp !== null ? expandEpisodeRange(firstEp, secondEp) : [firstEp],
        };
    }

    // 3. Explicit "Episode 02" / "Ep 02" / "Ep.02"
    const epWordMatch = stem.match(/(?:^|[\s._\-[(\]])(?:episode|ep)[\s._-]*0*(\d{1,4})(?=$|[\s._\-\])v])/i);
    if (epWordMatch) {
        return {
            season: folderSeason,
            episodes: [Number(epWordMatch[1])],
        };
    }

    // 4. Anime / fansub style: "- 02 " or " - 02v2 [" or "[02]" (ignoring resolution tokens like 1080/720/264/265)
    const strippedTech = stem
        .replace(/\b(?:2160|1080|720|576|480|360)p\b/gi, '')
        .replace(/\b(?:x|h)[\s._-]?(?:264|265)\b/gi, '')
        .replace(/\b(?:10|8)[\s._-]?bit\b/gi, '')
        .replace(/\b(?:19|20)\d{2}\b/g, '')
        .replace(/\[[0-9a-f]{8}\]/gi, '');

    const dashEp = strippedTech.match(/(?:^|\s)-\s*0*(\d{1,4})(?:v\d)?(?=\s|$|[\[(._-])/);
    if (dashEp) {
        return {
            season: folderSeason,
            episodes: [Number(dashEp[1])],
        };
    }

    const standaloneEp = strippedTech.match(/(?:^|[\s._\-])E0*(\d{1,4})(?:v\d)?(?=$|[\s._\-\])])/i);
    if (standaloneEp) {
        return {
            season: folderSeason,
            episodes: [Number(standaloneEp[1])],
        };
    }

    // 5. Season folder + leading episode number (e.g. "Season 1/02 - Title.mkv")
    if (folderSeason !== null) {
        const leadingNum = strippedTech.match(/^\s*0*(\d{1,3})(?:[\s._\-]|$)/);
        if (leadingNum) {
            return {
                season: folderSeason,
                episodes: [Number(leadingNum[1])],
            };
        }
    }

    // 6. Bare numbered filename (e.g. "02.mkv" or zero-padded "02 - Title.mkv"),
    // avoiding numeric show titles like "86 - Special.mkv" or "24 - Pilot.mkv".
    const bareExact = strippedTech.match(/^\s*0*(\d{1,3})(?:v\d)?\s*$/);
    if (bareExact) {
        return {
            season: folderSeason,
            episodes: [Number(bareExact[1])],
        };
    }
    const zeroPaddedLeading = strippedTech.match(/^\s*0(\d{1,2})(?:v\d)?(?:\s*[-._]\s*\S)/);
    if (zeroPaddedLeading) {
        return {
            season: folderSeason,
            episodes: [Number(zeroPaddedLeading[1])],
        };
    }

    // 7. Trailing space-separated episode number before brackets/tags (e.g. "Show Name 02 [1080p].mkv")
    const trailingNum = strippedTech.match(/(?:^|\s)0*(\d{1,4})(?:v\d)?(?=\s*(?:\[|\(|$))/);
    if (trailingNum) {
        return {
            season: folderSeason,
            episodes: [Number(trailingNum[1])],
        };
    }

    return null;
}

/**
 * Extracts season/episode numbers from a Stremio video ID as a fallback when `seriesInfo` is absent.
 * Examples: "tt0903747:1:2" -> { season: 1, episode: 2 }, "kitsu:12345:8" -> { season: null, episode: 8 }.
 */
export function parseEpisodeFromVideoId(videoId: unknown): { season: number | null; episode: number | null } {
    if (typeof videoId !== 'string' || !videoId.trim()) {
        return { season: null, episode: null };
    }
    const parts = videoId.trim().split(':');
    if (parts.length >= 3) {
        const last = Number(parts[parts.length - 1]);
        const prev = Number(parts[parts.length - 2]);
        // e.g. "tt0903747:1:2" or "tmdb:1396:1:2"
        if (Number.isInteger(last) && last >= 0 && Number.isInteger(prev) && prev >= 0 && parts[0] !== 'kitsu' && parts[0] !== 'mal') {
            return { season: prev, episode: last };
        }
        // e.g. "kitsu:12345:8" or "mal:52991:8"
        if (Number.isInteger(last) && last >= 0) {
            return { season: null, episode: last };
        }
    }
    return { season: null, episode: null };
}

/**
 * Finds the matching file index for `(nextSeason, nextEpisode)` inside a torrent file list.
 */
export function findNextEpisodeFileInTorrent(
    files: readonly TorrentFileInfo[],
    nextSeason: number | null,
    nextEpisode: number | null,
    currentFileIdx?: number | null
): { fileIdx: number; filename: string; length: number } | null {
    if (!Array.isArray(files) || files.length < 2) return null;
    if (typeof nextEpisode !== 'number' || !Number.isFinite(nextEpisode) || nextEpisode < 0) return null;

    const candidates: Array<{ fileIdx: number; filename: string; length: number; score: number }> = [];

    for (let i = 0; i < files.length; i++) {
        if (typeof currentFileIdx === 'number' && i === currentFileIdx) continue;
        const file = files[i];
        const fullName = file.path || file.name || '';
        if (!fullName || !VIDEO_EXT_RE.test(fullName)) continue;
        if (EXCLUDED_FILE_RE.test(fullName)) continue;
        if (nextSeason !== 0 && EXCLUDED_SPECIAL_RE.test(fullName)) continue;

        const parsed = parseEpisodeFromFilename(fullName);
        if (!parsed || !parsed.episodes.includes(nextEpisode)) continue;

        // Never match explicit Season 0 (Specials) when looking for a regular/seasonless episode
        if (parsed.season === 0 && nextSeason !== 0) continue;

        let score = 0;
        if (typeof nextSeason === 'number' && Number.isFinite(nextSeason)) {
            if (parsed.season === nextSeason) {
                score += 100;
            } else if (parsed.season === null) {
                // Season omitted in filename (common in single-season packs / anime)
                score += 40;
            } else {
                // Explicit season mismatch -> reject
                continue;
            }
        } else {
            score += 50;
        }

        // Prefer single-episode file over multi-episode combined file
        if (parsed.episodes.length === 1) score += 20;
        // Slightly prefer larger video file when duplicates exist (e.g., main encode vs small bonus)
        if (file.length > 20 * 1024 * 1024) score += 10;

        candidates.push({
            fileIdx: i,
            filename: fullName,
            length: file.length || 0,
            score,
        });
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b.score - a.score || b.length - a.length);
    const best = candidates[0];
    return { fileIdx: best.fileIdx, filename: best.filename, length: best.length };
}

function getStreamText(stream: CandidateStream): string {
    return [
        stream.name || '',
        stream.title || '',
        stream.description || '',
        stream.behaviorHints?.filename || '',
    ]
        .join(' ')
        .toLowerCase();
}

function extractQualityToken(text: string): string | null {
    if (/\b(?:2160p|4k|uhd)\b/i.test(text)) return '2160p';
    if (/\b1080p\b/i.test(text)) return '1080p';
    if (/\b720p\b/i.test(text)) return '720p';
    if (/\b(?:480p|576p|sd)\b/i.test(text)) return '480p';
    return null;
}

function extractFeatureTokens(text: string): Set<string> {
    const tokens = new Set<string>();
    if (/\b(?:hevc|x265|h\.?265)\b/i.test(text)) tokens.add('hevc');
    if (/\b(?:avc|x264|h\.?264)\b/i.test(text)) tokens.add('avc');
    if (/\bav1\b/i.test(text)) tokens.add('av1');
    if (/\b(?:hdr10\+?|hdr)\b/i.test(text)) tokens.add('hdr');
    if (/\b(?:dv|dovi|dolby[\s._-]?vision)\b/i.test(text)) tokens.add('dv');
    if (/\bremux\b/i.test(text)) tokens.add('remux');
    if (/\bweb[\s._-]?dl\b/i.test(text)) tokens.add('web-dl');
    if (/\bwebrip\b/i.test(text)) tokens.add('webrip');
    if (/\bblu[\s._-]?ray|bdrip\b/i.test(text)) tokens.add('bluray');
    return tokens;
}

function extractReleaseGroup(stream: CandidateStream): string | null {
    const src = stream.behaviorHints?.filename || stream.title || stream.description || '';
    const firstLine = src.split('\n')[0] || '';
    // Standard scene/p2p suffix: "-GROUP.mkv" or "-GROUP"
    const suffixMatch = firstLine.match(/-([a-zA-Z0-9]{2,16})(?:\.[a-z0-9]{2,4})?\s*$/);
    if (suffixMatch) return suffixMatch[1].toLowerCase();
    // Anime fansub prefix: "[SubsPlease]"
    const bracketMatch = firstLine.match(/^\s*\[([^\]]{2,24})\]/);
    if (bracketMatch) return bracketMatch[1].trim().toLowerCase();
    return null;
}

function extractSeeders(text: string): number {
    const m = text.match(/(?:👤|seeds?:?|seeders?:?)\s*(\d{1,6})/i);
    return m ? Number(m[1]) : 0;
}

export function isDownloadableStream(stream: CandidateStream | null | undefined): boolean {
    if (!stream || typeof stream !== 'object') return false;
    if (typeof stream.url === 'string' && /^https?:\/\//i.test(stream.url)) return true;
    if (typeof stream.infoHash === 'string' && /^[a-f0-9]{40,64}$/i.test(stream.infoHash.trim())) return true;
    return false;
}

/**
 * Selects the closest matching stream for the next episode from a list of addon streams,
 * prioritizing Stremio's `bingeGroup`, same torrent `infoHash`, quality, codec/HDR, and release group.
 */
export function selectBestMatchingStream(
    candidates: readonly CandidateStream[],
    currentStream?: CandidateStream | null
): CandidateStream | null {
    const valid = candidates.filter(isDownloadableStream);
    if (valid.length === 0) return null;
    if (!currentStream) return valid[0];

    const curBinge = currentStream.behaviorHints?.bingeGroup?.trim() || '';
    const curHash = currentStream.infoHash?.trim().toLowerCase() || '';
    const curName = (currentStream.name || '').trim().toLowerCase();
    const curText = getStreamText(currentStream);
    const curQuality = extractQualityToken(curText);
    const curFeatures = extractFeatureTokens(curText);
    const curGroup = extractReleaseGroup(currentStream);
    const curIsHttp = Boolean(currentStream.url && !currentStream.infoHash);
    const curSize = typeof currentStream.behaviorHints?.videoSize === 'number'
        ? currentStream.behaviorHints.videoSize
        : null;

    let bestStream: CandidateStream = valid[0];
    let bestScore = -Infinity;

    for (let i = 0; i < valid.length; i++) {
        const cand = valid[i];
        let score = 0;

        const candBinge = cand.behaviorHints?.bingeGroup?.trim() || '';
        if (curBinge && candBinge && candBinge === curBinge) {
            score += 1000;
        }

        const candHash = cand.infoHash?.trim().toLowerCase() || '';
        if (curHash && candHash && candHash === curHash) {
            score += 300;
        }

        const candName = (cand.name || '').trim().toLowerCase();
        if (curName && candName && candName === curName) {
            score += 120;
        }

        const candText = getStreamText(cand);
        const candQuality = extractQualityToken(candText);
        if (curQuality && candQuality && candQuality === curQuality) {
            score += 65;
        }

        const candFeatures = extractFeatureTokens(candText);
        for (const feat of curFeatures) {
            if (candFeatures.has(feat)) score += 15;
        }

        const candGroup = extractReleaseGroup(cand);
        if (curGroup && candGroup && candGroup === curGroup) {
            score += 45;
        }

        const candIsHttp = Boolean(cand.url && !cand.infoHash);
        if (curIsHttp === candIsHttp) {
            score += 30;
        }

        const candSize = typeof cand.behaviorHints?.videoSize === 'number'
            ? cand.behaviorHints.videoSize
            : null;
        if (curSize && candSize && curSize > 0 && candSize > 0) {
            const ratio = Math.min(curSize, candSize) / Math.max(curSize, candSize);
            if (ratio >= 0.5) score += Math.round(ratio * 20);
        }

        if (!candIsHttp) {
            const seeders = extractSeeders(candText);
            if (seeders > 0) {
                score += Math.min(20, Math.log10(seeders + 1) * 8);
            }
        }

        // Preserve addon's own ordering gently as tie-breaker
        score -= i * 0.05;

        if (score > bestScore) {
            bestScore = score;
            bestStream = cand;
        }
    }

    return bestStream;
}
