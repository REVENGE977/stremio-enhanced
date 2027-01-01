import { webFrame } from 'electron';
import Helpers from '../../../utils/Helpers';
import { mpvPlayerAPI } from '../../api/mpvPlayer';
import { isTrustedUserEvent } from '../../utils/trustedEvents';
import { addShellMessageListener } from '../mpvShellBridge';
import {
    calculateSyncedDelay,
    clampSubtitleDelay,
    DEFAULT_SYNC_WINDOW_SEC,
    filterCuesForPicker,
    formatDelaySeconds,
    formatSubtitleTimestamp,
    getCueAnchorTime,
    parseSubtitleText,
    SubtitleAnchorEdge,
    SubtitleCue,
    SubtitleSlot,
    SubtitleSyncSource,
    SubtitleSyncSnapshot,
    SubtitleTrackSummary,
} from '../../../utils/SubtitleSync';

type WindowMode = '20s' | '60s' | '300s' | 'all';
type SyncTargetKind = 'extra' | 'primary' | 'secondary';
type SyncTargetSource = SubtitleSyncSource | 'unavailable';

interface WebExtraSubtitleState {
    active: boolean;
    trackId: string | null;
    url: string | null;
    label: string | null;
    lang: string | null;
    origin: string | null;
    delayMs: number;
    cachedText: string | null;
    canApplyDelay: boolean;
    debug?: {
        hasVideoApi: boolean;
        hasVideoInstance: boolean;
        hasOnDelayChanged: boolean;
        hasState: boolean;
        trackCount: number;
        selectedId: string | null;
    };
}

interface SyncTrackOption {
    kind: SyncTargetKind;
    trackId: string | null;
    tabLabel: string;
    metaLabel: string;
    source: SyncTargetSource;
    delaySec: number;
    cues: SubtitleCue[];
    /** When an external ASS track is tracked by both Stremio extra subs and mpv primary, sync both idempotently. */
    alsoApplyMpvPrimary?: boolean;
}

const PICKER_ID = 'stremio-enhanced-subsync-picker';
const BACKDROP_ID = 'stremio-enhanced-subsync-backdrop';
const MENU_BTN_ID = 'stremio-enhanced-subsync-menu-btn';
const STYLE_ID = 'stremio-enhanced-subsync-styles';
const ANCHOR_EDGE_STORAGE_KEY = 'stremio-enhanced-subsync-anchor-edge';

let initialized = false;
let bridgeInstalled = false;
let isOpen = false;
let openEpoch = 0;
let pausedByPicker = false;
let activeMediaPath = '';
let suppressEscapeKeyupUntil = 0;

let availableTargets: SyncTrackOption[] = [];
let activeTargetKind: SyncTargetKind = 'primary';
let anchorTimePos = 0;
let currentDelay = 0;
let windowMode: WindowMode = '20s';
let anchorEdge: SubtitleAnchorEdge = readSavedAnchorEdge();
let searchQuery = '';
let highlightedIndex = 0;
let renderedItems: ReturnType<typeof filterCuesForPicker>['items'] = [];

function readSavedAnchorEdge(): SubtitleAnchorEdge {
    try {
        return localStorage.getItem(ANCHOR_EDGE_STORAGE_KEY) === 'end' ? 'end' : 'start';
    } catch {
        return 'start';
    }
}

function saveAnchorEdge(edge: SubtitleAnchorEdge): void {
    anchorEdge = edge;
    try {
        localStorage.setItem(ANCHOR_EDGE_STORAGE_KEY, edge);
    } catch {
        // Ignore storage errors
    }
}

let backdropEl: HTMLDivElement | null = null;
let pickerEl: HTMLDivElement | null = null;
let menuObserver: MutationObserver | null = null;
let menuEnhanceScheduled = false;

function escapeHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function isPlayerRoute(): boolean {
    const hash = window.location.hash || '';
    if (hash.startsWith('#/player') || hash.includes('/player/')) return true;
    return document.querySelector('[class*="player-container"]') !== null;
}

function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

/**
 * Installs a lightweight, non-invasive bridge in Stremio Web's main world that:
 *  1. Observes subtitle HTTP responses via `window.fetch` (using `res.clone()`, never altering
 *     Stremio's response stream) so addon subtitles (OpenSubtitles, SubDL, SubSource, etc.)
 *     are cached instantly for zero-latency parsing.
 *  2. Reads Stremio Web's live `withHTMLSubtitles` extra subtitle track + `extraSubtitlesDelay`
 *     and applies exact millisecond delays cleanly via Stremio Web's own video controller / React callback.
 */
