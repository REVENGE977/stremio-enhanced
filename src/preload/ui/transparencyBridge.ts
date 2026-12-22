import { isPlayerRoute, updateCanvasVisibility } from './mpvShellBridge';

let isTransparent = false;
let isEnforcing = false;
let scheduledRaf: number | null = null;
let bridgeInstalled = false;
const modifiedElements = new Set<HTMLElement>();
let observer: MutationObserver | null = null;
let styleObserver: MutationObserver | null = null;
let cachedPlayerContainer: HTMLElement | null = null;
let cachedVideoContainer: HTMLElement | null = null;

function isElementTransparent(el: HTMLElement | null): boolean {
    return Boolean(el && el.isConnected && el.style.getPropertyValue('background-color') === 'transparent');
}

export function enforcePlayerTransparency(force?: boolean): void {
    if (isEnforcing) return;
    const shouldBeTransparent = force !== undefined ? force : isPlayerRoute();
    // Fast path: when outside the player route and already restored, avoid DOM scans and canvas clears.
    if (!shouldBeTransparent && !isTransparent) {
        return;
    }

    // Fast path: when already transparent and cached player containers are still connected and transparent,
    // skip full-document querySelector scans on seekbar/subtitle/control DOM mutations.
    if (
        shouldBeTransparent &&
        isTransparent &&
        isElementTransparent(document.documentElement) &&
        isElementTransparent(document.body) &&
        isElementTransparent(cachedPlayerContainer) &&
        (!cachedVideoContainer || isElementTransparent(cachedVideoContainer))
    ) {
        return;
    }

    isEnforcing = true;

    try {
        const html = document.documentElement;
        const body = document.body;
        const app = document.getElementById('app');
        if (shouldBeTransparent) {
            if (!cachedPlayerContainer || !cachedPlayerContainer.isConnected) {
                cachedPlayerContainer = document.querySelector<HTMLElement>('[class*="player-container"]');
                cachedVideoContainer = null;
            }
            if (cachedPlayerContainer && (!cachedVideoContainer || !cachedVideoContainer.isConnected)) {
                cachedVideoContainer = cachedPlayerContainer.querySelector<HTMLElement>('[class*="video-container"]');
            }
        } else {
            cachedPlayerContainer = null;
            cachedVideoContainer = null;
        }
        const playerContainer = cachedPlayerContainer;
        const videoContainer = cachedVideoContainer;

        if (shouldBeTransparent) {
            if (!html || !body) return;
            isTransparent = true;

            const makeTransparent = (el: HTMLElement) => {
                if (el.style.getPropertyValue('background-color') !== 'transparent') {
                    el.style.setProperty('background', 'transparent', 'important');
                    el.style.setProperty('background-color', 'transparent', 'important');
                }
                modifiedElements.add(el);
            };

            makeTransparent(html);
            makeTransparent(body);
            if (app) {
                makeTransparent(app);
                // Keep #app at Stremio Web's native z-index: 0 (do NOT raise to z-index: 1).
                // #stremio-mpv-canvas is inserted before #app at z-index: 0 so #app stays above it,
                // while document.body portals (right-click context menu, seek tooltip) mounted after #app
                // at z-index: auto stay above #app and remain clickable.
            }

            if (playerContainer) {
                makeTransparent(playerContainer);
                let curr = playerContainer.parentElement;
                while (curr && curr !== body && curr !== html) {
                    makeTransparent(curr);
                    curr = curr.parentElement;
                }
            }
            if (videoContainer) {
                makeTransparent(videoContainer);
            }
        } else if (isTransparent) {
            isTransparent = false;
            modifiedElements.forEach(el => {
                try {
                    el.style.removeProperty('background');
                    el.style.removeProperty('background-color');
                } catch {
                    // Ignore detached element errors
                }
            });
            modifiedElements.clear();

            html?.style.removeProperty('background');
            html?.style.removeProperty('background-color');
            body?.style.removeProperty('background');
            body?.style.removeProperty('background-color');
            if (app) {
                app.style.removeProperty('background');
                app.style.removeProperty('background-color');
            }
        }

        updateCanvasVisibility();
    } finally {
        isEnforcing = false;
    }
}

export function setupTransparencyBridge(): void {
    if (bridgeInstalled) {
        enforcePlayerTransparency();
        return;
    }
    bridgeInstalled = true;
    enforcePlayerTransparency();

    const scheduleEnforce = () => {
        if (!isPlayerRoute() && !isTransparent) return;
        if (scheduledRaf !== null) return;
        scheduledRaf = window.requestAnimationFrame(() => {
            scheduledRaf = null;
            enforcePlayerTransparency();
            syncObservers();
        });
    };

    const syncObservers = () => {
        const shouldObserve = isPlayerRoute() || isTransparent;
        if (shouldObserve) {
            if (!observer) {
                const target = document.getElementById('app') || document.body;
                if (target) {
                    observer = new MutationObserver(() => {
                        scheduleEnforce();
                    });
                    observer.observe(target, { childList: true, subtree: true });
                }
            }
            if (!styleObserver) {
                styleObserver = new MutationObserver(() => {
                    scheduleEnforce();
                });
            }
            styleObserver.disconnect();
            const roots: Array<HTMLElement | null> = [
                document.documentElement,
                document.body,
                document.getElementById('app'),
                cachedPlayerContainer,
            ];
            for (const el of roots) {
                if (el && el.isConnected) {
                    styleObserver.observe(el, { attributes: true, attributeFilter: ['style'] });
                }
            }
        } else {
            if (observer) {
                observer.disconnect();
                observer = null;
            }
            if (styleObserver) {
                styleObserver.disconnect();
                styleObserver = null;
            }
        }
    };

    const onRouteChange = () => {
        enforcePlayerTransparency();
        syncObservers();
    };

    window.addEventListener('hashchange', onRouteChange);
    window.addEventListener('popstate', onRouteChange);

    if (document.documentElement || document.body) {
        syncObservers();
    } else {
        document.addEventListener('DOMContentLoaded', syncObservers, { once: true });
    }
}
