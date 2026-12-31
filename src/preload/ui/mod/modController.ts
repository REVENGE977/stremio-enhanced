import { ipcRenderer, shell } from "electron";
import ModManager from "../../../core/ModManager";
import { settingsBuilder } from "../settings/settingsBuilder";
import Properties from "../../../core/Properties";
import { getLogger } from "../../../utils/logger";
import { STORAGE_KEYS, SELECTORS, CLASSES, FILE_EXTENSIONS } from "../../../constants";
import { settingsAPI } from "../../api/settings";
import { installPluginRuntime } from "./pluginRuntime";
import { openPluginSettingsModal } from "../../../components/plugin-settings-modal/pluginSettingsModal";

const logger = getLogger("ModController");

/** The plugins that are running, with the ID each one has in the plugin runtime. */
const runningPlugins = new Map<string, number>();
let lastPluginId = 0;

/** Runs code in the page itself. Plugins can't be reached from the preload script. */
function runInPage(code: string, id?: string): HTMLScriptElement {
    const script = document.createElement("script");
    script.textContent = code;
    if (id) script.id = id;
    document.body.appendChild(script);
    return script;
}

function readEnabledPlugins(): string[] {
    try {
        const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.ENABLED_PLUGINS) || "[]");
        return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
        return [];
    }
}

