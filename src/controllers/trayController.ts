import { app, BrowserWindow, ipcMain, Menu, nativeImage, Tray } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { IPC_CHANNELS } from '../constants';
import { getLogger } from '../utils/logger';
import { isWindowFullscreen, setWindowFullscreen } from '../utils/WindowFullscreen';
import { hideWindow } from '../utils/WindowHide';
import { isOnScreenWayland, isWayland, reopenWaylandWindow } from '../utils/WaylandWindow';

const logger = getLogger('TrayController');

let tray: Tray | null = null;
let closeToTrayEnabled = true;
let prefsPath = '';
let isQuitting = false;
let refreshTrayMenu: (() => void) | null = null;

export function resolveAppIconPath(): string {
    const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
    const candidates = [
        join(process.resourcesPath, iconFile),
        join(dirname(app.getAppPath()), iconFile),
        join(__dirname, '..', '..', 'images', iconFile),
        join(app.getAppPath(), 'images', iconFile),
        join(process.resourcesPath, 'images', iconFile),
        join(process.cwd(), 'images', iconFile),
    ];

    for (const candidate of candidates) {
        if (existsSync(candidate)) {
            return candidate;
        }
    }

    return join(__dirname, '..', '..', 'images', iconFile);
}

function loadPrefs(userDataPath: string): void {
    prefsPath = join(userDataPath, 'tray-settings.json');
    if (!existsSync(prefsPath)) return;
    try {
        const parsed = JSON.parse(readFileSync(prefsPath, 'utf8'));
        if (typeof parsed.closeToTray === 'boolean') {
            closeToTrayEnabled = parsed.closeToTray;
        }
    } catch (err) {
        logger.warn(`Failed to read tray-settings.json: ${err}`);
    }
}

function savePrefs(): void {
    if (!prefsPath) return;
    try {
        writeFileSync(prefsPath, JSON.stringify({ closeToTray: closeToTrayEnabled }, null, 2), 'utf8');
    } catch (err) {
        logger.warn(`Failed to save tray-settings.json: ${err}`);
    }
}

export const trayController = {
    isCloseToTrayEnabled: (): boolean => closeToTrayEnabled,

    setCloseToTray: (enabled: boolean): void => {
        closeToTrayEnabled = Boolean(enabled);
        savePrefs();
        refreshTrayMenu?.();
        logger.info(`Close to system tray set to: ${closeToTrayEnabled}`);
    },

    isAppQuitting: (): boolean => isQuitting,

    markQuitting: (): void => {
        isQuitting = true;
    },

    setup: (userDataPath: string, getMainWindow: () => BrowserWindow | null, onShowOrCreate: () => void): void => {
        loadPrefs(userDataPath);

        ipcMain.handle(IPC_CHANNELS.GET_CLOSE_TO_TRAY, () => closeToTrayEnabled);
        ipcMain.on(IPC_CHANNELS.SET_CLOSE_TO_TRAY, (_, enabled: boolean) => {
            closeToTrayEnabled = Boolean(enabled);
            savePrefs();
            refreshTrayMenu?.();
            logger.info(`Close to system tray set to: ${closeToTrayEnabled}`);
        });

        try {
            const iconPath = resolveAppIconPath();
            let icon = nativeImage.createFromPath(iconPath);
            if (icon.isEmpty() && existsSync(iconPath)) {
                try {
                    icon = nativeImage.createFromBuffer(readFileSync(iconPath));
                } catch (err) {
                    logger.warn(`Failed to load tray icon from buffer (${iconPath}): ${err}`);
                }
            }
            if (icon.isEmpty()) {
                logger.warn(`Tray icon is empty for resolved path: ${iconPath}`);
            } else if (process.platform === 'darwin') {
                const trayIcon = nativeImage.createEmpty();
                trayIcon.addRepresentation({
                    scaleFactor: 1.0,
                    buffer: icon.resize({ width: 18, height: 18, quality: 'best' }).toPNG(),
                });
                trayIcon.addRepresentation({
                    scaleFactor: 2.0,
                    buffer: icon.resize({ width: 36, height: 36, quality: 'best' }).toPNG(),
                });
                if (!trayIcon.isEmpty()) {
                    icon = trayIcon;
                } else {
                    icon = icon.resize({ width: 18, height: 18 });
                }
            }

            tray = new Tray(icon);
            tray.setToolTip('Stremio Enhanced');

            const showWindow = () => {
                const win = getMainWindow();
                if (win && !win.isDestroyed()) {
                    if (win.isMinimized()) win.restore();
                    win.show();
                    win.focus();
                } else {
                    onShowOrCreate();
                }
            };

            const hideToTray = (win: BrowserWindow) => {
                if (process.platform === 'darwin' && isWindowFullscreen(win)) {
                    if (win.isFullScreen()) {
                        let hidden = false;
                        const doHide = () => {
                            if (hidden) return;
                            hidden = true;
                            if (!win.isDestroyed() && !isQuitting) {
                                hideWindow(win);
                            }
                        };
                        const timer = setTimeout(doHide, 1000);
                        win.once('leave-full-screen', () => {
                            clearTimeout(timer);
                            doHide();
                        });
                        setWindowFullscreen(win, false);
                    } else {
                        setWindowFullscreen(win, false);
                        hideWindow(win);
                    }
                } else {
                    hideWindow(win);
                }
            };

            let waylandToggleRunning = false;
            const toggleWaylandWindow = async (win: BrowserWindow) => {
                if (waylandToggleRunning) return;
                waylandToggleRunning = true;
                try {
                    const onScreen = !win.isMinimized() && await isOnScreenWayland(win);
                    if (win.isDestroyed() || isQuitting) return;
                    if (!onScreen) {
                        reopenWaylandWindow(win);
                    } else if (closeToTrayEnabled) {
                        hideToTray(win);
                    } else {
                        showWindow();
                    }
                } finally {
                    waylandToggleRunning = false;
                }
            };

            const toggleWindow = () => {
                const win = getMainWindow();
                if (win && !win.isDestroyed()) {
                    if (isWayland() && (win.isVisible() || win.isMinimized())) {
                        toggleWaylandWindow(win).catch((err) => logger.error(`Failed to toggle window: ${err}`));
                    } else if (closeToTrayEnabled && win.isVisible() && !win.isMinimized()) {
                        hideToTray(win);
                    } else {
                        showWindow();
                    }
                } else {
                    onShowOrCreate();
                }
            };

            refreshTrayMenu = () => {
                if (!tray) return;
                const contextMenu = Menu.buildFromTemplate([
                    {
                        label: closeToTrayEnabled ? 'Show / Hide Stremio Enhanced' : 'Show Stremio Enhanced',
                        click: toggleWindow,
                    },
                    { type: 'separator' },
                    {
                        label: 'Quit',
                        click: () => {
                            isQuitting = true;
                            app.quit();
                        },
                    },
                ]);
                tray.setContextMenu(contextMenu);
            };

            refreshTrayMenu();

            tray.on('click', () => {
                if (process.platform !== 'darwin') {
                    toggleWindow();
                }
            });

            logger.info(`System tray initialized with icon: ${iconPath}`);
        } catch (err) {
            logger.error(`Failed to initialize system tray: ${err}`);
        }
    },

    destroy: (): void => {
        refreshTrayMenu = null;
        if (tray) {
            tray.destroy();
            tray = null;
        }
    },
};
