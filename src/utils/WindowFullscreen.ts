import { BrowserWindow } from 'electron';
import { getLogger } from './logger';

const logger = getLogger('WindowFullscreen');

type FullscreenListener = (isFullscreen: boolean) => void;
type BeforeEnterFullscreenHook = (win: BrowserWindow) => void;

export interface WindowFullscreenOptions {
    useSimpleFullscreen?: boolean;
}

interface WindowFullscreenTracker {
    listeners: Set<FullscreenListener>;
    lastState: boolean;
    focusTimers: Set<ReturnType<typeof setTimeout>>;
    enteredSimpleViaHtml: boolean;
    enteredNativeViaHtml: boolean;
    useSimpleFullscreen: boolean;
}

const windowTrackers = new WeakMap<BrowserWindow, WindowFullscreenTracker>();
let beforeEnterFullscreenHook: BeforeEnterFullscreenHook | null = null;

export function setBeforeEnterFullscreenHook(hook: BeforeEnterFullscreenHook | null): void {
    beforeEnterFullscreenHook = hook;
}

export function configureWindowFullscreen(win: BrowserWindow, options: WindowFullscreenOptions = {}): void {
    if (!win || win.isDestroyed()) return;
    const tracker = getOrCreateTracker(win);
    if (typeof options.useSimpleFullscreen === 'boolean') {
        tracker.useSimpleFullscreen = process.platform === 'darwin' && options.useSimpleFullscreen;
    }
}

export function usesSimpleFullscreen(win: BrowserWindow): boolean {
    if (process.platform !== 'darwin' || !win || win.isDestroyed()) return false;
    return getOrCreateTracker(win).useSimpleFullscreen;
}

function clearFocusTimers(tracker: WindowFullscreenTracker): void {
    for (const timer of tracker.focusTimers) {
        clearTimeout(timer);
    }
    tracker.focusTimers.clear();
}

function getOrCreateTracker(win: BrowserWindow): WindowFullscreenTracker {
    let tracker = windowTrackers.get(win);
    if (!tracker) {
        tracker = {
            listeners: new Set(),
            lastState: isWindowFullscreen(win),
            focusTimers: new Set(),
            enteredSimpleViaHtml: false,
            enteredNativeViaHtml: false,
            useSimpleFullscreen: process.platform === 'darwin' && !win.isFullScreenable(),
        };
        windowTrackers.set(win, tracker);

        win.on('enter-full-screen', () => {
            notifyListeners(win, true);
            if (process.platform === 'darwin' && (tracker!.useSimpleFullscreen || win.isSimpleFullScreen())) {
                restoreDarwinFocus(win);
            }
        });
        win.on('leave-full-screen', () => {
            tracker!.enteredNativeViaHtml = false;
            notifyListeners(win, isWindowFullscreen(win));
            if (process.platform === 'darwin' && (tracker!.useSimpleFullscreen || win.isSimpleFullScreen())) {
                restoreDarwinFocus(win);
            }
        });
        win.on('enter-html-full-screen', () => {
            const wasFullScreenable = process.platform === 'darwin' ? win.isFullScreenable() : true;
            if (beforeEnterFullscreenHook) {
                try {
                    beforeEnterFullscreenHook(win);
                } catch {
                    // Ignore hook errors
                }
            }

            if (process.platform === 'darwin') {
                if (tracker!.useSimpleFullscreen || !win.isFullScreenable()) {
                    // NativeWindowMac::SetFullScreen bails out when fullscreenable is false
                    // (used for frameless transparent windows on macOS to avoid the #145 Spaces crash),
                    // so bridge HTML5 requestFullscreen() to simple fullscreen here.
                    if (!win.isSimpleFullScreen()) {
                        try {
                            if (win.isMinimized()) win.restore();
                            win.setSimpleFullScreen(true);
                            tracker!.enteredSimpleViaHtml = win.isSimpleFullScreen();
                        } catch (err) {
                            logger.warn(`Failed to enter macOS simple fullscreen for HTML fullscreen: ${err}`);
                        }
                    }
                    restoreDarwinFocus(win);
                    notifyListeners(win, isWindowFullscreen(win));
                    return;
                }

                // If PiP temporarily disabled fullscreenable when HTML5 fullscreen was requested,
                // beforeEnterFullscreenHook just restored fullscreenable; trigger native fullscreen now.
                if (!wasFullScreenable && !win.isFullScreen()) {
                    try {
                        if (win.isMinimized()) win.restore();
                        tracker!.enteredNativeViaHtml = true;
                        win.setFullScreen(true);
                    } catch (err) {
                        tracker!.enteredNativeViaHtml = false;
                        logger.warn(`Failed to enter macOS native fullscreen after exiting PiP: ${err}`);
                    }
                    return;
                }
                notifyListeners(win, true);
                return;
            }
            notifyListeners(win, true);
        });
        win.on('leave-html-full-screen', () => {
            if (process.platform === 'darwin') {
                if (tracker!.enteredSimpleViaHtml) {
                    tracker!.enteredSimpleViaHtml = false;
                    if (win.isSimpleFullScreen()) {
                        try {
                            win.setSimpleFullScreen(false);
                        } catch (err) {
                            logger.warn(`Failed to leave macOS simple fullscreen after HTML fullscreen: ${err}`);
                        }
                    }
                    restoreDarwinFocus(win);
                } else if (tracker!.enteredNativeViaHtml) {
                    tracker!.enteredNativeViaHtml = false;
                    if (win.isFullScreen()) {
                        try {
                            win.setFullScreen(false);
                        } catch (err) {
                            logger.warn(`Failed to leave macOS native fullscreen after HTML fullscreen: ${err}`);
                        }
                        return;
                    }
                }
                notifyListeners(win, isWindowFullscreen(win));
                return;
            }
            notifyListeners(win, isWindowFullscreen(win));
        });
        if (process.platform === 'darwin') {
            win.on('focus', () => {
                if (!win.isDestroyed() && win.isSimpleFullScreen() && !win.webContents.isDestroyed()) {
                    win.webContents.focus();
                }
            });
        }
        win.on('closed', () => {
            if (tracker) {
                clearFocusTimers(tracker);
                tracker.listeners.clear();
            }
            windowTrackers.delete(win);
        });
    }
    return tracker;
}

