import { mpvPlayerAPI } from '../../api/mpvPlayer';
import { ThumbnailPayload } from '../../../interfaces/PlayerEnhancements';
import { getChapterAtTime, getChapters, isChapterMarkersEnabled } from './chapterMarkers';

interface CachedThumbnail {
    dataUrl: string;
    width: number;
    height: number;
}

const MAX_JS_CACHE_ENTRIES = 150;
const REQUEST_THROTTLE_MS = 80;
const NORMAL_PREVIEW_WIDTH = 240;

let previewEnabled = true;
let initialized = false;
let inPlayerRoute = false;
let currentStreamKey = '';
const thumbCache = new Map<string, CachedThumbnail>();

let previewEl: HTMLDivElement | null = null;
let frameWrapEl: HTMLDivElement | null = null;
let imgEl: HTMLImageElement | null = null;
let chapterEl: HTMLDivElement | null = null;
let timeEl: HTMLDivElement | null = null;

let isVisible = false;
let draggingSlider: HTMLElement | null = null;
let cachedBridgeVideo: HTMLVideoElement | null = null;
let cachedSeekSlider: HTMLElement | null = null;
let cachedSeekContainer: HTMLElement | null = null;
let cachedPlayerContainer: HTMLElement | null = null;
let lastSeekSliderLookupAt = 0;
let lastHoveredTime = -1;
let lastPreviewWidth = NORMAL_PREVIEW_WIDTH;
let lastRequestSentAt = 0;
let trailingTimer: ReturnType<typeof setTimeout> | null = null;
let pendingTrailingRequest: { time: number; maxWidth: number } | null = null;
let lastDisplayFrameSize: { width: number; height: number } | null = null;

interface PendingThumbnailRequest {
    time: number;
    resolve: (payload: ThumbnailPayload | null) => void;
    timer: ReturnType<typeof setTimeout>;
}

const pendingThumbnailRequests: PendingThumbnailRequest[] = [];

export function requestThumbnail(time: number, maxWidth?: number, timeoutMs = 5000): Promise<ThumbnailPayload | null> {
    if (!Number.isFinite(time) || time < 0) {
        return Promise.resolve(null);
    }

    const duration = getDurationSeconds();
    const streamKey = ensureStreamCacheScope();
    const widthKey = maxWidth ?? NORMAL_PREVIEW_WIDTH;
    const qTime = quantizeTime(time, duration);
    const cacheKey = makeCacheKey(streamKey, qTime, widthKey);
    const cached = thumbCache.get(cacheKey);
    if (cached) {
        return Promise.resolve({
            time,
            dataUrl: cached.dataUrl,
            width: cached.width,
            height: cached.height,
        });
    }

    return new Promise<ThumbnailPayload | null>((resolve) => {
        const entry: PendingThumbnailRequest = {
            time,
            resolve,
            timer: setTimeout(() => {
                const idx = pendingThumbnailRequests.indexOf(entry);
                if (idx !== -1) pendingThumbnailRequests.splice(idx, 1);
                resolve(null);
            }, timeoutMs),
        };
        pendingThumbnailRequests.push(entry);
        mpvPlayerAPI.requestThumbnail(time, maxWidth);
    });
}

export function isThumbnailPreviewEnabled(): boolean {
    return previewEnabled;
}

export function setThumbnailPreviewEnabledState(enabled: boolean): void {
    previewEnabled = Boolean(enabled);
    if (!previewEnabled) {
        hidePreview();
        thumbCache.clear();
    }
    syncThumbnailPreviewToggle();
}

export function syncThumbnailPreviewToggle(): void {
    const toggle = document.getElementById('thumbnailpreviewToggle');
    if (!toggle) return;
    toggle.classList.toggle('checked', previewEnabled);
    toggle.setAttribute('aria-checked', previewEnabled ? 'true' : 'false');
}

