import { randomBytes } from "crypto";
import { existsSync } from "fs";
import { join } from "path";
import { FILE_EXTENSIONS } from "../../../constants";
import ModManager from "../../../core/ModManager";
import Properties from "../../../core/Properties";
import type PluginOption from "../../../interfaces/PluginSettingSchema";
import { alertAPI } from "../../api/alert";
import { pluginLogger } from "../../api/pluginLogger";
import { settingsAPI } from "../../api/settings";

type Settings = Record<string, unknown>;

/** The part of the plugin API that belongs to one plugin. Its name is filled in here, where the page can't change it. */
export interface ScopedPluginApi {
    logger: {
        info: (message: string) => void;
        warn: (message: string) => void;
        error: (message: string) => void;
    };
    getSetting: (key: string) => Promise<unknown>;
    getSettings: () => Promise<Settings>;
    saveSetting: (key: string, value: unknown) => Promise<boolean>;
    getDataSettings: () => Promise<Settings>;
    saveDataSetting: (key: string, value: unknown) => Promise<boolean>;
    registerSettings: (schema: PluginOption[]) => Promise<boolean>;
    clearRegisteredSettings: () => Promise<boolean>;
    onSettingsSaved: (callback: (settings: unknown) => void) => void;
    showPrompt: (title: string, message: string, defaultValue?: string) => Promise<string | null>;
}

const DATA_SUFFIX = "-data";

/**
 * A second settings file for data that isn't a setting, `<plugin>-data.plugin.json`. Other plugins can read it too.
 * If there's a plugin that's really called `<plugin>-data`, the file belongs to that one.
 */
function createDataStore(plugin: string) {
    const name = `${plugin}${DATA_SUFFIX}`;
    const pluginFile = `${name}${FILE_EXTENSIONS.PLUGIN}`;
    // Match the filesystem's case sensitivity (e.g. Windows/macOS) so `<plugin>-data` cannot
    // collide with an installed plugin whose filename only differs in letter case.
    const isTaken = () =>
        ModManager.isPluginInstalled(pluginFile) ||
        existsSync(join(Properties.pluginsPath, pluginFile));
    return {
        get: async (): Promise<Settings> => (isTaken() ? {} : settingsAPI.getSettings(name)),
        save: async (key: string, value: unknown): Promise<boolean> =>
            !isTaken() && settingsAPI.saveSetting(name, key, value),
    };
}

/** Returns the data file with this name, or null if it isn't the name of one. */
function findDataStore(name: unknown): ReturnType<typeof createDataStore> | null {
    if (typeof name !== "string" || !name.endsWith(DATA_SUFFIX) || /[\\/\0]/.test(name)) return null;
    const plugin = name.slice(0, -DATA_SUFFIX.length);
    return plugin ? createDataStore(plugin) : null;
}

/** The APIs of the plugins that are starting right now, by claim token. */
const claims = new Map<string, ScopedPluginApi>();

/** Returns a token that a plugin's own script exchanges for its API, once. Plugins can't be told apart any other way. */
export function registerPluginClaim(plugin: string): string {
    const data = createDataStore(plugin);
    const token = randomBytes(24).toString("hex");
    claims.set(token, {
        logger: {
            info: (message) => pluginLogger.info(plugin, message),
            warn: (message) => pluginLogger.warn(plugin, message),
            error: (message) => pluginLogger.error(plugin, message),
        },
        getSetting: (key) => settingsAPI.getSetting(plugin, key),
        getSettings: () => settingsAPI.getSettings(plugin),
        saveSetting: (key, value) => settingsAPI.saveSetting(plugin, key, value),
        getDataSettings: () => data.get(),
        saveDataSetting: (key, value) => data.save(key, value),
        registerSettings: (schema) => settingsAPI.registerSettings(plugin, schema),
        clearRegisteredSettings: () => settingsAPI.clearRegisteredSettings(plugin),
        onSettingsSaved: (callback) => settingsAPI.onSettingsSaved(plugin, callback),
        showPrompt: (title, message, defaultValue = "") => alertAPI.showPrompt(plugin, title, message, defaultValue),
    });
    return token;
}

/** Makes a token useless. Returns true if nobody had used it yet. */
export function revokePluginClaim(token: string): boolean {
    return claims.delete(token);
}

/** The page's side of `registerPluginClaim`. Returns null for tokens that are wrong or already used. */
export function claimPluginApi(token: unknown): ScopedPluginApi | null {
    if (typeof token !== "string") return null;
    const api = claims.get(token) ?? null;
    claims.delete(token);
    return api;
}

/**
 * Settings on the `window.StremioEnhancedAPI` that all plugins share. It can't tell who's calling, so it only accepts
 * data files (`<plugin>-data`). The settings themselves can have logins in them, so a plugin only gets its own, through
 * the API that's passed to it.
 */
export const sharedDataAPI = {
    getSettings: async (name: string): Promise<Settings> => {
        const store = findDataStore(name);
        if (!store) throw new Error("Use the StremioEnhancedAPI that's passed to your plugin to read its settings.");
        return store.get();
    },
    saveSetting: async (name: string, key: string, value: unknown): Promise<boolean> =>
        findDataStore(name)?.save(key, value) ?? false,
};
