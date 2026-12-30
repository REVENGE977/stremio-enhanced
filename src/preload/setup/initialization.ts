import { ipcRenderer } from "electron";
import { readdirSync, existsSync } from "fs";
import { isAbsolute, relative, resolve } from "path";
import { pathToFileURL } from "url";
import properties from "../../core/Properties";
import Helpers from "../../utils/Helpers";
import logger from "../../utils/logger";
import { IPC_CHANNELS, STORAGE_KEYS, FILE_EXTENSIONS, TIMEOUTS } from "../../constants";
import { modController } from "../ui/mod/modController";

export function initializeUserSettings(): void {
    const defaults: Record<string, string> = {
        [STORAGE_KEYS.ENABLED_PLUGINS]: "[]",
        [STORAGE_KEYS.CHECK_UPDATES_ON_STARTUP]: "true",
        [STORAGE_KEYS.AUTO_DOWNLOAD_UPDATES]: "false",
        [STORAGE_KEYS.DISCORD_RPC]: "false",
        [STORAGE_KEYS.AUTOKILL_SERVICE]: "true",
    };
    
    for (const [key, defaultValue] of Object.entries(defaults)) {
        if (!localStorage.getItem(key)) {
            localStorage.setItem(key, defaultValue);
        }
    }
}

function dispatchServerReload(): void {
    void Helpers._eval(`core.dispatch({ action: 'StreamingServer', args: { action: 'Reload' } });`);
    logger.info("Stremio streaming server reloaded.");
}

/** Makes Stremio reconnect to the streaming server, once the server is up. */
export async function reloadServer(): Promise<void> {
    await ipcRenderer.invoke(IPC_CHANNELS.SERVER_WAIT_ONLINE, TIMEOUTS.SERVER_RELOAD_WAIT).catch(() => false);
    dispatchServerReload();
}

/** Waits for Stremio to finish asking the streaming server for its settings: "Ready", "Err", or null if it didn't. */
async function waitForServerState(timeoutMs: number): Promise<string | null> {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
        const state = await Helpers._eval(`
            (async () => {
                const server = await core.getState('streaming_server');
                return (server && server.settings && server.settings.type) || null;
            })()
        `, timeoutMs).catch(() => null);
        if (state === "Ready" || state === "Err") return state;
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return null;
}

/**
 * Stremio asks for the streaming server once, when the page loads. If the server is still starting then, Stremio
 * needs to ask again. It must not be asked when it's already connected: that restarts a video that's playing.
 */
export async function connectServerOnStartup(): Promise<void> {
    if (await waitForServerState(10_000) === "Ready") return;
    if (!await ipcRenderer.invoke(IPC_CHANNELS.SERVER_WAIT_ONLINE, TIMEOUTS.SERVER_STARTUP_WAIT).catch(() => false)) return;
    if (await waitForServerState(3000) !== "Ready") dispatchServerReload();
}

export function applyUserTheme(): void {
    const currentTheme = localStorage.getItem(STORAGE_KEYS.CURRENT_THEME);
    
    if (!currentTheme || currentTheme === "Default") {
        localStorage.setItem(STORAGE_KEYS.CURRENT_THEME, "Default");
        return;
    }

    if (
        currentTheme.includes("\0") ||
        currentTheme.includes("/") ||
        currentTheme.includes("\\") ||
        currentTheme.includes("..") ||
        !currentTheme.endsWith(FILE_EXTENSIONS.THEME)
    ) {
        logger.warn(`Rejected unsafe stored theme filename: ${currentTheme}`);
        localStorage.setItem(STORAGE_KEYS.CURRENT_THEME, "Default");
        return;
    }
    
    const base = resolve(properties.themesPath);
    const themePath = resolve(base, currentTheme);
    const rel = relative(base, themePath);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
        logger.warn(`Rejected out-of-bounds stored theme path: ${currentTheme}`);
        localStorage.setItem(STORAGE_KEYS.CURRENT_THEME, "Default");
        return;
    }
    
    if (!existsSync(themePath)) {
        localStorage.setItem(STORAGE_KEYS.CURRENT_THEME, "Default");
        return;
    }
    
    document.getElementById("activeTheme")?.remove();
    const themeElement = document.createElement('link');
    themeElement.setAttribute("id", "activeTheme");
    themeElement.setAttribute("rel", "stylesheet");
    themeElement.setAttribute("href", pathToFileURL(themePath).toString());
    document.head.appendChild(themeElement);
}

export function loadEnabledPlugins(): void {
    let pluginsToLoad: string[] = [];
    if (existsSync(properties.pluginsPath)) {
        try {
            pluginsToLoad = readdirSync(properties.pluginsPath)
                .filter(fileName => fileName.endsWith(FILE_EXTENSIONS.PLUGIN));
        } catch {
            pluginsToLoad = [];
        }
    }

    let enabledPlugins: string[] = [];
    try {
        const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.ENABLED_PLUGINS) || "[]");
        if (Array.isArray(parsed)) enabledPlugins = parsed;
    } catch {
        enabledPlugins = [];
    }

    pluginsToLoad.forEach(plugin => {
        if (enabledPlugins.includes(plugin)) {
            modController.loadPlugin(plugin);
        }
    });
}