function getBridgeVideo(): HTMLVideoElement | null {
    if (cachedBridgeVideo && cachedBridgeVideo.isConnected) {
        return cachedBridgeVideo;
    }
    cachedBridgeVideo = document.getElementById('stremio-shell-bridge-video') as HTMLVideoElement | null;
    return cachedBridgeVideo;
}

function getDurationSeconds(): number {
    const bridge = getBridgeVideo();
    const bridgeDur = Number(bridge?.duration || 0);
    return Number.isFinite(bridgeDur) && bridgeDur > 0 ? bridgeDur : 0;
}

function getCurrentStreamKey(): string {
    const bridge = getBridgeVideo();
    return bridge?.src || bridge?.getAttribute('src') || '';
}

function ensureStreamCacheScope(): string {
    const key = getCurrentStreamKey();
    if (key && key !== currentStreamKey) {
        currentStreamKey = key;
        thumbCache.clear();
        lastDisplayFrameSize = null;
        if (imgEl) {
            imgEl.removeAttribute('src');
            imgEl.style.opacity = '0';
        }
    }
    return currentStreamKey;
}

function quantizeTime(timeSec: number, duration: number): number {
    const step = duration > 0 && duration <= 120 ? 0.5 : 1;
    return Math.round(timeSec / step) * step;
}

function makeCacheKey(streamKey: string, qTime: number, maxWidth: number): string {
    return `${streamKey}|${qTime.toFixed(1)}|${maxWidth}`;
}

function formatTimestamp(seconds: number): string {
    const total = Math.max(0, Math.floor(seconds));
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
    if (hrs > 0) {
        return `${hrs}:${pad(mins)}:${pad(secs)}`;
    }
    return `${mins}:${pad(secs)}`;
}

function ensurePreviewElement(): void {
    if (!previewEl) {
        previewEl = document.createElement('div');
        previewEl.id = 'stremio-enhanced-thumb-preview';
        Object.assign(previewEl.style, {
            position: 'fixed',
            left: '0px',
            bottom: '0px',
            display: 'none',
            flexDirection: 'column',
            alignItems: 'center',
            pointerEvents: 'none',
            zIndex: '2147483000',
            backgroundColor: 'rgba(12, 11, 17, 0.94)',
            border: '1px solid rgba(255, 255, 255, 0.16)',
            borderRadius: '10px',
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.65)',
            overflow: 'hidden',
            backdropFilter: 'blur(10px)',
            userSelect: 'none',
        });

        frameWrapEl = document.createElement('div');
        Object.assign(frameWrapEl.style, {
            width: `${NORMAL_PREVIEW_WIDTH}px`,
            height: `${Math.round((NORMAL_PREVIEW_WIDTH * 9) / 16)}px`,
            backgroundColor: '#09090d',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
            position: 'relative',
        });

        imgEl = document.createElement('img');
        imgEl.alt = 'Thumbnail preview';
        Object.assign(imgEl.style, {
            display: 'block',
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            opacity: '0',
            transition: 'opacity 0.1s ease',
        });

        chapterEl = document.createElement('div');
        Object.assign(chapterEl.style, {
            width: '100%',
            maxWidth: `${NORMAL_PREVIEW_WIDTH}px`,
            textAlign: 'center',
            padding: '5px 10px 0px',
            fontSize: '0.78rem',
            fontWeight: '600',
            color: 'rgba(205, 196, 255, 0.96)',
            backgroundColor: 'rgba(0, 0, 0, 0.5)',
            boxSizing: 'border-box',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            display: 'none',
            lineHeight: '1.25',
        });

        timeEl = document.createElement('div');
        Object.assign(timeEl.style, {
            width: '100%',
            textAlign: 'center',
            padding: '5px 8px',
            fontSize: '0.85rem',
            fontWeight: '600',
            fontVariantNumeric: 'tabular-nums',
            color: 'rgba(255, 255, 255, 0.95)',
            backgroundColor: 'rgba(0, 0, 0, 0.5)',
            borderTop: '1px solid rgba(255, 255, 255, 0.08)',
            boxSizing: 'border-box',
            lineHeight: '1.2',
        });
        timeEl.textContent = '0:00';

        frameWrapEl.appendChild(imgEl);
        previewEl.appendChild(frameWrapEl);
        previewEl.appendChild(chapterEl);
        previewEl.appendChild(timeEl);
    }

    if (!cachedPlayerContainer || !cachedPlayerContainer.isConnected) {
        cachedPlayerContainer = document.querySelector<HTMLElement>('[class*="player-container"]');
    }
    const targetParent = cachedPlayerContainer || document.body;
    if (targetParent && previewEl.parentElement !== targetParent) {
        targetParent.appendChild(previewEl);
    }
}

