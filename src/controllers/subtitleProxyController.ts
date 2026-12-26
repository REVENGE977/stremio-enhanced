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
const TEXT_CACHE_MAX_ENTRIES = 16;
const TEXT_CACHE_MAX_BYTES = 2 * 1024 * 1024; // 2 MB per cached subtitle text
const utf8Encoder = new TextEncoder();
const fallbackWin1252Decoder = new TextDecoder('windows-1252');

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
    private readonly subtitleTextCache = new Map<string, string>();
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
        this.subtitleTextCache.clear();
    }

    private decodeSubtitleBytes(bytes: Uint8Array): string {
        if (bytes.length >= 2) {
            if (bytes[0] === 0xff && bytes[1] === 0xfe) {
                try {
                    return new TextDecoder('utf-16le').decode(bytes);
                } catch {
                    // Fall through
                }
            } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
                try {
                    return new TextDecoder('utf-16be').decode(bytes);
                } catch {
                    // Fall through
                }
            }
        }
        const strictUtf8 = decodeStrictUtf8(bytes);
        if (strictUtf8 !== null) {
            return repairUtf8Mojibake(strictUtf8);
        }
        try {
            return fallbackWin1252Decoder.decode(bytes);
        } catch {
            return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
        }
    }

    private extractFromParam(rawUrl: string): string | null {
        try {
            const parsed = new URL(rawUrl);
            const fromParam = parsed.searchParams.get('from');
            if (fromParam && parsed.pathname.includes('subtitles.vtt')) {
                return fromParam;
            }
        } catch {
            // Ignore invalid URL
        }
        return null;
    }

    private cacheSubtitleText(rawUrl: string, text: string): void {
        if (!rawUrl || !text) return;
        if (Buffer.byteLength(text, 'utf8') > TEXT_CACHE_MAX_BYTES) return;
        const keys = [rawUrl];
        const innerFrom = this.extractFromParam(rawUrl);
        if (innerFrom && innerFrom !== rawUrl) {
            keys.push(innerFrom);
        }
        for (const key of keys) {
            if (this.subtitleTextCache.has(key)) {
                this.subtitleTextCache.delete(key);
            } else if (this.subtitleTextCache.size >= TEXT_CACHE_MAX_ENTRIES) {
                const oldestKey = this.subtitleTextCache.keys().next().value;
                if (oldestKey !== undefined) {
                    this.subtitleTextCache.delete(oldestKey);
                }
            }
            this.subtitleTextCache.set(key, text);
        }
    }

    public getCachedSubtitleText(rawUrl: string): string | null {
        const unwrapped = this.unwrapUrl(rawUrl);
        const candidates = [unwrapped];
        const innerFrom = this.extractFromParam(unwrapped);
        if (innerFrom && innerFrom !== unwrapped) {
            candidates.push(innerFrom);
        }
        for (const key of candidates) {
            const found = this.subtitleTextCache.get(key);
            if (found !== undefined) {
                // Refresh LRU order
                this.subtitleTextCache.delete(key);
                this.subtitleTextCache.set(key, found);
                return found;
            }
        }
        return null;
    }

    public async fetchSubtitleText(rawUrl: string): Promise<string | null> {
        const targetUrl = this.unwrapUrl(rawUrl);
        if (!targetUrl) return null;

        const cached = this.getCachedSubtitleText(targetUrl);
        if (cached !== null) return cached;

        let parsed: URL;
        try {
            parsed = new URL(targetUrl);
        } catch {
            return null;
        }
        if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || this.isProxyUrl(parsed)) {
            return null;
        }

        let effectiveUrl = targetUrl;
        let prefetchedRaw: { status: number; contentType: string; bytes: Uint8Array } | null = null;
        const subs5Info = extractSubs5Info(targetUrl);
        if (subs5Info) {
            const rawValid = this.rawUtf8Cache.get(subs5Info.rawSubs5Url);
            if (rawValid === true) {
                effectiveUrl = subs5Info.isLocalVtt
                    ? rewriteLocalVttFrom(targetUrl, subs5Info.rawSubs5Url)
                    : subs5Info.rawSubs5Url;
            } else if (rawValid === undefined) {
                const probe = await this.fetchBytes(subs5Info.rawSubs5Url, RAW_PROBE_TIMEOUT_MS);
                if (probe && probe.status >= 200 && probe.status < 300) {
                    const isUtf8 = decodeStrictUtf8(probe.bytes) !== null;
                    this.cacheRawUtf8Result(subs5Info.rawSubs5Url, isUtf8);
                    if (isUtf8) {
                        if (subs5Info.isLocalVtt) {
                            effectiveUrl = rewriteLocalVttFrom(targetUrl, subs5Info.rawSubs5Url);
                        } else {
                            effectiveUrl = subs5Info.rawSubs5Url;
                            prefetchedRaw = probe;
                        }
                    }
                } else {
                    this.cacheRawUtf8Result(subs5Info.rawSubs5Url, false);
                }
            }
        }

        let upstream = prefetchedRaw ?? await this.fetchBytes(effectiveUrl, FETCH_TIMEOUT_MS);
        if ((!upstream || upstream.status < 200 || upstream.status >= 300) && effectiveUrl !== targetUrl) {
            upstream = await this.fetchBytes(targetUrl, FETCH_TIMEOUT_MS);
        }
        if (!upstream || upstream.status < 200 || upstream.status >= 300) {
            return null;
        }

        const decoded = this.decodeSubtitleBytes(upstream.bytes);
        this.cacheSubtitleText(targetUrl, decoded);
        return decoded;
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
                if (req.method === 'GET') {
                    this.cacheSubtitleText(targetUrl, repaired);
                }
            } else if (req.method === 'GET') {
                this.cacheSubtitleText(targetUrl, this.decodeSubtitleBytes(bodyBytes));
            }
        }

        const headers: Record<string, string | number> = {
            'Content-Type': contentType,
            'Content-Length': bodyBytes.byteLength,
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store',
        };

        res.writeHead(upstream.status, headers);
        if (req.method === 'HEAD') {
            res.end();
        } else {
            res.end(Buffer.from(bodyBytes.buffer, bodyBytes.byteOffset, bodyBytes.byteLength));
        }
    }
}

export const subtitleProxyController = new SubtitleProxyController();