export function installSubSyncPageBridge(): void {
    if (bridgeInstalled) return;
    bridgeInstalled = true;

    webFrame.executeJavaScript(`
        (() => {
            if (window.__STREMIO_SUBSYNC_BRIDGE_INSTALLED__) return;
            window.__STREMIO_SUBSYNC_BRIDGE_INSTALLED__ = true;

            const MAX_CACHE = 16;
            const MAX_TEXT_LEN = 2 * 1024 * 1024;
            const fetchCache = new Map();
            const hookedVideoInstances = typeof WeakSet === 'function' ? new WeakSet() : null;
            let lastFetchedEntry = null;
            let syncedExtraTrackId = null;
            let trackWatchTimer = null;

            const unwrapSubUrl = (raw) => {
                if (typeof raw !== 'string' || !raw) return '';
                try {
                    const u = new URL(raw, window.location.href);
                    const fromParam = u.searchParams.get('from');
                    if (fromParam && u.pathname.includes('subtitles.vtt')) return fromParam;
                    const urlParam = u.searchParams.get('url');
                    if (urlParam && u.pathname.endsWith('/sub')) return urlParam;
                    return u.toString();
                } catch {
                    return raw;
                }
            };

            const storeFetchedSub = (url, text) => {
                if (!url || !text || text.length > MAX_TEXT_LEN) return;
                const trimmed = text.replace(/^\\uFEFF/, '').trimStart();
                const looksLikeSub =
                    trimmed.startsWith('WEBVTT') ||
                    /^\\d+\\r?\\n\\d{1,2}:\\d{2}:\\d{2}[,.]\\d{2,3}\\s*-->/m.test(trimmed.slice(0, 400)) ||
                    /^\\[Script Info\\]/im.test(trimmed.slice(0, 400)) ||
                    /^\\[Events\\]/im.test(trimmed.slice(0, 2000));
                if (!looksLikeSub) return;

                const keys = [url, unwrapSubUrl(url)].filter(Boolean);
                for (const key of keys) {
                    if (fetchCache.has(key)) fetchCache.delete(key);
                    fetchCache.set(key, text);
                }
                while (fetchCache.size > MAX_CACHE) {
                    const oldest = fetchCache.keys().next().value;
                    if (oldest === undefined) break;
                    fetchCache.delete(oldest);
                }
                lastFetchedEntry = { url, unwrapped: unwrapSubUrl(url), text, at: Date.now() };
            };

            const isCandidateSubRequest = (url, contentType) => {
                const ct = (contentType || '').toLowerCase();
                if (ct.includes('vtt') || ct.includes('subrip') || ct.includes('srt') || ct.includes('ssa') || ct.includes('ass')) {
                    return true;
                }
                if (typeof url !== 'string') return false;
                return /subtitles\\.vtt|subs\\d*\\.strem\\.io|\\.(?:srt|vtt|ass|ssa)(?:[?#]|$)|subtitles?\\/|\\/sub\\?url=/i.test(url);
            };

            if (typeof window.fetch === 'function') {
                const origFetch = window.fetch;
                window.fetch = function (...args) {
                    const reqUrl = typeof args[0] === 'string'
                        ? args[0]
                        : (args[0] && typeof args[0].url === 'string' ? args[0].url : '');
                    const promise = origFetch.apply(this, args);
                    try {
                        promise.then((res) => {
                            if (!res || !res.ok) return;
                            const finalUrl = res.url || reqUrl;
                            const ct = res.headers && typeof res.headers.get === 'function' ? (res.headers.get('content-type') || '') : '';
                            const ctLower = ct.toLowerCase();
                            if (/^(?:video|audio|image)\\/|application\\/(?:zip|gzip|x-rar|x-7z)/i.test(ctLower)) return;
                            const clHeader = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : null;
                            const clNum = clHeader ? Number(clHeader) : 0;
                            if (Number.isFinite(clNum) && clNum > MAX_TEXT_LEN) return;
                            if (!isCandidateSubRequest(finalUrl, ct) && !isCandidateSubRequest(reqUrl, ct)) return;
                            try {
                                res.clone().text().then((text) => {
                                    storeFetchedSub(reqUrl || finalUrl, text);
                                    if (finalUrl && finalUrl !== reqUrl) {
                                        storeFetchedSub(finalUrl, text);
                                    }
                                }).catch(() => {});
                            } catch {}
                        }).catch(() => {});
                    } catch {}
                    return promise;
                };
            }

            const getFiber = (el) => {
                if (!el) return null;
                const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
                return key ? el[key] : null;
            };

            const isSubtitleStateObject = (obj) => {
                if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
                return (
                    'selectedExtraSubtitlesTrackId' in obj &&
                    (Array.isArray(obj.extraSubtitlesTracks) || 'extraSubtitlesDelay' in obj)
                );
            };

            const scoreStateObject = (obj) => {
                if (!isSubtitleStateObject(obj)) return 0;
                let score = 1;
                if (Array.isArray(obj.extraSubtitlesTracks) && obj.extraSubtitlesTracks.length > 0) score += 2;
                if (obj.selectedExtraSubtitlesTrackId) score += 4;
                if (typeof obj.extraSubtitlesDelay === 'number') score += 1;
                return score;
            };

            const inspectVideoControls = () => {
                const roots = [
                    document.querySelector('[class*="subtitles-menu-container-"]'),
                    document.querySelector('[class*="subtitles-menu-"]'),
                    document.querySelector('[class*="video-container-"]'),
                    document.querySelector('[class*="control-bar-container-"]'),
                    document.querySelector('[class*="player-container-"]'),
                    document.getElementById('app'),
                ].filter(Boolean);

                let videoApi = null;
                let videoInstance = null;
                let videoState = null;
                let videoStateScore = 0;
                let onDelayChanged = null;
                let propsState = null;
                let propsStateScore = 0;

                const considerState = (obj) => {
                    const s = scoreStateObject(obj);
                    if (s > videoStateScore) {
                        videoState = obj;
                        videoStateScore = s;
                    }
                };

                const checkCandidate = (obj) => {
                    if (!obj || typeof obj !== 'object') return;

                    // 1. Direct useVideo() controller object ({ state, setProp, setExtraSubtitlesDelay, load, unload, events, containerRef, ... })
                    const looksLikeVideoApi =
                        (typeof obj.setExtraSubtitlesDelay === 'function') ||
                        (
                            typeof obj.setProp === 'function' &&
                            (
                                'state' in obj ||
                                'events' in obj ||
                                'containerRef' in obj ||
                                typeof obj.load === 'function' ||
                                typeof obj.unload === 'function' ||
                                typeof obj.dispatch === 'function' ||
                                typeof obj.setExtraSubtitlesTrack === 'function'
                            )
                        );
                    if (looksLikeVideoApi) {
                        if (!videoApi || (typeof obj.setExtraSubtitlesDelay === 'function' && typeof videoApi.setExtraSubtitlesDelay !== 'function')) {
                            videoApi = obj;
                        }
                    }

                    // 2. Raw StremioVideo instance (videoRef.current -> { dispatch, on, off/destroy } or { dispatch, events })
                    // Explicitly exclude stremio-core's transport (which has .getState + .dispatch + .on).
                    const looksLikeVideoInstance =
                        typeof obj.dispatch === 'function' &&
                        typeof obj.getState !== 'function' &&
                        !('analytics' in obj) &&
                        (
                            typeof obj.on === 'function' ||
                            typeof obj.destroy === 'function' ||
                            (obj.events && typeof obj.events.on === 'function') ||
                            (obj.state && isSubtitleStateObject(obj.state)) ||
                            (typeof obj.load === 'function' && typeof obj.unload === 'function')
                        );
                    if (looksLikeVideoInstance && !videoInstance) {
                        videoInstance = obj;
                    }

                    // 3. Nested .state object or direct state object
                    if (obj.state && typeof obj.state === 'object') {
                        considerState(obj.state);
                    }
                    considerState(obj);
                };

                const checkProps = (props) => {
                    if (!props || typeof props !== 'object') return;
                    if (!onDelayChanged && typeof props.onExtraSubtitlesDelayChanged === 'function') {
                        onDelayChanged = props.onExtraSubtitlesDelayChanged;
                    }
                    if (props.video && typeof props.video === 'object') {
                        checkCandidate(props.video);
                    }
                    if (Array.isArray(props.extraSubtitlesTracks) || 'selectedExtraSubtitlesTrackId' in props) {
                        const candidate = {
                            extraSubtitlesTracks: Array.isArray(props.extraSubtitlesTracks) ? props.extraSubtitlesTracks : [],
                            selectedExtraSubtitlesTrackId: props.selectedExtraSubtitlesTrackId ?? null,
                            extraSubtitlesDelay: typeof props.extraSubtitlesDelay === 'number' ? props.extraSubtitlesDelay : 0,
                        };
                        const s = scoreStateObject(candidate);
                        if (s > propsStateScore) {
                            propsState = candidate;
                            propsStateScore = s;
                        }
                    }
                };

                const scanFiber = (fiber) => {
                    if (!fiber) return;
                    checkProps(fiber.memoizedProps);
                    let hook = fiber.memoizedState;
                    let hSteps = 0;
                    while (hook && hSteps < 250) {
                        hSteps++;
                        const ms = hook.memoizedState;
                        if (ms && typeof ms === 'object') {
                            checkCandidate(ms);
                            if (ms.current && typeof ms.current === 'object') {
                                checkCandidate(ms.current);
                            }
                            if (Array.isArray(ms) && ms.length > 0 && ms[0] && typeof ms[0] === 'object') {
                                checkCandidate(ms[0]);
                            }
                        }
                        hook = hook.next;
                    }
                };

                const hasFullMatch = () =>
                    Boolean(onDelayChanged && (videoApi || videoInstance) && Math.max(videoStateScore, propsStateScore) >= 7);

                const visitedUp = new Set();
                const visitedDown = new Set();
                for (const rootEl of roots) {
                    if (hasFullMatch()) break;
                    const startFiber = getFiber(rootEl);
                    if (!startFiber) continue;

                    // Walk upward through ancestors (reaches <Player> directly from player-container / video-container)
                    let up = startFiber;
                    let upSteps = 0;
                    while (up && upSteps < 60) {
                        upSteps++;
                        if (!visitedUp.has(up)) {
                            visitedUp.add(up);
                            scanFiber(up);
                        }
                        if (hasFullMatch()) break;
                        up = up.return;
                    }

                    // Bounded downward BFS from startFiber.child (separate visited set so startFiber's children are traversed)
                    if (!hasFullMatch() && startFiber.child) {
                        const queue = [startFiber.child];
                        let visitedCount = 0;
                        while (queue.length > 0 && visitedCount < 400 && !hasFullMatch()) {
                            const node = queue.shift();
                            if (!node || visitedDown.has(node)) continue;
                            visitedDown.add(node);
                            visitedCount++;
                            if (!visitedUp.has(node)) {
                                scanFiber(node);
                            }
                            if (node.child) queue.push(node.child);
                            if (node.sibling) queue.push(node.sibling);
                        }
                    }
                }

                const bestState = videoState || propsState || null;
                return {
                    videoApi,
                    videoInstance,
                    state: bestState,
                    onDelayChanged,
                };
            };

            const lookupCachedText = (trackUrl) => {
                if (!trackUrl) return null;
                if (fetchCache.has(trackUrl)) return fetchCache.get(trackUrl);
                const unwrapped = unwrapSubUrl(trackUrl);
                if (unwrapped && fetchCache.has(unwrapped)) return fetchCache.get(unwrapped);
                for (const [key, text] of fetchCache.entries()) {
                    if (unwrapSubUrl(key) === unwrapped) return text;
                }
                return null;
            };

            const stopTrackWatch = () => {
                if (trackWatchTimer !== null) {
                    clearInterval(trackWatchTimer);
                    trackWatchTimer = null;
                }
            };

            const applyDelayToControls = (delayMs, controls) => {
                const targetMs = Math.round(Number(delayMs) || 0);
                const { videoApi, videoInstance, onDelayChanged } = controls || inspectVideoControls();

                if (typeof onDelayChanged === 'function') {
                    try {
                        onDelayChanged(targetMs);
                        return true;
                    } catch {}
                }
                if (videoApi && typeof videoApi.setExtraSubtitlesDelay === 'function') {
                    try {
                        videoApi.setExtraSubtitlesDelay(targetMs);
                        return true;
                    } catch {}
                }
                if (videoApi && typeof videoApi.setProp === 'function') {
                    try {
                        videoApi.setProp('extraSubtitlesDelay', targetMs);
                        return true;
                    } catch {}
                }
                if (videoInstance && typeof videoInstance.dispatch === 'function') {
                    try {
                        videoInstance.dispatch({
                            type: 'setProp',
                            propName: 'extraSubtitlesDelay',
                            propValue: targetMs,
                        });
                        return true;
                    } catch {}
                }
                return false;
            };

            const triggerExtraDelayReset = (nextTrackId, notify) => {
                if (!syncedExtraTrackId) return;
                syncedExtraTrackId = null;
                stopTrackWatch();

                const controls = inspectVideoControls();
                const currentDelayMs = controls.state && typeof controls.state.extraSubtitlesDelay === 'number'
                    ? controls.state.extraSubtitlesDelay
                    : 0;
                if (Math.abs(currentDelayMs) > 0) {
                    applyDelayToControls(0, controls);
                    if (notify && nextTrackId && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
                        try {
                            window.dispatchEvent(new CustomEvent('stremio-enhanced-subsync-auto-reset', {
                                detail: { kind: 'extra', nextTrackId },
                            }));
                        } catch {}
                    }
                }
            };

            const ensureVideoInstanceHooked = (videoInstance) => {
                if (!videoInstance || !hookedVideoInstances || hookedVideoInstances.has(videoInstance)) return;
                const emitter = typeof videoInstance.on === 'function'
                    ? videoInstance
                    : (videoInstance.events && typeof videoInstance.events.on === 'function' ? videoInstance.events : null);
                if (!emitter) return;

                hookedVideoInstances.add(videoInstance);
                try {
                    emitter.on('propChanged', (propName, propValue) => {
                        if (propName !== 'selectedExtraSubtitlesTrackId' || !syncedExtraTrackId) return;
                        const nextId = propValue ? String(propValue) : null;
                        if (nextId !== syncedExtraTrackId) {
                            setTimeout(() => triggerExtraDelayReset(nextId, true), 0);
                        }
                    });
                } catch {}
            };

            const armTrackWatch = (trackId, controls) => {
                if (!trackId) {
                    syncedExtraTrackId = null;
                    stopTrackWatch();
                    return;
                }
                syncedExtraTrackId = String(trackId);
                if (controls && controls.videoInstance) {
                    ensureVideoInstanceHooked(controls.videoInstance);
                }
                if (trackWatchTimer === null && typeof setInterval === 'function') {
                    trackWatchTimer = setInterval(() => {
                        if (!syncedExtraTrackId) {
                            stopTrackWatch();
                            return;
                        }
                        const hash = (window.location && window.location.hash) || '';
                        if (!hash.includes('player')) {
                            syncedExtraTrackId = null;
                            stopTrackWatch();
                            return;
                        }
                        try {
                            const { state } = inspectVideoControls();
                            if (!state) return;
                            const curId = state.selectedExtraSubtitlesTrackId
                                ? String(state.selectedExtraSubtitlesTrackId)
                                : null;
                            if (curId !== syncedExtraTrackId) {
                                triggerExtraDelayReset(curId, true);
                                return;
                            }
                            if (typeof state.extraSubtitlesDelay === 'number' && state.extraSubtitlesDelay === 0) {
                                syncedExtraTrackId = null;
                                stopTrackWatch();
                            }
                        } catch {}
                    }, 400);
                }
            };

            window.__stremioSubSyncBridge = {
                clearSession: () => {
                    lastFetchedEntry = null;
                    if (syncedExtraTrackId) {
                        triggerExtraDelayReset(null, false);
                    } else {
                        stopTrackWatch();
                    }
                },

                getExtraSubState: () => {
                    try {
                        const { videoApi, videoInstance, state, onDelayChanged } = inspectVideoControls();
                        const selectedId = state && state.selectedExtraSubtitlesTrackId
                            ? String(state.selectedExtraSubtitlesTrackId)
                            : null;
                        const tracks = state && Array.isArray(state.extraSubtitlesTracks)
                            ? state.extraSubtitlesTracks
                            : [];
                        const track = selectedId
                            ? tracks.find((t) => t && String(t.id) === selectedId) || null
                            : null;
                        const canApplyDelay = Boolean(
                            onDelayChanged ||
                            (videoApi && (typeof videoApi.setExtraSubtitlesDelay === 'function' || typeof videoApi.setProp === 'function')) ||
                            (videoInstance && typeof videoInstance.dispatch === 'function')
                        );
                        const debug = {
                            hasVideoApi: Boolean(videoApi),
                            hasVideoInstance: Boolean(videoInstance),
                            hasOnDelayChanged: Boolean(onDelayChanged),
                            hasState: Boolean(state),
                            trackCount: tracks.length,
                            selectedId,
                        };

                        if (!selectedId || !track) {
                            return {
                                active: false,
                                trackId: null,
                                url: null,
                                label: null,
                                lang: null,
                                origin: null,
                                delayMs: 0,
                                cachedText: null,
                                canApplyDelay,
                                debug,
                            };
                        }

                        const url = (typeof track.url === 'string' && track.url)
                            ? track.url
                            : (typeof track.id === 'string' && /^(https?:|blob:|data:)/i.test(track.id) ? track.id : null);

                        let cachedText = lookupCachedText(url);
                        if (!cachedText && lastFetchedEntry && Date.now() - lastFetchedEntry.at < 30 * 60 * 1000) {
                            if (!url || lastFetchedEntry.url === url || lastFetchedEntry.unwrapped === unwrapSubUrl(url)) {
                                cachedText = lastFetchedEntry.text;
                            }
                        }

                        return {
                            active: true,
                            trackId: selectedId,
                            url,
                            label: typeof track.label === 'string' ? track.label : (typeof track.origin === 'string' ? track.origin : null),
                            lang: typeof track.lang === 'string' ? track.lang : null,
                            origin: typeof track.origin === 'string' ? track.origin : null,
                            delayMs: typeof state.extraSubtitlesDelay === 'number' && Number.isFinite(state.extraSubtitlesDelay)
                                ? state.extraSubtitlesDelay
                                : 0,
                            cachedText: cachedText || null,
                            canApplyDelay,
                            debug,
                        };
                    } catch {
                        return {
                            active: false,
                            trackId: null,
                            url: null,
                            label: null,
                            lang: null,
                            origin: null,
                            delayMs: 0,
                            cachedText: null,
                            canApplyDelay: false,
                        };
                    }
                },

                setExtraSubDelay: (delayMs, trackId) => {
                    try {
                        const targetMs = Math.round(Number(delayMs) || 0);
                        const controls = inspectVideoControls();
                        const applied = applyDelayToControls(targetMs, controls);
                        if (applied) {
                            const activeId = trackId
                                || (controls.state && controls.state.selectedExtraSubtitlesTrackId
                                    ? String(controls.state.selectedExtraSubtitlesTrackId)
                                    : null);
                            if (targetMs !== 0 && activeId) {
                                armTrackWatch(activeId, controls);
                            } else {
                                syncedExtraTrackId = null;
                                stopTrackWatch();
                            }
                        }
                        return applied;
                    } catch {
                        return false;
                    }
                },

                fetchBlobOrDataText: async (url) => {
                    if (typeof url !== 'string' || (!url.startsWith('blob:') && !url.startsWith('data:'))) {
                        return null;
                    }
                    try {
                        const res = await window.fetch(url);
                        if (!res.ok) return null;
                        return await res.text();
                    } catch {
                        return null;
                    }
                },
            };
        })();
    `).catch((err) => {
        bridgeInstalled = false;
        console.error('[SubtitleSync] Failed to install main-world bridge:', err);
    });
}

