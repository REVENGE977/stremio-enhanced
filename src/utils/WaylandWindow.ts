import { app, BrowserWindow } from 'electron';

/** Stop waiting for the page after this long, e.g. if it's frozen or still loading. */
const PAGE_TIMEOUT_MS = 1000;

/**
 * Runs in the page. Counts animation frames while repainting a 1px element: Wayland compositors
 * stop asking a window for frames once it's off screen, which stalls a page that keeps repainting.
 * The first few frames are ignored because they can still come through before the stall, and one
 * or two later ones aren't enough because some compositors keep off screen windows at ~1 FPS.
 */
const COUNT_FRAMES_SCRIPT = `new Promise((resolve) => {
    const SETTLE_MS = 150, TIMEOUT_MS = 400, FRAMES_NEEDED = 3;
    const dot = document.createElement('div');
    dot.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;pointer-events:none;z-index:2147483647';
    document.documentElement.appendChild(dot);
    const start = performance.now();
    let frames = 0, lateFrames = 0, done = false;
    const finish = (onScreen) => {
        if (done) return;
        done = true;
        dot.remove();
        resolve(onScreen);
    };
    const onFrame = () => {
        if (done) return;
        dot.style.backgroundColor = ++frames % 2 ? 'rgba(0,0,0,0.02)' : 'rgba(0,0,0,0.04)';
        if (performance.now() - start > SETTLE_MS && ++lateFrames >= FRAMES_NEEDED) return finish(true);
        requestAnimationFrame(onFrame);
    };
    requestAnimationFrame(onFrame);
    setTimeout(() => finish(false), TIMEOUT_MS);
})`;

/** Whether the app runs as a native Wayland client (not X11 or XWayland). */
export function isWayland(): boolean {
    // Chromium fills this switch in at startup when it picks the platform itself.
    return process.platform === 'linux' && app.commandLine.getSwitchValue('ozone-platform') === 'wayland';
}

/**
 * Whether a window is really on screen. Wayland doesn't tell apps when the desktop minimizes them
 * (Super+H, the dock, a taskbar), so isMinimized() stays false and isVisible() stays true.
 */
export async function isOnScreenWayland(win: BrowserWindow): Promise<boolean> {
    if (win.isFocused()) return true;
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            win.webContents.executeJavaScript(COUNT_FRAMES_SCRIPT).then(Boolean),
            new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), PAGE_TIMEOUT_MS); }),
        ]);
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Brings back a window that is minimized on Wayland. An app can't unminimize its own window there,
 * so restore() and show() do nothing. Hiding it first makes show() open it as a new one.
 */
export function reopenWaylandWindow(win: BrowserWindow): void {
    if (win.isMinimized()) win.restore();
    win.hide();
    win.show();
    win.focus();
}
