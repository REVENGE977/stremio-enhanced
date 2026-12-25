import { contextBridge, ipcRenderer, webFrame } from 'electron';
import { IPC_CHANNELS } from '../../constants';
import { addShellMessageListener, sendShellMessageToMain } from './mpvShellBridge';
import { enforcePlayerTransparency } from './transparencyBridge';

let bridgeHost: HTMLDivElement | null = null;
let bridgeVideo: HTMLVideoElement | null = null;
let playerMountObserver: MutationObserver | null = null;
let pipBridgeExposed = false;
let pipStateCallback: ((enabled: boolean) => void) | null = null;
let lastKnownPipState: boolean | null = null;

let currentTimeVal = 0;
let durationVal = 0;
let pausedVal = false;
let seekingVal = false;
let endedVal = false;
let speedVal = 1;
let volumeVal = 1;
let mutedVal = false;
let srcVal = '';
let videoWidthVal = 1920;
let videoHeightVal = 1080;

function isPlayerHash(): boolean {
    const hash = window.location.hash || '';
    return hash.startsWith('#/player') || hash.includes('/player/');
}

function stopPlayerMountObserver(): void {
    if (playerMountObserver) {
        playerMountObserver.disconnect();
        playerMountObserver = null;
    }
}

function ensureMountedIntoPlayerContainer(): void {
    if (!bridgeHost) return;
    if (!isPlayerHash()) {
        stopPlayerMountObserver();
        return;
    }
    const playerContainer = document.querySelector<HTMLElement>('[class*="player-container"]');
    if (playerContainer && playerContainer !== (bridgeVideo as unknown as HTMLElement) && !bridgeHost.contains(playerContainer)) {
        if (bridgeHost.parentElement !== playerContainer) {
            playerContainer.appendChild(bridgeHost);
        }
        stopPlayerMountObserver();
        return;
    }
    if (playerMountObserver) return;
    const target = document.getElementById('app') || document.body;
    if (!target) return;
    playerMountObserver = new MutationObserver(() => {
        if (!isPlayerHash()) {
            stopPlayerMountObserver();
            return;
        }
        const container = document.querySelector<HTMLElement>('[class*="player-container"]');
        if (container && bridgeHost && container !== (bridgeVideo as unknown as HTMLElement) && !bridgeHost.contains(container)) {
            if (bridgeHost.parentElement !== container) {
                container.appendChild(bridgeHost);
            }
            stopPlayerMountObserver();
        }
    });
    playerMountObserver.observe(target, { childList: true, subtree: true });
}

function createTimeRanges(start: number, end: number) {
    return {
        length: end > start ? 1 : 0,
        start(i: number) {
            if (i === 0 && end > start) return start;
            throw new DOMException('IndexSizeError');
        },
        end(i: number) {
            if (i === 0 && end > start) return end;
            throw new DOMException('IndexSizeError');
        },
    };
}

function sendMpvProp(name: string, value: unknown): void {
    sendShellMessageToMain(JSON.stringify({
        type: 6,
        args: ['mpv-set-prop', [name, value]],
    }));
}

function sendMpvCmd(args: unknown[]): void {
    sendShellMessageToMain(JSON.stringify({
        type: 6,
        args: ['mpv-command', args],
    }));
}

/**
 * Exposes a minimal context-isolated Picture-in-Picture IPC bridge to the page's main world
 * so the virtual <video> element and plugins can toggle, drag, and resize native PiP mode.
 */
export function exposePipBridge(): void {
    if (pipBridgeExposed) return;
    pipBridgeExposed = true;

    ipcRenderer.on(IPC_CHANNELS.PIP_STATE_CHANGED, (_event, enabled: boolean) => {
        const next = Boolean(enabled);
        lastKnownPipState = next;
        if (pipStateCallback) {
            try {
                pipStateCallback(next);
            } catch {
                // Ignore main-world callback errors
            }
        }
    });

    contextBridge.exposeInMainWorld('__stremioPipBridge', {
        setPip: (enabled: boolean) => {
            ipcRenderer.send(IPC_CHANNELS.PIP_SET, Boolean(enabled));
        },
        dragStart: () => {
            ipcRenderer.send(IPC_CHANNELS.PIP_DRAG_START);
        },
        dragMove: () => {
            ipcRenderer.send(IPC_CHANNELS.PIP_DRAG_MOVE);
        },
        dragEnd: () => {
            ipcRenderer.send(IPC_CHANNELS.PIP_DRAG_END);
        },
        resizeStart: (direction: number) => {
            if (typeof direction === 'number' && Number.isInteger(direction) && direction >= 10 && direction <= 17) {
                ipcRenderer.send(IPC_CHANNELS.PIP_RESIZE_START, direction);
            }
        },
        resizeMove: () => {
            ipcRenderer.send(IPC_CHANNELS.PIP_RESIZE_MOVE);
        },
        resizeEnd: () => {
            ipcRenderer.send(IPC_CHANNELS.PIP_RESIZE_END);
        },
        onStateChange: (cb: (enabled: boolean) => void) => {
            if (typeof cb !== 'function') return;
            pipStateCallback = cb;
            if (lastKnownPipState !== null) {
                try {
                    cb(lastKnownPipState);
                } catch {
                    // Ignore initial sync errors
                }
            }
        },
    });
}

