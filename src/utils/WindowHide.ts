import { app, BrowserWindow } from 'electron';

/** Windows the app itself hid (to the tray, or by closing to the tray) and hasn't shown again. */
const hiddenByApp = new WeakSet<BrowserWindow>();

/** Hides a window. Use this instead of win.hide(), so isWindowHidden() can tell it was on purpose. */
export function hideWindow(win: BrowserWindow): void {
    if (!win || win.isDestroyed()) return;
    const wasHidden = hiddenByApp.has(win);
    hiddenByApp.add(win);
    win.hide();
    // macOS only sends 'hide' when the window stops being visible on screen, so it sends nothing
    // for a window that was already covered by another one.
    if (process.platform === 'darwin' && !wasHidden) win.emit('hide');
}

/** Call when the window is shown again. */
export function markWindowShown(win: BrowserWindow): void {
    hiddenByApp.delete(win);
}

/**
 * Whether a window that sent a 'hide' event is really hidden. On macOS, Electron also sends 'hide'
 * when the window is only covered by another window or is on another Space.
 *
 * Two things must agree there before a window counts as hidden, so a covered window is never
 * mistaken for one: the app asked to hide it, and macOS says it's off screen. Hiding the whole
 * app (Cmd+H) doesn't go through the app's own code, so macOS is asked about that directly.
 */
export function isWindowHidden(win: BrowserWindow): boolean {
    if (process.platform !== 'darwin') return true;
    return app.isHidden() || (hiddenByApp.has(win) && !win.isVisible());
}