async function readWebExtraSubtitleState(): Promise<WebExtraSubtitleState | null> {
    try {
        const res = await webFrame.executeJavaScript(
            `window.__stremioSubSyncBridge ? window.__stremioSubSyncBridge.getExtraSubState() : null`
        );
        if (!res || typeof res !== 'object') return null;
        return res as WebExtraSubtitleState;
    } catch {
        return null;
    }
}

async function applyWebExtraSubtitleDelay(delaySec: number, trackId?: string | null): Promise<boolean> {
    const delayMs = Math.round(clampSubtitleDelay(delaySec) * 1000);
    try {
        const res = await webFrame.executeJavaScript(
            `window.__stremioSubSyncBridge ? window.__stremioSubSyncBridge.setExtraSubDelay(${delayMs}, ${JSON.stringify(trackId ?? null)}) : false`
        );
        return Boolean(res);
    } catch {
        return false;
    }
}

async function fetchRendererBlobSubtitle(url: string): Promise<string | null> {
    try {
        const res = await webFrame.executeJavaScript(
            `window.__stremioSubSyncBridge ? window.__stremioSubSyncBridge.fetchBlobOrDataText(${JSON.stringify(url)}) : null`
        );
        return typeof res === 'string' ? res : null;
    } catch {
        return null;
    }
}

function getActiveTarget(): SyncTrackOption | null {
    return availableTargets.find((t) => t.kind === activeTargetKind) ?? availableTargets[0] ?? null;
}

function showSyncToast(title: string, message: string, status: 'info' | 'success' | 'fail' = 'info'): void {
    if (!isPlayerRoute()) return;
    void Helpers.createToast('subtitle-sync-osd', title, message, status, 2600);
}

function clearPageBridgeSession(): void {
    webFrame.executeJavaScript(
        `if (window.__stremioSubSyncBridge && typeof window.__stremioSubSyncBridge.clearSession === 'function') window.__stremioSubSyncBridge.clearSession();`
    ).catch(() => {});
}

function normalizeSubtitleUrl(raw: string | null | undefined): string {
    if (!raw) return '';
    try {
        const u = new URL(raw);
        const fromParam = u.searchParams.get('from');
        if (fromParam && u.pathname.includes('subtitles.vtt')) return fromParam;
        const urlParam = u.searchParams.get('url');
        if (urlParam && u.pathname.endsWith('/sub')) return urlParam;
        return u.toString();
    } catch {
        return raw;
    }
}

function getWindowSeconds(target: SyncTrackOption): number | null {
    if (target.source !== 'parsed') return null;
    if (windowMode === '20s') return 20;
    if (windowMode === '60s') return DEFAULT_SYNC_WINDOW_SEC;
    if (windowMode === '300s') return 300;
    return null;
}