export function mountBridgeHost(): void {
    if (!bridgeHost) return;
    if (isPlayerHash()) {
        ensureMountedIntoPlayerContainer();
        if (bridgeHost.parentElement) return;
    } else {
        stopPlayerMountObserver();
    }
    const targetParent = document.body;
    if (targetParent && bridgeHost.parentElement !== targetParent) {
        targetParent.appendChild(bridgeHost);
    }
}

export function ensureBridgeVideo(): void {
    mountBridgeHost();
    enforcePlayerTransparency();
    if (durationVal > 0 && bridgeVideo) {
        bridgeVideo.dispatchEvent(new Event('loadedmetadata'));
        bridgeVideo.dispatchEvent(new Event('durationchange'));
    }
}

/**
 * Provides a virtual <video> element synced with libmpv so Discord RPC, VolumePersistency,
 * and Stremio Enhanced plugins expecting document.querySelector('video') or native PiP APIs
 * work seamlessly.
 */
export function setupVideoBridge(): HTMLVideoElement {
    exposePipBridge();

    bridgeHost = document.getElementById('stremio-enhanced-bridge-host') as HTMLDivElement | null;
    if (!bridgeHost) {
        bridgeHost = document.createElement('div');
        bridgeHost.id = 'stremio-enhanced-bridge-host';
        Object.assign(bridgeHost.style, {
            position: 'fixed',
            top: '0px',
            left: '0px',
            width: '0px',
            height: '0px',
            opacity: '0',
            pointerEvents: 'none',
            zIndex: '-9999',
            overflow: 'hidden',
        });
    }

    bridgeVideo = document.getElementById('stremio-shell-bridge-video') as HTMLVideoElement | null;
    if (!bridgeVideo) {
        bridgeVideo = document.createElement('video');
        bridgeVideo.id = 'stremio-shell-bridge-video';
        bridgeVideo.className = 'stremio-shell-bridge-video';
        bridgeVideo.setAttribute('playsinline', '');
        bridgeVideo.setAttribute('muted', '');
        bridgeHost.appendChild(bridgeVideo);
    }

    bridgeVideo.closest = function (selector: string) {
        if (typeof selector === 'string' && selector.includes('player-container')) {
            return document.querySelector('[class*="player-container"]') ||
                document.querySelector('.player-container') ||
                document.body;
        }
        return Element.prototype.closest.call(this, selector);
    };

    bridgeVideo.getBoundingClientRect = function (): DOMRect {
        const playerContainer = document.querySelector<HTMLElement>('[class*="player-container"]');
        if (playerContainer) return playerContainer.getBoundingClientRect();
        return new DOMRect(0, 0, window.innerWidth || 1280, window.innerHeight || 720);
    };

    try {
        Object.defineProperty(bridgeVideo, 'currentTime', {
            get() { return currentTimeVal; },
            set(val: number) {
                const targetTime = Math.max(0, Number(val) || 0);
                currentTimeVal = targetTime;
                sendMpvCmd(['seek', String(targetTime), 'absolute']);
                bridgeVideo!.dispatchEvent(new Event('seeking'));
                bridgeVideo!.dispatchEvent(new Event('timeupdate'));
            },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'duration', {
            get() { return durationVal; },
            set(val: number) {
                const next = Math.max(0, Number(val) || 0);
                if (durationVal !== next) {
                    durationVal = next;
                    bridgeVideo!.dispatchEvent(new Event('durationchange'));
                    bridgeVideo!.dispatchEvent(new Event('loadedmetadata'));
                }
            },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'paused', {
            get() { return pausedVal; },
            set(val: boolean) {
                pausedVal = Boolean(val);
                sendMpvProp('pause', pausedVal);
                bridgeVideo!.dispatchEvent(new Event(pausedVal ? 'pause' : 'play'));
                if (!pausedVal) bridgeVideo!.dispatchEvent(new Event('playing'));
            },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'seeking', {
            get() { return seekingVal; },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'ended', {
            get() { return endedVal; },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'playbackRate', {
            get() { return speedVal; },
            set(val: number) {
                speedVal = Number(val) || 1;
                sendMpvProp('speed', speedVal);
                bridgeVideo!.dispatchEvent(new Event('ratechange'));
            },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'volume', {
            get() { return volumeVal; },
            set(val: number) {
                volumeVal = Math.max(0, Math.min(1, Number(val)));
                sendMpvProp('volume', Math.round(volumeVal * 100));
                bridgeVideo!.dispatchEvent(new Event('volumechange'));
            },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'muted', {
            get() { return mutedVal; },
            set(val: boolean) {
                mutedVal = Boolean(val);
                sendMpvProp('mute', mutedVal ? 'yes' : 'no');
                bridgeVideo!.dispatchEvent(new Event('volumechange'));
            },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'src', {
            get() { return srcVal; },
            set(val: string) {
                srcVal = String(val || '');
            },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'currentSrc', {
            get() { return srcVal; },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'readyState', {
            get() {
                const inPlayer = isPlayerHash() || Boolean(document.querySelector('[class*="player-container"]'));
                return (durationVal > 0 || srcVal !== '' || inPlayer) ? 4 : 0;
            },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'videoWidth', {
            get() { return videoWidthVal; },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'videoHeight', {
            get() { return videoHeightVal; },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'buffered', {
            get() { return createTimeRanges(0, durationVal); },
            configurable: true,
        });

        Object.defineProperty(bridgeVideo, 'seekable', {
            get() { return createTimeRanges(0, durationVal); },
            configurable: true,
        });

        bridgeVideo.play = function () {
            pausedVal = false;
            sendMpvProp('pause', false);
            bridgeVideo!.dispatchEvent(new Event('play'));
            bridgeVideo!.dispatchEvent(new Event('playing'));
            return Promise.resolve();
        };

        bridgeVideo.pause = function () {
            pausedVal = true;
            sendMpvProp('pause', true);
            bridgeVideo!.dispatchEvent(new Event('pause'));
        };
    } catch {
        // Ignore redefinition errors
    }

    addShellMessageListener((raw, parsed) => {
        try {
            const msg = parsed ?? JSON.parse(raw);
            if (!msg || !Array.isArray(msg.args)) return;
            const [action, payload] = msg.args;

            if (action === 'mpv-prop-change' && payload) {
                const { name, data } = payload;
                if (name === 'time-pos') {
                    const next = Number(data);
                    if (Number.isFinite(next) && Math.abs(currentTimeVal - next) > 0.01) {
                        currentTimeVal = next;
                        bridgeVideo!.dispatchEvent(new Event('timeupdate'));
                    }
                } else if (name === 'duration') {
                    const next = Number(data);
                    if (Number.isFinite(next) && next > 0 && durationVal !== next) {
                        durationVal = next;
                        bridgeVideo!.dispatchEvent(new Event('durationchange'));
                        bridgeVideo!.dispatchEvent(new Event('loadedmetadata'));
                    }
                } else if (name === 'pause') {
                    const nextPaused = Boolean(data);
                    if (pausedVal !== nextPaused) {
                        pausedVal = nextPaused;
                        bridgeVideo!.dispatchEvent(new Event(pausedVal ? 'pause' : 'play'));
                        if (!pausedVal) bridgeVideo!.dispatchEvent(new Event('playing'));
                    }
                } else if (name === 'seeking') {
                    seekingVal = Boolean(data);
                    if (seekingVal) {
                        bridgeVideo!.dispatchEvent(new Event('seeking'));
                    } else {
                        bridgeVideo!.dispatchEvent(new Event('seeked'));
                        bridgeVideo!.dispatchEvent(new Event('timeupdate'));
                    }
                } else if (name === 'path') {
                    if (data) {
                        srcVal = String(data);
                        currentTimeVal = 0;
                        durationVal = 0;
                        seekingVal = false;
                        endedVal = false;
                        mountBridgeHost();
                        bridgeVideo!.dispatchEvent(new Event('loadstart'));
                        bridgeVideo!.dispatchEvent(new Event('loadedmetadata'));
                        if (!pausedVal) bridgeVideo!.dispatchEvent(new Event('playing'));
                    } else {
                        srcVal = '';
                        currentTimeVal = 0;
                        durationVal = 0;
                        seekingVal = false;
                        pausedVal = false;
                    }
                } else if (name === 'speed') {
                    speedVal = Number(data) || 1;
                    bridgeVideo!.dispatchEvent(new Event('ratechange'));
                } else if (name === 'volume') {
                    const v = Number(data);
                    if (Number.isFinite(v)) {
                        volumeVal = Math.max(0, Math.min(1, v / 100));
                        bridgeVideo!.dispatchEvent(new Event('volumechange'));
                    }
                } else if (name === 'mute') {
                    mutedVal = data === true || data === 'yes';
                    bridgeVideo!.dispatchEvent(new Event('volumechange'));
                } else if (name === 'video-params' && data && typeof data === 'object') {
                    if (data.w && data.h) {
                        videoWidthVal = Number(data.w) || 1920;
                        videoHeightVal = Number(data.h) || 1080;
                    }
                }
            } else if (action === 'mpv-event-ended') {
                endedVal = true;
                currentTimeVal = 0;
                durationVal = 0;
                srcVal = '';
                seekingVal = false;
                bridgeVideo!.dispatchEvent(new Event('ended'));
            }
        } catch {
            // Ignore malformed messages
        }
    });

    if (document.body) {
        mountBridgeHost();
    } else {
        document.addEventListener('DOMContentLoaded', mountBridgeHost, { once: true });
        window.addEventListener('load', mountBridgeHost, { once: true });
    }

    // Mirror the bridge <video> properties, querySelector hooks, and Picture-in-Picture API
    // into the page's main world so context-isolated plugins (AniSkip, playback speed, PiP, etc.)
    // see accurate MPV state, seek/play/pause controls, and native PiP window mode.
    webFrame.executeJavaScript(`
        (() => {
            if (window.__STREMIO_VIDEO_BRIDGE_MAIN_INSTALLED__) return;
            window.__STREMIO_VIDEO_BRIDGE_MAIN_INSTALLED__ = true;

            const PIP_STYLE_ID = 'stremio-enhanced-pip-styles';
            const PIP_CSS = \`
                html.stremio-pip-mode [class*="player-container"] [class*="control-bar-container"] {
                    zoom: 0.72;
                    padding-left: 1rem !important;
                    padding-right: 1rem !important;
                }
                html.stremio-pip-mode [class*="player-container"] [class*="nav-bar-container"] {
                    zoom: 0.72;
                }
                html.stremio-pip-mode .pip-plugin-button {
                    color: var(--accent-color, var(--primary-accent-color, #7b5bf5)) !important;
                }
                html.stremio-pip-mode .title-bar {
                    display: none !important;
                }
                html.stremio-pip-mode body > *:not(.title-bar):not(#stremio-mpv-canvas):not(#stremio-enhanced-virtual-cursor) {
                    padding-top: 0 !important;
                }
                html.stremio-pip-mode[data-pip-cursor="nwse-resize"],
                html.stremio-pip-mode[data-pip-cursor="nwse-resize"] * {
                    cursor: nwse-resize !important;
                }
                html.stremio-pip-mode[data-pip-cursor="nesw-resize"],
                html.stremio-pip-mode[data-pip-cursor="nesw-resize"] * {
                    cursor: nesw-resize !important;
                }
                html.stremio-pip-mode[data-pip-cursor="ew-resize"],
                html.stremio-pip-mode[data-pip-cursor="ew-resize"] * {
                    cursor: ew-resize !important;
                }
                html.stremio-pip-mode[data-pip-cursor="ns-resize"],
                html.stremio-pip-mode[data-pip-cursor="ns-resize"] * {
                    cursor: ns-resize !important;
                }
            \`;

            let curTime = 0, dur = 0, isPaused = false, isSeeking = false, isEnded = false;
            let rate = 1, vol = 1, isMuted = false, srcStr = '', vw = 1920, vh = 1080;
            let pipActive = false;
            let isDragging = false;
            let isResizing = false;
            let dragCandidate = false;
            let dragStartX = 0;
            let dragStartY = 0;
            let suppressNextClick = false;
            let moveRafId = null;
            let cachedBridgeVideo = null;

            const isPlayerHash = () => {
                const hash = window.location.hash || '';
                return hash.startsWith('#/player') || hash.includes('/player/');
            };

            const setPipFallbackStyles = (active) => {
                const existing = document.getElementById(PIP_STYLE_ID);
                if (!active) {
                    if (existing) existing.remove();
                    return;
                }
                if (existing) return;
                const style = document.createElement('style');
                style.id = PIP_STYLE_ID;
                style.textContent = PIP_CSS;
                const target = document.head || document.documentElement || document.body;
                if (target) {
                    target.appendChild(style);
                }
            };

            const endPipPointerSessions = (clearSuppressClick = false) => {
                dragCandidate = false;
                if (clearSuppressClick) {
                    suppressNextClick = false;
                }
                if (moveRafId !== null) {
                    cancelAnimationFrame(moveRafId);
                    moveRafId = null;
                }
                if (isDragging) {
                    isDragging = false;
                    window.__stremioPipBridge?.dragEnd?.();
                }
                if (isResizing) {
                    isResizing = false;
                    window.__stremioPipBridge?.resizeEnd?.();
                }
            };

            const setPipState = (enabled, notifyMain = true) => {
                const next = Boolean(enabled);
                if (pipActive === next && !notifyMain) return;
                const changed = pipActive !== next;
                pipActive = next;

                if (pipActive) {
                    document.documentElement.classList.add('stremio-pip-mode');
                    setPipFallbackStyles(true);
                } else {
                    endPipPointerSessions();
                    document.documentElement.classList.remove('stremio-pip-mode');
                    setPipFallbackStyles(false);
                    document.documentElement.style.cursor = '';
                    delete document.documentElement.dataset.pipCursor;
                }

                if (notifyMain) {
                    window.__stremioPipBridge?.setPip?.(pipActive);
                }

                if (changed) {
                    const v = document.getElementById('stremio-shell-bridge-video') || cachedBridgeVideo;
                    if (v) {
                        v.dispatchEvent(new Event(pipActive ? 'enterpictureinpicture' : 'leavepictureinpicture', { bubbles: true }));
                    }
                }
            };

            window.__syncPipState = (enabled) => {
                setPipState(Boolean(enabled), false);
            };
            window.__stremioPipBridge?.onStateChange?.((enabled) => {
                setPipState(Boolean(enabled), false);
            });

            const sendProp = (name, val) => {
                window.ipc?.postMessage?.(JSON.stringify({ type: 6, args: ['mpv-set-prop', [name, val]] }));
            };
            const sendCmd = (args) => {
                window.ipc?.postMessage?.(JSON.stringify({ type: 6, args: ['mpv-command', args] }));
            };
            const mkRanges = (s, e) => ({
                length: e > s ? 1 : 0,
                start(i) { if (i === 0 && e > s) return s; throw new DOMException('IndexSizeError'); },
                end(i) { if (i === 0 && e > s) return e; throw new DOMException('IndexSizeError'); }
            });

            // Bridge DOM query methods so plugins always discover #stremio-shell-bridge-video
            try {
                const origDocQS = Document.prototype.querySelector;
                const origDocQSA = Document.prototype.querySelectorAll;
                const origElemQS = Element.prototype.querySelector;

                Document.prototype.querySelector = function (selectors) {
                    const result = origDocQS.call(this, selectors);
                    if (!result && typeof selectors === 'string' && selectors.includes('video') && isPlayerHash()) {
                        const v = (cachedBridgeVideo && cachedBridgeVideo.isConnected)
                            ? cachedBridgeVideo
                            : document.getElementById('stremio-shell-bridge-video');
                        if (v) {
                            cachedBridgeVideo = v;
                            const asksForVideoTag =
                                selectors === 'video' ||
                                selectors.endsWith(' video') ||
                                (selectors.includes('player-container') && /(?:^|[\\s>+~])video(?=$|[\\s.#[:>+~,])/i.test(selectors));
                            if (asksForVideoTag && (origDocQS.call(document, '[class*="player-container"]') || window.location.hash.includes('player'))) {
                                return v;
                            }
                        }
                    }
                    return result;
                };

                Document.prototype.querySelectorAll = function (selectors) {
                    return origDocQSA.call(this, selectors);
                };

                Element.prototype.querySelector = function (selectors) {
                    const result = origElemQS.call(this, selectors);
                    if (!result && typeof selectors === 'string' && selectors.includes('video') && isPlayerHash()) {
                        const v = (cachedBridgeVideo && cachedBridgeVideo.isConnected)
                            ? cachedBridgeVideo
                            : document.getElementById('stremio-shell-bridge-video');
                        if (v && (selectors === 'video' || selectors.endsWith(' video'))) {
                            cachedBridgeVideo = v;
                            if (this.matches?.('[class*="player-container"]') || this.closest?.('[class*="player-container"]')) {
                                return v;
                            }
                        }
                    }
                    return result;
                };
            } catch (_) {}

            // Bridge Picture-in-Picture API on Document
            try {
                const origPipElemDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'pictureInPictureElement') ||
                    Object.getOwnPropertyDescriptor(ShadowRoot.prototype, 'pictureInPictureElement');
                Object.defineProperty(Document.prototype, 'pictureInPictureElement', {
                    get() {
                        const v = document.getElementById('stremio-shell-bridge-video');
                        if (pipActive && v) return v;
                        return origPipElemDesc?.get ? origPipElemDesc.get.call(this) : null;
                    },
                    configurable: true,
                });

                Object.defineProperty(Document.prototype, 'pictureInPictureEnabled', {
                    get() { return true; },
                    configurable: true,
                });

                const origExitPip = Document.prototype.exitPictureInPicture;
                Document.prototype.exitPictureInPicture = function () {
                    if (pipActive) {
                        setPipState(false, true);
                        return Promise.resolve();
                    }
                    if (typeof origExitPip === 'function') {
                        return origExitPip.call(this);
                    }
                    return Promise.resolve();
                };
            } catch (_) {}

            // PiP window drag & edge-resize interactions
            const RESIZE_BORDER = 8;
            const INTERACTIVE_SELECTOR = 'input, select, textarea, button, a, .pip-plugin-button, [class*="slider"], [class*="seek"], [class*="thumb"], [class*="track"], [class*="button-container"], [class*="control-bar-button"], [class*="menu-container"], [class*="popup"]';

            const getResizeDirection = (e) => {
                const x = e.clientX;
                const y = e.clientY;
                const w = window.innerWidth;
                const h = window.innerHeight;
                const left = x < RESIZE_BORDER;
                const right = x >= w - RESIZE_BORDER;
                const top = y < RESIZE_BORDER;
                const bottom = y >= h - RESIZE_BORDER;

                if (top && left) return 13;     // HTTOPLEFT
                if (top && right) return 14;    // HTTOPRIGHT
                if (bottom && left) return 16;  // HTBOTTOMLEFT
                if (bottom && right) return 17; // HTBOTTOMRIGHT
                if (left) return 10;            // HTLEFT
                if (right) return 11;           // HTRIGHT
                if (top) return 12;             // HTTOP
                if (bottom) return 15;          // HTBOTTOM
                return 0;
            };

            const cursorForDirection = (dir) => {
                switch (dir) {
                    case 13:
                    case 17:
                        return 'nwse-resize';
                    case 14:
                    case 16:
                        return 'nesw-resize';
                    case 10:
                    case 11:
                        return 'ew-resize';
                    case 12:
                    case 15:
                        return 'ns-resize';
                    default:
                        return '';
                }
            };

            const schedulePointerMove = (kind) => {
                if (moveRafId !== null) return;
                moveRafId = requestAnimationFrame(() => {
                    moveRafId = null;
                    if (kind === 'resize' && isResizing) {
                        window.__stremioPipBridge?.resizeMove?.();
                    } else if (kind === 'drag' && isDragging) {
                        window.__stremioPipBridge?.dragMove?.();
                    }
                });
            };

            window.addEventListener('pointerdown', (e) => {
                if (!pipActive || e.button !== 0) return;

                const target = e.target;
                if (target?.closest?.(INTERACTIVE_SELECTOR)) {
                    return;
                }

                const resizeDir = getResizeDirection(e);
                if (resizeDir !== 0) {
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                    return;
                }

                // Prevent hold-to-2x-speed and other pointerdown handlers on the video surface while in PiP
                e.stopPropagation();
                e.stopImmediatePropagation();
            }, true);

            window.addEventListener('mousedown', (e) => {
                if (!pipActive || e.button !== 0) return;

                const target = e.target;
                if (target?.closest?.(INTERACTIVE_SELECTOR)) {
                    dragCandidate = false;
                    return;
                }

                const resizeDir = getResizeDirection(e);
                if (resizeDir !== 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                    dragCandidate = false;
                    isResizing = true;
                    window.__stremioPipBridge?.resizeStart?.(resizeDir);
                    return;
                }

                // Prevent hold-to-2x-speed and other mousedown handlers on the video surface while in PiP
                e.stopPropagation();
                e.stopImmediatePropagation();

                dragCandidate = true;
                dragStartX = e.clientX;
                dragStartY = e.clientY;
                suppressNextClick = false;
            }, true);

            window.addEventListener('mousemove', (e) => {
                if (!pipActive) return;

                if (isResizing) {
                    if ((e.buttons & 1) === 0) {
                        endPipPointerSessions();
                    } else {
                        schedulePointerMove('resize');
                    }
                    return;
                }

                if (isDragging) {
                    if ((e.buttons & 1) === 0) {
                        endPipPointerSessions();
                    } else {
                        schedulePointerMove('drag');
                    }
                    return;
                }

                if (e.buttons === 0) {
                    dragCandidate = false;
                    const dir = getResizeDirection(e);
                    const cursor = cursorForDirection(dir);
                    document.documentElement.style.cursor = cursor;
                    if (cursor) {
                        document.documentElement.dataset.pipCursor = cursor;
                    } else {
                        delete document.documentElement.dataset.pipCursor;
                    }
                    return;
                }

                if ((e.buttons & 1) === 1 && dragCandidate) {
                    const dist = Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY);
                    if (dist > 4) {
                        dragCandidate = false;
                        isDragging = true;
                        suppressNextClick = true;
                        window.__stremioPipBridge?.dragStart?.();
                        schedulePointerMove('drag');
                    }
                }
            }, true);

            window.addEventListener('mouseup', () => {
                endPipPointerSessions();
            }, true);

            window.addEventListener('blur', () => {
                endPipPointerSessions(true);
            });

            window.addEventListener('click', (e) => {
                if (suppressNextClick) {
                    suppressNextClick = false;
                    e.preventDefault();
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                }
            }, true);

            const patchVideo = () => {
                if (cachedBridgeVideo && cachedBridgeVideo.isConnected && cachedBridgeVideo.__enhancedMainPatched) {
                    return cachedBridgeVideo;
                }
                const v = document.getElementById('stremio-shell-bridge-video');
                if (v) cachedBridgeVideo = v;
                if (!v || v.__enhancedMainPatched) return v;
                v.__enhancedMainPatched = true;

                try {
                    v.closest = function (selector) {
                        if (typeof selector === 'string' && selector.includes('player-container')) {
                            return document.querySelector('[class*="player-container"]') ||
                                document.querySelector('.player-container') ||
                                document.body;
                        }
                        return Element.prototype.closest.call(this, selector);
                    };
                    v.getBoundingClientRect = function () {
                        const pc = document.querySelector('[class*="player-container"]');
                        if (pc) return pc.getBoundingClientRect();
                        return new DOMRect(0, 0, window.innerWidth || 1280, window.innerHeight || 720);
                    };

                    v.requestPictureInPicture = function () {
                        setPipState(true, true);
                        return Promise.resolve({
                            width: window.innerWidth || 480,
                            height: window.innerHeight || 270,
                            onresize: null,
                            addEventListener() {},
                            removeEventListener() {},
                            dispatchEvent() { return true; },
                        });
                    };

                    Object.defineProperty(v, 'disablePictureInPicture', {
                        get: () => false,
                        set: () => {},
                        configurable: true,
                    });

                    Object.defineProperty(v, 'webkitPresentationMode', {
                        get: () => (pipActive ? 'picture-in-picture' : 'inline'),
                        configurable: true,
                    });

                    v.webkitSupportsPresentationMode = function (mode) {
                        return mode === 'picture-in-picture' || mode === 'inline';
                    };

                    v.webkitSetPresentationMode = function (mode) {
                        setPipState(mode === 'picture-in-picture', true);
                    };

                    Object.defineProperties(v, {
                        currentTime: {
                            get: () => curTime,
                            set: (val) => {
                                curTime = Math.max(0, Number(val) || 0);
                                sendCmd(['seek', String(curTime), 'absolute']);
                                v.dispatchEvent(new Event('seeking'));
                                v.dispatchEvent(new Event('timeupdate'));
                            },
                            configurable: true
                        },
                        duration: { get: () => dur, configurable: true },
                        paused: {
                            get: () => isPaused,
                            set: (val) => {
                                isPaused = Boolean(val);
                                sendProp('pause', isPaused);
                                v.dispatchEvent(new Event(isPaused ? 'pause' : 'play'));
                                if (!isPaused) v.dispatchEvent(new Event('playing'));
                            },
                            configurable: true
                        },
                        seeking: { get: () => isSeeking, configurable: true },
                        ended: { get: () => isEnded, configurable: true },
                        playbackRate: {
                            get: () => rate,
                            set: (val) => { rate = Number(val) || 1; sendProp('speed', rate); v.dispatchEvent(new Event('ratechange')); },
                            configurable: true
                        },
                        volume: {
                            get: () => vol,
                            set: (val) => { vol = Math.max(0, Math.min(1, Number(val))); sendProp('volume', Math.round(vol * 100)); v.dispatchEvent(new Event('volumechange')); },
                            configurable: true
                        },
                        muted: {
                            get: () => isMuted,
                            set: (val) => { isMuted = Boolean(val); sendProp('mute', isMuted ? 'yes' : 'no'); v.dispatchEvent(new Event('volumechange')); },
                            configurable: true
                        },
                        src: { get: () => srcStr, set: (val) => { srcStr = String(val || ''); }, configurable: true },
                        currentSrc: { get: () => srcStr, configurable: true },
                        readyState: { get: () => (dur > 0 || srcStr !== '' || isPlayerHash()) ? 4 : 0, configurable: true },
                        videoWidth: { get: () => vw, configurable: true },
                        videoHeight: { get: () => vh, configurable: true },
                        buffered: { get: () => mkRanges(0, dur), configurable: true },
                        seekable: { get: () => mkRanges(0, dur), configurable: true },
                    });
                    v.play = () => { isPaused = false; sendProp('pause', false); v.dispatchEvent(new Event('play')); v.dispatchEvent(new Event('playing')); return Promise.resolve(); };
                    v.pause = () => { isPaused = true; sendProp('pause', true); v.dispatchEvent(new Event('pause')); };
                } catch (_) {}
                return v;
            };

            window.ipc?.addEventListener?.('message', (evt) => {
                try {
                    const msg = typeof evt.data === 'string' ? JSON.parse(evt.data) : evt.data;
                    if (!msg || !Array.isArray(msg.args)) return;
                    const [action, payload] = msg.args;
                    patchVideo();
                    if (action === 'mpv-prop-change' && payload) {
                        const { name, data } = payload;
                        if (name === 'time-pos' && Number.isFinite(Number(data))) {
                            curTime = Number(data);
                        } else if (name === 'duration' && Number.isFinite(Number(data)) && Number(data) > 0) {
                            dur = Number(data);
                        } else if (name === 'pause') {
                            isPaused = Boolean(data);
                        } else if (name === 'seeking') {
                            isSeeking = Boolean(data);
                        } else if (name === 'path') {
                            if (data) {
                                srcStr = String(data);
                                curTime = 0;
                                dur = 0;
                                isSeeking = false;
                                isEnded = false;
                            } else {
                                srcStr = '';
                                curTime = 0;
                                dur = 0;
                                isSeeking = false;
                                isPaused = false;
                            }
                        } else if (name === 'speed') {
                            rate = Number(data) || 1;
                        } else if (name === 'volume' && Number.isFinite(Number(data))) {
                            vol = Math.max(0, Math.min(1, Number(data) / 100));
                        } else if (name === 'mute') {
                            isMuted = data === true || data === 'yes';
                        } else if (name === 'video-params' && data && typeof data === 'object') {
                            if (data.w) vw = Number(data.w) || 1920;
                            if (data.h) vh = Number(data.h) || 1080;
                        }
                    } else if (action === 'mpv-event-ended') {
                        isEnded = true;
                        curTime = 0;
                        dur = 0;
                        srcStr = '';
                        isSeeking = false;
                    }
                } catch (_) {}
            });

            const onRouteChange = () => {
                patchVideo();
                if (pipActive && !isPlayerHash()) {
                    setPipState(false, true);
                }
            };

            patchVideo();
            window.addEventListener('hashchange', onRouteChange);
            window.addEventListener('popstate', onRouteChange);
        })();
    `).catch(() => {});

    return bridgeVideo;
}
