import type { StreamSource } from "../interfaces/Downloads";
import { extractTorrentFromServerUrl } from "./NextEpisodeMatcher";

/** Null for anything but http(s) links. */
export function parseUrl(url: unknown): URL | null {
    try {
        const parsed = new URL(String(url));
        return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
    } catch {
        return null;
    }
}

/** The address behind a link of the streaming server's proxy (/proxy/d=<site>&h=<header>/<path>). */
function withoutProxy(url: URL): URL {
    const [, options, path] = url.pathname.match(/^\/proxy\/([^/]+)(\/.*)$/) ?? [];
    const site = options && parseUrl(new URLSearchParams(options).get("d"));
    return site ? new URL(path + url.search, site.origin) : url;
}

/** Tells streams apart: two with the same key play the same file. Null if it isn't known which file that is. */
export function streamKey(source: StreamSource): string | null {
    const url = parseUrl(source.url);
    const torrent = url && extractTorrentFromServerUrl(url.href);
    if (torrent) return `${torrent.infoHash}/${torrent.fileIdx}`;
    if (url) return withoutProxy(url).href;
    return source.infoHash && typeof source.fileIdx === "number" ? `${source.infoHash.toLowerCase()}/${source.fileIdx}` : null;
}

/** For two streams of the same video. Torrents that don't say which file they mean count as the same if the torrent is. */
export function isSameStream(a: StreamSource, b: StreamSource): boolean {
    const [keyA, keyB] = [streamKey(a), streamKey(b)];
    if (keyA && keyB) return keyA === keyB;
    return !!a.infoHash && a.infoHash.toLowerCase() === b.infoHash?.toLowerCase();
}
