import http from 'http';
import crypto from 'crypto';
import type { Session } from 'electron';
import logger from '../utils/logger';
import {
    decodeStrictUtf8,
    extractSubs5Info,
    isSubtitleRequestUrl,
    repairUtf8Mojibake,
    rewriteLocalVttFrom,
} from '../utils/SubtitleEncodingFix';

const FETCH_TIMEOUT_MS = 10_000;
const RAW_PROBE_TIMEOUT_MS = 5_000;
const MAX_SUBTITLE_BYTES = 10 * 1024 * 1024; // 10 MB
const UTF8_CACHE_MAX_ENTRIES = 200;
const RESPONSE_CACHE_MAX_ENTRIES = 64;
const RESPONSE_CACHE_MAX_BYTES = 8 * 1024 * 1024; // 8 MB
const RESPONSE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const utf8Encoder = new TextEncoder();

interface CachedSubtitleResponse {
    status: number;
    contentType: string;
    body: Buffer;
    expiresAt: number;
}

/**
 * Localhost-only HTTP proxy that fixes UTF-8-as-Windows-1252 subtitle encoding corruption:
 *  1. For `subs*.strem.io/.../subencoding-stremio-utf8/...` URLs (direct or wrapped in
 *     `127.0.0.1:11470/subtitles.vtt?from=...`), probes the raw file without
 *     `/subencoding-stremio-utf8/` and uses it directly whenever it is strictly valid UTF-8.
 *  2. For all subtitle responses, applies strict whole-file CP1252->UTF-8 mojibake repair
 *     as a safe fallback (catching already-corrupted files from any addon).
 */
class SubtitleProxyController {
    private server: http.Server | null = null;
    private port: number | null = null;
    private readonly token = crypto.randomBytes(16).toString('hex');
    private readonly rawUtf8Cache = new Map<string, boolean>();
    private readonly responseCache = new Map<string, CachedSubtitleResponse>();
    private responseCacheBytes = 0;
    private hookInstalled = false;

    public start(): Promise<void> {
        if (this.server) return Promise.resolve();

        return new Promise((resolve) => {
            const server = http.createServer((req, res) => {
                this.handleRequest(req, res).catch((err) => {
                    logger.warn(`Subtitle proxy request error: ${err instanceof Error ? err.message : String(err)}`);
                    if (!res.headersSent) {
                        res.writeHead(502, {
                            'Content-Type': 'text/plain; charset=utf-8',
                            'Access-Control-Allow-Origin': '*',
                        });
                    }
                    if (!res.writableEnded) {
                        res.end('Subtitle proxy error');
                    }
                });
            });

            server.on('error', (err) => {
                logger.warn(`Subtitle proxy server error: ${err.message}`);
                this.server = null;
                this.port = null;
                resolve();
            });

            server.listen(0, '127.0.0.1', () => {
                const addr = server.address();
                if (addr && typeof addr === 'object') {
                    this.server = server;
                    this.port = addr.port;
                    logger.info(`Subtitle encoding proxy listening on 127.0.0.1:${this.port}`);
                }
                resolve();
            });
        });
    }

    public stop(): void {
        if (this.server) {
            try {
                this.server.close();
            } catch {
                // Ignore close errors during shutdown
            }
            this.server = null;
            this.port = null;
        }
        this.rawUtf8Cache.clear();
        this.responseCache.clear();
        this.responseCacheBytes = 0;
    }

    public wrapUrl(rawUrl: string): string {
        if (!this.port || !rawUrl) return rawUrl;

        let parsed: URL;
        try {
            parsed = new URL(rawUrl);
        } catch {
            return rawUrl;
        }

        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return rawUrl;
        }

        // Never double-wrap our own proxy URL
        if (this.isProxyUrl(parsed)) {
            return rawUrl;
        }

