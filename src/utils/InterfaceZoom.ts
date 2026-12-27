import { BrowserWindow } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { IPC_CHANNELS } from "../constants";
import { getLogger } from "./logger";

const logger = getLogger("InterfaceZoom");

export const MIN_INTERFACE_ZOOM = 50;
export const MAX_INTERFACE_ZOOM = 200;
export const DEFAULT_INTERFACE_ZOOM = 100;
export const KEYBOARD_ZOOM_STEP = 10;
export const SLIDER_ZOOM_STEP = 5;

export function clampInterfaceZoom(raw: unknown): number {
    const num = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(num)) return DEFAULT_INTERFACE_ZOOM;
    return Math.max(MIN_INTERFACE_ZOOM, Math.min(MAX_INTERFACE_ZOOM, Math.round(num)));
}

class InterfaceZoomManager {
    private configPath = "";
    private savedZoomPercent: number | null = null;
    private lastShellScale: number | null = null;

    public init(userDataPath: string): void {
        this.configPath = join(userDataPath, "interface-zoom.json");
        this.savedZoomPercent = null;
        this.lastShellScale = null;

        if (!existsSync(this.configPath)) return;
        try {
            const parsed = JSON.parse(readFileSync(this.configPath, "utf8"));
            if (parsed && typeof parsed.zoomPercent === "number" && Number.isFinite(parsed.zoomPercent)) {
                this.savedZoomPercent = clampInterfaceZoom(parsed.zoomPercent);
            }
        } catch (err) {
            logger.warn(`Failed to read interface-zoom.json: ${err}`);
        }
    }

    private save(): void {
        if (!this.configPath) return;
        try {
            const dir = dirname(this.configPath);
            if (!existsSync(dir)) {
                mkdirSync(dir, { recursive: true });
            }
            writeFileSync(
                this.configPath,
                JSON.stringify({ zoomPercent: this.savedZoomPercent }, null, 2),
                "utf8"
            );
        } catch (err) {
            logger.warn(`Failed to save interface-zoom.json: ${err}`);
        }
    }

    private applyToWindow(win: BrowserWindow | null | undefined, percent: number): void {
        if (!win || win.isDestroyed()) return;
        try {
            win.webContents.setZoomFactor(percent / 100);
            win.webContents.send(IPC_CHANNELS.INTERFACE_ZOOM_CHANGED, percent);
        } catch (err) {
            logger.warn(`Failed to apply zoom factor ${percent}%: ${err}`);
        }
    }

    public getZoomPercent(win?: BrowserWindow | null): number {
        if (this.savedZoomPercent !== null) return this.savedZoomPercent;
        if (this.lastShellScale !== null) return this.lastShellScale;
        if (win && !win.isDestroyed()) {
            try {
                const factor = win.webContents.getZoomFactor();
                if (Number.isFinite(factor) && factor > 0) {
                    return clampInterfaceZoom(factor * 100);
                }
            } catch {
                // ignore
            }
        }
        return DEFAULT_INTERFACE_ZOOM;
    }

    public getSavedZoomForBackup(): number | null {
        return this.savedZoomPercent;
    }

    public setZoomPercent(win: BrowserWindow | null | undefined, rawPercent: unknown, persist = true): number {
        const next = clampInterfaceZoom(rawPercent);
        this.savedZoomPercent = next;
        if (persist) {
            this.save();
        }
        this.applyToWindow(win, next);
        return next;
    }

    public stepZoom(
        win: BrowserWindow | null | undefined,
        action: "increase" | "decrease" | "reset",
        step = KEYBOARD_ZOOM_STEP
    ): number {
        const current = this.getZoomPercent(win);
        let next = DEFAULT_INTERFACE_ZOOM;
        if (action === "increase") {
            next = clampInterfaceZoom(current + step);
        } else if (action === "decrease") {
            next = clampInterfaceZoom(current - step);
        }
        return this.setZoomPercent(win, next, true);
    }

    /**
     * Handles Stremio Web's `win-set-interface-scale` IPC event.
     * On initial boot/navigation, preserves any saved fine-grained zoom from `interface-zoom.json`
     * so Stremio Web's coarse [75..175] boot sync doesn't overwrite it. Subsequent changes from
     * Stremio Web's own Settings slider are honored and synced immediately.
     */
    public handleShellInterfaceScale(win: BrowserWindow | null | undefined, rawScale: unknown): number | null {
        const num = Number(rawScale);
        if (!Number.isFinite(num) || num < MIN_INTERFACE_ZOOM || num > MAX_INTERFACE_ZOOM) {
            return null;
        }
        const scale = clampInterfaceZoom(num);

        if (this.lastShellScale === null) {
            this.lastShellScale = scale;
            if (this.savedZoomPercent !== null) {
                this.applyToWindow(win, this.savedZoomPercent);
                return this.savedZoomPercent;
            }
            this.applyToWindow(win, scale);
            return scale;
        }

        if (scale !== this.lastShellScale) {
            this.lastShellScale = scale;
            return this.setZoomPercent(win, scale, true);
        }

        const effective = this.savedZoomPercent ?? scale;
        this.applyToWindow(win, effective);
        return effective;
    }

    public onMainFrameNavigation(): void {
        this.lastShellScale = null;
    }

    public applySavedZoomOnLoad(win: BrowserWindow | null | undefined): void {
        if (this.savedZoomPercent !== null) {
            this.applyToWindow(win, this.savedZoomPercent);
        }
    }

    public applyBackupZoom(win: BrowserWindow | null | undefined, raw: unknown): number | null {
        if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
        return this.setZoomPercent(win, raw, true);
    }
}

export const interfaceZoom = new InterfaceZoomManager();
export default interfaceZoom;
