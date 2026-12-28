import { readdirSync, existsSync } from "fs";
import { isAbsolute, relative, resolve } from "path";
import { pathToFileURL } from "url";
import properties from "../../core/Properties";
import Helpers from "../../utils/Helpers";
import logger from "../../utils/logger";
import { STORAGE_KEYS, FILE_EXTENSIONS, TIMEOUTS } from "../../constants";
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

export function reloadServer(): void {
    setTimeout(() => {
        Helpers._eval(`core.dispatch({ action: 'StreamingServer', args: { action: 'Reload' } });`);
        logger.info("Stremio streaming server reloaded.");
    }, TIMEOUTS.SERVER_RELOAD_DELAY);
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