import { ipcRenderer } from "electron";
import { CLASSES, FILE_EXTENSIONS, IPC_CHANNELS, PLAYER_PATH_STORAGE_KEY, STORAGE_KEYS } from "../../../constants";
import { VALID_EXTERNAL_PLAYERS, type ExternalPlayer, type PlayerPaths } from "../../../interfaces/ExternalPlayerTypes";
import DiscordPresence from "../../../core/DiscordPresence";
import Updater from "../../../core/Updater";
import Helpers from "../../../utils/Helpers";
import { shouldIncludePreviewUpdates } from "../../../utils/version";
import { getLogger } from "../../../utils/logger";
import { discordTracker } from "../discordTracker";
import { getExternalPlayerChoice, setExternalPlayerChoice } from "../externalPlayerChoice";
import { isTrustedUserEvent } from "../../utils/trustedEvents";
import { getTransparencyStatus, setTransparencyStatusCache } from "../titleBar";
import { gpuRendererAPI } from "../../api/gpuRenderer";
import { externalPlayerAPI } from "../../api/externalPlayer";
import { alertAPI } from "../../api/alert";
import { controllerEngine } from "../controller/controllerEngine";
import { loadControllerConfig } from "../controller/controllerConfig";
import { setAutoPreloadPrefsState } from "../player/nextEpisodePreloader";
import { createButton, createSelectOption, createSliderOption, createToggleOption, updateSliderProgress } from "../../../components/ui-controls/uiControls";
import { settingsBuilder } from "./settingsBuilder";

const logger = getLogger("GeneralSettings");
let zoomListenerBound = false;

const BACKUP_STORAGE_KEYS: readonly string[] = [
    STORAGE_KEYS.ENABLED_PLUGINS,
    STORAGE_KEYS.CURRENT_THEME,
    STORAGE_KEYS.DISCORD_RPC,
    STORAGE_KEYS.CHECK_UPDATES_ON_STARTUP,
    STORAGE_KEYS.AUTO_DOWNLOAD_UPDATES,
    STORAGE_KEYS.INCLUDE_PREVIEW_UPDATES,
    STORAGE_KEYS.AUTOKILL_SERVICE,
    STORAGE_KEYS.EXTERNAL_PLAYER,
    STORAGE_KEYS.CLOSE_TO_TRAY,
    STORAGE_KEYS.LIST_COLUMNS,
    STORAGE_KEYS.LIST_WIDTH,
    STORAGE_KEYS.CLOSE_VIDEO_ACTION,
    STORAGE_KEYS.CONTROLLER_CONFIG,
];

function showToast(id: string, title: string, message: string, status: "success" | "fail" | "info"): void {
    void Helpers.createToast(id, title, message, status, 4000);
}

async function collectBackupPayload(): Promise<{ localStorage: Record<string, string>; pluginSettings: Record<string, unknown> }> {
    const ls: Record<string, string> = {};
    const pluginSettings: Record<string, unknown> = {};

    try {
        for (const key of BACKUP_STORAGE_KEYS) {
            const val = localStorage.getItem(key);
            if (val !== null) {
                ls[key] = val;
            }
        }
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key || !key.startsWith("plugin_setting:")) continue;
            const raw = localStorage.getItem(key);
            if (raw === null) continue;
            try {
                pluginSettings[key] = JSON.parse(raw);
            } catch {
                pluginSettings[key] = raw;
            }
        }
    } catch (err) {
        logger.warn(`Failed to collect localStorage settings for export: ${err}`);
    }

    const savedExternalPlayer = await externalPlayerAPI.getExternalPlayer().catch(() => null);
    if (savedExternalPlayer) {
        ls[STORAGE_KEYS.EXTERNAL_PLAYER] = savedExternalPlayer;
    }

    const playerPaths = await externalPlayerAPI.getCustomPlayerPaths();
    for (const [player, savedPath] of Object.entries(playerPaths)) {
        const storageKey = PLAYER_PATH_STORAGE_KEY[player];
        const path = savedPath ?? localStorage.getItem(storageKey);
        if (path) ls[storageKey] = path;
    }

    return { localStorage: ls, pluginSettings };
}

