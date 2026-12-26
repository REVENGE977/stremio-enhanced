import { app, BrowserWindow, Rectangle, screen } from "electron";
import { dirname, join } from "path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { getLogger } from "./logger";
import { isWindowFullscreen, onWindowFullscreenChange, setWindowFullscreen } from "./WindowFullscreen";

const logger = getLogger("WindowState");

export interface WindowStateData {
	x?: number;
	y?: number;
	width: number;
	height: number;
	isMaximized: boolean;
	isFullScreen: boolean;
}

const DEFAULT_WIDTH = 1500;
const DEFAULT_HEIGHT = 850;

export class WindowStateManager {
	private stateFilePath: string;
	private state: WindowStateData;
	private saveTimer: NodeJS.Timeout | null = null;
	private shouldIgnoreState?: () => boolean;
	
	constructor(shouldIgnoreState?: () => boolean) {
		this.stateFilePath = join(app.getPath("userData"), "window-state.json");
		this.state = this.loadState();
		this.shouldIgnoreState = shouldIgnoreState;
	}
	
	public getBounds(): Partial<WindowStateData> {
		return {
			x: this.state.x,
			y: this.state.y,
			width: this.state.width,
			height: this.state.height,
		};
	}
	
	public manage(window: BrowserWindow): void {
		if (this.state.isMaximized) {
			window.maximize();
		}
		
		const restoreDarwinFullScreen = process.platform === "darwin" && this.state.isFullScreen;
		if (restoreDarwinFullScreen) {
			// Forget the saved fullscreen state until the window is actually fullscreen again, so a
			// crash while entering it can't repeat on every launch (#145).
			this.state.isFullScreen = false;
			this.saveState();
		} else if (this.state.isFullScreen) {
			window.setFullScreen(true);
		}
		
		const updateState = () => {
			if (window.isDestroyed()) return;
			if (this.shouldIgnoreState?.()) return;
			
			const bounds: Rectangle = window.getBounds();
			const fullScreen = isWindowFullscreen(window);
			
			if (!window.isMinimized() && !window.isMaximized() && !fullScreen) {
				this.state.x = bounds.x;
				this.state.y = bounds.y;
				this.state.width = bounds.width;
				this.state.height = bounds.height;
			}
			
			this.state.isMaximized = window.isMaximized();
			this.state.isFullScreen = fullScreen;
		};
		
		const triggerSave = () => {
			if (this.shouldIgnoreState?.()) return;
			updateState();
			
			if (this.saveTimer) {
				clearTimeout(this.saveTimer);
			}
			
			this.saveTimer = setTimeout(() => {
				this.saveState();
			}, 250);
		};
		
		const saveImmediate = () => {
			if (this.shouldIgnoreState?.()) return;
			updateState();
			this.saveState();
		};
		
		const onBeforeQuit = () => {
			if (!window.isDestroyed() && window.isVisible() && !this.shouldIgnoreState?.()) {
				updateState();
			}
			this.saveState();
		};
		
		window.on("resize", triggerSave);
		window.on("move", triggerSave);
		window.on("resized", saveImmediate);
		window.on("moved", saveImmediate);
		window.on("maximize", saveImmediate);
		window.on("unmaximize", saveImmediate);
		onWindowFullscreenChange(window, saveImmediate);
		window.on("close", () => {
			if (!this.shouldIgnoreState?.()) {
				updateState();
			}
			this.saveState();
		});
		app.on("before-quit", onBeforeQuit);
		window.on("closed", () => {
			app.removeListener("before-quit", onBeforeQuit);
			if (this.saveTimer) {
				clearTimeout(this.saveTimer);
				this.saveTimer = null;
			}
		});
		
		if (restoreDarwinFullScreen) {
			// Picks native or simple fullscreen depending on the window type. Runs after the
			// listeners above are attached so the restored state gets saved again.
			setWindowFullscreen(window, true);
		}
	}
	
	private loadState(): WindowStateData {
		const defaultState: WindowStateData = {
			width: DEFAULT_WIDTH,
			height: DEFAULT_HEIGHT,
			isMaximized: false,
			isFullScreen: false,
		};
		
		if (!existsSync(this.stateFilePath)) {
			return defaultState;
		}
		
		try {
			const rawData = readFileSync(this.stateFilePath, "utf-8");
			const savedState = JSON.parse(rawData);
			
			const width =
			typeof savedState.width === "number" && savedState.width > 200
			? savedState.width
			: DEFAULT_WIDTH;
			
			const height =
			typeof savedState.height === "number" && savedState.height > 200
			? savedState.height
			: DEFAULT_HEIGHT;
			
			const isMaximized =
			typeof savedState.isMaximized === "boolean"
			? savedState.isMaximized
			: false;
			
			const isFullScreen =
			typeof savedState.isFullScreen === "boolean"
			? savedState.isFullScreen
			: false;
			
			const loadedState: WindowStateData = {
				width,
				height,
				isMaximized,
				isFullScreen,
			};
			
			if (
				typeof savedState.x === "number" &&
				typeof savedState.y === "number"
			) {
				if (this.isPositionVisible(savedState.x, savedState.y, width, height)) {
					loadedState.x = savedState.x;
					loadedState.y = savedState.y;
				}
			}
			
			return loadedState;
		} catch (error) {
			logger.error(`Failed to load window state: ${error}`);
			return defaultState;
		}
	}
	
	private isPositionVisible(
		x: number,
		y: number,
		width: number,
		height: number,
	): boolean {
		const displays = screen.getAllDisplays();
		
		return displays.some((display) => {
			const area = display.workArea;
			
			return (
				x + width > area.x &&
				x < area.x + area.width &&
				y + height > area.y &&
				y < area.y + area.height
			);
		});
	}
	
	private saveState(): void {
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		
		try {
			const dir = dirname(this.stateFilePath);
			if (!existsSync(dir)) {
				mkdirSync(dir, { recursive: true });
			}
			writeFileSync(
				this.stateFilePath,
				JSON.stringify(this.state, null, 2),
				"utf-8",
			);
		} catch (error) {
			logger.error(`Failed to save window state: ${error}`);
		}
	}
}