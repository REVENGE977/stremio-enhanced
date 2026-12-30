import { app } from "electron";
import { createReadStream, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "fs";
import { basename, extname, join } from "path";
import { randomBytes } from "crypto";
import http from "http";
import { AddressInfo } from "net";
import { getLogger } from "./logger";
import { PartialMedia, sendPartialMedia } from "./PartialMedia";
import { streamKey } from "./StreamKey";
import type { DownloadMeta, LibraryEntry, LibraryItem, StreamSource } from "../interfaces/Downloads";

const logger = getLogger("DownloadLibrary");

const CONTENT_TYPES: Record<string, string> = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".mkv": "video/x-matroska",
    ".webm": "video/webm",
    ".avi": "video/x-msvideo",
    ".mov": "video/quicktime",
    ".ts": "video/mp2t",
};

/**
 * Remembers downloaded files and serves them on 127.0.0.1 so Stremio's player can play them.
 * The server is also a minimal Stremio stream addon (/manifest.json, /stream/:type/:id.json),
 * which lets the player find the next downloaded episode on its own. Only files recorded in
 * the library are served, each behind a random token.
 */
class DownloadLibrary {
    private entries: LibraryEntry[] | null = null;
    private tempFiles = new Map<string, string>();
    private partialFiles = new Map<string, PartialMedia>();
    private server: http.Server | null = null;
    private baseUrl: Promise<string> | null = null;
    private resolvedBaseUrl: string | null = null;

    private get filePath(): string {
        return join(app.getPath("userData"), "downloads-library.json");
    }

    private load(): LibraryEntry[] {
        if (this.entries) return this.entries;
        try {
            const parsed = existsSync(this.filePath) ? JSON.parse(readFileSync(this.filePath, "utf-8")) : [];
            this.entries = Array.isArray(parsed) ? parsed : [];
        } catch (err) {
            logger.error(`Could not read the downloads library: ${err}`);
            this.entries = [];
        }
        return this.entries!;
    }

    private save(): void {
        try {
            writeFileSync(this.filePath, JSON.stringify(this.entries ?? [], null, 2));
        } catch (err) {
            logger.error(`Could not save the downloads library: ${err}`);
        }
    }

    /** Entries whose file is still on disk. */
    private available(): LibraryEntry[] {
        return this.load().filter(e => existsSync(e.path));
    }

    public add(meta: DownloadMeta, path: string, source: StreamSource | null = null): void {
        // Other versions of the same video stay, unless their file is gone
        const entries = this.load().filter(e => e.path !== path && (e.videoId !== meta.videoId || existsSync(e.path)));
        entries.push({
            videoId: meta.videoId,
            metaId: meta.metaId,
            type: meta.type,
            name: meta.name,
            season: meta.season ?? null,
            episode: meta.episode ?? null,
            title: meta.title ?? null,
            poster: meta.poster ?? null,
            version: meta.version ?? null,
            playerLink: meta.playerLink ?? null,
            source,
            path,
            size: statSync(path).size,
            token: randomBytes(16).toString("hex"),
            completedAt: new Date().toISOString(),
        });
        this.entries = entries;
        this.save();
    }

