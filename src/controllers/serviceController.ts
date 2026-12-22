import { BrowserWindow, dialog, ipcMain } from 'electron';
import { FILE_EXTENSIONS, IPC_CHANNELS } from "../constants";
import logger from "../utils/logger";
import Properties from '../core/Properties';
import StreamingServer from '../utils/StreamingServer';
import StremioService from '../utils/StremioService';
import { existsSync, writeFileSync, readFileSync, readdirSync, mkdirSync } from 'fs';
import { join, resolve, relative, isAbsolute } from 'path';

let autokillEnabled = true;
let flagPath = '';
let isTerminating = false;

function readAllPluginConfigFiles(): Record<string, Record<string, unknown>> {
    const configs: Record<string, Record<string, unknown>> = {};
    if (!existsSync(Properties.pluginsPath)) return configs;
    try {
        for (const file of readdirSync(Properties.pluginsPath)) {
            if (!file.endsWith(FILE_EXTENSIONS.PLUGIN_CONFIG)) continue;
            try {
                const parsed = JSON.parse(readFileSync(join(Properties.pluginsPath, file), 'utf8'));
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    configs[file] = parsed as Record<string, unknown>;
                }
            } catch {
                // ignore invalid plugin config
            }
        }
    } catch {
        // ignore directory read error
    }
    return configs;
}

function writeImportedPluginConfigFiles(configs: unknown): void {
    if (!configs || typeof configs !== 'object' || Array.isArray(configs)) return;
    const base = resolve(Properties.pluginsPath);
    if (!existsSync(base)) {
        mkdirSync(base, { recursive: true });
    }
    for (const [fileName, data] of Object.entries(configs as Record<string, unknown>)) {
        if (
            !fileName.endsWith(FILE_EXTENSIONS.PLUGIN_CONFIG) ||
            fileName.includes('\0') ||
            fileName.includes('/') ||
            fileName.includes('\\') ||
            fileName.includes('..') ||
            !data ||
            typeof data !== 'object' ||
            Array.isArray(data)
        ) {
            continue;
        }
        const target = resolve(base, fileName);
        const rel = relative(base, target);
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
        try {
            writeFileSync(target, JSON.stringify(data, null, 2), 'utf8');
        } catch (err) {
            logger.warn(`Failed to restore plugin config ${fileName}: ${err}`);
        }
    }
}

