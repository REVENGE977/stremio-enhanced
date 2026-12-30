import { existsSync, readdirSync } from "fs";
import { join } from "path";
import { settingsBuilder } from "./settingsBuilder";
import properties from "../../../core/Properties";
import Helpers from "../../../utils/Helpers";
import logger from "../../../utils/logger";
import ExtractMetaData from "../../../utils/ExtractMetaData";
import { getDefaultThemeTemplate } from "../../../components/default-theme/defaultTheme";
import { STORAGE_KEYS, SELECTORS, FILE_EXTENSIONS } from "../../../constants";
import {
    getThemeIcon,
    getPluginIcon,
    getMarketplaceIcon,
    getPlayerIcon,
    getControllerIcon,
    getGeneralIcon,
    getServerIcon,
    getUpdateIcon,
    getDownloadIcon,
} from "../../../utils/icons";
import { modController } from "../mod/modController";

let isBuilding = false;

function safeList(dir: string, ext: string): string[] {
    if (!existsSync(dir)) return [];
    try {
        return readdirSync(dir).filter((f) => f.endsWith(ext));
    } catch {
        return [];
    }
}

export function checkSettings(): void {
    if (!location.href.includes("#/settings")) return;
    settingsBuilder.updateRoute();
    if (document.getElementById("enhanced")) {
        settingsBuilder.syncNav();
        return;
    }
    if (isBuilding) return;
    isBuilding = true;

    // Wait ONCE for Stremio's settings page container, then build all Enhanced DOM synchronously.
    Helpers.waitForElm(SELECTORS.SETTINGS_PAGE_CONTAINER)
        .then(() => {
            if (!location.href.includes("#/settings")) return;
            if (document.getElementById("enhanced")) {
                settingsBuilder.syncNav();
                settingsBuilder.updateRoute();
                return;
            }

            // Stremio rebuilt its settings page (or this is the first visit): drop anything stale.
            document.getElementById("enhanced")?.closest(".enhanced-page-container")?.remove();
            document.querySelectorAll("[data-enhanced-nav], [data-enhanced-hub-nav]").forEach((el) => el.remove());

            const themesList = safeList(properties.themesPath, FILE_EXTENSIONS.THEME);
            const pluginsList = safeList(properties.pluginsPath, FILE_EXTENSIONS.PLUGIN);

            logger.info("Adding 'Enhanced' sections...");
            settingsBuilder.addSection("enhanced", "Stremio Enhanced");
            settingsBuilder.addNavGroup("Stremio Enhanced", [
                { id: "themes", label: "Themes", icon: getThemeIcon(), summary: "Customize the look and feel" },
                { id: "plugins", label: "Plugins", icon: getPluginIcon(), summary: "Manage installed plugins" },
                { id: "marketplace", label: "Marketplace", icon: getMarketplaceIcon(), summary: "Browse community themes and plugins" },
                { id: "downloads", label: "Downloads", icon: getDownloadIcon(), summary: "Download progress, saved videos, and folder" },
                { id: "player", label: "Player", icon: getPlayerIcon(), summary: "Thumbnails, chapters, shaders, and playback" },
                { id: "controller", label: "Controller", icon: getControllerIcon(), summary: "Gamepad navigation and bindings" },
                { id: "general", label: "General", icon: getGeneralIcon(), summary: "App preferences, external player, and backup" },
                { id: "server", label: "Streaming Server", icon: getServerIcon(), summary: "Local streaming server status and updates" },
                { id: "updates", label: "Client Updates", icon: getUpdateIcon(), summary: "Check for updates and view release notes" },
            ]);
            settingsBuilder.addCategory("Themes", "enhanced", getThemeIcon(), "themes");
            settingsBuilder.addCategory("Plugins", "enhanced", getPluginIcon(), "plugins");
            settingsBuilder.addCategory("Community Marketplace", "enhanced", getMarketplaceIcon(), "marketplace");
            settingsBuilder.addCategory("Downloads", "enhanced", getDownloadIcon(), "downloads");
            settingsBuilder.addCategory("Player", "enhanced", getPlayerIcon(), "player");
            settingsBuilder.addCategory("Controller", "enhanced", getControllerIcon(), "controller");
            settingsBuilder.addCategory("General", "enhanced", getGeneralIcon(), "general");
            settingsBuilder.addCategory("Streaming Server", "enhanced", getServerIcon(), "server");
            settingsBuilder.addCategory("Client Updates", "enhanced", getUpdateIcon(), "updates");

            settingsBuilder.addButton("Open Themes Folder", "openthemesfolderBtn", SELECTORS.THEMES_CATEGORY, "themes");
            settingsBuilder.addButtons(
                [
                    { title: "Open Plugins Folder", id: "openpluginsfolderBtn" },
                    { title: "Toggle All Plugins", id: "toggleallpluginsBtn" },
                ],
                SELECTORS.PLUGINS_CATEGORY,
                "plugins"
            );

            const isCurrentThemeDefault = localStorage.getItem(STORAGE_KEYS.CURRENT_THEME) === "Default";
            const themesListEl = document.getElementById("enhanced-themes-list");
            if (themesListEl) {
                themesListEl.insertAdjacentHTML("afterbegin", getDefaultThemeTemplate(isCurrentThemeDefault));
            } else {
                document
                    .querySelector(SELECTORS.THEMES_CATEGORY)
                    ?.firstElementChild?.insertAdjacentHTML("afterend", getDefaultThemeTemplate(isCurrentThemeDefault));
            }

            themesList.forEach((theme) => {
                const metaData = ExtractMetaData.extractMetadataFromFile(join(properties.themesPath, theme));
                if (metaData && metaData.name.toLowerCase() !== "default") {
                    settingsBuilder.addItem("theme", theme, { ...metaData });
                }
            });

            pluginsList.forEach((plugin) => {
                const metaData = ExtractMetaData.extractMetadataFromFile(join(properties.pluginsPath, plugin));
                if (metaData) {
                    settingsBuilder.addItem("plugin", plugin, { ...metaData });
                }
            });

            modController.bindTogglePluginListener();
            modController.bindPluginOptionsListeners();
            modController.bindFolderButtons();
            modController.bindToggleAllPluginsButton();
        })
        .catch((err) => {
            if (location.href.includes("#/settings")) {
                logger.error("Failed to inject Enhanced settings: " + err);
            }
        })
        .finally(() => {
            isBuilding = false;
        });
}
