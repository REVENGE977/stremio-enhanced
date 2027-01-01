import { randomBytes } from "crypto";
import { contextBridge, ipcRenderer, shell } from "electron";
import ModManager from "../../../core/ModManager";
import { settingsBuilder } from "../settings/settingsBuilder";
import Properties from "../../../core/Properties";
import { getLogger } from "../../../utils/logger";
import { STORAGE_KEYS, SELECTORS, CLASSES, FILE_EXTENSIONS } from "../../../constants";
import { settingsAPI } from "../../api/settings";
import { installPluginRuntime, type PluginRuntimeControls } from "./pluginRuntime";
import { registerPluginClaim, revokePluginClaim } from "./pluginScopeBridge";
import { openPluginSettingsModal } from "../../../components/plugin-settings-modal/pluginSettingsModal";
import { isTrustedUserEvent } from "../../utils/trustedEvents";

const logger = getLogger("ModController");

/** The plugins that are running, with the ID each one has in the plugin runtime. */
const runningPlugins = new Map<string, number>();
let lastPluginId = 0;
/** Null if it couldn't be installed, and undefined until the first plugin starts. */
let runtime: PluginRuntimeControls | null | undefined;

/** The files that the controls on the cards are for. Plugins can change the names and IDs in the page, but not these. */
const pluginToggles = new WeakMap<Element, string>();
const pluginSettingsButtons = new WeakMap<Element, string>();

/** Runs a plugin in the page itself. Plugins can't be reached from the preload script. */
function runInPage(code: string, id: string): HTMLScriptElement {
    const script = document.createElement("script");
    script.textContent = code;
    script.id = id;
    document.body.appendChild(script);
    return script;
}

/** Installs the plugin runtime the first time, while there are no plugins yet that could have changed the page. */
function getRuntime(): PluginRuntimeControls | null | undefined {
    if (runtime === undefined) {
        runtime = null;
        try {
            runtime = contextBridge.executeInMainWorld({ func: installPluginRuntime });
        } catch (err) {
            logger.error(`Failed to install the plugin runtime: ${err}`);
        }
    }
    return runtime;
}

function readEnabledPlugins(): string[] {
    try {
        const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.ENABLED_PLUGINS) || "[]");
        return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
        return [];
    }
}

/** Goes by what's really running, because plugins can change how a toggle looks. */
function isTurnedOn(pluginName: string): boolean {
    return runningPlugins.has(pluginName) || readEnabledPlugins().includes(pluginName);
}

function setToggle(toggle: Element, checked: boolean): void {
    toggle.classList.toggle(CLASSES.CHECKED, checked);
    toggle.setAttribute("aria-checked", checked ? "true" : "false");
}

