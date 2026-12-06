import { BrowserWindow } from 'electron';

type FullscreenListener = (isFullscreen: boolean) => void;

interface WindowFullscreenTracker {
    listeners: Set<FullscreenListener>;
    lastState: boolean;
}

const windowTrackers = new WeakMap<BrowserWindow, WindowFullscreenTracker>();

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
    let tracker = windowTrackers.get(win);
    if (!tracker) {
        tracker = {
            listeners: new Set(),
            lastState: isWindowFullscreen(win),
        };
        windowTrackers.set(win, tracker);

        win.on('enter-full-screen', () => {
            notifyListeners(win, true);
        });
        win.on('leave-full-screen', () => {
            notifyListeners(win, isWindowFullscreen(win));
        });
        win.on('closed', () => {
            tracker?.listeners.clear();
            windowTrackers.delete(win);
        });
    }

    tracker.listeners.add(listener);
    return () => {
        tracker?.listeners.delete(listener);
    };
}

export function setWindowFullscreen(win: BrowserWindow, fullscreen: boolean): void {
    if (!win || win.isDestroyed()) return;

    if (process.platform === 'darwin') {
        if (!fullscreen) {
            win.webContents
                .executeJavaScript('if (document.fullscreenElement) document.exitFullscreen();')
                .catch(() => {});
        }
        if (win.isSimpleFullScreen() !== fullscreen) {
            win.setSimpleFullScreen(fullscreen);
        }
        notifyListeners(win, fullscreen);
        return;
    }

    win.setFullScreen(fullscreen);
}
