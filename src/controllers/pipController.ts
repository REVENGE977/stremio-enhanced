import { BrowserWindow, ipcMain, Point, Rectangle, screen } from 'electron';
import { IPC_CHANNELS } from '../constants';
import { mainWindow } from '../main';
import { getLogger } from '../utils/logger';
import { isWindowFullscreen, setBeforeEnterFullscreenHook, setWindowFullscreen, usesSimpleFullscreen } from '../utils/WindowFullscreen';
import { mpvPlayerController } from './mpvPlayerController';

const logger = getLogger('PipController');

const PIP_MIN_WIDTH = 280;
const PIP_MIN_HEIGHT = 158;
const PIP_DEFAULT_MIN_WIDTH = 400;
const PIP_DEFAULT_MAX_WIDTH = 640;
const PIP_WORK_AREA_WIDTH_RATIO = 0.28;
const PIP_MARGIN = 24;

// Win32 HT* hit-test direction codes (matching stremio-shell-ng's videoBridge)
const HT_LEFT = 10;
const HT_RIGHT = 11;
const HT_TOP = 12;
const HT_TOPLEFT = 13;
const HT_TOPRIGHT = 14;
const HT_BOTTOM = 15;
const HT_BOTTOMLEFT = 16;
const HT_BOTTOMRIGHT = 17;

interface SavedWindowState {
    bounds: Rectangle;
    wasMaximized: boolean;
    wasAlwaysOnTop: boolean;
    wasResizable: boolean;
    wasMaximizable: boolean;
    wasMinimizable: boolean;
    wasFullScreenable: boolean;
    minSize: [number, number];
    wasVisibleOnAllWorkspaces: boolean;
}

interface DragSession {
    startCursor: Point;
    startBounds: Rectangle;
}

interface ResizeSession {
    direction: number;
    startCursor: Point;
    startBounds: Rectangle;
}

class PipController {
    private ipcInitialized = false;
    private pipActive = false;
    private savedState: SavedWindowState | null = null;
    private dragSession: DragSession | null = null;
    private resizeSession: ResizeSession | null = null;
    private pendingFullscreenCleanup: (() => void) | null = null;

    public isPipActive(): boolean {
        return this.pipActive;
    }

    public initIPC(): void {
        if (this.ipcInitialized) return;
        this.ipcInitialized = true;

        setBeforeEnterFullscreenHook((win) => {
            if (this.pipActive) {
                this.setPip(win, false);
            }
        });

        ipcMain.on(IPC_CHANNELS.PIP_SET, (_event, enabled: boolean) => {
            if (!mainWindow || mainWindow.isDestroyed()) return;
            this.setPip(mainWindow, Boolean(enabled));
        });

        ipcMain.on(IPC_CHANNELS.PIP_DRAG_START, () => {
            if (!this.pipActive || !mainWindow || mainWindow.isDestroyed()) return;
            this.resizeSession = null;
            this.dragSession = {
                startCursor: screen.getCursorScreenPoint(),
                startBounds: mainWindow.getBounds(),
            };
        });

        ipcMain.on(IPC_CHANNELS.PIP_DRAG_MOVE, () => {
            if (!this.pipActive || !this.dragSession || !mainWindow || mainWindow.isDestroyed()) return;
            const cur = screen.getCursorScreenPoint();
            const dx = cur.x - this.dragSession.startCursor.x;
            const dy = cur.y - this.dragSession.startCursor.y;
            const { startBounds } = this.dragSession;
            let nextX = Math.round(startBounds.x + dx);
            let nextY = Math.round(startBounds.y + dy);

            const display = screen.getDisplayNearestPoint(cur);
            const wa = display.workArea;
            const minVisible = 80;
            nextX = Math.max(wa.x - startBounds.width + minVisible, Math.min(wa.x + wa.width - minVisible, nextX));
            nextY = Math.max(wa.y, Math.min(wa.y + wa.height - minVisible, nextY));

            mainWindow.setBounds({
                x: nextX,
                y: nextY,
                width: startBounds.width,
                height: startBounds.height,
            });
        });

        ipcMain.on(IPC_CHANNELS.PIP_DRAG_END, () => {
            this.dragSession = null;
        });

        ipcMain.on(IPC_CHANNELS.PIP_RESIZE_START, (_event, direction: number) => {
            if (!this.pipActive || !mainWindow || mainWindow.isDestroyed()) return;
            if (typeof direction !== 'number' || direction < HT_LEFT || direction > HT_BOTTOMRIGHT) return;
            this.dragSession = null;
            this.resizeSession = {
                direction,
                startCursor: screen.getCursorScreenPoint(),
                startBounds: mainWindow.getBounds(),
            };
        });

        ipcMain.on(IPC_CHANNELS.PIP_RESIZE_MOVE, () => {
            if (!this.pipActive || !this.resizeSession || !mainWindow || mainWindow.isDestroyed()) return;
            const cur = screen.getCursorScreenPoint();
            const dx = cur.x - this.resizeSession.startCursor.x;
            const dy = cur.y - this.resizeSession.startCursor.y;
            const { direction, startBounds } = this.resizeSession;

            let left = startBounds.x;
            let top = startBounds.y;
            let right = startBounds.x + startBounds.width;
            let bottom = startBounds.y + startBounds.height;

            const movesLeft = direction === HT_LEFT || direction === HT_TOPLEFT || direction === HT_BOTTOMLEFT;
            const movesRight = direction === HT_RIGHT || direction === HT_TOPRIGHT || direction === HT_BOTTOMRIGHT;
            const movesTop = direction === HT_TOP || direction === HT_TOPLEFT || direction === HT_TOPRIGHT;
            const movesBottom = direction === HT_BOTTOM || direction === HT_BOTTOMLEFT || direction === HT_BOTTOMRIGHT;

            const display = screen.getDisplayMatching(startBounds);
            const wa = display.workArea;

            if (movesLeft) {
                left = Math.max(wa.x, Math.min(startBounds.x + dx, right - PIP_MIN_WIDTH));
            } else if (movesRight) {
                right = Math.min(wa.x + wa.width, Math.max(startBounds.x + startBounds.width + dx, left + PIP_MIN_WIDTH));
            }

            if (movesTop) {
                top = Math.max(wa.y, Math.min(startBounds.y + dy, bottom - PIP_MIN_HEIGHT));
            } else if (movesBottom) {
                bottom = Math.min(wa.y + wa.height, Math.max(startBounds.y + startBounds.height + dy, top + PIP_MIN_HEIGHT));
            }

            mainWindow.setBounds({
                x: Math.round(left),
                y: Math.round(top),
                width: Math.max(PIP_MIN_WIDTH, Math.round(right - left)),
                height: Math.max(PIP_MIN_HEIGHT, Math.round(bottom - top)),
            });
            mpvPlayerController.scheduleWindowBoundsSync(mainWindow);
        });

        ipcMain.on(IPC_CHANNELS.PIP_RESIZE_END, () => {
            this.resizeSession = null;
            if (mainWindow && !mainWindow.isDestroyed()) {
                mpvPlayerController.syncWindowBounds(mainWindow);
            }
        });
    }

