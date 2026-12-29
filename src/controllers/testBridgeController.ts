import http from "http";
import crypto from "crypto";
import { mkdirSync, writeFileSync } from "fs";
import { dirname } from "path";
import { app, BrowserWindow, ipcMain } from "electron";
import { mpvPlayerController } from "./mpvPlayerController";
import { preloadController } from "./preloadController";
import { downloadController } from "./downloadController";
import { trayController } from "./trayController";
import { parseAudioMode } from "../utils/AudioMode";
import { isWindowFullscreen, setWindowFullscreen } from "../utils/WindowFullscreen";
import { hideWindow } from "../utils/WindowHide";
import logger from "../utils/logger";

export const TEST_BRIDGE_IPC = {
    DISCORD_ACTIVITY: "test-bridge:discord-activity",
    PRELOAD_ACTION: "test-bridge:preload-action",
    PRELOAD_ACTION_RESULT: "test-bridge:preload-action-result",
} as const;

interface ConsoleEntry {
    level: number;
    message: string;
    sourceId: string;
    line: number;
    timestamp: number;
}

interface DiscordRecord {
    activity: Record<string, unknown>;
    timestamp: number;
}

/**
 * Dev-only localhost HTTP testing bridge.
 * Only activates when Electron is launched explicitly with `--test-bridge`.
 * Never starts or registers IPC handlers in normal user sessions.
 */
class TestBridgeController {
    private server: http.Server | null = null;
    private token = crypto.randomBytes(16).toString("hex");
    private windowGetter: (() => BrowserWindow | null) | null = null;
    private escExitGetter: (() => boolean) | null = null;
    private consoleErrors: ConsoleEntry[] = [];
    private discordActivities: DiscordRecord[] = [];
    private pendingActions = new Map<string, (result: unknown) => void>();
    private ipcRegistered = false;

    public isEnabled(): boolean {
        return process.argv.includes("--test-bridge") || process.env.STREMIO_TEST_BRIDGE === "1";
    }