function isSafeThemeFileName(value: string): boolean {
    if (value === "Default") return true;
    return (
        value.endsWith(FILE_EXTENSIONS.THEME) &&
        !value.includes("\0") &&
        !value.includes("/") &&
        !value.includes("\\") &&
        !value.includes("..")
    );
}

function syncToggleElement(id: string, checked: boolean): void {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle(CLASSES.CHECKED, checked);
    el.setAttribute("aria-checked", checked ? "true" : "false");
}

async function applyImportedPayload(
    importedLs: Record<string, unknown> | null | undefined,
    importedPluginSettings: Record<string, unknown> | null | undefined,
    importedAppSettings: Record<string, unknown> | null | undefined
): Promise<void> {
    const allowedKeys = new Set(BACKUP_STORAGE_KEYS);

    if (importedLs && typeof importedLs === "object") {
        // Paths omitted from the backup are cleared so stale ones do not linger; new ones need confirmation
        for (const [player, pathKey] of Object.entries(PLAYER_PATH_STORAGE_KEY)) {
            const path = importedLs[pathKey];
            const result = await externalPlayerAPI.setCustomPlayerPath(player, typeof path === "string" ? path : "");
            if (result.status === "invalid") logger.warn(`Skipped the imported ${player} path: not a usable player.`);
            try { localStorage.removeItem(pathKey); } catch { /* ignore */ }
        }

        for (const [key, value] of Object.entries(importedLs)) {
            if (!allowedKeys.has(key) || typeof value !== "string") continue;
            if (key === STORAGE_KEYS.EXTERNAL_PLAYER) {
                if ((VALID_EXTERNAL_PLAYERS as readonly string[]).includes(value)) {
                    const extVal = value as ExternalPlayer;
                    const res = await externalPlayerAPI.setExternalPlayer(extVal, { confirm: extVal !== "disabled" });
                    setExternalPlayerChoice(res.player);
                }
                continue;
            }
            if (key === STORAGE_KEYS.ENABLED_PLUGINS) {
                try {
                    const parsed = JSON.parse(value);
                    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) continue;
                } catch {
                    continue;
                }
            }
            if (key === STORAGE_KEYS.CURRENT_THEME && !isSafeThemeFileName(value)) {
                continue;
            }
            try {
                localStorage.setItem(key, value);
            } catch {
                // ignore storage errors
            }
        }

        // Sync main-process flags for settings that also persist outside localStorage (legacy backups without appSettings)
        if (typeof importedLs[STORAGE_KEYS.CLOSE_TO_TRAY] === "string" && typeof importedAppSettings?.closeToTray !== "boolean") {
            const enabled = importedLs[STORAGE_KEYS.CLOSE_TO_TRAY] === "true";
            ipcRenderer.send(IPC_CHANNELS.SET_CLOSE_TO_TRAY, enabled);
        }
        if (typeof importedLs[STORAGE_KEYS.AUTOKILL_SERVICE] === "string" && typeof importedAppSettings?.autokillService !== "boolean") {
            const enabled = importedLs[STORAGE_KEYS.AUTOKILL_SERVICE] !== "false";
            ipcRenderer.send(IPC_CHANNELS.SET_AUTOKILL_SERVICE, enabled);
        }
    }

    if (importedAppSettings && typeof importedAppSettings === "object") {
        if (typeof importedAppSettings.closeToTray === "boolean") {
            try { localStorage.setItem(STORAGE_KEYS.CLOSE_TO_TRAY, importedAppSettings.closeToTray ? "true" : "false"); } catch { /* ignore */ }
        }
        if (typeof importedAppSettings.autokillService === "boolean") {
            try { localStorage.setItem(STORAGE_KEYS.AUTOKILL_SERVICE, importedAppSettings.autokillService ? "true" : "false"); } catch { /* ignore */ }
        }
        if (typeof importedAppSettings.transparency === "boolean") {
            setTransparencyStatusCache(importedAppSettings.transparency);
        }
        if (importedAppSettings.autoPreload && typeof importedAppSettings.autoPreload === "object") {
            setAutoPreloadPrefsState(importedAppSettings.autoPreload);
        }
    }

    if (importedPluginSettings && typeof importedPluginSettings === "object") {
        for (const [key, value] of Object.entries(importedPluginSettings)) {
            if (!key.startsWith("plugin_setting:")) continue;
            const serialized = typeof value === "string" ? value : JSON.stringify(value);
            try {
                localStorage.setItem(key, serialized);
            } catch {
                // ignore quota/storage errors
            }
        }
    }

    // Apply live runtime state and refresh currently rendered settings UI
    const discordEnabled = localStorage.getItem(STORAGE_KEYS.DISCORD_RPC) === "true";
    syncToggleElement("discordrichpresence", discordEnabled);
    if (discordEnabled) {
        DiscordPresence.start();
        discordTracker.init();
    } else {
        discordTracker.stop();
        DiscordPresence.stop();
    }

    syncToggleElement("closeToTray", localStorage.getItem(STORAGE_KEYS.CLOSE_TO_TRAY) !== "false");
    syncToggleElement("autokillService", localStorage.getItem(STORAGE_KEYS.AUTOKILL_SERVICE) !== "false");
    syncToggleElement("checkForUpdatesOnStartup", localStorage.getItem(STORAGE_KEYS.CHECK_UPDATES_ON_STARTUP) === "true");
    syncToggleElement("autoDownloadUpdates", localStorage.getItem(STORAGE_KEYS.AUTO_DOWNLOAD_UPDATES) === "true");
    syncToggleElement(
        "includePreviewUpdates",
        shouldIncludePreviewUpdates(localStorage.getItem(STORAGE_KEYS.INCLUDE_PREVIEW_UPDATES), Updater.getCurrentVersion())
    );
    if (typeof importedAppSettings?.transparency === "boolean") {
        syncToggleElement("enableTransparentThemes", importedAppSettings.transparency);
    }
    if (typeof importedAppSettings?.hardwareAcceleration === "boolean") {
        syncToggleElement("hardwareAcceleration", importedAppSettings.hardwareAcceleration);
    }
    if (typeof importedAppSettings?.interfaceZoom === "number" && Number.isFinite(importedAppSettings.interfaceZoom)) {
        const zoomInput = document.getElementById("interfaceZoomSlider") as HTMLInputElement | null;
        const zoomValEl = document.getElementById("interfaceZoomSlider-value");
        const rounded = Math.round(importedAppSettings.interfaceZoom);
        if (zoomInput) {
            zoomInput.value = String(rounded);
            updateSliderProgress(zoomInput);
        }
        if (zoomValEl) zoomValEl.textContent = `${rounded}%`;
    }

    const extPlayer = getExternalPlayerChoice()
        ?? (await externalPlayerAPI.getExternalPlayer().catch(() => null))
        ?? "disabled";
    const dropdown = document.getElementById("external-player-dropdown") as HTMLSelectElement | null;
    if (dropdown) dropdown.value = extPlayer;
    const customPaths = await externalPlayerAPI.getCustomPlayerPaths();
    const pathBindings: Array<[string, string, keyof typeof customPaths]> = [
        ["vlc-path-option", "external-player-vlc-path", "vlc"],
        ["mpv-path-option", "external-player-mpv-path", "mpv"],
        ["potplayer-path-option", "external-player-potplayer-path", "potplayer"],
    ];
    for (const [rowId, inputId, name] of pathBindings) {
        const row = document.getElementById(rowId);
        if (row) row.style.display = extPlayer === name ? "" : "none";
        const input = document.getElementById(inputId) as HTMLInputElement | null;
        if (input) input.value = customPaths[name] ?? "";
    }

    // The main process has already saved the imported player settings
    settingsBuilder.rebuildCategory("player");
    settingsBuilder.reloadListLayout();
    void controllerEngine.updateConfig(loadControllerConfig()).catch(() => {
        // ignore controller reload errors
    }).then(() => settingsBuilder.rebuildCategory("controller"));
}

