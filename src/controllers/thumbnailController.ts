import MPV from 'electron-libmpv';
import { getLogger } from '../utils/logger';
import { resolveBundledLibmpvPath } from '../utils/LibmpvResolver';
import { ThumbnailPayload } from '../interfaces/PlayerEnhancements';

const logger = getLogger('ThumbnailController');

const DEFAULT_THUMB_MAX_WIDTH = 240;
const MIN_THUMB_MAX_WIDTH = 120;
const MAX_THUMB_MAX_WIDTH = 360;
const MAX_CACHE_ENTRIES = 120;
const SEEK_TIMEOUT_MS = 4000;
const STREAM_LOAD_TIMEOUT_MS = 12000;
const IDLE_SHUTDOWN_MS = 15000;

interface CachedThumb {
    dataUrl: string;
    width: number;
    height: number;
}

interface InFlightSeek {
    requestedTime: number;
    quantizedKey: number;
    maxWidth: number;
    targetWidth: number;
    targetHeight: number;
    startedAt: number;
    seekSettled: boolean;
    timer: ReturnType<typeof setTimeout>;
}

function computeThumbnailDimensions(
    videoW: number | null,
    videoH: number | null,
    maxWidth: number
): { width: number; height: number } {
    const clampedMax = Math.max(MIN_THUMB_MAX_WIDTH, Math.min(MAX_THUMB_MAX_WIDTH, Math.round(maxWidth)));
    const vw = videoW && videoW > 0 ? videoW : 16;
    const vh = videoH && videoH > 0 ? videoH : 9;
    const aspect = vw / vh;

    let rawW: number;
    let rawH: number;
    if (aspect >= 1) {
        rawW = clampedMax;
        rawH = rawW / aspect;
    } else {
        rawH = clampedMax;
        rawW = rawH * aspect;
    }

    const width = Math.max(64, Math.round(rawW) & ~1);
    const height = Math.max(36, Math.round(rawH) & ~1);
    return { width, height };
}

function encodeFrameToBmp(
    buf: Buffer | Uint8Array,
    stride: number,
    width: number,
    height: number,
    isBgr: boolean
): Buffer {
    const rowBytes = width * 3;
    const bmpStride = (rowBytes + 3) & ~3;
    const pixelDataSize = bmpStride * height;
    const fileSize = 54 + pixelDataSize;
    const out = Buffer.allocUnsafe(fileSize);

    // BITMAPFILEHEADER (14 bytes)
    out.write('BM', 0, 'ascii');
    out.writeUInt32LE(fileSize, 2);
    out.writeUInt16LE(0, 6);
    out.writeUInt16LE(0, 8);
    out.writeUInt32LE(54, 10);

    // BITMAPINFOHEADER (40 bytes)
    out.writeUInt32LE(40, 14);
    out.writeInt32LE(width, 18);
    out.writeInt32LE(height, 22);
    out.writeUInt16LE(1, 26);
    out.writeUInt16LE(24, 28);
    out.writeUInt32LE(0, 30);
    out.writeUInt32LE(pixelDataSize, 34);
    out.writeInt32LE(0, 38);
    out.writeInt32LE(0, 42);
    out.writeUInt32LE(0, 46);
    out.writeUInt32LE(0, 50);

    let dstOffset = 54;
    const padBytes = bmpStride - rowBytes;

    // Standard bottom-up BMP: write rows from bottom to top, BGR byte order.
    for (let y = height - 1; y >= 0; y--) {
        const rowStart = y * stride;
        if (isBgr) {
            for (let x = 0; x < width; x++) {
                const px = rowStart + x * 4;
                out[dstOffset++] = buf[px];
                out[dstOffset++] = buf[px + 1];
                out[dstOffset++] = buf[px + 2];
            }
        } else {
            for (let x = 0; x < width; x++) {
                const px = rowStart + x * 4;
                out[dstOffset++] = buf[px + 2];
                out[dstOffset++] = buf[px + 1];
                out[dstOffset++] = buf[px];
            }
        }
        for (let p = 0; p < padBytes; p++) {
            out[dstOffset++] = 0;
        }
    }

    return out;
}