export const modController = {
    /** Remembers which plugin the controls on a card are for. */
    registerPluginCard: (card: ParentNode, pluginName: string): void => {
        const toggle = card.querySelector(".plugin");
        if (toggle) pluginToggles.set(toggle, pluginName);
        const settingsBtn = card.querySelector('[id$="-settings"]');
        if (settingsBtn) pluginSettingsButtons.set(settingsBtn, pluginName);
    },

    /** Returns false if the plugin couldn't be started. */
    loadPlugin: (pluginName: string): boolean => {
        if (runningPlugins.has(pluginName)) return true;

        const pluginContent = ModManager.getPluginContent(pluginName);
        if (!pluginContent) {
            logger.error(`Plugin file not found or empty: ${pluginName}`);
            return false;
        }

        const pluginBaseName = pluginName.split(FILE_EXTENSIONS.PLUGIN)[0];
        const pluginNameJson = JSON.stringify(pluginName);

        const controls = getRuntime();
        if (!controls) {
            logger.error(`Can't start ${pluginName} without the plugin runtime.`);
            return false;
        }

        // The script below is in the page, where other plugins can read it, so both of these only work once.
        const pluginId = ++lastPluginId;
        const startToken = randomBytes(24).toString("hex");
        controls.allowStart(pluginId, startToken);
        const claimToken = registerPluginClaim(pluginBaseName);

        const scopedScript = `
        (function() {
            // This has to come first. Another plugin could have replaced any of the page's own functions to get the token.
            const _scoped = window.__stremioEnhancedClaimPluginApi(${JSON.stringify(claimToken)});
            if (!_scoped) throw new Error("This plugin's API was already claimed");
            const _scope = window.__stremioEnhancedPlugins.start(${JSON.stringify(startToken)});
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
                logger: { ..._scoped.logger },
                getSetting: _scoped.getSetting,
                getSettings: _scoped.getSettings,
                saveSetting: _scoped.saveSetting,
                getDataSettings: _scoped.getDataSettings,
                saveDataSetting: _scoped.saveDataSetting,
                registerSettings: async (schema) => _scope.isActive() && _scoped.registerSettings(schema),
                clearRegisteredSettings: _scoped.clearRegisteredSettings,
                onSettingsSaved: (callback) => {
                    if (!_scope.isActive()) return;
                    _scoped.onSettingsSaved((settings) => {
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
                showPrompt: _scoped.showPrompt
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
        let script: HTMLScriptElement | null = null;
        try {
            script = runInPage(scopedScript, pluginName);
        } catch (err) {
            logger.error(`Failed to run ${pluginName}: ${err}`);
        }
        // The script has already run. If it didn't get this far, it has a syntax error or another plugin got in its way.
        const wasClaimed = !revokePluginClaim(claimToken);
        if (!wasClaimed || !controls.hasStarted(pluginId)) {
            logger.error(`${pluginName} couldn't be started. Check it for syntax errors.`);
            runningPlugins.delete(pluginName);
            controls.stop(pluginId);
            script?.remove();
            return false;
        }

        const enabledPlugins = readEnabledPlugins();
        if (!enabledPlugins.includes(pluginName)) {
            enabledPlugins.push(pluginName);
            localStorage.setItem(STORAGE_KEYS.ENABLED_PLUGINS, JSON.stringify(enabledPlugins));
        }
        logger.info(`Plugin ${pluginName} loaded!`);
        return true;
    },
    
    /** Turns a plugin off and undoes what it did to the page. */
    unloadPlugin: (pluginName: string): void => {
        const scriptEl = document.getElementById(pluginName);
        if (scriptEl?.tagName === "SCRIPT") scriptEl.remove();

        const pluginId = runningPlugins.get(pluginName);
        if (pluginId !== undefined) {
            runningPlugins.delete(pluginName);
            if (runtime?.stop(pluginId) !== true) {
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

        const handleToggle = (e: Event) => {
            if (!isTrustedUserEvent(e)) return;
            const checkbox = (e.target as HTMLElement).closest(".plugin");
            if (!checkbox) return;

            const pluginName = pluginToggles.get(checkbox);
            if (!pluginName) return;

            if (isTurnedOn(pluginName)) {
                setToggle(checkbox, false);
                modController.unloadPlugin(pluginName);
            } else {
                setToggle(checkbox, modController.loadPlugin(pluginName));
            }
        };

        container.addEventListener("click", handleToggle);
        container.addEventListener("keydown", (e: KeyboardEvent) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            if (!isTrustedUserEvent(e)) return;
            if (!(e.target as HTMLElement).closest(".plugin")) return;
            e.preventDefault();
            handleToggle(e);
        });
    },

    bindPluginOptionsListeners: (): void => {
        const container = document.querySelector<HTMLElement>(SELECTORS.PLUGINS_CATEGORY);
        if (!container || container.dataset.enhancedPluginOptionsBound === "true") return;
        container.dataset.enhancedPluginOptionsBound = "true";

        const handleOpen = async (e: Event) => {
            if (!isTrustedUserEvent(e)) return;
            const target = e.target as HTMLElement;
            const settingsBtn = target.closest<HTMLElement>('[id$="-settings"]');

            if (settingsBtn) {
                const pluginName = pluginSettingsButtons.get(settingsBtn);
                if (!pluginName) return;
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
        };

        container.addEventListener("click", (e) => { void handleOpen(e); });
        container.addEventListener("keydown", (e: KeyboardEvent) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            if (!isTrustedUserEvent(e)) return;
            if (!(e.target as HTMLElement).closest('[id$="-settings"]')) return;
            e.preventDefault();
            void handleOpen(e);
        });
    },

    bindFolderButtons: (): void => {
        const themesBtn = document.getElementById("openthemesfolderBtn");
        if (themesBtn && themesBtn.dataset.enhancedBound !== "true") {
            themesBtn.dataset.enhancedBound = "true";
            themesBtn.addEventListener("click", (e) => {
                if (!isTrustedUserEvent(e)) return;
                ModManager.openFolder(Properties.themesPath);
            });
        }

        const pluginsBtn = document.getElementById("openpluginsfolderBtn");
        if (pluginsBtn && pluginsBtn.dataset.enhancedBound !== "true") {
            pluginsBtn.dataset.enhancedBound = "true";
            pluginsBtn.addEventListener("click", (e) => {
                if (!isTrustedUserEvent(e)) return;
                ModManager.openFolder(Properties.pluginsPath);
            });
        }
    },

    bindToggleAllPluginsButton: (): void => {
        const toggleAllBtn = document.getElementById("toggleallpluginsBtn");
        if (!toggleAllBtn || toggleAllBtn.dataset.enhancedBound === "true") return;
        toggleAllBtn.dataset.enhancedBound = "true";

        toggleAllBtn.addEventListener("click", (e) => {
            if (!isTrustedUserEvent(e)) return;
            const pluginCheckboxes = document.getElementsByClassName("plugin") as HTMLCollectionOf<HTMLElement>;
            const shouldEnableAll = readEnabledPlugins().length === 0;

            for (let i = 0; i < pluginCheckboxes.length; i++) {
                const pluginName = pluginToggles.get(pluginCheckboxes[i]);
                if (!pluginName) continue;

                if (shouldEnableAll) {
                    setToggle(pluginCheckboxes[i], modController.loadPlugin(pluginName));
                } else if (isTurnedOn(pluginName)) {
                    setToggle(pluginCheckboxes[i], false);
                    modController.unloadPlugin(pluginName);
                }
            }
        });
    },
        
    checkForItemUpdatesUI: async (itemFile: string, card: ParentNode): Promise<void> => {
        const updateButton = card.querySelector<HTMLElement>('[id$="-update"]');
        if (!updateButton) return;
        const updateData = await ModManager.checkUpdateData(itemFile);
        if (!updateData) return;

        const type = itemFile.endsWith(FILE_EXTENSIONS.THEME) ? "theme" : "plugin";

        if (updateData.hasUpdate && updateData.newMetaData && updateData.newContent && updateData.installedMetaData) {
            updateButton.style.display = "flex";
            const runUpdate = async (e: Event) => {
                if (!isTrustedUserEvent(e)) return;
                // Warn about non-registry or unverified updates for plugins
                if (type === "plugin" && !updateData.registryVerified) {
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
            };
            updateButton.addEventListener("click", (e) => { void runUpdate(e); });
            updateButton.addEventListener("keydown", (e: KeyboardEvent) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                if (!isTrustedUserEvent(e)) return;
                e.preventDefault();
                void runUpdate(e);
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