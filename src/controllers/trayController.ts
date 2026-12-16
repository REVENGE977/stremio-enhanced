import { app, BrowserWindow, ipcMain, Menu, nativeImage, Tray } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { IPC_CHANNELS } from '../constants';
import { getLogger } from '../utils/logger';

const logger = getLogger('TrayController');

let tray: Tray | null = null;
let closeToTrayEnabled = true;
let prefsPath = '';
let isQuitting = false;

export function resolveAppIconPath(): string {
    const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
    const candidates = [
        join(__dirname, '..', '..', 'images', iconFile),
        join(app.getAppPath(), 'images', iconFile),
        join(process.resourcesPath, 'images', iconFile),
        join(dirname(app.getAppPath()), iconFile),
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
            logger.info(`Close to system tray set to: ${closeToTrayEnabled}`);
        });

        try {
            const iconPath = resolveAppIconPath();
            let icon = nativeImage.createFromPath(iconPath);
            if (process.platform === 'darwin' && !icon.isEmpty()) {
                icon = icon.resize({ width: 18, height: 18 });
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

            const contextMenu = Menu.buildFromTemplate([
                {
                    label: 'Show Stremio Enhanced',
                    click: showWindow,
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

            tray.on('click', () => {
                if (process.platform !== 'darwin') {
                    showWindow();
                }
            });

            tray.on('double-click', showWindow);
            logger.info(`System tray initialized with icon: ${iconPath}`);
        } catch (err) {
            logger.error(`Failed to initialize system tray: ${err}`);
        }
    },

    destroy: (): void => {
        if (tray) {
            tray.destroy();
            tray = null;
        }
    },
};
