import { deflateSync } from 'zlib';
import { nativeImage } from 'electron';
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

interface BufferedFrame {
    buffer: Buffer;
    width: number;
    height: number;
    stride: number;
    isBgr: boolean;
}

interface InFlightSeek {
    requestedTime: number;
    quantizedKey: number;
    maxWidth: number;
    targetWidth: number;
    targetHeight: number;
    startedAt: number;
    seekSettled: boolean;
    bufferedFrame: BufferedFrame | null;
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

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.allocUnsafe(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.allocUnsafe(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeFrameToPng(
    buf: Buffer | Uint8Array,
    stride: number,
    width: number,
    height: number,
    isBgr: boolean
): Buffer {
    const rawRowLen = 1 + width * 3;
    const raw = Buffer.allocUnsafe(rawRowLen * height);
    let dst = 0;
    for (let y = 0; y < height; y++) {
        raw[dst++] = 0; // filter type None
        const rowStart = y * stride;
        if (isBgr) {
            for (let x = 0; x < width; x++) {
                const px = rowStart + x * 4;
                raw[dst++] = buf[px + 2];
                raw[dst++] = buf[px + 1];
                raw[dst++] = buf[px];
            }
        } else {
            for (let x = 0; x < width; x++) {
                const px = rowStart + x * 4;
                raw[dst++] = buf[px];
                raw[dst++] = buf[px + 1];
                raw[dst++] = buf[px + 2];
            }
        }
    }

    const ihdr = Buffer.allocUnsafe(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // color type RGB
    ihdr[10] = 0; // compression
    ihdr[11] = 0; // filter
    ihdr[12] = 0; // interlace

    const idat = deflateSync(raw, { level: 1 });
    return Buffer.concat([
        PNG_SIGNATURE,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

const JPEG_QUALITY = 80;
let bgraScratch: Buffer | null = null;

function getBgraScratch(byteLength: number): Buffer {
    if (!bgraScratch || bgraScratch.byteLength < byteLength) {
        bgraScratch = Buffer.allocUnsafe(byteLength);
    }
    return bgraScratch.byteLength === byteLength ? bgraScratch : bgraScratch.subarray(0, byteLength);
}

/**
 * Encodes a raw 32-bit video frame into a compact JPEG data URL using Electron's native Skia
 * encoder (~9x faster and ~50x smaller than pure-JS PNG encoding), falling back to PNG only
 * if nativeImage is unavailable.
 */
function encodeFrameToDataUrl(
    buf: Buffer | Uint8Array,
    stride: number,
    width: number,
    height: number,
    isBgr: boolean
): string {
    if (nativeImage && typeof nativeImage.createFromBitmap === 'function') {
        const rowBytes = width * 4;
        const totalBytes = rowBytes * height;
        let bgra: Buffer;

        if (isBgr && stride === rowBytes) {
            bgra = Buffer.isBuffer(buf)
                ? (buf.byteLength === totalBytes ? buf : buf.subarray(0, totalBytes))
                : Buffer.from(buf.buffer, buf.byteOffset, totalBytes);
        } else if (isBgr) {
            bgra = getBgraScratch(totalBytes);
            const srcBuf = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
            for (let y = 0; y < height; y++) {
                srcBuf.copy(bgra, y * rowBytes, y * stride, y * stride + rowBytes);
            }
        } else {
            // Convert RGBA -> BGRA (little-endian: swap bytes 0 and 2, force alpha 0xFF)
            bgra = getBgraScratch(totalBytes);
            const aligned32 = (buf.byteOffset & 3) === 0 && (stride & 3) === 0 && (bgra.byteOffset & 3) === 0;
            if (aligned32 && stride === rowBytes) {
                const src32 = new Uint32Array(buf.buffer, buf.byteOffset, width * height);
                const dst32 = new Uint32Array(bgra.buffer, bgra.byteOffset, width * height);
                for (let i = 0; i < src32.length; i++) {
                    const px = src32[i];
                    dst32[i] = 0xff000000 | (px & 0x0000ff00) | ((px & 0x00ff0000) >>> 16) | ((px & 0x000000ff) << 16);
                }
            } else {
                let dst = 0;
                for (let y = 0; y < height; y++) {
                    const rowStart = y * stride;
                    for (let x = 0; x < width; x++) {
                        const px = rowStart + x * 4;
                        bgra[dst++] = buf[px + 2];
                        bgra[dst++] = buf[px + 1];
                        bgra[dst++] = buf[px];
                        bgra[dst++] = 255;
                    }
                }
            }
        }

        const jpeg = nativeImage.createFromBitmap(bgra, { width, height }).toJPEG(JPEG_QUALITY);
        if (jpeg.byteLength > 0) {
            return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
        }
    }

    const png = encodeFrameToPng(buf, stride, width, height, isBgr);
    return `data:image/png;base64,${png.toString('base64')}`;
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
            this.cache.delete(cacheKey);
            this.cache.set(cacheKey, hit);
            this.emitReady({
                time: timeSec,
                dataUrl: hit.dataUrl,
                width: hit.width,
                height: hit.height,
                maxWidth: clampedWidth,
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
                logger.warn('ThumbFast stream load timed out; destroying worker.');
                this.resetState(true, true);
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
                const seek = this.inFlight;
                if (seek) {
                    seek.seekSettled = true;
                    if (seek.bufferedFrame) {
                        const bf = seek.bufferedFrame;
                        seek.bufferedFrame = null;
                        this.finalizeSeekFrame(seek, bf.buffer, bf.stride, bf.width, bf.height, bf.isBgr);
                    }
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

    private finalizeSeekFrame(
        seek: InFlightSeek,
        buf: Buffer | Uint8Array,
        stride: number,
        width: number,
        height: number,
        isBgr: boolean
    ): void {
        try {
            const dataUrl = encodeFrameToDataUrl(buf, stride, width, height, isBgr);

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
                maxWidth: seek.maxWidth,
            });
        } catch (err) {
            logger.warn(`ThumbFast encode error: ${err}`);
        } finally {
            this.clearInFlight();
            this.maybeStartNextRequest();
        }
    }

    private handleFrame(frame: MPV.MpvFrame): void {
        if (!this.mpv) return;
        const seek = this.inFlight;
        if (!seek || frame.kind !== 'software' || !frame.buffer) {
            this.mpv.releaseFrame(frame.slotId, frame.generation);
            return;
        }

        const width = frame.width;
        const height = frame.height;
        const stride = frame.stride ?? width * 4;
        const isBgr = frame.pixelFormat === 'bgra';

        if (!seek.seekSettled) {
            // Only buffer frames once mpv finishes seeking and matches the target dimensions,
            // preventing stale pre-seek or resize-triggered frames from being cached under the new timestamp.
            const rawSeeking = this.mpv.getRawProperty('seeking');
            const stillSeeking = rawSeeking === true || rawSeeking === 'yes' || rawSeeking === 'true';
            const matchesTargetDims = width === seek.targetWidth && height === seek.targetHeight;
            const requiredBytes = (height - 1) * stride + width * 4;
            if (!stillSeeking && matchesTargetDims && width > 0 && height > 0 && frame.buffer.byteLength >= requiredBytes) {
                seek.bufferedFrame = {
                    buffer: Buffer.from(frame.buffer.subarray(0, requiredBytes)),
                    width,
                    height,
                    stride,
                    isBgr,
                };
            }
            this.mpv.releaseFrame(frame.slotId, frame.generation);
            return;
        }

        // Release the slot immediately after copying or encoding synchronously.
        try {
            this.finalizeSeekFrame(seek, frame.buffer, stride, width, height, isBgr);
        } finally {
            this.mpv.releaseFrame(frame.slotId, frame.generation);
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
                maxWidth: req.maxWidth,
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
            bufferedFrame: null,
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
            if (this.loadFailed) {
                this.pendingRequest = null;
            }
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
