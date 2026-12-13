import { BrowserWindow } from 'electron';

type FullscreenListener = (isFullscreen: boolean) => void;

interface WindowFullscreenTracker {
    listeners: Set<FullscreenListener>;
    lastState: boolean;
    focusTimers: Set<ReturnType<typeof setTimeout>>;
}

const windowTrackers = new WeakMap<BrowserWindow, WindowFullscreenTracker>();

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
        };
        windowTrackers.set(win, tracker);

        win.on('enter-full-screen', () => {
            notifyListeners(win, true);
            if (process.platform === 'darwin') {
                restoreDarwinFocus(win);
            }
        });
        win.on('leave-full-screen', () => {
            notifyListeners(win, isWindowFullscreen(win));
            if (process.platform === 'darwin') {
                restoreDarwinFocus(win);
            }
        });
        win.on('enter-html-full-screen', () => {
            notifyListeners(win, true);
            if (process.platform === 'darwin') {
                restoreDarwinFocus(win);
            }
        });
        win.on('leave-html-full-screen', () => {
            notifyListeners(win, isWindowFullscreen(win));
            if (process.platform === 'darwin') {
                restoreDarwinFocus(win);
            }
        });
        if (process.platform === 'darwin') {
            win.on('focus', () => {
                if (!win.isDestroyed() && isWindowFullscreen(win) && !win.webContents.isDestroyed()) {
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
 * Refocusing immediately and after the transition settles ensures plain keyDown events
 * (Space, F, Escape, etc.) continue reaching the renderer and before-input-event.
 */
function restoreDarwinFocus(win: BrowserWindow): void {
    if (process.platform !== 'darwin' || !win || win.isDestroyed()) return;
    const tracker = getOrCreateTracker(win);
    clearFocusTimers(tracker);

    const applyFocus = () => {
        if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return;
        win.focus();
        if (!win.webContents.isDestroyed()) {
            win.webContents.focus();
            win.webContents
                .executeJavaScript('window.focus();')
                .catch(() => {});
        }
    };

    applyFocus();
    for (const delayMs of [50, 150]) {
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

    if (process.platform === 'darwin') {
        if (!fullscreen && !win.webContents.isDestroyed()) {
            win.webContents
                .executeJavaScript('if (document.fullscreenElement) document.exitFullscreen();')
                .catch(() => {});
        }
        if (win.isSimpleFullScreen() !== fullscreen) {
            win.setSimpleFullScreen(fullscreen);
        }
        if (!fullscreen && win.isFullScreen()) {
            win.setFullScreen(false);
        }
        restoreDarwinFocus(win);
        notifyListeners(win, fullscreen);
        return;
    }

    win.setFullScreen(fullscreen);
}