function applyThumbToDom(thumb: CachedThumbnail): void {
    if (!imgEl || !frameWrapEl) return;
    lastDisplayFrameSize = { width: thumb.width, height: thumb.height };
    frameWrapEl.style.width = `${thumb.width}px`;
    frameWrapEl.style.height = `${thumb.height}px`;
    if (imgEl.src !== thumb.dataUrl) {
        imgEl.src = thumb.dataUrl;
    }
    imgEl.style.opacity = '1';
}

function hidePreview(): void {
    isVisible = false;
    lastHoveredTime = -1;
    pendingTrailingRequest = null;
    if (trailingTimer) {
        clearTimeout(trailingTimer);
        trailingTimer = null;
    }
    if (previewEl) {
        previewEl.style.display = 'none';
    }
}

function dispatchThumbnailRequest(time: number, maxWidth: number): void {
    const now = Date.now();
    const elapsed = now - lastRequestSentAt;

    if (elapsed >= REQUEST_THROTTLE_MS) {
        lastRequestSentAt = now;
        pendingTrailingRequest = null;
        if (trailingTimer) {
            clearTimeout(trailingTimer);
            trailingTimer = null;
        }
        mpvPlayerAPI.requestThumbnail(time, maxWidth);
        return;
    }

    pendingTrailingRequest = { time, maxWidth };
    if (!trailingTimer) {
        trailingTimer = setTimeout(() => {
            trailingTimer = null;
            if (!isVisible || !previewEnabled || !pendingTrailingRequest) return;
            const req = pendingTrailingRequest;
            pendingTrailingRequest = null;
            lastRequestSentAt = Date.now();
            mpvPlayerAPI.requestThumbnail(req.time, req.maxWidth);
        }, REQUEST_THROTTLE_MS - elapsed);
    }
}

function findSeekSlider(target: EventTarget | null, forceLookup = false): HTMLElement | null {
    if (!(target instanceof Element)) return null;
    // Fast O(1) hit/miss check against the cached seek slider avoids running a compound
    // .closest('[class*="seek-bar-container-"] [class*="slider-container-"]') walk on every pointermove.
    if (cachedSeekSlider && cachedSeekSlider.isConnected) {
        if (target === cachedSeekSlider || cachedSeekSlider.contains(target)) {
            return cachedSeekSlider;
        }
        return null;
    }

    const now = performance.now();
    if (forceLookup || now - lastSeekSliderLookupAt >= 250) {
        lastSeekSliderLookupAt = now;
        const found = document.querySelector<HTMLElement>('[class*="seek-bar-container-"] [class*="slider-container-"]');
        if (found) {
            cachedSeekSlider = found;
            cachedSeekContainer = found.closest<HTMLElement>('[class*="seek-bar-container-"]');
            if (target === found || found.contains(target)) {
                return found;
            }
            return null;
        }
    }

    if (!forceLookup) return null;
    const slider = target.closest<HTMLElement>('[class*="seek-bar-container-"] [class*="slider-container-"]');
    if (slider) {
        cachedSeekSlider = slider;
        cachedSeekContainer = slider.closest<HTMLElement>('[class*="seek-bar-container-"]');
    }
    return slider;
}