        return `http://127.0.0.1:${this.port}/${this.token}/sub?url=${encodeURIComponent(rawUrl)}`;
    }

    public unwrapUrl(maybeWrappedUrl: string): string {
        if (!this.port || !maybeWrappedUrl) return maybeWrappedUrl;

        let parsed: URL;
        try {
            parsed = new URL(maybeWrappedUrl);
        } catch {
            return maybeWrappedUrl;
        }

        if (!this.isProxyUrl(parsed)) {
            return maybeWrappedUrl;
        }

        return parsed.searchParams.get('url') || maybeWrappedUrl;
    }

    public installWebRequestHook(ses: Session): void {
        if (this.hookInstalled) return;
        this.hookInstalled = true;

        ses.webRequest.onBeforeRequest(
            {
                urls: [
                    'http://127.0.0.1:11470/subtitles.vtt*',
                    'http://localhost:11470/subtitles.vtt*',
                    'https://*.strem.io/*',
                    'http://*.strem.io/*',
                ],
            },
            (details, callback) => {
                if (
                    this.port &&
                    (details.method === 'GET' || details.method === 'HEAD') &&
                    isSubtitleRequestUrl(details.url)
                ) {
                    const wrapped = this.wrapUrl(details.url);
                    if (wrapped !== details.url) {
                        callback({ redirectURL: wrapped });
                        return;
                    }
                }
                callback({});
            }
        );
    }

    private isProxyUrl(parsed: URL): boolean {
        return (
            this.port !== null &&
            (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
            parsed.port === String(this.port) &&
            parsed.pathname === `/${this.token}/sub`
        );
    }

    private cacheRawUtf8Result(rawSubs5Url: string, valid: boolean): void {
        if (this.rawUtf8Cache.size >= UTF8_CACHE_MAX_ENTRIES) {
            const oldestKey = this.rawUtf8Cache.keys().next().value;
            if (oldestKey !== undefined) {
                this.rawUtf8Cache.delete(oldestKey);
            }
        }
        this.rawUtf8Cache.set(rawSubs5Url, valid);
    }

    private getCachedResponse(key: string): CachedSubtitleResponse | null {
        const entry = this.responseCache.get(key);
        if (!entry) return null;
        if (Date.now() > entry.expiresAt) {
            this.responseCache.delete(key);
            this.responseCacheBytes = Math.max(0, this.responseCacheBytes - entry.body.byteLength);
            return null;
        }
        // Refresh LRU order
        this.responseCache.delete(key);
        this.responseCache.set(key, entry);
        return entry;
    }

    private setCachedResponse(key: string, status: number, contentType: string, body: Buffer): void {
        if (body.byteLength > RESPONSE_CACHE_MAX_BYTES / 2) return;
        const existing = this.responseCache.get(key);
        if (existing) {
            this.responseCache.delete(key);
            this.responseCacheBytes = Math.max(0, this.responseCacheBytes - existing.body.byteLength);
        }
        while (
            this.responseCache.size >= RESPONSE_CACHE_MAX_ENTRIES ||
            this.responseCacheBytes + body.byteLength > RESPONSE_CACHE_MAX_BYTES
        ) {
            const oldestKey = this.responseCache.keys().next().value;
            if (oldestKey === undefined) break;
            const oldest = this.responseCache.get(oldestKey);
            this.responseCache.delete(oldestKey);
            if (oldest) {
                this.responseCacheBytes = Math.max(0, this.responseCacheBytes - oldest.body.byteLength);
            }
        }
        this.responseCache.set(key, {
            status,
            contentType,
            body,
            expiresAt: Date.now() + RESPONSE_CACHE_TTL_MS,
        });
        this.responseCacheBytes += body.byteLength;
    }

    private async fetchBytes(url: string, timeoutMs: number): Promise<{
        status: number;
        contentType: string;
        bytes: Uint8Array;
    } | null> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(url, {
                signal: controller.signal,
                redirect: 'follow',
            });
            const contentLength = Number(response.headers.get('content-length'));
            if (Number.isFinite(contentLength) && contentLength > MAX_SUBTITLE_BYTES) {
                controller.abort();
                return null;
            }
            let bytes: Uint8Array;
            if (response.body && typeof response.body.getReader === 'function') {
                const reader = response.body.getReader();
                const chunks: Uint8Array[] = [];
                let totalBytes = 0;
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (!value) continue;
                    totalBytes += value.byteLength;
                    if (totalBytes > MAX_SUBTITLE_BYTES) {
                        controller.abort();
                        return null;
                    }
                    chunks.push(value);
                }
                bytes = new Uint8Array(totalBytes);
                let offset = 0;
                for (const chunk of chunks) {
                    bytes.set(chunk, offset);
                    offset += chunk.byteLength;
                }
            } else {
                const arrayBuf = await response.arrayBuffer();
                if (arrayBuf.byteLength > MAX_SUBTITLE_BYTES) {
                    return null;
                }
                bytes = new Uint8Array(arrayBuf);
            }
            return {
                status: response.status,
                contentType: response.headers.get('content-type') || 'text/plain; charset=utf-8',
                bytes,
            };
        } catch {
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
        if (req.method === 'OPTIONS') {
            res.writeHead(204, {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
                'Access-Control-Allow-Headers': 'Origin, X-Requested-With, Content-Type, Accept',
            });
            res.end();
            return;
        }

        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { 'Access-Control-Allow-Origin': '*' });
            res.end();
            return;
        }

        const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${this.port}`);
        if (reqUrl.pathname !== `/${this.token}/sub`) {
            res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
            res.end();
            return;
        }

        const targetUrl = reqUrl.searchParams.get('url');
        if (!targetUrl) {
            res.writeHead(400, { 'Access-Control-Allow-Origin': '*' });
            res.end('Missing url parameter');
            return;
        }

        let parsedTarget: URL;
        try {
            parsedTarget = new URL(targetUrl);
        } catch {
            res.writeHead(400, { 'Access-Control-Allow-Origin': '*' });
            res.end('Invalid url parameter');
            return;
        }

        if (
            (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') ||
            this.isProxyUrl(parsedTarget)
        ) {
            res.writeHead(400, { 'Access-Control-Allow-Origin': '*' });
            res.end('Disallowed url');
            return;
        }

        const cachedResponse = this.getCachedResponse(targetUrl);
        if (cachedResponse) {
            res.writeHead(cachedResponse.status, {
                'Content-Type': cachedResponse.contentType,
                'Content-Length': cachedResponse.body.byteLength,
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'private, max-age=300',
            });
            if (req.method === 'HEAD') {
                res.end();
            } else {
                res.end(cachedResponse.body);
            }
            return;
        }

        // Option 1: For subs*.strem.io/.../subencoding-stremio-utf8/..., probe the raw file
        // without re-encoding and prefer it whenever it is strictly valid UTF-8.
        let effectiveUrl = targetUrl;
        let prefetchedRaw: { status: number; contentType: string; bytes: Uint8Array } | null = null;
        const subs5Info = extractSubs5Info(targetUrl);

        if (subs5Info) {
            const cached = this.rawUtf8Cache.get(subs5Info.rawSubs5Url);
            if (cached === true) {
                effectiveUrl = subs5Info.isLocalVtt
                    ? rewriteLocalVttFrom(targetUrl, subs5Info.rawSubs5Url)
                    : subs5Info.rawSubs5Url;
            } else if (cached === undefined) {
                const probe = await this.fetchBytes(subs5Info.rawSubs5Url, RAW_PROBE_TIMEOUT_MS);
                if (probe && probe.status >= 200 && probe.status < 300) {
                    const rawIsUtf8 = decodeStrictUtf8(probe.bytes) !== null;
                    this.cacheRawUtf8Result(subs5Info.rawSubs5Url, rawIsUtf8);
                    if (rawIsUtf8) {
                        if (subs5Info.isLocalVtt) {
                            effectiveUrl = rewriteLocalVttFrom(targetUrl, subs5Info.rawSubs5Url);
                        } else {
                            effectiveUrl = subs5Info.rawSubs5Url;
                            prefetchedRaw = probe;
                        }
                    }
                } else {
                    // Cache failed/404 raw probes so retries do not stall repeatedly on RAW_PROBE_TIMEOUT_MS
                    this.cacheRawUtf8Result(subs5Info.rawSubs5Url, false);
                }
            }
        }

        let upstream = prefetchedRaw ?? await this.fetchBytes(effectiveUrl, FETCH_TIMEOUT_MS);

        // If the rewritten URL failed, transparently fall back to the original URL.
        if ((!upstream || upstream.status < 200 || upstream.status >= 300) && effectiveUrl !== targetUrl) {
            upstream = await this.fetchBytes(targetUrl, FETCH_TIMEOUT_MS);
        }

        if (!upstream) {
            res.writeHead(502, {
                'Content-Type': 'text/plain; charset=utf-8',
                'Access-Control-Allow-Origin': '*',
            });
            res.end('Failed to fetch subtitle');
            return;
        }

        let bodyBytes = upstream.bytes;
        let contentType = upstream.contentType;

        // Option 2: Strict whole-file CP1252->UTF-8 mojibake repair fallback.
        if (upstream.status >= 200 && upstream.status < 300) {
            const text = decodeStrictUtf8(bodyBytes);
            if (text !== null) {
                const repaired = repairUtf8Mojibake(text);
                if (repaired !== text) {
                    bodyBytes = utf8Encoder.encode(repaired);
                    logger.info(`Repaired UTF-8 mojibake in subtitle: ${targetUrl}`);
                    if (!/charset=/i.test(contentType) && /^text\//i.test(contentType)) {
                        contentType = `${contentType}; charset=utf-8`;
                    }
                }
            }
        }

        const responseBuffer = Buffer.from(bodyBytes.buffer, bodyBytes.byteOffset, bodyBytes.byteLength);
        const cacheable = upstream.status >= 200 && upstream.status < 300;
        if (cacheable) {
            this.setCachedResponse(targetUrl, upstream.status, contentType, responseBuffer);
        }

        const headers: Record<string, string | number> = {
            'Content-Type': contentType,
            'Content-Length': responseBuffer.byteLength,
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': cacheable ? 'private, max-age=300' : 'no-store',
        };

        res.writeHead(upstream.status, headers);
        if (req.method === 'HEAD') {
            res.end();
        } else {
            res.end(responseBuffer);
        }
    }
}

export const subtitleProxyController = new SubtitleProxyController();