    public attachWindow(win: BrowserWindow): void {
        win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
            if (isMainFrame && !isInPlace && this.pipActive) {
                this.setPip(win, false);
            }
        });

        win.on('closed', () => {
            this.cancelPendingFullscreenTransition();
            this.pipActive = false;
            this.savedState = null;
            this.dragSession = null;
            this.resizeSession = null;
        });
    }

    public setPip(win: BrowserWindow, enabled: boolean): void {
        if (!win || win.isDestroyed()) return;
        this.cancelPendingFullscreenTransition();

        if (enabled === this.pipActive) {
            this.notifyRenderer(win, this.pipActive);
            return;
        }

        if (enabled) {
            this.enterPip(win);
        } else {
            this.exitPip(win);
        }
    }

    private cancelPendingFullscreenTransition(): void {
        if (this.pendingFullscreenCleanup) {
            this.pendingFullscreenCleanup();
            this.pendingFullscreenCleanup = null;
        }
    }

    private enterPip(win: BrowserWindow): void {
        if (isWindowFullscreen(win)) {
            const needsAsyncLeave = win.isFullScreen();
            setWindowFullscreen(win, false);

            if (needsAsyncLeave) {
                let completed = false;
                const finish = () => {
                    if (completed) return;
                    completed = true;
                    this.pendingFullscreenCleanup = null;
                    if (!win.isDestroyed() && !this.pipActive) {
                        this.applyEnterPip(win);
                    }
                };
                const timer = setTimeout(finish, process.platform === 'darwin' ? 1000 : 350);
                const onLeave = () => {
                    clearTimeout(timer);
                    finish();
                };
                win.once('leave-full-screen', onLeave);
                this.pendingFullscreenCleanup = () => {
                    clearTimeout(timer);
                    win.removeListener('leave-full-screen', onLeave);
                };
                return;
            }
        }

        this.applyEnterPip(win);
    }

    private applyEnterPip(win: BrowserWindow): void {
        if (win.isDestroyed()) return;

        const wasMaximized = win.isMaximized();
        if (wasMaximized) {
            win.unmaximize();
        }

        const currentBounds = win.getBounds();
        const rawMinSize = win.getMinimumSize();
        const minSize: [number, number] = [
            Array.isArray(rawMinSize) && typeof rawMinSize[0] === 'number' ? rawMinSize[0] : 0,
            Array.isArray(rawMinSize) && typeof rawMinSize[1] === 'number' ? rawMinSize[1] : 0,
        ];

        this.savedState = {
            bounds: currentBounds,
            wasMaximized,
            wasAlwaysOnTop: win.isAlwaysOnTop(),
            wasResizable: wasMaximized ? true : win.isResizable(),
            wasMaximizable: win.isMaximizable(),
            wasMinimizable: win.isMinimizable(),
            wasFullScreenable: win.isFullScreenable(),
            minSize,
            wasVisibleOnAllWorkspaces: win.isVisibleOnAllWorkspaces(),
        };

        const display = screen.getDisplayMatching(currentBounds);
        const workArea = display.workArea;
        const pipWidth = Math.max(
            PIP_DEFAULT_MIN_WIDTH,
            Math.min(PIP_DEFAULT_MAX_WIDTH, Math.round(workArea.width * PIP_WORK_AREA_WIDTH_RATIO))
        );
        const pipHeight = Math.round((pipWidth * 9) / 16);
        const pipX = workArea.x + workArea.width - pipWidth - PIP_MARGIN;
        const pipY = workArea.y + workArea.height - pipHeight - PIP_MARGIN;

        this.pipActive = true;

        try {
            win.setMinimumSize(PIP_MIN_WIDTH, PIP_MIN_HEIGHT);
            win.setResizable(true);
            win.setMaximizable(false);
            win.setMinimizable(false);

            if (process.platform === 'darwin') {
                // Clear NSWindowCollectionBehaviorFullScreenPrimary before setting FullScreenAuxiliary
                // (visibleOnFullScreen) so AppKit collection behaviors never conflict.
                win.setFullScreenable(false);
                win.setAlwaysOnTop(true, 'floating');
                win.setVisibleOnAllWorkspaces(true, {
                    visibleOnFullScreen: true,
                    skipTransformProcessType: true,
                });
            } else if (process.platform === 'win32') {
                win.setAlwaysOnTop(true, 'pop-up-menu');
            } else {
                win.setAlwaysOnTop(true);
                win.setVisibleOnAllWorkspaces(true);
            }

            win.setBounds({
                x: Math.round(pipX),
                y: Math.round(pipY),
                width: pipWidth,
                height: pipHeight,
            });
            win.show();
        } catch (err) {
            logger.warn(`Failed applying PiP window bounds/flags: ${err}`);
        }

        mpvPlayerController.syncWindowBounds(win);
        this.notifyRenderer(win, true);
        logger.info(`Entered Picture-in-Picture mode (${pipWidth}x${pipHeight})`);
    }

    private exitPip(win: BrowserWindow): void {
        this.dragSession = null;
        this.resizeSession = null;

        const saved = this.savedState;
        this.savedState = null;

        try {
            if (saved) {
                win.setAlwaysOnTop(saved.wasAlwaysOnTop);
                if (process.platform === 'darwin') {
                    win.setVisibleOnAllWorkspaces(saved.wasVisibleOnAllWorkspaces, {
                        skipTransformProcessType: true,
                    });
                    win.setFullScreenable(saved.wasFullScreenable);
                } else if (process.platform === 'linux') {
                    win.setVisibleOnAllWorkspaces(saved.wasVisibleOnAllWorkspaces);
                }

                win.setMinimumSize(saved.minSize[0], saved.minSize[1]);
                win.setMaximizable(saved.wasMaximizable);
                win.setMinimizable(saved.wasMinimizable);
                win.setResizable(saved.wasResizable);

                if (saved.bounds.width > 0 && saved.bounds.height > 0) {
                    win.setBounds(saved.bounds);
                }
                if (saved.wasMaximized) {
                    win.maximize();
                }
            } else {
                win.setAlwaysOnTop(false);
                if (process.platform === 'darwin') {
                    win.setVisibleOnAllWorkspaces(false, { skipTransformProcessType: true });
                    win.setFullScreenable(!usesSimpleFullscreen(win));
                } else if (process.platform === 'linux') {
                    win.setVisibleOnAllWorkspaces(false);
                }
                win.setMaximizable(true);
                win.setMinimizable(true);
                win.setResizable(true);
            }
        } catch (err) {
            logger.warn(`Failed restoring window from PiP mode: ${err}`);
        }

        this.pipActive = false;
        mpvPlayerController.syncWindowBounds(win);
        this.notifyRenderer(win, false);
        logger.info('Exited Picture-in-Picture mode');
    }

    private notifyRenderer(win: BrowserWindow, active: boolean): void {
        if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
        win.webContents.send(IPC_CHANNELS.PIP_STATE_CHANGED, active);
        mpvPlayerController.sendPipChanged(active);
    }
}

export const pipController = new PipController();