function isLiveSeekBar(slider: HTMLElement): boolean {
    if (slider.classList.contains('disabled')) return true;
    const seekContainer = (slider === cachedSeekSlider && cachedSeekContainer && cachedSeekContainer.isConnected)
        ? cachedSeekContainer
        : slider.closest<HTMLElement>('[class*="seek-bar-container-"]');
    if (!seekContainer) return true;
    if (slider === cachedSeekSlider) cachedSeekContainer = seekContainer;
    return seekContainer.querySelector('[class*="live-badge-layer-"]') !== null;
}

function canShowTooltip(): boolean {
    return previewEnabled || (isChapterMarkersEnabled() && getChapters().length > 0);
}

function updatePreviewAtPointer(slider: HTMLElement, clientX: number): void {
    if (!canShowTooltip() || isLiveSeekBar(slider)) {
        hidePreview();
        return;
    }

    const duration = getDurationSeconds();
    if (!Number.isFinite(duration) || duration <= 0) {
        hidePreview();
        return;
    }

    const rect = slider.getBoundingClientRect();
    if (rect.width <= 0) {
        hidePreview();
        return;
    }

    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const targetTime = ratio * duration;

    const previewW = NORMAL_PREVIEW_WIDTH;
    lastPreviewWidth = previewW;
    lastHoveredTime = targetTime;

    ensurePreviewElement();
    if (!previewEl || !frameWrapEl || !imgEl || !timeEl) return;

    if (previewEnabled) {
        frameWrapEl.style.display = 'flex';
        const streamKey = ensureStreamCacheScope();
        const qTime = quantizeTime(targetTime, duration);
        const cacheKey = makeCacheKey(streamKey, qTime, previewW);
        const cached = thumbCache.get(cacheKey);

        if (cached) {
            applyThumbToDom(cached);
        } else {
            const defaultH = lastDisplayFrameSize
                ? Math.round((previewW * lastDisplayFrameSize.height) / lastDisplayFrameSize.width)
                : Math.round((previewW * 9) / 16);
            frameWrapEl.style.width = `${previewW}px`;
            frameWrapEl.style.height = `${defaultH}px`;
            if (!imgEl.getAttribute('src')) {
                imgEl.style.opacity = '0';
            }
            dispatchThumbnailRequest(targetTime, previewW);
        }
    } else {
        frameWrapEl.style.display = 'none';
    }

    const chapter = isChapterMarkersEnabled() ? getChapterAtTime(targetTime) : null;
    if (chapterEl) {
        if (chapter && chapter.title) {
            chapterEl.textContent = chapter.title;
            chapterEl.style.maxWidth = `${previewEnabled ? previewW : 240}px`;
            chapterEl.style.display = 'block';
            timeEl.style.borderTop = 'none';
        } else {
            chapterEl.style.display = 'none';
            timeEl.style.borderTop = '1px solid rgba(255, 255, 255, 0.08)';
        }
    }

    timeEl.textContent = formatTimestamp(targetTime);
    previewEl.style.display = 'flex';

    const cardWidth = previewEnabled
        ? Number.parseFloat(frameWrapEl.style.width) || previewW
        : Math.max(110, previewEl.offsetWidth || 160);
    const clampedLeft = Math.min(
        window.innerWidth - cardWidth - 12,
        Math.max(12, clientX - cardWidth / 2)
    );
    const bottomOffset = Math.max(12, window.innerHeight - rect.top + 14);

    previewEl.style.left = `${Math.round(clampedLeft)}px`;
    previewEl.style.bottom = `${Math.round(bottomOffset)}px`;
    isVisible = true;
}