    public async list(metaId: string): Promise<LibraryItem[]> {
        const base = await this.serverUrl();
        return this.available()
            .filter(e => e.metaId === metaId)
            .sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0))
            .map(e => ({ ...e, playUrl: this.fileUrl(base, e) }));
    }

    /** Everything downloaded that is still on disk, newest first. */
    public async listAll(): Promise<LibraryItem[]> {
        const base = await this.serverUrl();
        const items: LibraryItem[] = [];
        for (const e of this.available().sort((a, b) => b.completedAt.localeCompare(a.completedAt))) {
            try {
                const size = statSync(e.path).size;
                items.push({ ...e, size, playUrl: this.fileUrl(base, e) });
            } catch {
                // File disappeared between available() and statSync()
            }
        }
        return items;
    }

    public getBoundServerUrl(): string | null {
        return this.resolvedBaseUrl;
    }

    public getByVideoIdSync(videoId: string): LibraryItem | null {
        if (!videoId || !this.resolvedBaseUrl) return null;
        const entry = this.available().filter(e => e.videoId === videoId).at(-1);
        if (!entry) return null;
        try {
            const size = statSync(entry.path).size;
            return { ...entry, size, playUrl: this.fileUrl(this.resolvedBaseUrl, entry) };
        } catch {
            return null;
        }
    }

    /** The download of exactly the stream that `url` plays, if there is one. */
    public getByStreamUrlSync(url: string): LibraryItem | null {
        const key = streamKey({ url });
        const entry = key && this.load().find(e => e.source && streamKey(e.source) === key && existsSync(e.path));
        if (!entry || !this.resolvedBaseUrl) return null;
        return { ...entry, playUrl: this.fileUrl(this.resolvedBaseUrl, entry) };
    }

    public async getByVideoId(videoId: string): Promise<LibraryItem | null> {
        if (!videoId) return null;
        const entry = this.available().filter(e => e.videoId === videoId).at(-1);
        if (!entry) return null;
        const base = await this.serverUrl();
        try {
            const size = statSync(entry.path).size;
            return { ...entry, size, playUrl: this.fileUrl(base, entry) };
        } catch {
            return null;
        }
    }

    public registerTempFile(token: string, filePath: string): void {
        if (!token || !filePath) return;
        this.tempFiles.set(token, filePath);
    }

    public unregisterTempFile(token: string): void {
        if (!token) return;
        this.tempFiles.delete(token);
        this.partialFiles.delete(token);
    }

    /** The URL that plays a partly downloaded video, or null if the server isn't up yet. */
    public getPartialFileUrlSync(token: string, media: Omit<PartialMedia, "contentType">, fileName: string): string | null {
        if (!token || !this.resolvedBaseUrl) return null;
        this.partialFiles.set(token, {
            ...media,
            contentType: CONTENT_TYPES[extname(fileName).toLowerCase()] || "application/octet-stream",
        });
        return `${this.resolvedBaseUrl}/preload/${token}/${encodeURIComponent(fileName)}`;
    }

    public getTempFileUrlSync(token: string, filePath: string): string | null {
        if (!token || !filePath || !this.resolvedBaseUrl) return null;
        this.registerTempFile(token, filePath);
        return `${this.resolvedBaseUrl}/preload/${token}/${encodeURIComponent(basename(filePath))}`;
    }

    public async getTempFileUrl(token: string, filePath: string): Promise<string> {
        this.registerTempFile(token, filePath);
        const base = await this.serverUrl();
        return `${base}/preload/${token}/${encodeURIComponent(basename(filePath))}`;
    }

    public paths(): Set<string> {
        return new Set(this.load().map(e => e.path));
    }

    /** Deletes the file from disk and forgets it. Without a token, that's the latest version of the video. */
    public remove(videoId: string, token?: string | null): boolean {
        const entry = this.load().filter(e => e.videoId === videoId && (!token || e.token === token)).at(-1);
        if (!entry) return false;
        if (existsSync(entry.path)) {
            try {
                unlinkSync(entry.path);
            } catch (err) {
                logger.error(`Could not delete downloaded file ${entry.path}: ${err}`);
                return false;
            }
        }
        this.entries = this.load().filter(e => e !== entry);
        this.save();
        return true;
    }

    public has(path: string): boolean {
        return this.load().some(e => e.path === path);
    }

    private fileUrl(base: string, e: LibraryEntry): string {
        return `${base}/file/${e.token}/${encodeURIComponent(basename(e.path))}`;
    }

    public stop(): void {
        if (this.server) {
            try {
                this.server.close();
            } catch {
                // Ignore close errors
            }
            this.server = null;
        }
        this.baseUrl = null;
        this.resolvedBaseUrl = null;
    }

    public serverUrl(): Promise<string> {
        if (this.baseUrl) return this.baseUrl;
        this.baseUrl = new Promise<string>((resolve, reject) => {
            let boundBase = "";
            const srv = http.createServer((req, res) => {
                this.handle(req, res, boundBase).catch((err) => {
                    logger.error(`DownloadLibrary request error: ${err}`);
                    if (!res.headersSent) {
                        res.writeHead(500);
                        res.end("Internal Server Error");
                    } else {
                        res.destroy();
                    }
                });
            });
            this.server = srv;
            srv.on("error", reject);
            srv.listen(0, "127.0.0.1", () => {
                const { port } = srv.address() as AddressInfo;
                boundBase = `http://127.0.0.1:${port}`;
                this.resolvedBaseUrl = boundBase;
                logger.info(`Serving downloads on ${boundBase}`);
                resolve(boundBase);
            });
        }).catch((err) => {
            this.baseUrl = null;
            this.server = null;
            throw err;
        });
        return this.baseUrl;
    }

    private async handle(req: http.IncomingMessage, res: http.ServerResponse, base: string) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        if (!base) {
            res.writeHead(503);
            res.end();
            return;
        }
        const url = new URL(req.url || "/", base);
        const json = (body: unknown) => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(body));
        };

        if (url.pathname === "/manifest.json") {
            return json({
                id: "com.stremio-enhanced.downloads",
                version: "1.0.0",
                name: "Downloaded",
                description: "Videos downloaded with Stremio Enhanced",
                resources: ["stream"],
                types: ["movie", "series"],
                catalogs: [],
            });
        }

        const stream = url.pathname.match(/^\/stream\/([^/]+)\/([^/]+)\.json$/);
        if (stream) {
            let videoId: string;
            try {
                videoId = decodeURIComponent(stream[2]);
            } catch {
                res.writeHead(400);
                return res.end("Invalid URL encoding");
            }
            const streams = this.available()
                .filter(e => e.videoId === videoId)
                .map(e => ({
                    url: this.fileUrl(base, e),
                    name: "Downloaded",
                    description: basename(e.path),
                    behaviorHints: { filename: basename(e.path), bingeGroup: `enhanced-downloads-${e.metaId}` },
                }));
            return json({ streams });
        }

        const preload = url.pathname.match(/^\/preload\/([0-9a-f]{32})\//);
        if (preload) {
            const partial = this.partialFiles.get(preload[1]);
            if (partial) return sendPartialMedia(req, res, partial);
            const tempPath = this.tempFiles.get(preload[1]);
            if (!tempPath || !existsSync(tempPath)) {
                res.writeHead(404);
                return res.end();
            }
            this.sendFile(req, res, tempPath);
            return;
        }

        const file = url.pathname.match(/^\/file\/([0-9a-f]{32})\//);
        const entry = file && this.available().find(e => e.token === file[1]);
        if (!entry) {
            res.writeHead(404);
            return res.end();
        }
        this.sendFile(req, res, entry.path);
    }

    private sendFile(req: http.IncomingMessage, res: http.ServerResponse, path: string) {
        let size: number;
        try {
            size = statSync(path).size;
        } catch {
            res.writeHead(404);
            res.end();
            return;
        }
        const type = CONTENT_TYPES[extname(path).toLowerCase()] || "application/octet-stream";
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");

        if (size === 0) {
            if (range) {
                res.writeHead(416, { "Content-Range": "bytes */0" });
                res.end();
                return;
            }
            res.writeHead(200, { "Content-Type": type, "Content-Length": 0, "Accept-Ranges": "bytes" });
            res.end();
            return;
        }

        let start = 0;
        let end = size - 1;

        if (range) {
            if (!range[1] && !range[2]) {
                res.writeHead(416, { "Content-Range": `bytes */${size}` });
                res.end();
                return;
            }
            if (range[1]) {
                start = parseInt(range[1], 10);
                if (range[2]) end = Math.min(parseInt(range[2], 10), size - 1);
            } else if (range[2]) {
                start = Math.max(size - parseInt(range[2], 10), 0);
            }
            if (start > end || start >= size) {
                res.writeHead(416, { "Content-Range": `bytes */${size}` });
                res.end();
                return;
            }
            res.writeHead(206, {
                "Content-Type": type,
                "Content-Length": end - start + 1,
                "Content-Range": `bytes ${start}-${end}/${size}`,
                "Accept-Ranges": "bytes",
            });
        } else {
            res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes" });
        }

        if (req.method === "HEAD") {
            res.end();
            return;
        }
        const stream = createReadStream(path, { start, end, highWaterMark: 256 * 1024 });
        stream.on("error", () => res.destroy());
        res.on("close", () => stream.destroy());
        stream.pipe(res);
    }
}

export default new DownloadLibrary();
