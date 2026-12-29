import { ipcRenderer } from "electron";
import { IPC_CHANNELS } from "../../constants";

export const SPOTLIGHT_PERF_STYLE_ID = "stremio-enhanced-spotlight-perf-fix";
export const WINDOW_INACTIVE_CLASS = "stremio-enhanced-window-inactive";

/**
 * Stremio Web's Board Spotlight pager animates `.fill-*` using `width: 0 -> 100%` over 8s and
 * transitions `.segment-*` width over 350ms on every slide change. Animating layout-affecting
 * `width` without containment forces Blink to run full Layout + PrePaint + Paint + Layerize
 * (`PaintArtifactCompositor::Update`) across the entire Board DOM on every VSync frame, pinning
 * a Renderer CPU core and churning display-list memory.
 *
 * This stylesheet replaces only the `width` animation with a GPU-composited `transform: scaleX()`
 * keyframes animation while preserving Stremio Web's native duration, fill-mode, `onAnimationEnd`
 * slide auto-advance, hover/focus `--spotlight-play-state` pausing, and `.stopped-*` state.
 * It also pauses Spotlight animations when scrolled completely off-screen or while the Electron
 * window is unfocused/hidden (since Stremio Enhanced disables background throttling for playback).
 */
export const SPOTLIGHT_PERF_CSS = `
@keyframes se-spotlight-fill-scale {
    0% {
        transform: scaleX(0);
    }
    100% {
        transform: scaleX(1);
    }
}

section[class*="spotlight-"] [class*="pager-"] [class*="segments-"] [class*="segment-"] {
    transition-property: none !important;
}

section[class*="spotlight-"] [class*="pager-"] [class*="segments-"] [class*="segment-"] [class*="bar-"] {
    contain: layout style paint;
    overflow: hidden;
}

section[class*="spotlight-"] [class*="pager-"] [class*="segments-"] [class*="segment-"] [class*="bar-"] [class*="fill-"] {
    width: 100% !important;
    transform-origin: left center;
    transform: scaleX(0);
    will-change: transform;
}

section[class*="spotlight-"] [class*="pager-"] [class*="segments-"] [class*="segment-"][class*="on-"] [class*="bar-"] [class*="fill-"],
section[class*="spotlight-"] [class*="pager-"] [class*="segments-"] [class*="segment-"][aria-selected="true"] [class*="bar-"] [class*="fill-"] {
    animation-name: se-spotlight-fill-scale !important;
}

section[class*="spotlight-"] [class*="pager-"][class*="stopped-"] [class*="segments-"] [class*="segment-"][class*="on-"] [class*="bar-"] [class*="fill-"],
section[class*="spotlight-"] [class*="pager-"][class*="stopped-"] [class*="segments-"] [class*="segment-"][aria-selected="true"] [class*="bar-"] [class*="fill-"] {
    animation: none !important;
    transform: scaleX(1) !important;
}

[class*="board-content-container-"][class*="scrolled-"] section[class*="spotlight-"],
html.${WINDOW_INACTIVE_CLASS} section[class*="spotlight-"] {
    --spotlight-play-state: paused !important;
}

[class*="board-content-container-"][class*="scrolled-"] section[class*="spotlight-"] [class*="backdrop-"] [class*="image-"],
html.${WINDOW_INACTIVE_CLASS} section[class*="spotlight-"] [class*="backdrop-"] [class*="image-"] {
    transition: none !important;
}
`.trim();

let initialized = false;

export function injectSpotlightPerformanceStyle(): void {
    if (typeof document === "undefined") return;
    const existing = document.getElementById(SPOTLIGHT_PERF_STYLE_ID);
    if (existing) {
        if (document.head && existing.parentNode !== document.head) {
            document.head.appendChild(existing);
        } else if (document.head && document.head.lastElementChild !== existing) {
            document.head.appendChild(existing);
        }
        return;
    }

    const parent = document.head || document.documentElement;
    if (!parent) return;

    const style = document.createElement("style");
    style.id = SPOTLIGHT_PERF_STYLE_ID;
    style.textContent = SPOTLIGHT_PERF_CSS;
    parent.appendChild(style);
}

export function setupSpotlightPerformanceFix(): void {
    if (initialized) {
        injectSpotlightPerformanceStyle();
        return;
    }
    initialized = true;

    let isWindowHidden = false;
    let isWindowFocused = typeof document !== "undefined" && typeof document.hasFocus === "function"
        ? document.hasFocus()
        : true;

    const syncWindowInactiveState = () => {
        if (typeof document === "undefined") return;
        const root = document.documentElement;
        if (!root || !root.classList) return;
        const inactive = Boolean(isWindowHidden || document.hidden || !isWindowFocused);
        root.classList.toggle(WINDOW_INACTIVE_CLASS, inactive);
    };

    const onFocus = () => {
        isWindowFocused = true;
        syncWindowInactiveState();
    };

    const onBlur = () => {
        isWindowFocused = false;
        syncWindowInactiveState();
    };

    const onVisibilityChange = () => {
        syncWindowInactiveState();
    };

    const onWindowHiddenChanged = (_event: unknown, hidden: boolean) => {
        isWindowHidden = Boolean(hidden);
        syncWindowInactiveState();
    };

    const onReady = () => {
        injectSpotlightPerformanceStyle();
        if (typeof document !== "undefined" && typeof document.hasFocus === "function") {
            isWindowFocused = document.hasFocus();
        }
        syncWindowInactiveState();
    };

    injectSpotlightPerformanceStyle();
    syncWindowInactiveState();

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("focus", onFocus);
        window.addEventListener("blur", onBlur);
        window.addEventListener("DOMContentLoaded", onReady, { once: true });
        window.addEventListener("load", onReady);
    }

    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("visibilitychange", onVisibilityChange);
    }

    if (ipcRenderer && typeof ipcRenderer.on === "function") {
        ipcRenderer.on(IPC_CHANNELS.WINDOW_HIDDEN_CHANGED, onWindowHiddenChanged);
    }
}