function ensurePickerStyles(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
        #${BACKDROP_ID} {
            position: fixed !important;
            inset: 0 !important;
            width: 100vw !important;
            height: 100vh !important;
            max-width: none !important;
            max-height: none !important;
            margin: 0 !important;
            padding: 24px !important;
            border: none !important;
            box-sizing: border-box !important;
            background: rgba(5, 5, 10, 0.52) !important;
            backdrop-filter: blur(4px) !important;
            z-index: 2147483647 !important;
            display: none;
            align-items: center;
            justify-content: center;
            overflow: hidden !important;
            color: #ffffff !important;
        }
        #${BACKDROP_ID}.is-open,
        #${BACKDROP_ID}:popover-open {
            display: flex !important;
        }
        #${PICKER_ID},
        #${PICKER_ID} * {
            box-sizing: border-box !important;
            font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif !important;
        }
        #${PICKER_ID} {
            position: relative !important;
            width: min(600px, calc(100vw - 40px)) !important;
            max-height: min(76vh, 640px) !important;
            display: flex !important;
            flex-direction: column !important;
            background: rgba(15, 14, 24, 0.97) !important;
            border: 1px solid rgba(255, 255, 255, 0.14) !important;
            border-radius: 16px !important;
            box-shadow: 0 26px 70px rgba(0, 0, 0, 0.82), 0 0 0 1px rgba(123, 91, 245, 0.15) !important;
            color: #ffffff !important;
            overflow: hidden !important;
            user-select: none !important;
            font-size: 14px !important;
            line-height: 1.4 !important;
        }
        #${PICKER_ID} button {
            appearance: none !important;
            -webkit-appearance: none !important;
            min-height: 0 !important;
            min-width: 0 !important;
            height: auto !important;
            margin: 0 !important;
            font-family: inherit !important;
            line-height: 1.3 !important;
            text-transform: none !important;
            letter-spacing: normal !important;
        }
        #${PICKER_ID} .subsync-header {
            flex: 0 0 auto !important;
            display: flex !important;
            align-items: center !important;
            justify-content: space-between !important;
            gap: 12px !important;
            padding: 14px 18px 12px !important;
            border-bottom: 1px solid rgba(255, 255, 255, 0.09) !important;
        }
        #${PICKER_ID} .subsync-title-row {
            display: flex !important;
            align-items: center !important;
            gap: 8px !important;
            flex-wrap: wrap !important;
        }
        #${PICKER_ID} .subsync-title {
            font-weight: 700 !important;
            font-size: 15px !important;
            color: #ffffff !important;
        }
        #${PICKER_ID} #stremio-subsync-anchor-badge {
            font-size: 12px !important;
            font-weight: 600 !important;
            padding: 2px 8px !important;
            border-radius: 999px !important;
            background: rgba(123, 91, 245, 0.28) !important;
            border: 1px solid rgba(139, 116, 255, 0.48) !important;
            color: #e4dcff !important;
            font-variant-numeric: tabular-nums !important;
        }
        #${PICKER_ID} #stremio-subsync-subtitle-meta {
            font-size: 12px !important;
            color: rgba(255, 255, 255, 0.56) !important;
            margin-top: 3px !important;
            white-space: nowrap !important;
            overflow: hidden !important;
            text-overflow: ellipsis !important;
        }
        #${PICKER_ID} #stremio-subsync-close {
            width: 30px !important;
            height: 30px !important;
            padding: 0 !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            background: rgba(255, 255, 255, 0.08) !important;
            border: 1px solid rgba(255, 255, 255, 0.08) !important;
            color: #ffffff !important;
            border-radius: 999px !important;
            cursor: pointer !important;
            font-size: 18px !important;
            flex: 0 0 auto !important;
            transition: background 0.14s ease !important;
        }
        #${PICKER_ID} #stremio-subsync-close:hover {
            background: rgba(255, 255, 255, 0.18) !important;
        }
        #${PICKER_ID} #stremio-subsync-slot-tabs {
            flex: 0 0 auto !important;
            display: none;
            gap: 8px !important;
            padding: 10px 18px 0 !important;
        }
        #${PICKER_ID} #stremio-subsync-toolbar {
            flex: 0 0 auto !important;
            display: flex;
            align-items: center !important;
            gap: 10px !important;
            padding: 12px 18px 10px !important;
        }
        #${PICKER_ID} #stremio-subsync-search {
            flex: 1 1 auto !important;
            min-width: 0 !important;
            height: 34px !important;
            padding: 0 12px !important;
            border-radius: 9px !important;
            border: 1px solid rgba(255, 255, 255, 0.14) !important;
            background: rgba(255, 255, 255, 0.06) !important;
            color: #ffffff !important;
            font-size: 13px !important;
            outline: none !important;
        }
        #${PICKER_ID} #stremio-subsync-search:focus {
            border-color: rgba(139, 116, 255, 0.72) !important;
            background: rgba(255, 255, 255, 0.09) !important;
        }
        #${PICKER_ID} #stremio-subsync-search::placeholder {
            color: rgba(255, 255, 255, 0.42) !important;
        }
        #${PICKER_ID} #stremio-subsync-window-group {
            display: flex;
            align-items: center !important;
            gap: 4px !important;
            flex: 0 0 auto !important;
        }
        #${PICKER_ID} .subsync-pill-btn {
            padding: 6px 10px !important;
            border-radius: 8px !important;
            border: 1px solid rgba(255, 255, 255, 0.12) !important;
            background: rgba(255, 255, 255, 0.06) !important;
            color: #d4d4d8 !important;
            font-size: 12px !important;
            font-weight: 600 !important;
            cursor: pointer !important;
            transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease !important;
        }
        #${PICKER_ID} .subsync-pill-btn:hover {
            background: rgba(255, 255, 255, 0.12) !important;
            color: #ffffff !important;
        }
        #${PICKER_ID} .subsync-pill-btn.is-active {
            border-color: rgba(139, 116, 255, 0.8) !important;
            background: rgba(123, 91, 245, 0.3) !important;
            color: #ffffff !important;
        }
        #${PICKER_ID} #stremio-subsync-anchor-bar {
            flex: 0 0 auto !important;
            display: flex;
            align-items: center !important;
            justify-content: space-between !important;
            gap: 10px !important;
            padding: 0 18px 10px !important;
        }
        #${PICKER_ID} .subsync-anchor-label {
            font-size: 12px !important;
            color: rgba(255, 255, 255, 0.56) !important;
        }
        #${PICKER_ID} .subsync-segment-group {
            display: inline-flex !important;
            align-items: center !important;
            gap: 2px !important;
            padding: 2px !important;
            border-radius: 8px !important;
            background: rgba(255, 255, 255, 0.06) !important;
            border: 1px solid rgba(255, 255, 255, 0.1) !important;
        }
        #${PICKER_ID} .subsync-segment-btn {
            padding: 4px 10px !important;
            border-radius: 6px !important;
            border: none !important;
            background: transparent !important;
            color: rgba(255, 255, 255, 0.68) !important;
            font-size: 11.5px !important;
            font-weight: 600 !important;
            cursor: pointer !important;
            transition: background 0.12s ease, color 0.12s ease !important;
        }
        #${PICKER_ID} .subsync-segment-btn:hover {
            color: #ffffff !important;
        }
        #${PICKER_ID} .subsync-segment-btn.is-active {
            background: rgba(123, 91, 245, 0.36) !important;
            color: #ffffff !important;
            box-shadow: 0 0 0 1px rgba(139, 116, 255, 0.55) inset !important;
        }
        #${PICKER_ID} #stremio-subsync-banner {
            flex: 0 0 auto !important;
            display: none;
            padding: 0 18px 8px !important;
            font-size: 12px !important;
            line-height: 1.35 !important;
        }
        #${PICKER_ID} #stremio-subsync-list {
            flex: 1 1 auto !important;
            min-height: 0 !important;
            overflow-y: auto !important;
            padding: 4px 14px 12px 18px !important;
            scrollbar-width: thin !important;
            scrollbar-color: rgba(255, 255, 255, 0.22) transparent !important;
        }
        #${PICKER_ID} #stremio-subsync-list::-webkit-scrollbar {
            width: 6px;
        }
        #${PICKER_ID} #stremio-subsync-list::-webkit-scrollbar-track {
            background: transparent;
        }
        #${PICKER_ID} #stremio-subsync-list::-webkit-scrollbar-thumb {
            background: rgba(255, 255, 255, 0.2);
            border-radius: 999px;
        }
        #${PICKER_ID} #stremio-subsync-list::-webkit-scrollbar-thumb:hover {
            background: rgba(255, 255, 255, 0.34);
        }
        #${PICKER_ID} .subsync-cue-row {
            width: 100% !important;
            display: flex !important;
            align-items: center !important;
            justify-content: space-between !important;
            gap: 14px !important;
            padding: 10px 13px !important;
            margin: 0 0 7px 0 !important;
            border-radius: 10px !important;
            border: 1px solid rgba(255, 255, 255, 0.08) !important;
            background: rgba(255, 255, 255, 0.035) !important;
            color: #ffffff !important;
            cursor: pointer !important;
            text-align: left !important;
            transition: background 0.12s ease, border-color 0.12s ease !important;
        }
        #${PICKER_ID} .subsync-cue-row:last-child {
            margin-bottom: 0 !important;
        }
        #${PICKER_ID} .subsync-cue-row.is-highlighted {
            border-color: rgba(139, 116, 255, 0.85) !important;
            background: rgba(123, 91, 245, 0.24) !important;
        }
        #${PICKER_ID} .subsync-cue-body {
            flex: 1 1 auto !important;
            min-width: 0 !important;
        }
        #${PICKER_ID} .subsync-cue-text {
            font-size: 13.5px !important;
            line-height: 1.42 !important;
            color: #f4f4f5 !important;
            word-break: break-word !important;
        }
        #${PICKER_ID} .subsync-cue-meta {
            display: flex !important;
            align-items: center !important;
            gap: 6px !important;
            font-size: 11.5px !important;
            color: rgba(255, 255, 255, 0.48) !important;
            margin-top: 3px !important;
            font-variant-numeric: tabular-nums !important;
        }
        #${PICKER_ID} .subsync-nearest-tag {
            font-size: 10.5px !important;
            font-weight: 600 !important;
            padding: 1px 6px !important;
            border-radius: 999px !important;
            background: rgba(139, 116, 255, 0.24) !important;
            color: #ddd6fe !important;
        }
        #${PICKER_ID} .subsync-delay-badge {
            flex: 0 0 auto !important;
            font-size: 12px !important;
            font-weight: 700 !important;
            padding: 4px 9px !important;
            border-radius: 999px !important;
            font-variant-numeric: tabular-nums !important;
            white-space: nowrap !important;
        }
        #${PICKER_ID} .subsync-footer {
            flex: 0 0 auto !important;
            display: flex !important;
            align-items: center !important;
            justify-content: space-between !important;
            gap: 10px !important;
            flex-wrap: wrap !important;
            padding: 11px 18px !important;
            border-top: 1px solid rgba(255, 255, 255, 0.09) !important;
            background: rgba(255, 255, 255, 0.025) !important;
        }
        #${PICKER_ID} #stremio-subsync-current-delay {
            font-size: 12.5px !important;
            font-weight: 500 !important;
            color: rgba(255, 255, 255, 0.76) !important;
            font-variant-numeric: tabular-nums !important;
        }
        #${PICKER_ID} .subsync-nudge-group {
            display: flex !important;
            align-items: center !important;
            gap: 6px !important;
        }
        #${PICKER_ID} .subsync-nudge-btn {
            padding: 5px 9px !important;
            border-radius: 7px !important;
            border: 1px solid rgba(255, 255, 255, 0.12) !important;
            background: rgba(255, 255, 255, 0.07) !important;
            color: #ffffff !important;
            font-size: 12px !important;
            font-weight: 600 !important;
            cursor: pointer !important;
            font-variant-numeric: tabular-nums !important;
            transition: background 0.12s ease !important;
        }
        #${PICKER_ID} .subsync-nudge-btn:hover {
            background: rgba(255, 255, 255, 0.16) !important;
        }
        #${PICKER_ID} .subsync-nudge-btn.is-reset {
            background: rgba(255, 255, 255, 0.12) !important;
            border-color: rgba(255, 255, 255, 0.18) !important;
        }
    `;
    (document.head || document.documentElement).appendChild(style);
}

function ensureBackdropElement(): HTMLDivElement {
    ensurePickerStyles();
    if (backdropEl) return backdropEl;

    backdropEl = document.createElement('div');
    backdropEl.id = BACKDROP_ID;
    try {
        backdropEl.setAttribute('popover', 'manual');
    } catch {
        // Fallback to z-index overlay if popover attribute is unavailable
    }

    backdropEl.addEventListener('pointerdown', (e) => {
        if (e.target !== backdropEl) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        closeSubtitleSyncPicker(true);
    });
    backdropEl.addEventListener('mousedown', (e) => {
        if (e.target !== backdropEl) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
    });
    backdropEl.addEventListener('click', (e) => {
        if (e.target !== backdropEl) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
    });

    return backdropEl;
}

function ensurePickerElement(): HTMLDivElement {
    ensurePickerStyles();
    if (pickerEl) return pickerEl;

    pickerEl = document.createElement('div');
    pickerEl.id = PICKER_ID;

    pickerEl.innerHTML = `
        <div class="subsync-header">
            <div style="min-width:0;flex:1;">
                <div class="subsync-title-row">
                    <span class="subsync-title">Sync Subtitle to Line</span>
                    <span id="stremio-subsync-anchor-badge"></span>
                </div>
                <div id="stremio-subsync-subtitle-meta">Click the exact line you just heard</div>
            </div>
            <button type="button" id="stremio-subsync-close" title="Close (Esc)">&times;</button>
        </div>

        <div id="stremio-subsync-slot-tabs"></div>

        <div id="stremio-subsync-toolbar">
            <input id="stremio-subsync-search" type="text" placeholder="Filter lines (searches entire subtitle)..." autocomplete="off" spellcheck="false" />
            <div id="stremio-subsync-window-group">
                <button type="button" class="subsync-pill-btn" data-subsync-window="20s">&plusmn;20s</button>
                <button type="button" class="subsync-pill-btn" data-subsync-window="60s">&plusmn;60s</button>
                <button type="button" class="subsync-pill-btn" data-subsync-window="300s">&plusmn;5m</button>
                <button type="button" class="subsync-pill-btn" data-subsync-window="all">All</button>
            </div>
        </div>

        <div id="stremio-subsync-anchor-bar">
            <span class="subsync-anchor-label">Sync playback time to:</span>
            <div class="subsync-segment-group" title="Use Line start if you paused when the line began; Line end if you just heard it finish">
                <button type="button" class="subsync-segment-btn" data-subsync-edge="start">Line start</button>
                <button type="button" class="subsync-segment-btn" data-subsync-edge="end">Line end</button>
            </div>
        </div>

        <div id="stremio-subsync-banner"></div>

        <div id="stremio-subsync-list"></div>

        <div class="subsync-footer">
            <div id="stremio-subsync-current-delay">Delay: 0.00s</div>
            <div class="subsync-nudge-group">
                <button type="button" class="subsync-nudge-btn" data-subsync-nudge="-0.5">-0.5s</button>
                <button type="button" class="subsync-nudge-btn" data-subsync-nudge="-0.1">-0.1s</button>
                <button type="button" class="subsync-nudge-btn is-reset" data-subsync-reset="true">Reset</button>
                <button type="button" class="subsync-nudge-btn" data-subsync-nudge="0.1">+0.1s</button>
                <button type="button" class="subsync-nudge-btn" data-subsync-nudge="0.5">+0.5s</button>
            </div>
        </div>
    `;

    pickerEl.addEventListener('mousedown', (e) => e.stopPropagation());
    pickerEl.addEventListener('pointerdown', (e) => e.stopPropagation());
    pickerEl.addEventListener('click', (e) => e.stopPropagation());

    pickerEl.querySelector('#stremio-subsync-close')?.addEventListener('click', (e) => {
        e.stopPropagation();
        closeSubtitleSyncPicker(true);
    });

    const searchInput = pickerEl.querySelector<HTMLInputElement>('#stremio-subsync-search');
    if (searchInput) {
        searchInput.addEventListener('input', () => {
            searchQuery = searchInput.value;
            renderCueList(true);
        });
        for (const evtName of ['keydown', 'keyup', 'keypress'] as const) {
            searchInput.addEventListener(evtName, (e: KeyboardEvent) => {
                if (e.key === 'Escape' || e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter') {
                    return;
                }
                if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 's') {
                    return;
                }
                e.stopPropagation();
            });
        }
    }

    pickerEl.querySelectorAll<HTMLButtonElement>('[data-subsync-window]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const mode = btn.getAttribute('data-subsync-window') as WindowMode | null;
            if (mode && mode !== windowMode) {
                windowMode = mode;
                renderPicker(true);
            }
        });
    });

    pickerEl.querySelectorAll<HTMLButtonElement>('[data-subsync-edge]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const nextEdge = btn.getAttribute('data-subsync-edge') as SubtitleAnchorEdge | null;
            if (nextEdge && (nextEdge === 'start' || nextEdge === 'end') && nextEdge !== anchorEdge) {
                saveAnchorEdge(nextEdge);
                renderPicker(false);
            }
        });
    });

    pickerEl.querySelectorAll<HTMLButtonElement>('[data-subsync-nudge]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const delta = Number(btn.getAttribute('data-subsync-nudge'));
            if (Number.isFinite(delta)) {
                void applyManualDelay(clampSubtitleDelay(currentDelay + delta));
            }
        });
    });

    pickerEl.querySelector('[data-subsync-reset]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        void applyManualDelay(0);
    });

    return pickerEl;
}

async function applyDelayToTarget(target: SyncTrackOption, delaySec: number): Promise<{ ok: boolean; delay: number }> {
    const clean = clampSubtitleDelay(delaySec);
    if (target.kind === 'extra') {
        const extraOk = await applyWebExtraSubtitleDelay(clean, target.trackId);
        let mpvOk = false;
        if (target.alsoApplyMpvPrimary) {
            const mpvRes = await mpvPlayerAPI.applySubtitleDelay('primary', clean).catch(() => null);
            mpvOk = Boolean(mpvRes?.ok);
        }
        return { ok: extraOk || mpvOk, delay: clean };
    }

    const slot: SubtitleSlot = target.kind === 'secondary' ? 'secondary' : 'primary';
    const res = await mpvPlayerAPI.applySubtitleDelay(slot, clean).catch(() => null);
    return { ok: Boolean(res?.ok), delay: res?.delay ?? clean };
}

async function applyManualDelay(newDelay: number): Promise<void> {
    const target = getActiveTarget();
    if (!target) return;

    const res = await applyDelayToTarget(target, newDelay);
    if (!res.ok) return;

    target.delaySec = res.delay;
    currentDelay = res.delay;
    renderPicker(false);

    const title = target.kind === 'secondary' ? 'Secondary Subtitle Delay' : 'Subtitle Delay';
    showSyncToast(title, formatDelaySeconds(res.delay), 'info');
}

async function selectCueAtIndex(index: number): Promise<void> {
    const target = getActiveTarget();
    const item = renderedItems[index];
    if (!target || !item) return;

    const cueAnchor = getCueAnchorTime(item.cue, anchorEdge);
    const newDelay = calculateSyncedDelay(anchorTimePos, cueAnchor);
    const res = await applyDelayToTarget(target, newDelay);
    closeSubtitleSyncPicker(true);

    if (res.ok) {
        const title = target.kind === 'secondary' ? 'Secondary Subtitle Delay' : 'Subtitle Delay';
        showSyncToast(title, formatDelaySeconds(res.delay), 'info');
    } else {
        showSyncToast('Subtitle Sync', 'Failed to apply subtitle delay', 'fail');
    }
}

function updateHighlightedRowVisuals(scrollIntoView: boolean): void {
    if (!pickerEl) return;
    const listEl = pickerEl.querySelector<HTMLElement>('#stremio-subsync-list');
    if (!listEl) return;

    const rows = Array.from(listEl.querySelectorAll<HTMLButtonElement>('[data-subsync-row-idx]'));
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const isHi = i === highlightedIndex;
        row.classList.toggle('is-highlighted', isHi);
        if (isHi && scrollIntoView) {
            const top = row.offsetTop;
            const bottom = top + row.offsetHeight;
            if (top < listEl.scrollTop) {
                listEl.scrollTop = Math.max(0, top - 8);
            } else if (bottom > listEl.scrollTop + listEl.clientHeight) {
                listEl.scrollTop = bottom - listEl.clientHeight + 8;
            }
        }
    }
}

function centerRowInList(listEl: HTMLElement, row: HTMLElement): void {
    const targetTop = row.offsetTop - Math.max(0, (listEl.clientHeight - row.offsetHeight) / 2);
    listEl.scrollTop = Math.max(0, targetTop);
}

function renderCueList(autoScrollToClosest: boolean): void {
    const target = getActiveTarget();
    if (!pickerEl || !target) return;
    const listEl = pickerEl.querySelector<HTMLElement>('#stremio-subsync-list');
    const bannerEl = pickerEl.querySelector<HTMLElement>('#stremio-subsync-banner');
    const delayEl = pickerEl.querySelector<HTMLElement>('#stremio-subsync-current-delay');
    if (!listEl || !bannerEl || !delayEl) return;

    const slotTag = target.kind === 'secondary' ? 'Secondary delay' : 'Current delay';
    delayEl.textContent = `${slotTag}: ${formatDelaySeconds(currentDelay)}`;

    if (target.source === 'bitmap') {
        renderedItems = [];
        highlightedIndex = -1;
        bannerEl.style.display = 'none';
        listEl.innerHTML = `
            <div style="padding:28px 16px;text-align:center;color:rgba(255,255,255,0.68);font-size:13.5px;line-height:1.5;">
                <div style="font-weight:600;color:#fff;margin-bottom:6px;">Image-based subtitle track (PGS / VobSub)</div>
                <div>Dialogue lines cannot be extracted from bitmap subtitles. Use the manual delay buttons below to adjust sync.</div>
            </div>
        `;
        return;
    }

    const effectiveWindow = getWindowSeconds(target);
    let autoExpandedNote = '';
    let filtered = filterCuesForPicker(target.cues, anchorTimePos, currentDelay, {
        windowSec: effectiveWindow,
        query: searchQuery,
        anchorEdge,
    });

    if (!searchQuery.trim() && target.source === 'parsed' && filtered.items.length === 0 && filtered.totalCueCount > 0) {
        if (windowMode === '20s') {
            const w60 = filterCuesForPicker(target.cues, anchorTimePos, currentDelay, { windowSec: DEFAULT_SYNC_WINDOW_SEC, anchorEdge });
            if (w60.items.length > 0) {
                filtered = w60;
                autoExpandedNote = 'No lines within ±20s — expanded to ±60s.';
            } else {
                const w300 = filterCuesForPicker(target.cues, anchorTimePos, currentDelay, { windowSec: 300, anchorEdge });
                if (w300.items.length > 0) {
                    filtered = w300;
                    autoExpandedNote = 'No lines within ±60s — expanded to ±5m.';
                } else {
                    filtered = filterCuesForPicker(target.cues, anchorTimePos, currentDelay, { windowSec: null, anchorEdge });
                    autoExpandedNote = 'No lines within ±5m — showing nearest cues in track.';
                }
            }
        } else if (windowMode === '60s') {
            const wider = filterCuesForPicker(target.cues, anchorTimePos, currentDelay, { windowSec: 300, anchorEdge });
            if (wider.items.length > 0) {
                filtered = wider;
                autoExpandedNote = 'No lines within ±60s — expanded to ±5m.';
            } else {
                filtered = filterCuesForPicker(target.cues, anchorTimePos, currentDelay, { windowSec: null, anchorEdge });
                autoExpandedNote = 'No lines within ±5m — showing nearest cues in track.';
            }
        } else if (windowMode === '300s') {
            filtered = filterCuesForPicker(target.cues, anchorTimePos, currentDelay, { windowSec: null, anchorEdge });
            autoExpandedNote = 'No lines within ±5m — showing nearest cues in track.';
        }
    }

    if (target.source === 'ring-buffer') {
        bannerEl.style.display = 'block';
        bannerEl.style.color = 'rgba(253, 224, 71, 0.9)';
        bannerEl.textContent = 'Embedded track — showing recently observed subtitle lines.';
    } else if (target.source === 'unavailable') {
        bannerEl.style.display = 'none';
    } else if (autoExpandedNote) {
        bannerEl.style.display = 'block';
        bannerEl.style.color = 'rgba(147, 197, 253, 0.92)';
        bannerEl.textContent = autoExpandedNote;
    } else {
        bannerEl.style.display = 'none';
    }

    renderedItems = filtered.items;
    if (renderedItems.length > 0) {
        delayEl.textContent = `${slotTag}: ${formatDelaySeconds(currentDelay)}  •  ${renderedItems.length} ${renderedItems.length === 1 ? 'line' : 'lines'}`;
    }

    if (renderedItems.length === 0) {
        highlightedIndex = -1;
        const msg = searchQuery.trim()
            ? `No subtitle lines match "${escapeHtml(searchQuery.trim())}".`
            : target.source === 'unavailable'
                ? 'Could not load dialogue lines for this addon subtitle. Use the manual delay buttons below to adjust sync.'
                : target.source === 'ring-buffer'
                    ? 'No embedded subtitle lines have been displayed yet. Let a line appear on screen first, or use the manual delay buttons below.'
                    : 'No subtitle lines found for this track. Use the manual delay buttons below to adjust sync.';
        listEl.innerHTML = `
            <div style="padding:28px 16px;text-align:center;color:rgba(255,255,255,0.65);font-size:13.5px;line-height:1.5;">
                ${msg}
            </div>
        `;
        return;
    }

    highlightedIndex = filtered.closestIndex >= 0 ? filtered.closestIndex : 0;

    let html = '';
    for (let i = 0; i < renderedItems.length; i++) {
        const item = renderedItems[i];
        const isClosest = i === filtered.closestIndex && !searchQuery.trim();
        const isSyncedNow = Math.abs(item.deltaFromCurrent) < 0.15;
        const badgeText = isSyncedNow ? 'Synced' : formatDelaySeconds(item.resultingDelay);
        const badgeBg = isSyncedNow
            ? 'rgba(34, 197, 94, 0.22)'
            : item.resultingDelay < 0
                ? 'rgba(56, 189, 248, 0.18)'
                : 'rgba(251, 191, 36, 0.18)';
        const badgeColor = isSyncedNow
            ? '#86efac'
            : item.resultingDelay < 0
                ? '#7dd3fc'
                : '#fcd34d';
        const tsText = item.effectiveEnd > item.effectiveStart + 0.05
            ? `${formatSubtitleTimestamp(item.effectiveStart)} – ${formatSubtitleTimestamp(item.effectiveEnd)}`
            : formatSubtitleTimestamp(item.effectiveStart);
        const isHi = i === highlightedIndex;

        html += `
            <button type="button" class="subsync-cue-row${isHi ? ' is-highlighted' : ''}" data-subsync-row-idx="${i}">
                <div class="subsync-cue-body">
                    <div class="subsync-cue-text">${escapeHtml(item.cue.text)}</div>
                    <div class="subsync-cue-meta">
                        <span>${escapeHtml(tsText)}</span>
                        ${isClosest ? '<span class="subsync-nearest-tag">Nearest</span>' : ''}
                    </div>
                </div>
                <span class="subsync-delay-badge" style="background:${badgeBg};color:${badgeColor};">${escapeHtml(badgeText)}</span>
            </button>
        `;
    }

    listEl.innerHTML = html;
    const rows = Array.from(listEl.querySelectorAll<HTMLButtonElement>('[data-subsync-row-idx]'));
    rows.forEach((btn, idx) => {
        btn.addEventListener('mouseenter', () => {
            highlightedIndex = idx;
            updateHighlightedRowVisuals(false);
        });
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            void selectCueAtIndex(idx);
        });
    });

    if (autoScrollToClosest && highlightedIndex >= 0 && rows[highlightedIndex]) {
        const targetRow = rows[highlightedIndex];
        requestAnimationFrame(() => {
            centerRowInList(listEl, targetRow);
            requestAnimationFrame(() => centerRowInList(listEl, targetRow));
        });
    }
}

function renderPicker(autoScrollToClosest: boolean): void {
    const el = ensurePickerElement();
    const target = getActiveTarget();
    if (!target) return;

    const anchorBadge = el.querySelector<HTMLElement>('#stremio-subsync-anchor-badge');
    const metaEl = el.querySelector<HTMLElement>('#stremio-subsync-subtitle-meta');
    const slotTabsEl = el.querySelector<HTMLElement>('#stremio-subsync-slot-tabs');
    const toolbarEl = el.querySelector<HTMLElement>('#stremio-subsync-toolbar');
    const anchorBarEl = el.querySelector<HTMLElement>('#stremio-subsync-anchor-bar');
    const windowGroupEl = el.querySelector<HTMLElement>('#stremio-subsync-window-group');

    if (anchorBadge) {
        anchorBadge.textContent = `@ ${formatSubtitleTimestamp(anchorTimePos)}`;
    }

    if (metaEl) {
        const edgeHint = anchorEdge === 'end'
            ? 'click the line you just heard finish'
            : 'click the line that just started';
        metaEl.textContent = `${target.metaLabel} — ${edgeHint}`;
    }

    if (slotTabsEl) {
        const hasMultiple = availableTargets.length > 1;
        slotTabsEl.style.display = hasMultiple ? 'flex' : 'none';
        if (hasMultiple) {
            slotTabsEl.innerHTML = availableTargets
                .map((opt) => {
                    const active = opt.kind === target.kind;
                    return `<button type="button" data-subsync-target="${opt.kind}" style="flex:1;padding:6px 10px;border-radius:8px;border:1px solid ${active ? 'rgba(139,116,255,0.7)' : 'rgba(255,255,255,0.1)'};background:${active ? 'rgba(123,91,245,0.28)' : 'rgba(255,255,255,0.04)'};color:#fff;font-size:0.78rem;font-weight:${active ? '700' : '500'};cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(opt.tabLabel)}</button>`;
                })
                .join('');
            slotTabsEl.querySelectorAll<HTMLButtonElement>('[data-subsync-target]').forEach((btn) => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const nextKind = btn.getAttribute('data-subsync-target') as SyncTargetKind | null;
                    if (nextKind && nextKind !== activeTargetKind) {
                        activeTargetKind = nextKind;
                        const nextTarget = getActiveTarget();
                        if (nextTarget) {
                            currentDelay = nextTarget.delaySec;
                        }
                        renderPicker(true);
                    }
                });
            });
        }
    }

    if (toolbarEl) {
        toolbarEl.style.display = target.source === 'bitmap' || target.source === 'unavailable' ? 'none' : 'flex';
    }
    if (anchorBarEl) {
        anchorBarEl.style.display = target.source === 'bitmap' || target.source === 'unavailable' ? 'none' : 'flex';
        anchorBarEl.querySelectorAll<HTMLButtonElement>('[data-subsync-edge]').forEach((btn) => {
            btn.classList.toggle('is-active', btn.getAttribute('data-subsync-edge') === anchorEdge);
        });
    }
    if (windowGroupEl) {
        windowGroupEl.style.display = target.source === 'parsed' ? 'flex' : 'none';
        windowGroupEl.querySelectorAll<HTMLButtonElement>('[data-subsync-window]').forEach((btn) => {
            const active = btn.getAttribute('data-subsync-window') === windowMode;
            btn.classList.toggle('is-active', active);
        });
    }

    renderCueList(autoScrollToClosest);
}