export const modController = {
    loadPlugin: (pluginName: string): void => {
        if (document.getElementById(pluginName)) return;

        const pluginContent = ModManager.getPluginContent(pluginName);
        if (!pluginContent) {
            logger.error(`Plugin file not found or empty: ${pluginName}`);
            return;
        }

        const pluginBaseName = pluginName.split(FILE_EXTENSIONS.PLUGIN)[0];
        const pluginBaseJson = JSON.stringify(pluginBaseName);
        const pluginNameJson = JSON.stringify(pluginName);

        if (lastPluginId === 0) runInPage(`(${installPluginRuntime.toString()})();`).remove();
        const pluginId = ++lastPluginId;

        const scopedScript = `
        (function() {
            const _scope = window.__stremioEnhancedPlugins.start(${pluginId});
            const _playerUnsubs = new Map();
            const _scopedPlayer = {
                on: (event, cb) => {
                    const unsub = _scope.subscribe(window.StremioEnhancedAPI.player.on(event, cb));
                    let map = _playerUnsubs.get(event);
                    if (!map) {
                        map = new Map();
                        _playerUnsubs.set(event, map);
                    }
                    map.set(cb, unsub);
                    return () => {
                        map.delete(cb);
                        unsub();
                    };
                },
                once: (event, cb) => {
                    const unsub = _scope.subscribe(window.StremioEnhancedAPI.player.once(event, (payload) => {
                        _playerUnsubs.get(event)?.delete(cb);
                        cb(payload);
                    }));
                    let map = _playerUnsubs.get(event);
                    if (!map) {
                        map = new Map();
                        _playerUnsubs.set(event, map);
                    }
                    map.set(cb, unsub);
                    return () => {
                        map.delete(cb);
                        unsub();
                    };
                },
                off: (event, cb) => {
                    const map = _playerUnsubs.get(event);
                    const unsub = map && map.get(cb);
                    if (unsub) {
                        map.delete(cb);
                        unsub();
                    }
                },
                getState: () => window.StremioEnhancedAPI.player.getState()
            };

            const StremioEnhancedAPI = {
                logger: {
                    info: (message) => window.StremioEnhancedAPI.info(${pluginBaseJson}, message),
                    warn: (message) => window.StremioEnhancedAPI.warn(${pluginBaseJson}, message),
                    error: (message) => window.StremioEnhancedAPI.error(${pluginBaseJson}, message)
                },
                getSetting: (key) => window.StremioEnhancedAPI.getSetting(${pluginBaseJson}, key),
                getSettings: () => window.StremioEnhancedAPI.getSettings(${pluginBaseJson}),
                saveSetting: (key, value) => window.StremioEnhancedAPI.saveSetting(${pluginBaseJson}, key, value),
                registerSettings: async (schema) => _scope.isActive() && window.StremioEnhancedAPI.registerSettings(${pluginBaseJson}, schema),
                onSettingsSaved: (callback) => {
                    if (!_scope.isActive()) return;
                    window.StremioEnhancedAPI.onSettingsSaved(${pluginBaseJson}, (settings) => {
                        if (_scope.isActive()) callback(settings);
                    });
                },
                onDisable: _scope.onDisable,

                showAlert: window.StremioEnhancedAPI.showAlert,
                enqueueDownloads: window.StremioEnhancedAPI.enqueueDownloads,
                getDownloads: window.StremioEnhancedAPI.getDownloads,
                retryDownload: window.StremioEnhancedAPI.retryDownload,
                pauseDownload: window.StremioEnhancedAPI.pauseDownload,
                resumeDownload: window.StremioEnhancedAPI.resumeDownload,
                getAllDownloaded: window.StremioEnhancedAPI.getAllDownloaded,
                scanImportable: window.StremioEnhancedAPI.scanImportable,
                importDownloaded: window.StremioEnhancedAPI.importDownloaded,
                getDiskSpace: window.StremioEnhancedAPI.getDiskSpace,
                cancelDownload: window.StremioEnhancedAPI.cancelDownload,
                showDownload: window.StremioEnhancedAPI.showDownload,
                getDownloadsPath: window.StremioEnhancedAPI.getDownloadsPath,
                chooseDownloadFolder: window.StremioEnhancedAPI.chooseDownloadFolder,
                getDownloaded: window.StremioEnhancedAPI.getDownloaded,
                deleteDownloaded: window.StremioEnhancedAPI.deleteDownloaded,
                getLibraryServerUrl: window.StremioEnhancedAPI.getLibraryServerUrl,
                onDownloadProgress: (callback) => _scope.subscribe(window.StremioEnhancedAPI.onDownloadProgress(callback)),
                mpv: {
                    ...window.StremioEnhancedAPI.mpv,
                    observe: (prop, callback) => _scope.subscribe(window.StremioEnhancedAPI.mpv.observe(prop, callback))
                },
                shell: window.StremioEnhancedAPI.shell,
                player: _scopedPlayer,
                showPrompt: (title, message, defaultValue) => window.StremioEnhancedAPI.showPrompt(${pluginBaseJson}, title, message, defaultValue)
            };

            try {
                ${pluginContent}
            } catch (err) {
                console.error('[ModController] Plugin crashed: ' + ${pluginNameJson}, err);
            }
        })();
        //# sourceURL=stremio-enhanced-plugin://${pluginId}/${encodeURIComponent(pluginName)}
        `;

        runningPlugins.set(pluginName, pluginId);
        runInPage(scopedScript, pluginName);

        const enabledPlugins = readEnabledPlugins();
        if (!enabledPlugins.includes(pluginName)) {
            enabledPlugins.push(pluginName);
            localStorage.setItem(STORAGE_KEYS.ENABLED_PLUGINS, JSON.stringify(enabledPlugins));
        }
        logger.info(`Plugin ${pluginName} loaded!`);
    },
    
    /** Turns a plugin off and undoes what it did to the page. */
    unloadPlugin: (pluginName: string): void => {
        document.getElementById(pluginName)?.remove();

        const pluginId = runningPlugins.get(pluginName);
        if (pluginId !== undefined) {
            runningPlugins.delete(pluginName);
            const script = runInPage(
                `document.currentScript.dataset.done = window.__stremioEnhancedPlugins.stop(${pluginId});`
            );
            script.remove();
            if (script.dataset.done !== "true") {
                logger.warn(`Some of what ${pluginName} did can't be undone without a reload.`);
                modController._showReloadWarning();
            }
        }

        settingsAPI.clearRegisteredSettings(pluginName.split(FILE_EXTENSIONS.PLUGIN)[0]);
        const settingsBtn = document.getElementById(`${pluginName}-settings`);
        if (settingsBtn) settingsBtn.style.display = "none";

        let enabledPlugins = readEnabledPlugins();
        enabledPlugins = enabledPlugins.filter((x: string) => x !== pluginName);
        localStorage.setItem(STORAGE_KEYS.ENABLED_PLUGINS, JSON.stringify(enabledPlugins));
        
        logger.info(`Plugin ${pluginName} unloaded!`);
    },

    removeModUI: (fileName: string, type: "plugin" | "theme"): void => {
        ModManager.deleteModFile(fileName, type);

        if (type === "plugin") {
            if (runningPlugins.has(fileName) || readEnabledPlugins().includes(fileName)) {
                modController.unloadPlugin(fileName);
            }
        } else if (type === "theme") {
            if (localStorage.getItem(STORAGE_KEYS.CURRENT_THEME) === fileName) {
                localStorage.setItem(STORAGE_KEYS.CURRENT_THEME, "Default");
                document.getElementById("activeTheme")?.remove();
            }
        }
    },

    bindTogglePluginListener: (): void => {
        const container = document.querySelector<HTMLElement>(SELECTORS.PLUGINS_CATEGORY);
        if (!container || container.dataset.enhancedPluginToggleBound === "true") return;
        container.dataset.enhancedPluginToggleBound = "true";

        container.addEventListener("click", (e) => {
            const checkbox = (e.target as HTMLElement).closest(".plugin") as HTMLElement | null;
            if (!checkbox) return;

            checkbox.classList.toggle(CLASSES.CHECKED);
            const isChecked = checkbox.classList.contains(CLASSES.CHECKED);
            checkbox.setAttribute("aria-checked", isChecked ? "true" : "false");
            const pluginName = checkbox.getAttribute("name");
            if (!pluginName) return;

            if (isChecked) {
                modController.loadPlugin(pluginName);
            } else {
                modController.unloadPlugin(pluginName);
            }
        });
    },

    bindPluginOptionsListeners: (): void => {
        const container = document.querySelector<HTMLElement>(SELECTORS.PLUGINS_CATEGORY);
        if (!container || container.dataset.enhancedPluginOptionsBound === "true") return;
        container.dataset.enhancedPluginOptionsBound = "true";

        container.addEventListener("click", async (e) => {
            const target = e.target as HTMLElement;
            const settingsBtn = target.closest('[id$="-settings"]');

            if (settingsBtn) {
                const btnId = settingsBtn.getAttribute("id");
                if (!btnId) return;

                const pluginName = btnId.replace("-settings", "");
                const pluginBaseName = pluginName.split(FILE_EXTENSIONS.PLUGIN)[0];

                const schema = await settingsAPI.getRegisteredSettings(pluginBaseName);
                if (!schema) {
                    logger.warn(`No schema found for ${pluginBaseName}`);
                    return;
                }

                const currentValues: Record<string, any> = {};
                for (const setting of schema) {
                    let userValue = await settingsAPI.getSetting(pluginBaseName, setting.key);
                    if (userValue === undefined || userValue === null) userValue = setting.defaultValue;

                    currentValues[setting.key] = userValue;
                }

                openPluginSettingsModal(pluginName, schema, currentValues, async (pendingValues) => {
                    for (const { key, value } of pendingValues) {
                        try {
                            const currentValue = await settingsAPI.getSetting(pluginBaseName, key);
                            if (currentValue !== value) {
                                await settingsAPI.saveSetting(pluginBaseName, key, value);
                            }
                        } catch (err) {
                            logger.error(`Failed to save setting '${key}' for ${pluginBaseName}: ${err}`);
                        }
                    }
                });
            }
        });
    },

    bindFolderButtons: (): void => {
        const themesBtn = document.getElementById("openthemesfolderBtn");
        if (themesBtn && themesBtn.dataset.enhancedBound !== "true") {
            themesBtn.dataset.enhancedBound = "true";
            themesBtn.addEventListener("click", () => ModManager.openFolder(Properties.themesPath));
        }

        const pluginsBtn = document.getElementById("openpluginsfolderBtn");
        if (pluginsBtn && pluginsBtn.dataset.enhancedBound !== "true") {
            pluginsBtn.dataset.enhancedBound = "true";
            pluginsBtn.addEventListener("click", () => ModManager.openFolder(Properties.pluginsPath));
        }
    },

    bindToggleAllPluginsButton: (): void => {
        const toggleAllBtn = document.getElementById("toggleallpluginsBtn");
        if (!toggleAllBtn || toggleAllBtn.dataset.enhancedBound === "true") return;
        toggleAllBtn.dataset.enhancedBound = "true";

        toggleAllBtn.addEventListener("click", () => {
            const pluginCheckboxes = document.getElementsByClassName("plugin") as HTMLCollectionOf<HTMLElement>;
            let enabledPlugins: string[] = [];
            try {
                const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.ENABLED_PLUGINS) || "[]");
                if (Array.isArray(parsed)) enabledPlugins = parsed;
            } catch {
                enabledPlugins = [];
            }

            const shouldEnableAll = enabledPlugins.length === 0;

            for (let i = 0; i < pluginCheckboxes.length; i++) {
                const pluginName = pluginCheckboxes[i].getAttribute("name");
                if (!pluginName) continue;

                const isChecked = pluginCheckboxes[i].classList.contains(CLASSES.CHECKED);

                if (shouldEnableAll && !isChecked) {
                    pluginCheckboxes[i].classList.add(CLASSES.CHECKED);
                    pluginCheckboxes[i].setAttribute("aria-checked", "true");
                    modController.loadPlugin(pluginName);
                } else if (!shouldEnableAll && isChecked) {
                    pluginCheckboxes[i].classList.remove(CLASSES.CHECKED);
                    pluginCheckboxes[i].setAttribute("aria-checked", "false");
                    modController.unloadPlugin(pluginName);
                }
            }
        });
    },
        
    checkForItemUpdatesUI: async (itemFile: string): Promise<void> => {
        const updateData = await ModManager.checkUpdateData(itemFile);
        if (!updateData) return;

        const type = itemFile.endsWith(FILE_EXTENSIONS.THEME) ? "theme" : "plugin";

        if (updateData.hasUpdate && updateData.newMetaData && updateData.newContent && updateData.installedMetaData) {
            const updateButton = document.getElementById(`${itemFile}-update`);
            if (!updateButton) return;

            updateButton.style.display = "flex";
            updateButton.addEventListener("click", async () => {
                
                // Warn about non-registry updates for plugins
                if (type === "plugin" && updateData.registryVersion !== updateData.newMetaData!.version) {
                    const result = await ipcRenderer.invoke(
                        'show-alert', "warning", "Confirm Update", 
                        `This update for ${updateData.installedMetaData!.name} version (v${updateData.newMetaData!.version}) isn't submitted to the registry (Community Marketplace) yet, and thus has not been confirmed safe.\n\nAre you sure you want to update? It's recommended to read the source code of the update before updating.`, 
                        ["Yes", "No", "View Source Code"]
                    );

                    if (result === 0) {
                        modController._applyUpdate(type, itemFile, updateData.newContent!, updateData.newMetaData!);
                    } else if (result === 2) {
                        shell.openExternal(updateData.updateUrl!);
                    }
                } else {
                    modController._applyUpdate(type, itemFile, updateData.newContent!, updateData.newMetaData!);
                }
            });
        }
    },

    _showReloadWarning: (): void => {
        if (document.getElementById("plugin-reload-warning")) return;
        
        const container = document.querySelector(SELECTORS.PLUGINS_CATEGORY);
        if (!container) return;

        const paragraph = document.createElement("p");
        paragraph.id = "plugin-reload-warning";
        paragraph.style.color = "white";
        
        const link = document.createElement("a");
        link.style.color = "var(--accent-color, var(--primary-accent-color))";
        link.style.cursor = "pointer";
        link.style.fontWeight = "bold";
        link.textContent = "here";
        link.addEventListener("click", () => { location.reload(); });
        
        paragraph.appendChild(document.createTextNode("Some of the changes made by a plugin you turned off stay until you reload. Click "));
        paragraph.appendChild(link);
        paragraph.appendChild(document.createTextNode(" to reload."));
        
        container.appendChild(paragraph);
    },

    _applyUpdate: (type: "plugin" | "theme", itemFile: string, newContent: string, newMetaData: any): void => {
        ModManager.saveModFile(itemFile, type, newContent);
        settingsBuilder.removeItem(itemFile);
        settingsBuilder.addItem(type, itemFile, newMetaData);
        logger.info("Update successful!");
    }
};