async function exportEnhancedSetup(): Promise<void> {
    const payload = await collectBackupPayload();
    const result = await ipcRenderer.invoke(IPC_CHANNELS.EXPORT_SETTINGS, payload) as {
        ok: boolean;
        cancelled?: boolean;
        path?: string;
        error?: string;
    };

    if (result?.ok) {
        showToast(
            "settings-export",
            "Setup Exported",
            `Saved setup to ${result.path || "settings file"}.`,
            "success"
        );
    } else if (!result?.cancelled) {
        showToast(
            "settings-export-err",
            "Export Failed",
            result?.error || "Could not export settings.",
            "fail"
        );
    }
}

async function importEnhancedSetup(): Promise<void> {
    const result = await ipcRenderer.invoke(IPC_CHANNELS.IMPORT_SETTINGS) as {
        ok: boolean;
        cancelled?: boolean;
        error?: string;
        localStorage?: Record<string, unknown> | null;
        pluginSettings?: Record<string, unknown> | null;
        appSettings?: Record<string, unknown> | null;
    };

    if (result?.ok) {
        await applyImportedPayload(result.localStorage, result.pluginSettings, result.appSettings);
        showToast(
            "settings-import",
            "Setup Imported",
            "Settings imported successfully. Restart if you changed the theme, transparency, hardware acceleration, video player, or plugins.",
            "success"
        );
    } else if (!result?.cancelled) {
        showToast(
            "settings-import-err",
            "Import Failed",
            result?.error || "Could not import settings.",
            "fail"
        );
    }
}

