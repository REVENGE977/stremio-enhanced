import type { DownloadMeta, DownloadRequest, DownloadSource, StreamContext, TorrentRef } from "../interfaces/Downloads";
import { downloadTitle } from "./DownloadFormat";
import { extractTorrentFromServerUrl, formatEpisodeCode } from "./NextEpisodeMatcher";
import { parseUrl } from "./StreamKey";

export const DOWNLOAD_ID_PREFIX = "enhanced:";

const TORRENT_LINK_RE = /^(https?:\/\/[^?#]*?\/)([a-f0-9]{40})\/(-?\d+)(?:[/?#]|$)/i;

function serverOrigins(context: StreamContext): Set<string> {
    return new Set((context.serverUrls ?? []).map(url => parseUrl(url)?.origin).filter((o): o is string => !!o));
}

function isYouTube(url: string): boolean {
    return /(^|\.)(youtube\.com|youtu\.be)$/i.test(parseUrl(url)?.hostname ?? "");
}

/** HLS and DASH links are playlists, not video files. */
export function isPlaylistUrl(url: string): boolean {
    return /\.(m3u8?|mpd)$/i.test(parseUrl(url)?.pathname ?? "");
}

function getSource(context: StreamContext): { source: DownloadSource; serverUrl: string | null } | null {
    const link = (context.downloadLink ?? context.streamingLink ?? "").match(TORRENT_LINK_RE);
    const linkedToServer = link && serverOrigins(context).has(new URL(link[1]).origin);
    const server = context.serverUrls?.find(url => parseUrl(url)) ?? null;

    // Debrid addons can name the torrent next to their own link, which is what plays then
    const hasOwnLink = !!parseUrl(context.url) && !extractTorrentFromServerUrl(context.url);
    if ((context.infoHash && !hasOwnLink) || linkedToServer) {
        const linkIdx = link ? Number(link[3]) : -1;
        return {
            source: {
                infoHash: (context.infoHash || link![2]).toLowerCase(),
                fileIdx: context.fileIdx ?? (linkIdx >= 0 ? linkIdx : null),
                sources: context.sources ?? null,
                filename: context.filename ?? null,
            },
            serverUrl: linkedToServer ? link[1] : server,
        };
    }

    const url = (context.needsProxy ? context.streamingLink : null) ?? context.downloadLink ?? context.url;
    if (!url || !parseUrl(url) || isYouTube(url)) return null;
    return { source: { url, filename: context.filename ?? null }, serverUrl: server };
}

/** One folder or file name. Slashes would create extra folders, and Windows drops dots at the end. */
function toFileName(text: string): string {
    return text
        .replace(/\s*[:/\\|]+\s*/g, " - ")
        .replace(/[<>"?*\u0000-\u001f]/g, "")
        .replace(/\s+/g, " ")
        .replace(/^[\s.-]+|[\s.-]+$/g, "")
        .slice(0, 120)
        .trim();
}

/** Whether there's anything in this stream that can be saved as a file. */
export function isDownloadable(context: StreamContext): boolean {
    return getSource(context) !== null;
}

/** Whether this is a streaming server on this computer. */
export function isLocalServerUrl(url: unknown): url is string {
    return ["127.0.0.1", "localhost", "[::1]"].includes(parseUrl(url)?.hostname ?? "");
}

/** The torrent that this computer's streaming server downloads to play the stream, or null if there's none. */
export function getPlayingTorrent(context: StreamContext): TorrentRef | null {
    const resolved = getSource(context);
    const infoHash = resolved?.source.infoHash;
    // The address in the stream's own link is the one it plays from. The others can be missing the port.
    const serverUrl = [resolved?.serverUrl, ...(context.serverUrls ?? [])].find(isLocalServerUrl);
    return infoHash && serverUrl ? { infoHash, serverUrl } : null;
}

/** Turns a stream into a request for the download queue, or null if it can't be downloaded. */
export function createDownloadRequest(context: StreamContext, folder: string | null): DownloadRequest | null {
    const resolved = getSource(context);
    if (!resolved) return null;
    const { source, serverUrl } = resolved;

    const fallbackName = (context.filename ?? "").replace(/\.\w{2,4}$/, "") || (context.streamName ?? "").split("\n")[0];
    const name = (context.name || fallbackName || "Video").trim();
    const sourceId = source.infoHash ? `${source.infoHash}/${source.fileIdx ?? ""}` : source.url!;
    // Streams opened without a title, e.g. from a pasted link
    const videoId = context.videoId || `file:${sourceId}`;
    const version = [context.streamName, context.filename].map(text => text?.replace(/\s+/g, " ").trim()).filter(Boolean).join(" · ");
    const meta: DownloadMeta = {
        videoId,
        metaId: context.metaId || videoId,
        type: context.type || "other",
        name,
        season: context.season ?? null,
        episode: context.episode ?? null,
        title: context.episodeTitle ?? null,
        poster: context.poster ?? null,
        version: version.slice(0, 300) || null,
        playerLink: context.playerLink ?? null,
    };

    const base = toFileName(name) || "Video";
    const code = formatEpisodeCode(meta.season, meta.episode);
    const relativePath = code
        ? [base, ...(typeof meta.season === "number" ? [`Season ${meta.season}`] : []), `${base} - ${code}`].join("/")
        : `${base}/${base}`;

    return {
        id: `${DOWNLOAD_ID_PREFIX}${videoId}:${sourceId}`,
        name: downloadTitle(meta),
        source,
        relativePath,
        folder,
        serverUrl,
        meta,
        keepExisting: true,
    };
}