function formatMpvTrackLabel(track: SubtitleTrackSummary): string {
    if (track.lang && !track.title.toLowerCase().includes(track.lang.toLowerCase())) {
        return `${track.title} (${track.lang.toUpperCase()})`;
    }
    return track.title;
}

async function resolveExtraSubtitleCues(extra: WebExtraSubtitleState): Promise<SubtitleCue[]> {
    if (extra.cachedText) {
        const parsed = parseSubtitleText(extra.cachedText);
        if (parsed.length > 0) return parsed;
    }
    if (!extra.url) return [];

    if (extra.url.startsWith('blob:') || extra.url.startsWith('data:')) {
        const text = await fetchRendererBlobSubtitle(extra.url);
        return text ? parseSubtitleText(text) : [];
    }

    if (!/^https?:\/\//i.test(extra.url)) {
        return [];
    }

    return mpvPlayerAPI.fetchSubtitleCues(extra.url).catch(() => []);
}

async function collectSyncTargets(preferredSlot?: SubtitleSlot): Promise<{
    targets: SyncTrackOption[];
    fallbackAnchorTime: number;
}> {
    const [extraState, primarySnap] = await Promise.all([
        readWebExtraSubtitleState(),
        mpvPlayerAPI.getSubtitleSyncData('primary').catch(() => null),
    ]);

    const secondarySnap: SubtitleSyncSnapshot | null = primarySnap?.secondaryTrack
        ? await mpvPlayerAPI.getSubtitleSyncData('secondary').catch(() => null)
        : null;

    const targets: SyncTrackOption[] = [];
    let primaryDedupedIntoExtra = false;

    // 1. Stremio Web Addon / Extra Subtitle track (HTML overlay OR native ASS delegated to mpv)
    if (extraState?.active) {
        const mpvPrimary = primarySnap?.primaryTrack ?? null;
        const normExtraUrl = normalizeSubtitleUrl(extraState.url);
        const normMpvUrl = normalizeSubtitleUrl(mpvPrimary?.externalUrl);
        const mpvIsSameExternal = Boolean(
            mpvPrimary?.external &&
            (
                (normExtraUrl && normMpvUrl && normMpvUrl === normExtraUrl) ||
                (!normMpvUrl && Boolean(normExtraUrl))
            )
        );

        let cues: SubtitleCue[] = [];
        if (mpvIsSameExternal && primarySnap?.source === 'parsed' && primarySnap.cues.length > 0) {
            cues = primarySnap.cues;
        } else {
            cues = await resolveExtraSubtitleCues(extraState);
        }

        const langTag = extraState.lang ? extraState.lang.toUpperCase() : null;
        const origin = extraState.origin || extraState.label || 'Addon';
        const title = langTag && !origin.toUpperCase().includes(langTag)
            ? `${origin} (${langTag})`
            : origin;
        const delaySec = clampSubtitleDelay((extraState.delayMs || 0) / 1000);

        if (mpvIsSameExternal) {
            primaryDedupedIntoExtra = true;
        }

        targets.push({
            kind: 'extra',
            trackId: extraState.trackId,
            tabLabel: `Addon (${langTag || origin})`,
            metaLabel: `${title} • Addon`,
            source: cues.length > 0 ? 'parsed' : 'unavailable',
            delaySec: mpvIsSameExternal && primarySnap ? primarySnap.primaryDelay : delaySec,
            cues,
            alsoApplyMpvPrimary: mpvIsSameExternal,
        });
    }

    // 2. MPV Primary Subtitle track (embedded MKV/MP4 or external ASS not already covered above)
    if (primarySnap?.primaryTrack && !primaryDedupedIntoExtra) {
        const track = primarySnap.primaryTrack;
        const originLabel =
            primarySnap.source === 'parsed'
                ? 'External'
                : primarySnap.source === 'bitmap'
                    ? 'Bitmap'
                    : 'Embedded';
        targets.push({
            kind: 'primary',
            trackId: String(track.id),
            tabLabel: `Primary (${track.lang?.toUpperCase() || track.title})`,
            metaLabel: `${formatMpvTrackLabel(track)} • ${originLabel}`,
            source: primarySnap.source,
            delaySec: primarySnap.primaryDelay,
            cues: primarySnap.cues,
        });
    }

    // 3. MPV Secondary Subtitle track
    if (secondarySnap?.secondaryTrack) {
        const track = secondarySnap.secondaryTrack;
        const originLabel =
            secondarySnap.source === 'parsed'
                ? 'External'
                : secondarySnap.source === 'bitmap'
                    ? 'Bitmap'
                    : 'Embedded';
        targets.push({
            kind: 'secondary',
            trackId: String(track.id),
            tabLabel: `Secondary (${track.lang?.toUpperCase() || track.title})`,
            metaLabel: `${formatMpvTrackLabel(track)} • ${originLabel}`,
            source: secondarySnap.source,
            delaySec: secondarySnap.secondaryDelay,
            cues: secondarySnap.cues,
        });
    }

    // Respect explicit preferredSlot if present
    if (preferredSlot === 'secondary' && targets.some((t) => t.kind === 'secondary')) {
        activeTargetKind = 'secondary';
    } else if (targets.length > 0) {
        activeTargetKind = targets[0].kind;
    }

    if (targets.length === 0) {
        console.warn('[SubtitleSync] No active subtitle track found', {
            extraDebug: extraState?.debug ?? null,
            mpvPrimary: primarySnap?.primaryTrack?.id ?? null,
            mpvSecondary: primarySnap?.secondaryTrack?.id ?? null,
        });
    }

    return {
        targets,
        fallbackAnchorTime: primarySnap?.anchorTimePos ?? 0,
    };
}

