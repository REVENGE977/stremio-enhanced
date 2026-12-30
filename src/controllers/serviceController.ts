import { BrowserWindow, dialog, ipcMain } from 'electron';
import { ENHANCED_API, FILE_EXTENSIONS, IPC_CHANNELS, TIMEOUTS } from "../constants";
import logger from "../utils/logger";
import Properties from '../core/Properties';
import StreamingServer from '../utils/StreamingServer';
import StremioService from '../utils/StremioService';
import { mpvPlayerController } from './mpvPlayerController';
import { preloadController } from './preloadController';
import { trayController } from './trayController';
import { interfaceZoom } from '../utils/InterfaceZoom';
import { existsSync, writeFileSync, readFileSync, readdirSync, mkdirSync, unlinkSync } from 'fs';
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

function writeImportedPluginConfigFiles(configs: unknown): Array<{ fileName: string; data: Record<string, unknown> }> {
    const restoredFiles: Array<{ fileName: string; data: Record<string, unknown> }> = [];
    if (!configs || typeof configs !== 'object' || Array.isArray(configs)) return restoredFiles;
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
            const obj = data as Record<string, unknown>;
            writeFileSync(target, JSON.stringify(obj, null, 2), 'utf8');
            restoredFiles.push({ fileName, data: obj });
        } catch (err) {
            logger.warn(`Failed to restore plugin config ${fileName}: ${err}`);
        }
    }
    return restoredFiles;
}

function readHardwareAccelerationFlag(userDataPath: string): boolean {
    const bootConfigPath = join(userDataPath, 'boot-config.json');
    if (!existsSync(bootConfigPath)) return true;
    try {
        const config = JSON.parse(readFileSync(bootConfigPath, 'utf8'));
        if (typeof config?.hardwareAcceleration === 'boolean') return config.hardwareAcceleration;
        if (config?.renderer === 'software') return false;
    } catch {
        // ignore
    }
    return true;
}