/**
 * On macOS, setSimpleFullScreen() mutates the NSWindow styleMask (titled <-> borderless),
 * which can cause AppKit to drop key window / first-responder focus from RenderWidgetHostViewCocoa.
 * Deferring focus restoration until after the current AppKit turn avoids re-entrant focus loops
 * while ensuring plain keyDown events (Space, F, Escape, etc.) continue reaching the renderer.
 */
function restoreDarwinFocus(win: BrowserWindow): void {
    if (process.platform !== 'darwin' || !win || win.isDestroyed()) return;
    const tracker = getOrCreateTracker(win);
    clearFocusTimers(tracker);

    const applyFocus = () => {
        if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return;
        if (!win.isFocused()) {
            win.focus();
        }
        if (!win.webContents.isDestroyed()) {
            win.webContents.focus();
            win.webContents
                .executeJavaScript('window.focus();')
                .catch(() => {});
        }
    };

    for (const delayMs of [16, 80, 180]) {
        const timer = setTimeout(() => {
            tracker.focusTimers.delete(timer);
            applyFocus();
        }, delayMs);
        tracker.focusTimers.add(timer);
    }
}

function notifyListeners(win: BrowserWindow, isFullscreen: boolean): void {
    const tracker = windowTrackers.get(win);
    if (!tracker || tracker.lastState === isFullscreen) return;
    tracker.lastState = isFullscreen;
    for (const listener of Array.from(tracker.listeners)) {
        try {
            listener(isFullscreen);
        } catch {
            // Ignore listener errors
        }
    }
}

export function isWindowFullscreen(win: BrowserWindow): boolean {
    if (!win || win.isDestroyed()) return false;
    if (process.platform === 'darwin') {
        return win.isSimpleFullScreen() || win.isFullScreen();
    }
    return win.isFullScreen();
}

export function onWindowFullscreenChange(win: BrowserWindow, listener: FullscreenListener): () => void {
    const tracker = getOrCreateTracker(win);
    tracker.listeners.add(listener);
    return () => {
        tracker.listeners.delete(listener);
    };
}

export function setWindowFullscreen(win: BrowserWindow, fullscreen: boolean): void {
    if (!win || win.isDestroyed()) return;

    if (fullscreen && beforeEnterFullscreenHook) {
        try {
            beforeEnterFullscreenHook(win);
        } catch {
            // Ignore hook errors
        }
    }

    if (fullscreen && win.isMinimized()) {
        win.restore();
    }

    if (process.platform === 'darwin') {
        const tracker = getOrCreateTracker(win);
        tracker.enteredSimpleViaHtml = false;
        tracker.enteredNativeViaHtml = false;

        if (!fullscreen && !win.webContents.isDestroyed()) {
            win.webContents
                .executeJavaScript('if (document.fullscreenElement) document.exitFullscreen();')
                .catch(() => {});
        }

        const shouldUseSimple = tracker.useSimpleFullscreen || (fullscreen && !win.isFullScreenable());

        if (shouldUseSimple) {
            try {
                if (win.isSimpleFullScreen() !== fullscreen) {
                    win.setSimpleFullScreen(fullscreen);
                }
                if (!fullscreen && win.isFullScreen()) {
                    win.setFullScreen(false);
                }
            } catch (err) {
                logger.error(`Failed to toggle macOS simple fullscreen (${fullscreen}): ${err}`);
            }

            restoreDarwinFocus(win);
            notifyListeners(win, isWindowFullscreen(win));
            return;
        }

        // Native macOS Spaces fullscreen (default opaque framed window).
        // Let enter-full-screen / leave-full-screen emit the authoritative state once the OS transition finishes.
        try {
            if (!fullscreen && win.isSimpleFullScreen()) {
                win.setSimpleFullScreen(false);
                restoreDarwinFocus(win);
                if (!win.isFullScreen()) {
                    notifyListeners(win, isWindowFullscreen(win));
                }
            }
            if (win.isFullScreen() !== fullscreen) {
                win.setFullScreen(fullscreen);
            }
        } catch (err) {
            logger.error(`Failed to toggle macOS native fullscreen (${fullscreen}): ${err}`);
        }
        return;
    }

    if (!fullscreen && !win.webContents.isDestroyed()) {
        win.webContents
            .executeJavaScript('if (document.fullscreenElement) document.exitFullscreen();')
            .catch(() => {});
    }
    win.setFullScreen(fullscreen);
}