/**
 * ThumbFast-style secondary lightweight software libmpv thumbnail worker.
 * Runs cross-platform on Windows, macOS, and Linux via electron-libmpv's software backend
 * with zero extra binary dependencies.
 */
class ThumbnailController {
    private mpv: MPV | null = null;
    private enabled = true;
    private currentUrl: string | null = null;
    private loadedUrl: string | null = null;
    private fileReady = false;
    private loadFailed = false;
    private loadTimer: ReturnType<typeof setTimeout> | null = null;
    private idleTimer: ReturnType<typeof setTimeout> | null = null;
    private duration: number | null = null;
    private currentRenderW = DEFAULT_THUMB_MAX_WIDTH;
    private currentRenderH = 136;

    private pendingRequest: { timeSec: number; maxWidth: number } | null = null;
    private inFlight: InFlightSeek | null = null;
    private cache = new Map<string, CachedThumb>();
    private onThumbnailReady: ((payload: ThumbnailPayload) => void) | null = null;

    public setReadyCallback(cb: (payload: ThumbnailPayload) => void): void {
        this.onThumbnailReady = cb;
    }

    public setEnabled(nextEnabled: boolean): void {
        if (this.enabled === nextEnabled) return;
        this.enabled = nextEnabled;
        if (!this.enabled) {
            this.resetState(true);
        }
    }

    public isEnabled(): boolean {
        return this.enabled;
    }

    public setSource(url: string | null): void {
        if (url === this.currentUrl) {
            return;
        }
        this.currentUrl = url;
        this.loadedUrl = null;
        this.clearInFlight();
        this.clearLoadTimer();
        this.clearIdleTimer();
        this.fileReady = false;
        this.loadFailed = false;
        this.duration = null;
        this.pendingRequest = null;
        this.cache.clear();

        // Tear down any existing thumbnail helper on stream change/stop so it never competes
        // with primary 4K playback; it will lazily start only if the user hovers the seek bar.
        if (this.mpv) {
            this.resetState(true);
        }
    }

    public requestThumbnail(timeSec: number, maxWidth = DEFAULT_THUMB_MAX_WIDTH): void {
        if (!this.enabled || !this.currentUrl || !Number.isFinite(timeSec) || timeSec < 0) {
            return;
        }
        this.scheduleIdleShutdown();
        const clampedWidth = Math.max(MIN_THUMB_MAX_WIDTH, Math.min(MAX_THUMB_MAX_WIDTH, Math.round(maxWidth)));
        const qKey = this.quantizeTime(timeSec);
        const cacheKey = `${qKey}|${clampedWidth}`;
        const hit = this.cache.get(cacheKey);
        if (hit) {
            this.emitReady({
                time: timeSec,
                dataUrl: hit.dataUrl,
                width: hit.width,
                height: hit.height,
            });
            return;
        }

        this.pendingRequest = { timeSec, maxWidth: clampedWidth };

        // Lazily spin up the software thumbnailer only when the user actually scrubs/hovers.
        if (this.loadedUrl !== this.currentUrl && !this.loadFailed) {
            this.loadedUrl = this.currentUrl;
            this.loadSource(this.currentUrl);
            return;
        }

        this.maybeStartNextRequest();
    }

    public destroy(): void {
        this.currentUrl = null;
        this.resetState(true);
    }