export function setupServiceController(userDataPath: string) {
    flagPath = join(userDataPath, "autokill_stremio_service");

    if (existsSync(flagPath)) {
        try {
            const val = readFileSync(flagPath, "utf8").trim();
            autokillEnabled = val !== "0" && val !== "false";
        } catch {
            autokillEnabled = true;
        }
    } else {
        autokillEnabled = true;
    }

    ipcMain.on(IPC_CHANNELS.SET_AUTOKILL_SERVICE, (_, enabled: boolean) => {
        autokillEnabled = enabled;
        logger.info(`Auto-kill Stremio Service on exit set to: ${enabled}`);
        try {
            writeFileSync(flagPath, enabled ? "1" : "0", "utf8");
        } catch (err) {
            logger.error(`Failed to save autokill service flag: ${err}`);
        }
    });

    ipcMain.handle(IPC_CHANNELS.GET_AUTOKILL_SERVICE_STATUS, () => {
        return autokillEnabled;
    });

    ipcMain.handle(IPC_CHANNELS.SERVER_GET_STATUS, async () => {
        const stremioServiceRunning = await StremioService.isProcessRunning().catch(() => false);
        return StreamingServer.getStatus(stremioServiceRunning);
    });

    ipcMain.on(IPC_CHANNELS.SERVER_OPEN_FOLDER, () => {
        StreamingServer.openStreamingServerDir();
    });

    ipcMain.handle(IPC_CHANNELS.SERVER_START, async () => {
        try {
            if (StreamingServer.serverJsExists()) {
                const status = await StreamingServer.ensureStreamingServerFiles();
                if (status === "ready") {
                    const started = StreamingServer.start();
                    return { ok: started };
                }
                return { ok: false, error: status === "missing_ffmpeg" ? "FFmpeg could not be downloaded." : "server.js not found." };
            }
            if (await StremioService.isServiceInstalled()) {
                await StremioService.start();
                return { ok: true };
            }
            return { ok: false, error: "Neither server.js nor Stremio Service is installed." };
        } catch (err) {
            logger.error(`Failed to start streaming server: ${err}`);
            return { ok: false, error: (err as Error).message };
        }
    });

    ipcMain.handle(IPC_CHANNELS.SERVER_CHECK_LATEST, async () => {
        return StreamingServer.fetchLatestServerVersion();
    });

    ipcMain.on(IPC_CHANNELS.SERVER_PREPARE_UPDATE, (_, version: string) => {
        if (typeof version === 'string' && version.trim()) {
            StreamingServer.prepareServerUpdate(version.trim());
        }
    });

    ipcMain.on(IPC_CHANNELS.SERVER_SKIP_VERSION, (_, version: string) => {
        if (typeof version === 'string' && version.trim()) {
            StreamingServer.skipServerVersion(version.trim());
        }
    });

    ipcMain.handle(IPC_CHANNELS.EXPORT_SETTINGS, async (event, payload: { localStorage?: Record<string, unknown>; pluginSettings?: Record<string, unknown> }) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        const dialogResult = await dialog.showSaveDialog(win ?? undefined as any, {
            title: 'Export Stremio Enhanced Setup',
            defaultPath: join(Properties.enhancedPath, 'stremio-enhanced-backup.json'),
            filters: [{ name: 'JSON Files', extensions: ['json'] }],
        });
        if (dialogResult.canceled || !dialogResult.filePath) {
            return { ok: false, cancelled: true };
        }
        try {
            const exportObj = {
                version: 1,
                exportedAt: new Date().toISOString(),
                localStorage: payload?.localStorage ?? {},
                pluginSettings: payload?.pluginSettings ?? {},
                pluginConfigFiles: readAllPluginConfigFiles(),
            };
            writeFileSync(dialogResult.filePath, JSON.stringify(exportObj, null, 2), 'utf8');
            return { ok: true, path: dialogResult.filePath };
        } catch (err) {
            logger.error(`Failed to export settings: ${err}`);
            return { ok: false, error: (err as Error).message };
        }
    });

    ipcMain.handle(IPC_CHANNELS.IMPORT_SETTINGS, async (event) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        const dialogResult = await dialog.showOpenDialog(win ?? undefined as any, {
            title: 'Import Stremio Enhanced Setup',
            defaultPath: Properties.enhancedPath,
            properties: ['openFile'],
            filters: [{ name: 'JSON Files', extensions: ['json'] }],
        });
        if (dialogResult.canceled || dialogResult.filePaths.length === 0) {
            return { ok: false, cancelled: true };
        }
        try {
            const raw = readFileSync(dialogResult.filePaths[0], 'utf8');
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return { ok: false, error: 'Settings file must contain a JSON object.' };
            }
            if (parsed.pluginConfigFiles) {
                writeImportedPluginConfigFiles(parsed.pluginConfigFiles);
            }
            return {
                ok: true,
                localStorage: parsed.localStorage && typeof parsed.localStorage === 'object' ? parsed.localStorage : null,
                pluginSettings: parsed.pluginSettings && typeof parsed.pluginSettings === 'object' ? parsed.pluginSettings : null,
            };
        } catch (err) {
            logger.error(`Failed to import settings: ${err}`);
            return { ok: false, error: (err as Error).message };
        }
    });
}

export function isAutokillServiceEnabled(): boolean {
    if (process.argv.includes("--no-autokill-service") || process.argv.includes("--no-stremio-service")) {
        return false;
    }
    return autokillEnabled;
}

export async function terminateStremioServiceIfEnabled(): Promise<void> {
    if (isTerminating) return;
    if (!isAutokillServiceEnabled()) return;

    isTerminating = true;
    try {
        if (await StremioService.isProcessRunning()) {
            StremioService.terminate();
        }
    } catch (err) {
        logger.error(`Error during Stremio Service termination: ${err}`);
    } finally {
        isTerminating = false;
    }
}