function writeHardwareAccelerationFlag(userDataPath: string, enabled: boolean): void {
    const bootConfigPath = join(userDataPath, 'boot-config.json');
    let config: Record<string, unknown> = {};
    if (existsSync(bootConfigPath)) {
        try {
            const parsed = JSON.parse(readFileSync(bootConfigPath, 'utf8'));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                config = parsed as Record<string, unknown>;
            }
        } catch {
            // ignore
        }
    }
    delete config.renderer;
    config.hardwareAcceleration = enabled;
    writeFileSync(bootConfigPath, JSON.stringify(config, null, 2), 'utf8');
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
        const [stremioServiceRunning, stremioServiceInstalled] = await Promise.all([
            StremioService.isProcessRunning().catch(() => false),
            StremioService.isServiceInstalled().catch(() => false),
        ]);
        return StreamingServer.getStatus(stremioServiceRunning, stremioServiceInstalled);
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
        if (typeof version === 'string') {
            StreamingServer.prepareServerUpdate(version.trim());
        }
    });

    ipcMain.on(IPC_CHANNELS.SERVER_SKIP_VERSION, (_, version: string) => {
        if (typeof version === 'string' && version.trim()) {
            StreamingServer.skipServerVersion(version.trim());
        }
    });

    ipcMain.handle(IPC_CHANNELS.SERVER_WAIT_ONLINE, (_, timeoutMs: unknown) => {
        const timeout = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? timeoutMs : 0;
        return StreamingServer.waitUntilOnline(Math.min(Math.max(timeout, 1000), TIMEOUTS.SERVER_STARTUP_WAIT));
    });

    ipcMain.handle(IPC_CHANNELS.SERVER_GET_TORRENT_LIMITS, () => StreamingServer.getTorrentLimits());

    ipcMain.handle(IPC_CHANNELS.SERVER_OPTIMIZE_SETTINGS, async () => {
        try {
            return await StreamingServer.optimizeServerSettings();
        } catch (err) {
            logger.error(`Failed to optimize streaming server settings: ${err}`);
            return { ok: false, liveApplied: false, updatedPaths: [], error: (err as Error).message };
        }
    });

    ipcMain.handle(IPC_CHANNELS.GET_INTERFACE_ZOOM, (event) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        return interfaceZoom.getZoomPercent(win);
    });

    ipcMain.handle(IPC_CHANNELS.SET_INTERFACE_ZOOM, (event, percent: unknown) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        return interfaceZoom.setZoomPercent(win, percent, true);
    });

    ipcMain.handle(IPC_CHANNELS.EXPORT_SETTINGS, async (event, payload: { localStorage?: Record<string, unknown>; pluginSettings?: Record<string, unknown> }) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        const saveOptions: Electron.SaveDialogOptions = {
            title: 'Export Stremio Enhanced Setup',
            defaultPath: join(Properties.enhancedPath, 'stremio-enhanced-backup.json'),
            filters: [{ name: 'JSON Files', extensions: ['json'] }],
        };
        const dialogResult = win && !win.isDestroyed()
            ? await dialog.showSaveDialog(win, saveOptions)
            : await dialog.showSaveDialog(saveOptions);
        if (dialogResult.canceled || !dialogResult.filePath) {
            return { ok: false, cancelled: true };
        }
        try {
            const transparencyFlagPath = join(userDataPath, 'transparency');
            const exportObj = {
                version: 2,
                exportedAt: new Date().toISOString(),
                localStorage: payload?.localStorage ?? {},
                pluginSettings: payload?.pluginSettings ?? {},
                pluginConfigFiles: readAllPluginConfigFiles(),
                appSettings: {
                    playerSettings: mpvPlayerController.getPlayerPrefsForBackup(),
                    autoPreload: preloadController.getPrefsForBackup(),
                    hardwareAcceleration: readHardwareAccelerationFlag(userDataPath),
                    transparency: existsSync(transparencyFlagPath),
                    closeToTray: trayController.isCloseToTrayEnabled(),
                    autokillService: autokillEnabled,
                    interfaceZoom: interfaceZoom.getSavedZoomForBackup(),
                },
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
        const openOptions: Electron.OpenDialogOptions = {
            title: 'Import Stremio Enhanced Setup',
            defaultPath: Properties.enhancedPath,
            properties: ['openFile'],
            filters: [{ name: 'JSON Files', extensions: ['json'] }],
        };
        const dialogResult = win && !win.isDestroyed()
            ? await dialog.showOpenDialog(win, openOptions)
            : await dialog.showOpenDialog(openOptions);
        if (dialogResult.canceled || dialogResult.filePaths.length === 0) {
            return { ok: false, cancelled: true };
        }
        try {
            const raw = readFileSync(dialogResult.filePaths[0], 'utf8');
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return { ok: false, error: 'Settings file must contain a JSON object.' };
            }
            const hasKnownSection = (
                (parsed.localStorage && typeof parsed.localStorage === 'object' && !Array.isArray(parsed.localStorage)) ||
                (parsed.pluginSettings && typeof parsed.pluginSettings === 'object' && !Array.isArray(parsed.pluginSettings)) ||
                (parsed.pluginConfigFiles && typeof parsed.pluginConfigFiles === 'object' && !Array.isArray(parsed.pluginConfigFiles)) ||
                (parsed.appSettings && typeof parsed.appSettings === 'object' && !Array.isArray(parsed.appSettings))
            );
            if (!hasKnownSection) {
                return { ok: false, error: 'Selected file is not a valid Stremio Enhanced backup.' };
            }

            if (parsed.pluginConfigFiles) {
                const restoredFiles = writeImportedPluginConfigFiles(parsed.pluginConfigFiles);
                for (const { fileName, data } of restoredFiles) {
                    const pluginBaseName = fileName.slice(0, -FILE_EXTENSIONS.PLUGIN_CONFIG.length);
                    if (!event.sender.isDestroyed()) {
                        event.sender.send(`${ENHANCED_API.ON_SETTINGS_SAVED}:${pluginBaseName}`, data);
                    }
                }
            }

            let restoredAppSettings: Record<string, unknown> | null = null;
            if (parsed.appSettings && typeof parsed.appSettings === 'object' && !Array.isArray(parsed.appSettings)) {
                const appSettings = parsed.appSettings as Record<string, unknown>;
                restoredAppSettings = {};
                if (appSettings.playerSettings) {
                    await mpvPlayerController.applyPlayerPrefsFromBackup(appSettings.playerSettings);
                    restoredAppSettings.playerSettings = mpvPlayerController.getPlayerPrefsForBackup();
                }
                if (appSettings.autoPreload) {
                    preloadController.applyPrefsFromBackup(appSettings.autoPreload);
                    restoredAppSettings.autoPreload = preloadController.getPrefsForBackup();
                }
                if (typeof appSettings.hardwareAcceleration === 'boolean') {
                    writeHardwareAccelerationFlag(userDataPath, appSettings.hardwareAcceleration);
                    restoredAppSettings.hardwareAcceleration = appSettings.hardwareAcceleration;
                }
                if (typeof appSettings.transparency === 'boolean') {
                    const transparencyFlagPath = join(userDataPath, 'transparency');
                    if (appSettings.transparency) {
                        writeFileSync(transparencyFlagPath, '1', 'utf8');
                    } else if (existsSync(transparencyFlagPath)) {
                        try { unlinkSync(transparencyFlagPath); } catch { /* ignore */ }
                    }
                    restoredAppSettings.transparency = appSettings.transparency;
                }
                if (typeof appSettings.closeToTray === 'boolean') {
                    trayController.setCloseToTray(appSettings.closeToTray);
                    restoredAppSettings.closeToTray = appSettings.closeToTray;
                }
                if (typeof appSettings.autokillService === 'boolean') {
                    autokillEnabled = appSettings.autokillService;
                    try {
                        writeFileSync(flagPath, autokillEnabled ? '1' : '0', 'utf8');
                    } catch { /* ignore */ }
                    restoredAppSettings.autokillService = autokillEnabled;
                }
                if (typeof appSettings.interfaceZoom === 'number' && Number.isFinite(appSettings.interfaceZoom)) {
                    const restoredZoom = interfaceZoom.applyBackupZoom(win, appSettings.interfaceZoom);
                    if (restoredZoom !== null) {
                        restoredAppSettings.interfaceZoom = restoredZoom;
                    }
                }
            }

            return {
                ok: true,
                localStorage: parsed.localStorage && typeof parsed.localStorage === 'object' && !Array.isArray(parsed.localStorage) ? parsed.localStorage : null,
                pluginSettings: parsed.pluginSettings && typeof parsed.pluginSettings === 'object' && !Array.isArray(parsed.pluginSettings) ? parsed.pluginSettings : null,
                appSettings: restoredAppSettings,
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
