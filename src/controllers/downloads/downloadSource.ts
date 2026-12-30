import { extname } from "path";
import type { DownloadJob, StreamSource } from "../../interfaces/Downloads";
import { extractTorrentFromServerUrl } from "../../utils/NextEpisodeMatcher";
import { MEDIA_EXT } from "./downloadPaths";

const SERVER_WAIT_MS = 120_000;
const SERVER_RETRY_MS = 3_000;

export const VIDEO_EXT = /\.(mkv|mp4|avi|webm|mov|m4v|ts|wmv|flv)$/i;

const MIME_EXTENSIONS: Record<string, string> = {
    "video/mp4": ".mp4",
    "video/x-matroska": ".mkv",
    "video/webm": ".webm",
    "video/x-msvideo": ".avi",
    "video/quicktime": ".mov",
    "video/mp2t": ".ts",
};

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((done, fail) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); fail(new Error("aborted")); }, { once: true });
});

/** What the player will load for this stream. For torrents, that includes which file was picked. */
export function librarySource(job: DownloadJob): StreamSource {
    const torrent = job.source.infoHash ? extractTorrentFromServerUrl(job.url) : null;
    return torrent ? { infoHash: torrent.infoHash, fileIdx: torrent.fileIdx } : { url: job.source.url };
}

/** Turns the job's source into an http URL and, when it can be known, the file extension. */
export async function resolveSource(job: DownloadJob, signal: AbortSignal): Promise<{ url: string; ext: string }> {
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
    // Without a file index, the server finds the episode by its number, like it does for Stremio's player
    const { season, episode } = job.meta ?? {};
    const guessFileIdx = typeof source.fileIdx !== "number" && typeof season === "number" && typeof episode === "number"
        ? { season, episode }
        : undefined;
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
                    guessFileIdx,
                }),
            });
        } catch (err) {
            if (signal.aborted) throw err;
            if (Date.now() - started > SERVER_WAIT_MS) throw new Error("Stremio streaming server is not running");
            await sleep(SERVER_RETRY_MS, signal);
        }
    }
    if (!res.ok) throw new Error(`Streaming server error (HTTP ${res.status})`);
    const torrent = await res.json();
    const files: { name: string; length: number }[] = torrent.files || [];

    let fileIdx = typeof source.fileIdx === "number" ? source.fileIdx
        : guessFileIdx && typeof torrent.guessedFileIdx === "number" ? torrent.guessedFileIdx : -1;
    if (!files[fileIdx]) {
        fileIdx = files.reduce((best, f, i) =>
            VIDEO_EXT.test(f.name) && (best < 0 || f.length > files[best].length) ? i : best, -1);
    }
    if (fileIdx < 0) throw new Error("No video file found in the torrent");
    const ext = files[fileIdx].name.match(MEDIA_EXT)?.[0] || "";
    return { url: `${server}${hash}/${fileIdx}`, ext };
}

export function extensionFromResponse(res: Response, url: string): string {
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