    private ensureEngine(): boolean {
        if (this.mpv) return true;
        try {
            const libmpvPath = resolveBundledLibmpvPath();
            this.mpv = new MPV({
                libmpvPath,
                width: this.currentRenderW,
                height: this.currentRenderH,
                onEvent: (event) => this.handleEvent(event),
                onFrame: (frame) => this.handleFrame(frame),
            });

            const res = this.mpv.initialize({
                width: this.currentRenderW,
                height: this.currentRenderH,
                hdr: false,
                preferGpu: false,
            });

            if (!res.ok) {
                logger.warn(`ThumbFast software libmpv init failed: ${res.error}`);
                this.mpv.destroy();
                this.mpv = null;
                return false;
            }

            const options: Array<[string, string]> = [
                ['ao', 'null'],
                ['aid', 'no'],
                ['sid', 'no'],
                ['sub-auto', 'no'],
                ['osc', 'no'],
                ['osd-level', '0'],
                ['pause', 'yes'],
                ['keep-open', 'yes'],
                ['hwdec', 'no'],
                ['hr-seek', 'no'],
                ['hr-seek-framedrop', 'yes'],
                ['vd-lavc-fast', 'yes'],
                ['vd-lavc-skiploopfilter', 'all'],
                ['vd-lavc-threads', '2'],
                ['audio-display', 'no'],
                ['video-timing-offset', '0'],
                ['sws-scaler', 'fast-bilinear'],
                ['demuxer-readahead-secs', '2'],
                ['cache', 'yes'],
                ['demuxer-max-bytes', '16MiB'],
                ['demuxer-max-back-bytes', '8MiB'],
                ['stream-lavf-o', 'reconnect=1,reconnect_streamed=1,reconnect_on_network_error=1,reconnect_delay_max=5'],
            ];

            for (const [k, v] of options) {
                try { this.mpv.property(k, v); } catch { /* ignore */ }
            }

            return true;
        } catch (err) {
            logger.warn(`Failed to create ThumbFast worker: ${err}`);
            this.mpv = null;
            return false;
        }
    }

    private loadSource(url: string): void {
        if (!this.ensureEngine() || !this.mpv) {
            this.loadFailed = true;
            return;
        }
        this.fileReady = false;
        this.loadFailed = false;
        this.duration = null;
        this.clearInFlight();
        this.clearLoadTimer();

        this.loadTimer = setTimeout(() => {
            if (!this.fileReady) {
                this.loadFailed = true;
            }
        }, STREAM_LOAD_TIMEOUT_MS);

        const rc = this.mpv.command('loadfile', url, 'replace');
        if (rc < 0) {
            logger.warn(`ThumbFast loadfile failed with rc=${rc}`);
            this.loadFailed = true;
            this.clearLoadTimer();
        }
    }

    private handleEvent(event: MPV.MpvEvent): void {
        if (!this.mpv) return;
        switch (event.type) {
            case 'file-loaded': {
                this.fileReady = true;
                this.loadFailed = false;
                this.clearLoadTimer();
                const rawDur = this.mpv.getRawProperty('duration');
                const parsedDur = Number(rawDur);
                if (Number.isFinite(parsedDur) && parsedDur > 0) {
                    this.duration = parsedDur;
                }
                this.maybeStartNextRequest();
                break;
            }
            case 'playback-restart': {
                if (this.inFlight) {
                    this.inFlight.seekSettled = true;
                }
                break;
            }
            case 'end-file': {
                if (!this.fileReady) {
                    this.loadFailed = true;
                    this.clearLoadTimer();
                }
                if (this.inFlight) {
                    this.clearInFlight();
                    this.maybeStartNextRequest();
                }
                break;
            }
        }
    }

    private handleFrame(frame: MPV.MpvFrame): void {
        if (!this.mpv) return;
        const seek = this.inFlight;
        if (!seek || !seek.seekSettled || frame.kind !== 'software' || !frame.buffer) {
            this.mpv.releaseFrame(frame.slotId, frame.generation);
            return;
        }

        try {
            const width = frame.width;
            const height = frame.height;
            const stride = frame.stride ?? width * 4;
            const isBgr = frame.pixelFormat === 'bgra';
            const bmp = encodeFrameToBmp(frame.buffer, stride, width, height, isBgr);
            const dataUrl = `data:image/bmp;base64,${bmp.toString('base64')}`;

            const cacheKey = `${seek.quantizedKey}|${seek.maxWidth}`;
            if (this.cache.size >= MAX_CACHE_ENTRIES && !this.cache.has(cacheKey)) {
                const oldest = this.cache.keys().next().value;
                if (oldest !== undefined) this.cache.delete(oldest);
            }
            this.cache.set(cacheKey, { dataUrl, width, height });

            this.emitReady({
                time: seek.requestedTime,
                dataUrl,
                width,
                height,
            });
        } catch (err) {
            logger.warn(`ThumbFast encode error: ${err}`);
        } finally {
            this.mpv.releaseFrame(frame.slotId, frame.generation);
            this.clearInFlight();
            this.maybeStartNextRequest();
        }
    }