    public start(
        getWindow: () => BrowserWindow | null,
        getEscExitFullscreen: () => boolean
    ): void {
        if (!this.isEnabled() || this.server) return;
        process.env.STREMIO_TEST_BRIDGE = "1";

        this.windowGetter = getWindow;
        this.escExitGetter = getEscExitFullscreen;
        this.registerIpc();

        const server = http.createServer((req, res) => {
            this.handleRequest(req, res).catch((err) => {
                this.sendJson(res, 500, {
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                });
            });
        });

        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr === "object") {
                this.server = server;
                const banner = JSON.stringify({ port: addr.port, token: this.token });
                process.stdout.write(`TEST_BRIDGE_READY ${banner}\n`);
                logger.info(`Test bridge listening on 127.0.0.1:${addr.port}`);
            }
        });
    }

    public attachWindow(win: BrowserWindow): void {
        if (!this.isEnabled()) return;

        win.webContents.on("console-message", (event) => {
            const level = event.level;
            if (level === "error") {
                this.consoleErrors.push({
                    level: 3,
                    message: String(event.message),
                    sourceId: String(event.sourceId || ""),
                    line: Number(event.lineNumber || 0),
                    timestamp: Date.now(),
                });
                if (this.consoleErrors.length > 200) {
                    this.consoleErrors.shift();
                }
            }
        });
    }

    public stop(): void {
        if (this.server) {
            try {
                this.server.close();
            } catch {
                // ignore
            }
            this.server = null;
        }
        this.pendingActions.clear();
    }

    private registerIpc(): void {
        if (this.ipcRegistered) return;
        this.ipcRegistered = true;

        ipcMain.on(TEST_BRIDGE_IPC.DISCORD_ACTIVITY, (_event, activity: Record<string, unknown>) => {
            this.discordActivities.push({ activity, timestamp: Date.now() });
            if (this.discordActivities.length > 100) {
                this.discordActivities.shift();
            }
        });

        ipcMain.on(
            TEST_BRIDGE_IPC.PRELOAD_ACTION_RESULT,
            (_event, payload: { requestId: string; result?: unknown; error?: string }) => {
                const resolve = this.pendingActions.get(payload.requestId);
                if (resolve) {
                    this.pendingActions.delete(payload.requestId);
                    resolve(payload.error ? { ok: false, error: payload.error } : { ok: true, result: payload.result });
                }
            }
        );
    }

    private readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
        return new Promise((resolve, reject) => {
            const chunks: Buffer[] = [];
            let total = 0;
            req.on("data", (chunk: Buffer) => {
                total += chunk.length;
                if (total > 2 * 1024 * 1024) {
                    reject(new Error("Payload too large"));
                    return;
                }
                chunks.push(chunk);
            });
            req.on("end", () => {
                if (chunks.length === 0) return resolve({});
                try {
                    resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
                } catch {
                    reject(new Error("Invalid JSON body"));
                }
            });
            req.on("error", reject);
        });
    }

    private sendJson(res: http.ServerResponse, status: number, body: unknown): void {
        const text = JSON.stringify(body);
        res.writeHead(status, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": Buffer.byteLength(text),
        });
        res.end(text);
    }

    private dispatchPreloadAction(
        win: BrowserWindow,
        action: string,
        payload: unknown,
        timeoutMs = 10000
    ): Promise<unknown> {
        return new Promise((resolve) => {
            const requestId = crypto.randomBytes(8).toString("hex");
            const timer = setTimeout(() => {
                this.pendingActions.delete(requestId);
                resolve({ ok: false, error: `Preload action '${action}' timed out` });
            }, timeoutMs);

            this.pendingActions.set(requestId, (result) => {
                clearTimeout(timer);
                resolve(result);
            });

            win.webContents.send(TEST_BRIDGE_IPC.PRELOAD_ACTION, { requestId, action, payload });
        });
    }

    private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
        if (req.headers["x-test-token"] !== this.token) {
            this.sendJson(res, 401, { ok: false, error: "Unauthorized" });
            return;
        }

        const url = new URL(req.url || "/", "http://127.0.0.1");
        const win = this.windowGetter?.() ?? null;

        if (req.method === "GET" && url.pathname === "/state") {
            const mpvAvailable = mpvPlayerController.isAvailable();
            this.sendJson(res, 200, {
                ok: true,
                url: win && !win.isDestroyed() ? win.webContents.getURL() : "",
                isLoading: win && !win.isDestroyed() ? win.webContents.isLoading() : true,
                mpv: {
                    available: mpvAvailable,
                    backend: mpvPlayerController.getBackendInfo(),
                },
                escExitFullscreen: this.escExitGetter ? this.escExitGetter() : null,
                consoleErrors: this.consoleErrors,
                discordActivities: this.discordActivities,
            });
            return;
        }

        if (req.method === "POST" && url.pathname === "/clear-logs") {
            this.consoleErrors = [];
            this.discordActivities = [];
            this.sendJson(res, 200, { ok: true });
            return;
        }

        if (req.method === "POST" && url.pathname === "/quit") {
            this.sendJson(res, 200, { ok: true });
            setTimeout(() => {
                trayController.markQuitting();
                this.stop();
                app.quit();
            }, 50);
            return;
        }

        if (!win || win.isDestroyed()) {
            this.sendJson(res, 503, { ok: false, error: "Main window unavailable" });
            return;
        }

        const body = req.method === "POST" ? await this.readBody(req) : {};

        if (req.method === "POST" && url.pathname === "/navigate") {
            const hash = typeof body.hash === "string" ? body.hash : "#/";
            await win.webContents.executeJavaScript(`window.location.hash = ${JSON.stringify(hash)}; true;`);
            this.sendJson(res, 200, { ok: true, hash });
            return;
        }

        if (req.method === "POST" && url.pathname === "/eval") {
            const code = typeof body.code === "string" ? body.code : "";
            const result = await win.webContents.executeJavaScript(code, true);
            this.sendJson(res, 200, { ok: true, result });
            return;
        }

        if (req.method === "POST" && url.pathname === "/preload-action") {
            const action = typeof body.action === "string" ? body.action : "";
            const result = await this.dispatchPreloadAction(win, action, body.payload);
            this.sendJson(res, 200, result);
            return;
        }

        if (req.method === "POST" && url.pathname === "/keys") {
            const keyCode = typeof body.keyCode === "string" ? body.keyCode : "";
            const modifiers = Array.isArray(body.modifiers) ? (body.modifiers as any[]) : [];
            win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
            win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
            this.sendJson(res, 200, { ok: true });
            return;
        }

        if (req.method === "POST" && url.pathname === "/window") {
            const op = typeof body.op === "string" ? body.op : "state";
            switch (op) {
                case "state":
                    break;
                case "minimize":
                    win.minimize();
                    break;
                case "restore":
                    win.restore();
                    break;
                case "hide":
                    hideWindow(win);
                    break;
                case "show":
                    win.show();
                    break;
                case "maximize":
                    win.maximize();
                    break;
                case "unmaximize":
                    win.unmaximize();
                    break;
                case "fullscreen":
                    setWindowFullscreen(win, Boolean(body.enabled));
                    break;
                default:
                    this.sendJson(res, 400, { ok: false, error: `Unknown window op: ${op}` });
                    return;
            }
            this.sendJson(res, 200, {
                ok: true,
                result: {
                    minimized: win.isMinimized(),
                    visible: win.isVisible(),
                    maximized: win.isMaximized(),
                    fullscreen: isWindowFullscreen(win),
                    focused: win.isFocused(),
                },
            });
            return;
        }

        if (req.method === "POST" && url.pathname === "/mouse") {
            const type = typeof body.type === "string" ? body.type : "mouseMove";
            const x = Math.round(Number(body.x) || 0);
            const y = Math.round(Number(body.y) || 0);
            const event: any = { type, x, y };
            if (type === "mouseDown" || type === "mouseUp") {
                event.button = typeof body.button === "string" ? body.button : "left";
                event.clickCount = typeof body.clickCount === "number" ? body.clickCount : 1;
            }
            win.webContents.sendInputEvent(event);
            this.sendJson(res, 200, { ok: true });
            return;
        }

        if (req.method === "POST" && url.pathname === "/screenshot") {
            const outPath = typeof body.path === "string" ? body.path : "";
            if (!outPath) {
                this.sendJson(res, 400, { ok: false, error: "Missing path" });
                return;
            }
            const image = await win.webContents.capturePage();
            mkdirSync(dirname(outPath), { recursive: true });
            writeFileSync(outPath, image.toPNG());
            this.sendJson(res, 200, { ok: true, path: outPath });
            return;
        }

        if (req.method === "POST" && url.pathname === "/mpv-debug") {
            const op = typeof body.op === "string" ? body.op : "snapshot";
            switch (op) {
                case "snapshot":
                    this.sendJson(res, 200, { ok: true, result: mpvPlayerController.getTestDebugSnapshot() });
                    return;
                case "setAudioMode": {
                    const mode = parseAudioMode(body.mode);
                    const result = mpvPlayerController.setAudioMode(mode);
                    this.sendJson(res, 200, { ok: true, result });
                    return;
                }
                case "addRawAf": {
                    const rc = mpvPlayerController.testAddRawAfFilter(String(body.spec || ""));
                    this.sendJson(res, 200, { ok: true, rc });
                    return;
                }
                case "removeRawAf": {
                    const rc = mpvPlayerController.testRemoveRawAfFilter(String(body.spec || ""));
                    this.sendJson(res, 200, { ok: true, rc });
                    return;
                }
                case "setSubFont": {
                    const applied = mpvPlayerController.setSubFont(
                        typeof body.font === "string" ? body.font : null
                    );
                    this.sendJson(res, 200, { ok: true, result: applied });
                    return;
                }
                case "setSubFontOverrideAss": {
                    const applied = mpvPlayerController.setSubFontOverrideAss(Boolean(body.enabled));
                    this.sendJson(res, 200, { ok: true, result: applied });
                    return;
                }
                case "getSubtitleSyncData": {
                    const slot = body.slot === "secondary" ? "secondary" : "primary";
                    const data = await mpvPlayerController.getSubtitleSyncData(slot);
                    this.sendJson(res, 200, { ok: true, result: data });
                    return;
                }
                case "applySubtitleDelay": {
                    const slot = body.slot === "secondary" ? "secondary" : "primary";
                    const data = mpvPlayerController.applySubtitleDelay(slot, Number(body.delaySec) || 0);
                    this.sendJson(res, 200, { ok: true, result: data });
                    return;
                }
                default:
                    this.sendJson(res, 400, { ok: false, error: `Unknown mpv-debug op: ${op}` });
                    return;
            }
        }

        if (req.method === "POST" && url.pathname === "/preload-debug") {
            const op = typeof body.op === "string" ? body.op : "state";
            switch (op) {
                case "state":
                    this.sendJson(res, 200, {
                        ok: true,
                        result: {
                            prefs: preloadController.getPrefs(),
                            status: preloadController.getStatus(),
                            cacheInfo: preloadController.getCacheInfo(),
                            activeLocalKind: preloadController.getActiveLocalPlaybackKind(),
                            activeJobs: downloadController.getActivePreloadJobs(),
                        },
                    });
                    return;
                case "setPrefs":
                    this.sendJson(res, 200, { ok: true, result: preloadController.setPrefs((body.prefs as any) || {}) });
                    return;
                case "updateContext":
                    preloadController.updateActiveContext((body.context as any) ?? null);
                    this.sendJson(res, 200, { ok: true });
                    return;
                case "sendLoadHint":
                    preloadController.setLoadHintVideoId(typeof body.videoId === "string" ? body.videoId : null);
                    this.sendJson(res, 200, { ok: true });
                    return;
                case "triggerNext": {
                    const result = await preloadController.triggerPreloadNext(body.payload as any);
                    this.sendJson(res, 200, { ok: true, result });
                    return;
                }
                case "resolveLoadfile": {
                    const match = preloadController.resolveLocalPlaybackForLoadfile(String(body.url || ""));
                    this.sendJson(res, 200, { ok: true, result: match });
                    return;
                }
                case "onLocalPlaybackStarted":
                    preloadController.onLocalPlaybackStarted(body.match as any);
                    this.sendJson(res, 200, { ok: true });
                    return;
                case "onPlaybackSwitchedToRemote":
                    preloadController.onPlaybackSwitchedToRemote(String(body.url || ""));
                    this.sendJson(res, 200, { ok: true });
                    return;
                case "onPlaybackStopped":
                    preloadController.onPlaybackStopped();
                    this.sendJson(res, 200, { ok: true });
                    return;
                case "onPlaybackEof":
                    preloadController.onPlaybackEof();
                    this.sendJson(res, 200, { ok: true });
                    return;
                case "markWatched":
                    preloadController.markVideoWatched(String(body.videoId || ""));
                    this.sendJson(res, 200, { ok: true });
                    return;
                case "setBuffering":
                    preloadController.setPlaybackBuffering(Boolean(body.buffering));
                    this.sendJson(res, 200, { ok: true });
                    return;
                case "pausePreloadNow":
                    downloadController.pausePreloadDownloads();
                    this.sendJson(res, 200, { ok: true });
                    return;
                case "resumePreloadNow":
                    downloadController.resumePreloadDownloads();
                    this.sendJson(res, 200, { ok: true });
                    return;
                case "clearCache":
                    this.sendJson(res, 200, { ok: true, result: preloadController.clearPreloadCache() });
                    return;
                default:
                    this.sendJson(res, 400, { ok: false, error: `Unknown preload-debug op: ${op}` });
                    return;
            }
        }

        this.sendJson(res, 404, { ok: false, error: "Not found" });
    }
}

export const testBridgeController = new TestBridgeController();
