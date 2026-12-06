import { ipcMain } from 'electron';
import { IPC_CHANNELS } from "../constants";
import { mainWindow } from '../main';
import { onWindowFullscreenChange } from '../utils/WindowFullscreen';

const isWindows = process.platform === 'win32';

export function setupWindowControls() {
    ipcMain.on(IPC_CHANNELS.MINIMIZE_WINDOW, () => {
        mainWindow?.minimize();
    });
    
    ipcMain.on(IPC_CHANNELS.MAXIMIZE_WINDOW, () => {
        if (mainWindow) {
            if (mainWindow.isMaximized()) {
                mainWindow.unmaximize();
            } else {
                mainWindow.maximize();
            }
        }
    });

    ipcMain.handle(IPC_CHANNELS.IS_MAXIMIZED, () => {
        return mainWindow?.isMaximized() ?? false;
    });
    
    ipcMain.on(IPC_CHANNELS.CLOSE_WINDOW, () => {
        mainWindow?.close();
    });

    mainWindow?.on('maximize', () => {
        if (isWindows) mainWindow?.setResizable(false);
        mainWindow?.webContents.send(IPC_CHANNELS.WINDOW_MAXIMIZED, true);
    });

    mainWindow?.on('unmaximize', () => {
        if (isWindows) mainWindow?.setResizable(true);
        mainWindow?.webContents.send(IPC_CHANNELS.WINDOW_MAXIMIZED, false);
    });

    if (mainWindow) {
        onWindowFullscreenChange(mainWindow, (isFullscreen) => {
            if (isWindows) {
                if (isFullscreen) {
                    mainWindow?.setResizable(false);
                } else if (!mainWindow?.isMaximized()) {
                    mainWindow?.setResizable(true);
                }
            }
            mainWindow?.webContents.send(IPC_CHANNELS.FULLSCREEN_CHANGED, isFullscreen);
        });
    }

    let dragWidth = 0;
    let dragHeight = 0;

    ipcMain.on(IPC_CHANNELS.DRAG_WINDOW_START, () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        const bounds = mainWindow.getBounds();
        dragWidth = bounds.width;
        dragHeight = bounds.height;
    });

    ipcMain.on(IPC_CHANNELS.DRAG_WINDOW, (_, x: number, y: number) => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (dragWidth <= 0 || dragHeight <= 0) {
            const bounds = mainWindow.getBounds();
            dragWidth = bounds.width;
            dragHeight = bounds.height;
        }
        // Use setBounds with locked width/height instead of setPosition to avoid
        // Electron's Windows DPI-scaling bug where frameless transparent windows grow on every move.
        mainWindow.setBounds({
            x: Math.round(x),
            y: Math.round(y),
            width: dragWidth,
            height: dragHeight,
        });
    });
}