export function closeSubtitleSyncPicker(restorePlayback = true): void {
    const shouldResume = restorePlayback && pausedByPicker;
    openEpoch += 1;
    isOpen = false;
    pausedByPicker = false;
    renderedItems = [];
    highlightedIndex = -1;

    if (backdropEl) {
        backdropEl.classList.remove('is-open');
        try {
            const popEl = backdropEl as HTMLElement & { hidePopover?: () => void };
            if (typeof popEl.hidePopover === 'function' && backdropEl.matches(':popover-open')) {
                popEl.hidePopover();
            }
        } catch {
            // Ignore popover hide errors
        }
        backdropEl.style.display = 'none';
    }

    if (shouldResume && isPlayerRoute()) {
        mpvPlayerAPI.setProperty('pause', false);
    }
}

export async function openSubtitleSyncPicker(preferredSlot?: SubtitleSlot): Promise<void> {
    if (!isPlayerRoute()) return;

    installSubSyncPageBridge();
    const epoch = ++openEpoch;
    isOpen = true;
    searchQuery = '';
    windowMode = '20s';

    // Capture exact pause state and freeze playback immediately so anchorTimePos never drifts
    // while fetching/parsing a remote addon subtitle file.
    const rawPause = mpvPlayerAPI.getProperty('pause');
    const wasPaused = rawPause === 'yes' || rawPause === 'true';
    const rawTimePos = Number(mpvPlayerAPI.getProperty('time-pos'));
    if (!wasPaused) {
        pausedByPicker = true;
        mpvPlayerAPI.setProperty('pause', true);
    } else {
        pausedByPicker = false;
    }

    const backdrop = ensureBackdropElement();
    const el = ensurePickerElement();
    if (el.parentElement !== backdrop) {
        backdrop.appendChild(el);
    }
    // Always mount directly at the end of document.body and promote into the HTML Top Layer
    // so bars from plugins and Stremio menus can never render on top of the picker.
    const host = document.body || document.documentElement;
    if (host) {
        host.appendChild(backdrop);
    }

    const searchInput = el.querySelector<HTMLInputElement>('#stremio-subsync-search');
    if (searchInput) searchInput.value = '';
    const listEl = el.querySelector<HTMLElement>('#stremio-subsync-list');
    if (listEl) {
        listEl.innerHTML = `<div style="padding:32px 16px;text-align:center;color:rgba(255,255,255,0.62);font-size:13.5px;">Loading nearby subtitle lines...</div>`;
    }

    backdrop.style.display = 'flex';
    backdrop.classList.add('is-open');
    try {
        const popEl = backdrop as HTMLElement & { showPopover?: () => void };
        if (typeof popEl.showPopover === 'function' && !backdrop.matches(':popover-open')) {
            popEl.showPopover();
        }
    } catch {
        // Gracefully falls back to fixed z-index: 2147483647 at the end of document.body
    }

    const { targets, fallbackAnchorTime } = await collectSyncTargets(preferredSlot);
    if (!isOpen || epoch !== openEpoch || !isPlayerRoute()) {
        return;
    }

    if (targets.length === 0) {
        closeSubtitleSyncPicker(true);
        showSyncToast('Subtitle Sync', 'No active subtitle track to sync', 'info');
        return;
    }

    availableTargets = targets;
    anchorTimePos = Number.isFinite(rawTimePos) && rawTimePos >= 0 ? rawTimePos : fallbackAnchorTime;
    const active = getActiveTarget()!;
    activeTargetKind = active.kind;
    currentDelay = active.delaySec;

    renderPicker(true);
}