    private readVideoDimensions(): { w: number | null; h: number | null } {
        if (!this.mpv) return { w: null, h: null };
        const dw = Number(this.mpv.getRawProperty('dwidth'));
        const dh = Number(this.mpv.getRawProperty('dheight'));
        if (Number.isFinite(dw) && dw > 0 && Number.isFinite(dh) && dh > 0) {
            return { w: dw, h: dh };
        }
        const params = this.mpv.getRawProperty('video-params', 'node');
        if (params && typeof params === 'object') {
            const w = Number((params as any).w);
            const h = Number((params as any).h);
            if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
                return { w, h };
            }
        }
        return { w: null, h: null };
    }

    private maybeStartNextRequest(): void {
        if (!this.enabled || !this.fileReady || this.loadFailed || this.inFlight || !this.pendingRequest || !this.mpv) {
            return;
        }

        const req = this.pendingRequest;
        this.pendingRequest = null;

        const qKey = this.quantizeTime(req.timeSec);
        const cacheKey = `${qKey}|${req.maxWidth}`;
        const hit = this.cache.get(cacheKey);
        if (hit) {
            this.emitReady({
                time: req.timeSec,
                dataUrl: hit.dataUrl,
                width: hit.width,
                height: hit.height,
            });
            return;
        }

        const { w, h } = this.readVideoDimensions();
        const dims = computeThumbnailDimensions(w, h, req.maxWidth);
        if (dims.width !== this.currentRenderW || dims.height !== this.currentRenderH) {
            this.currentRenderW = dims.width;
            this.currentRenderH = dims.height;
            this.mpv.resize(dims.width, dims.height, false);
        }

        const clampedTime = this.duration && this.duration > 0.5
            ? Math.max(0, Math.min(this.duration - 0.25, req.timeSec))
            : Math.max(0, req.timeSec);

        const timer = setTimeout(() => {
            this.clearInFlight();
            this.maybeStartNextRequest();
        }, SEEK_TIMEOUT_MS);

        this.inFlight = {
            requestedTime: req.timeSec,
            quantizedKey: qKey,
            maxWidth: req.maxWidth,
            targetWidth: dims.width,
            targetHeight: dims.height,
            startedAt: Date.now(),
            seekSettled: false,
            timer,
        };

        const rc = this.mpv.command('seek', clampedTime.toFixed(3), 'absolute+keyframes');
        if (rc < 0) {
            this.clearInFlight();
        }
    }

    private quantizeTime(timeSec: number): number {
        const step = this.duration && this.duration > 0 && this.duration <= 120 ? 0.5 : 1;
        return Math.round(timeSec / step);
    }

    private emitReady(payload: ThumbnailPayload): void {
        try {
            this.onThumbnailReady?.(payload);
        } catch {
            // Ignore listener errors
        }
    }

    private clearInFlight(): void {
        if (this.inFlight) {
            clearTimeout(this.inFlight.timer);
            this.inFlight = null;
        }
    }

    private clearLoadTimer(): void {
        if (this.loadTimer) {
            clearTimeout(this.loadTimer);
            this.loadTimer = null;
        }
    }

    private clearIdleTimer(): void {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }

    private scheduleIdleShutdown(): void {
        this.clearIdleTimer();
        this.idleTimer = setTimeout(() => {
            this.idleTimer = null;
            if (!this.inFlight && !this.pendingRequest && this.mpv) {
                this.loadedUrl = null;
                this.resetState(true, true);
            }
        }, IDLE_SHUTDOWN_MS);
    }

    private resetState(destroyEngine: boolean, preserveCache = false): void {
        this.clearInFlight();
        this.clearLoadTimer();
        this.clearIdleTimer();
        this.fileReady = false;
        this.loadFailed = false;
        this.duration = null;
        this.pendingRequest = null;
        if (!preserveCache) {
            this.cache.clear();
        }
        if (destroyEngine && this.mpv) {
            try {
                this.mpv.command('stop');
                this.mpv.destroy();
            } catch {
                // Ignore destroy errors
            }
            this.mpv = null;
        }
    }
}

export const thumbnailController = new ThumbnailController();
