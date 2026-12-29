import { app, BrowserWindow, ipcMain, net, shell } from "electron";
import { execFile } from "child_process";
import { appendFileSync, existsSync, renameSync, statSync } from "fs";
import { join } from "path";
import { IPC_CHANNELS } from "../constants";
import Updater from "../core/Updater";
import { UpdateCheckOptions, UpdateCheckResult, UpdateManager } from "../core/UpdateManager";
import { getLogger } from "../utils/logger";
import { detectInstallType, getRelaunchArgs, RunCommand, spawnDetached } from "../utils/updateInstall";
import { trayController } from "./trayController";

const logger = getLogger("UpdateController");
const APP_ID = "com.revenge977.stremio-enhanced";
const MAX_LOG_BYTES = 512 * 1024;

export type UpdateCheckResponse = { ok: true; result: UpdateCheckResult } | { ok: false; error: string };

const run: RunCommand = (file, args) =>
    new Promise((resolve, reject) => {
        const child = execFile(file, args, { timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) reject(new Error(stderr.trim() || err.message));
            else resolve(stdout);
        });
        child.stdin?.end();
    });

function createFileLog(logPath: string) {
    return (level: "info" | "warn" | "error", message: string): void => {
        logger[level](message);
        try {
            if (existsSync(logPath) && statSync(logPath).size > MAX_LOG_BYTES) renameSync(logPath, `${logPath}.old`);
            appendFileSync(logPath, `${new Date().toISOString()} ${level.toUpperCase()}: ${message}\n`, "utf8");
        } catch {
            // Logging must never break an update
        }
    };
}

export const updateController = {
    initIPC: (userDataPath: string): void => {
        const manager = new UpdateManager({
            updatesDir: join(userDataPath, "updates"),
            downloadsDir: app.getPath("downloads"),
            currentVersion: Updater.getCurrentVersion(),
            installType: detectInstallType({
                platform: process.platform,
                execPath: process.execPath,
                isPackaged: app.isPackaged,
                env: process.env,
            }),
            arch: process.arch,
            execPath: process.execPath,
            launchArgs: getRelaunchArgs(process.argv),
            bundleId: APP_ID,
            env: process.env,
            // Uses Chromium's network stack, so system proxy settings apply
            fetchImpl: (url, init) => net.fetch(url, init),
            run,
            spawnDetached,
            openPath: (path) => shell.openPath(path),
            showItemInFolder: (path) => shell.showItemInFolder(path),
            quit: () => {
                // Otherwise "Close to system tray" would hide the window instead of quitting
                trayController.markQuitting();
                app.quit();
            },
            onState: (state) => {
                for (const win of BrowserWindow.getAllWindows()) {
                    if (!win.isDestroyed()) win.webContents.send(IPC_CHANNELS.UPDATE_STATE_CHANGED, state);
                }
            },
            log: createFileLog(join(userDataPath, "updater.log")),
        });
        const ready = manager.init().catch((err) => logger.warn(`Update cleanup failed: ${(err as Error).message}`));

        ipcMain.handle(IPC_CHANNELS.UPDATE_CHECK, async (_event, options?: UpdateCheckOptions): Promise<UpdateCheckResponse> => {
            await ready;
            try {
                return { ok: true, result: await manager.check({ includePreviews: Boolean(options?.includePreviews) }) };
            } catch (err) {
                return { ok: false, error: (err as Error).message };
            }
        });
        ipcMain.handle(IPC_CHANNELS.UPDATE_GET_STATE, async () => {
            await ready;
            return manager.getState();
        });
        ipcMain.handle(IPC_CHANNELS.UPDATE_DOWNLOAD, () => manager.download());
        ipcMain.handle(IPC_CHANNELS.UPDATE_INSTALL, () => manager.install());
        ipcMain.handle(IPC_CHANNELS.UPDATE_OPEN_DOWNLOADED, () => manager.openDownloaded());
    },
};