export function toggleSubtitleSyncPicker(): void {
    if (isOpen) {
        closeSubtitleSyncPicker(true);
    } else {
        void openSubtitleSyncPicker();
    }
}

// ---------- Inject "Sync Subtitle" button inside Stremio's player Subtitles menu ----------

function getSubtitlesMenuElement(): HTMLElement | null {
    return (
        document.querySelector<HTMLElement>('[class*="subtitles-menu-container-"]') ||
        document.querySelector<HTMLElement>('[class*="subtitles-menu-"]')
    );
}

function findSyncButtonHost(menu: HTMLElement): HTMLElement {
    const settingsCol =
        menu.querySelector<HTMLElement>('[class*="subtitles-settings-container-"]') ||
        menu.querySelector<HTMLElement>('[class*="settings-container-"]') ||
        menu.querySelector<HTMLElement>('[class*="discrete-input-"]')?.parentElement?.parentElement;
    if (settingsCol && menu.contains(settingsCol)) {
        return settingsCol;
    }
    return menu;
}

function injectMenuSyncButton(): void {
    if (!isPlayerRoute()) return;
    const menu = getSubtitlesMenuElement();
    if (!menu) return;
    if (menu.querySelector(`#${MENU_BTN_ID}`)) return;

    const host = findSyncButtonHost(menu);
    const btn = document.createElement('button');
    btn.id = MENU_BTN_ID;
    btn.type = 'button';
    btn.title = 'Sync subtitle delay to the line you just heard (Ctrl+Shift+S)';
    Object.assign(btn.style, {
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '8px',
        marginTop: '10px',
        padding: '9px 12px',
        borderRadius: '10px',
        border: '1px solid rgba(139, 116, 255, 0.48)',
        background: 'rgba(123, 91, 245, 0.24)',
        color: '#ffffff',
        fontSize: '0.86rem',
        fontWeight: '600',
        cursor: 'pointer',
        boxSizing: 'border-box',
        transition: 'background 0.15s ease, border-color 0.15s ease',
    });

    btn.innerHTML = `
        <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true" style="flex-shrink:0;">
            <path d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46A7.93 7.93 0 0 0 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74A7.93 7.93 0 0 0 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z"/>
        </svg>
        <span>Sync Subtitle</span>
        <span style="font-size:0.71rem;opacity:0.72;margin-left:auto;">Ctrl+Shift+S</span>
    `;

    btn.addEventListener('mouseenter', () => {
        btn.style.background = 'rgba(123, 91, 245, 0.38)';
        btn.style.borderColor = 'rgba(167, 139, 250, 0.8)';
    });
    btn.addEventListener('mouseleave', () => {
        btn.style.background = 'rgba(123, 91, 245, 0.24)';
        btn.style.borderColor = 'rgba(139, 116, 255, 0.48)';
    });

    const triggerSync = (e: Event) => {
        if (!isTrustedUserEvent(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        void openSubtitleSyncPicker();
    };
    btn.addEventListener('mousedown', (e) => e.stopPropagation(), true);
    btn.addEventListener('click', triggerSync, true);
    btn.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
            triggerSync(e);
        }
    }, true);

    host.appendChild(btn);
}