function updateInPlayerRoute(): boolean {
    const hash = window.location.hash || '';
    inPlayerRoute =
        hash.startsWith('#/player') ||
        hash.includes('/player/') ||
        document.querySelector('[class*="player-container"]') !== null;
    return inPlayerRoute;
}

export function setupThumbnailPreview(): void {
    if (initialized) return;
    initialized = true;
    updateInPlayerRoute();

    mpvPlayerAPI.onThumbnailReady((payload: ThumbnailPayload) => {
        if (!payload || !payload.dataUrl || !Number.isFinite(payload.time)) return;

        const duration = getDurationSeconds();
        const streamKey = ensureStreamCacheScope();
        const widthKey = payload.maxWidth || lastPreviewWidth || NORMAL_PREVIEW_WIDTH;
        const qTime = quantizeTime(payload.time, duration);
        const cacheKey = makeCacheKey(streamKey, qTime, widthKey);

        if (thumbCache.size >= MAX_JS_CACHE_ENTRIES && !thumbCache.has(cacheKey)) {
            const oldest = thumbCache.keys().next().value;
            if (oldest !== undefined) thumbCache.delete(oldest);
        }
        const entry: CachedThumbnail = {
            dataUrl: payload.dataUrl,
            width: payload.width || NORMAL_PREVIEW_WIDTH,
            height: payload.height || Math.round((NORMAL_PREVIEW_WIDTH * 9) / 16),
        };
        thumbCache.set(cacheKey, entry);

        if (isVisible && previewEnabled && lastHoveredTime >= 0) {
            const delta = Math.abs(payload.time - lastHoveredTime);
            const maxTolerance = Math.max(2.5, duration * 0.015);
            if (delta <= maxTolerance || !imgEl?.getAttribute('src')) {
                applyThumbToDom(entry);
            }
        }

        for (let i = pendingThumbnailRequests.length - 1; i >= 0; i--) {
            const req = pendingThumbnailRequests[i];
            if (Math.abs(payload.time - req.time) <= 0.5) {
                pendingThumbnailRequests.splice(i, 1);
                clearTimeout(req.timer);
                req.resolve(payload);
            }
        }
    });

    document.addEventListener('pointerdown', (e: PointerEvent) => {
        if (e.button !== 0 || (!inPlayerRoute && !updateInPlayerRoute())) return;
        const slider = findSeekSlider(e.target, true);
        if (slider) {
            draggingSlider = slider;
            updatePreviewAtPointer(slider, e.clientX);
        }
    }, true);

    document.addEventListener('pointermove', (e: PointerEvent) => {
        if (!inPlayerRoute || !canShowTooltip()) {
            if (isVisible) hidePreview();
            return;
        }

        if (draggingSlider) {
            if (!document.body.contains(draggingSlider)) {
                draggingSlider = null;
                hidePreview();
                return;
            }
            updatePreviewAtPointer(draggingSlider, e.clientX);
            return;
        }

        const slider = findSeekSlider(e.target);
        if (slider) {
            updatePreviewAtPointer(slider, e.clientX);
        } else if (isVisible) {
            hidePreview();
        }
    }, true);

    window.addEventListener('pointerup', (e: PointerEvent) => {
        if (!draggingSlider) return;
        const hovered = findSeekSlider(e.target);
        draggingSlider = null;
        if (!hovered) {
            hidePreview();
        }
    }, true);

    document.addEventListener('mouseleave', () => {
        if (!draggingSlider && isVisible) {
            hidePreview();
        }
    });

    window.addEventListener('blur', () => {
        draggingSlider = null;
        hidePreview();
    });

    const onRouteChange = () => {
        cachedSeekSlider = null;
        cachedSeekContainer = null;
        cachedPlayerContainer = null;
        lastSeekSliderLookupAt = 0;
        if (!updateInPlayerRoute()) {
            draggingSlider = null;
            hidePreview();
        }
    };
    window.addEventListener('hashchange', onRouteChange);
    window.addEventListener('popstate', onRouteChange);
}