export function buildGeneralCategoryContent(category: HTMLElement): void {
    const discordRpcInitial = localStorage.getItem(STORAGE_KEYS.DISCORD_RPC) === "true";
    const storedExternalPlayer = localStorage.getItem(STORAGE_KEYS.EXTERNAL_PLAYER);
    const validStoredExternalPlayer: ExternalPlayer =
        storedExternalPlayer && (VALID_EXTERNAL_PLAYERS as readonly string[]).includes(storedExternalPlayer)
            ? (storedExternalPlayer as ExternalPlayer)
            : "disabled";
    const currentExternalPlayer = getExternalPlayerChoice() ?? validStoredExternalPlayer;
    let userChangedExternalPlayer = false;

    // Discord Rich Presence
    const { row: discordRow } = createToggleOption({
        id: "discordrichpresence",
        label: "Discord Rich Presence",
        description: "Show what you are watching on your Discord profile.",
        checked: discordRpcInitial,
        onChange: (isChecked) => {
            logger.info(`Discord Rich Presence toggled ${isChecked ? "ON" : "OFF"}`);
            if (isChecked) {
                localStorage.setItem(STORAGE_KEYS.DISCORD_RPC, "true");
                DiscordPresence.start();
                discordTracker.init();
            } else {
                localStorage.setItem(STORAGE_KEYS.DISCORD_RPC, "false");
                discordTracker.stop();
                DiscordPresence.stop();
            }
        },
    });
    category.appendChild(discordRow);

    // Close to system tray
    const { row: trayRow, setChecked: setTrayChecked } = createToggleOption({
        id: "closeToTray",
        label: "Close to system tray",
        description: "When enabled, clicking the close (X) button minimizes Stremio Enhanced to the system tray instead of exiting. Disable to fully close the app.",
        checked: localStorage.getItem(STORAGE_KEYS.CLOSE_TO_TRAY) !== "false",
        onChange: (isChecked) => {
            logger.info(`Close to system tray toggled ${isChecked ? "ON" : "OFF"}`);
            localStorage.setItem(STORAGE_KEYS.CLOSE_TO_TRAY, isChecked ? "true" : "false");
            ipcRenderer.send(IPC_CHANNELS.SET_CLOSE_TO_TRAY, isChecked);
        },
    });
    category.appendChild(trayRow);

    // Window transparency
    const { row: transparencyRow, setChecked: setTransparencyChecked } = createToggleOption({
        id: "enableTransparentThemes",
        label: "Window transparency",
        description: "Required for themes that support window transparency. Experimental and uses more resources (requires restart).",
        checked: false,
        onChange: (isChecked) => {
            logger.info(`Enable transparency toggled ${isChecked ? "ON" : "OFF"}`);
            setTransparencyStatusCache(isChecked);
            ipcRenderer.send(IPC_CHANNELS.SET_TRANSPARENCY, isChecked);
        },
    });
    category.appendChild(transparencyRow);

    // Hardware Acceleration
    const { row: hwAccelRow, setChecked: setHwAccelChecked } = createToggleOption({
        id: "hardwareAcceleration",
        label: "Hardware Acceleration",
        description: "Uses GPU acceleration for the UI and zero-copy embedded MPV playback. Disable only if you experience GPU driver issues or black screens (requires restart).",
        checked: true,
        onChange: async (isChecked) => {
            logger.info(`Hardware acceleration toggled ${isChecked ? "ON" : "OFF"}`);
            await gpuRendererAPI.setHardwareAcceleration(isChecked);
            await alertAPI.showAlert(
                "info",
                "Restart Required",
                "Your hardware acceleration setting has been saved. Please restart Stremio Enhanced to apply the changes.",
                ["OK"]
            );
        },
    });
    category.appendChild(hwAccelRow);

    // Interface Zoom (fine-grained 5% control, synced with Ctrl + =/-/0 and persisted across restarts)
    const syncZoomSliderUI = (percent: number) => {
        const rounded = Math.max(50, Math.min(200, Math.round(percent)));
        const sliderEl = document.getElementById("interfaceZoomSlider") as HTMLInputElement | null;
        const valEl = document.getElementById("interfaceZoomSlider-value");
        if (sliderEl) {
            sliderEl.value = String(rounded);
            updateSliderProgress(sliderEl);
        }
        if (valEl) valEl.textContent = `${rounded}%`;
    };

    const interfaceZoomRow = createSliderOption({
        id: "interfaceZoomSlider",
        label: "Interface Zoom",
        description: "Fine-tune UI zoom in 5% steps (50%–200%). Use Ctrl + = / - for 10% steps or Ctrl + 0 to reset. Persists across restarts.",
        min: 50,
        max: 200,
        step: 5,
        value: 100,
        formatValue: (v) => `${Math.round(v)}%`,
        commitOnRelease: true,
        onChange: (val) => {
            void ipcRenderer.invoke(IPC_CHANNELS.SET_INTERFACE_ZOOM, Math.round(val));
        },
    });
    const resetZoomBtn = createButton({
        id: "resetInterfaceZoomBtn",
        label: "Reset",
        title: "Reset Interface Zoom to 100%",
        onClick: () => {
            syncZoomSliderUI(100);
            void ipcRenderer.invoke(IPC_CHANNELS.SET_INTERFACE_ZOOM, 100);
        },
    });
    interfaceZoomRow.querySelector(".enhanced-slider-wrap")?.appendChild(resetZoomBtn);
    category.appendChild(interfaceZoomRow);

    if (!zoomListenerBound) {
        zoomListenerBound = true;
        ipcRenderer.on(IPC_CHANNELS.INTERFACE_ZOOM_CHANGED, (_event, percent: number) => {
            if (typeof percent === "number" && Number.isFinite(percent)) {
                syncZoomSliderUI(percent);
            }
        });
    }

    // External Player
    const { row: externalPlayerOption, select: dropdown } = createSelectOption({
        id: "external-player-dropdown",
        dataKey: "externalPlayer",
        label: "External Player",
        description: "When enabled, streams will open in the selected external player instead of the built-in player.",
        value: currentExternalPlayer,
        options: [
            { value: "disabled", label: "Disabled (Default)" },
            { value: "vlc", label: "VLC" },
            { value: "mpv", label: "MPV" },
            { value: "potplayer", label: "PotPlayer" },
        ],
    });
    category.appendChild(externalPlayerOption);

    const createPathOption = (
        rowId: string,
        inputId: string,
        label: string,
        player: keyof PlayerPaths,
        visible: boolean
    ): HTMLElement => {
        const opt = document.createElement("div");
        opt.id = rowId;
        opt.className = CLASSES.OPTION;
        opt.style.display = visible ? "" : "none";
        opt.innerHTML = `
            <div class="enhanced-option-heading">
                <div class="enhanced-option-label">${Helpers.escapeHtml(label)}</div>
            </div>
            <div class="enhanced-option-input-group">
                <input type="text" id="${inputId}" class="enhanced-text-input"
                    placeholder="Auto-detect (leave empty)" spellcheck="false" autocomplete="off" />
            </div>
        `;
        const input = opt.querySelector<HTMLInputElement>(`#${inputId}`)!;
        const legacyKey = PLAYER_PATH_STORAGE_KEY[player];
        const showSavedPath = async () => {
            const saved = await externalPlayerAPI.getCustomPlayerPaths();
            // A path from an older version is confirmed the next time the player is used
            input.value = saved[player] ?? localStorage.getItem(legacyKey) ?? "";
        };
        void showSavedPath().catch((err) => logger.error(`Failed to read the ${player} path: ${err}`));
        input.addEventListener("change", async (e) => {
            if (!isTrustedUserEvent(e)) return;
            const result = await externalPlayerAPI.setCustomPlayerPath(player, input.value);
            if (result.status === "saved") {
                localStorage.removeItem(legacyKey);
            } else if (result.status === "invalid") {
                showToast(
                    "external-player-path-err",
                    "Invalid Player Path",
                    "Choose an existing VLC, mpv or PotPlayer program on this computer. Network paths are not supported.",
                    "fail"
                );
            }
            await showSavedPath();
        });
        return opt;
    };

    const vlcPathOption = createPathOption(
        "vlc-path-option",
        "external-player-vlc-path",
        "VLC Path (optional)",
        "vlc",
        currentExternalPlayer === "vlc"
    );
    const mpvPathOption = createPathOption(
        "mpv-path-option",
        "external-player-mpv-path",
        "MPV Path (optional)",
        "mpv",
        currentExternalPlayer === "mpv"
    );
    const potplayerPathOption = createPathOption(
        "potplayer-path-option",
        "external-player-potplayer-path",
        "PotPlayer Path (optional)",
        "potplayer",
        currentExternalPlayer === "potplayer"
    );

    category.appendChild(vlcPathOption);
    category.appendChild(mpvPathOption);
    category.appendChild(potplayerPathOption);

    dropdown.value = currentExternalPlayer;
    dropdown.addEventListener("change", async (e) => {
            if (!isTrustedUserEvent(e)) return;
            const requestedValue = dropdown.value;
            if (!(VALID_EXTERNAL_PLAYERS as readonly string[]).includes(requestedValue)) return;

            userChangedExternalPlayer = true;
            const saved = await externalPlayerAPI.setExternalPlayer(requestedValue as ExternalPlayer);
            const selectedValue = saved.player;
            setExternalPlayerChoice(selectedValue);
            dropdown.value = selectedValue;
            logger.info(`External player set to: ${selectedValue}`);

            vlcPathOption.style.display = selectedValue === "vlc" ? "" : "none";
            mpvPathOption.style.display = selectedValue === "mpv" ? "" : "none";
            potplayerPathOption.style.display = selectedValue === "potplayer" ? "" : "none";

            if (selectedValue !== "disabled") {
                const customPaths = await externalPlayerAPI.getCustomPlayerPaths();
                const customPath = customPaths[selectedValue as keyof typeof customPaths]
                    ?? localStorage.getItem(PLAYER_PATH_STORAGE_KEY[selectedValue]);
                if (!customPath) {
                    const paths = await externalPlayerAPI.getExternalPlayerPaths();
                    const playerPath = paths[selectedValue as keyof typeof paths];
                    if (!playerPath) {
                        await alertAPI.showAlert(
                            "warning",
                            "Player Not Found",
                            `${selectedValue.toUpperCase()} was not found on your system. You can set a custom path to the player executable below.`,
                            ["OK"]
                        );
                    }
                }
            }
    });

    // Backup & Restore (from stremio-shell-ng General section)
    const backupOption = document.createElement("div");
    backupOption.className = CLASSES.OPTION;

    const backupHeading = document.createElement("div");
    backupHeading.className = "enhanced-option-heading";
    const backupLabel = document.createElement("div");
    backupLabel.className = "enhanced-option-label";
    backupLabel.textContent = "Backup & Restore";
    const backupDesc = document.createElement("div");
    backupDesc.className = "enhanced-option-description";
    backupDesc.textContent = "Export or import Stremio Enhanced settings along with saved plugin settings.";
    backupHeading.appendChild(backupLabel);
    backupHeading.appendChild(backupDesc);

    const backupContent = document.createElement("div");
    backupContent.className = CLASSES.CONTENT;

    const exportBtn = createButton({
        id: "exportsettingsBtn",
        label: "Export Setup",
        onClick: () => { void exportEnhancedSetup(); },
    });
    const importBtn = createButton({
        id: "importsettingsBtn",
        label: "Import Setup",
        onClick: () => { void importEnhancedSetup(); },
    });

    backupContent.appendChild(exportBtn);
    backupContent.appendChild(importBtn);
    backupOption.appendChild(backupHeading);
    backupOption.appendChild(backupContent);
    category.appendChild(backupOption);

    // Sync async main-process states
    Promise.all([
        ipcRenderer.invoke(IPC_CHANNELS.GET_CLOSE_TO_TRAY).catch(() => true),
        getTransparencyStatus().catch(() => false),
        gpuRendererAPI.getHardwareAcceleration().catch(() => true),
        ipcRenderer.invoke(IPC_CHANNELS.GET_INTERFACE_ZOOM).catch(() => 100),
        externalPlayerAPI.getExternalPlayer().catch(() => null),
    ]).then(([closeToTray, transparencyEnabled, hwAccelEnabled, zoomPercent, savedExternalPlayer]) => {
        setTrayChecked(Boolean(closeToTray));
        setTransparencyChecked(Boolean(transparencyEnabled));
        setHwAccelChecked(Boolean(hwAccelEnabled));
        if (typeof zoomPercent === "number" && Number.isFinite(zoomPercent)) {
            syncZoomSliderUI(zoomPercent);
        }
        if (savedExternalPlayer && !userChangedExternalPlayer) {
            setExternalPlayerChoice(savedExternalPlayer);
            dropdown.value = savedExternalPlayer;
            vlcPathOption.style.display = savedExternalPlayer === "vlc" ? "" : "none";
            mpvPathOption.style.display = savedExternalPlayer === "mpv" ? "" : "none";
            potplayerPathOption.style.display = savedExternalPlayer === "potplayer" ? "" : "none";
        }
    }).catch(() => {});
}