function scheduleMenuEnhance(): void {
    if (menuEnhanceScheduled) return;
    menuEnhanceScheduled = true;
    requestAnimationFrame(() => {
        menuEnhanceScheduled = false;
        injectMenuSyncButton();
    });
}

function syncMenuObserver(): void {
    if (isPlayerRoute()) {
        if (menuObserver || !document.body) return;
        const target = document.getElementById('app') || document.body;
        menuObserver = new MutationObserver(() => {
            if (!isPlayerRoute()) {
                syncMenuObserver();
                return;
            }
            if (getSubtitlesMenuElement()) {
                scheduleMenuEnhance();
            }
        });
        menuObserver.observe(target, { childList: true, subtree: true });
        scheduleMenuEnhance();
    } else if (menuObserver) {
        menuObserver.disconnect();
        menuObserver = null;
    }
}

export function setupSubtitleSyncControl(): void {
    if (initialized) return;
    initialized = true;

    installSubSyncPageBridge();

    window.addEventListener(
        'keydown',
        (e: KeyboardEvent) => {
            if (!isPlayerRoute()) return;

            if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 's') {
                if (!isTrustedUserEvent(e)) return;
                if (!isOpen && isEditableTarget(e.target)) return;
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                toggleSubtitleSyncPicker();
                return;
            }

            if (!isOpen) return;

            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                suppressEscapeKeyupUntil = Date.now() + 250;
                closeSubtitleSyncPicker(true);
                return;
            }

            if (e.key === 'ArrowDown' && renderedItems.length > 0) {
                e.preventDefault();
                e.stopPropagation();
                highlightedIndex = (highlightedIndex + 1) % renderedItems.length;
                updateHighlightedRowVisuals(true);
                return;
            }

            if (e.key === 'ArrowUp' && renderedItems.length > 0) {
                e.preventDefault();
                e.stopPropagation();
                highlightedIndex = (highlightedIndex - 1 + renderedItems.length) % renderedItems.length;
                updateHighlightedRowVisuals(true);
                return;
            }

            if (e.key === 'Enter' && highlightedIndex >= 0 && highlightedIndex < renderedItems.length) {
                const target = e.target as HTMLElement | null;
                if (target && target.tagName === 'BUTTON' && target.closest(`#${PICKER_ID}`) && !target.hasAttribute('data-subsync-row-idx')) {
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                void selectCueAtIndex(highlightedIndex);
                return;
            }

            // While the picker is open (including during initial subtitle fetch), block player
            // playback/seek hotkeys so the video cannot unpause or drift anchorTimePos.
            if (!isEditableTarget(e.target)) {
                const lowerKey = e.key.toLowerCase();
                if (
                    e.key === ' ' ||
                    e.code === 'Space' ||
                    e.key === 'ArrowLeft' ||
                    e.key === 'ArrowRight' ||
                    lowerKey === 'j' ||
                    lowerKey === 'k' ||
                    lowerKey === 'l'
                ) {
                    e.preventDefault();
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                }
            }
        },
        true
    );

    window.addEventListener(
        'keyup',
        (e: KeyboardEvent) => {
            if (e.key === 'Escape' && (isOpen || Date.now() < suppressEscapeKeyupUntil)) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                return;
            }
            if (isOpen && !isEditableTarget(e.target) && (e.key === ' ' || e.code === 'Space')) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
            }
        },
        true
    );

    document.addEventListener('pointerdown', (e: PointerEvent) => {
        if (!isOpen || !pickerEl) return;
        const target = e.target as HTMLElement | null;
        if (!target) return;
        if (pickerEl.contains(target) || target.closest(`#${MENU_BTN_ID}`)) return;
        closeSubtitleSyncPicker(true);
    });

    addShellMessageListener((_raw, parsed) => {
        if (!parsed || !Array.isArray(parsed.args)) return;
        const [action, payload] = parsed.args;
        if (action === 'mpv-event-ended') {
            if (isOpen) closeSubtitleSyncPicker(false);
            availableTargets = [];
            activeMediaPath = '';
            clearPageBridgeSession();
        } else if (action === 'mpv-prop-change' && payload?.name === 'path') {
            const nextPath = typeof payload.data === 'string' ? payload.data.trim() : '';
            if (nextPath !== activeMediaPath) {
                activeMediaPath = nextPath;
                availableTargets = [];
                clearPageBridgeSession();
                if (isOpen) closeSubtitleSyncPicker(false);
            }
        }
    });

    window.addEventListener('stremio-enhanced-subsync-auto-reset', () => {
        if (isPlayerRoute()) {
            showSyncToast('Subtitle Delay', 'Reset to 0.00s (track changed)', 'info');
        }
    });

    const onRouteChange = () => {
        syncMenuObserver();
        if (!isPlayerRoute()) {
            if (isOpen) closeSubtitleSyncPicker(false);
            clearPageBridgeSession();
        }
    };
    window.addEventListener('hashchange', onRouteChange);
    window.addEventListener('popstate', onRouteChange);
    syncMenuObserver();
}
