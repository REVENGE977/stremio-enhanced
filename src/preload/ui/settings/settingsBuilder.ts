import { shell } from "electron";
import Helpers from "../../../utils/Helpers";
import { MetaData } from "../../../interfaces/MetaData";
import { getPluginItemTemplate } from "../../../components/plugin-item/pluginItem";
import { getThemeItemTemplate } from "../../../components/theme-item/themeItem";
import { createButton } from "../../../components/ui-controls/uiControls";
import { getLogger } from "../../../utils/logger";
import { SELECTORS, CLASSES, STORAGE_KEYS, FILE_EXTENSIONS, ENHANCED_ROUTE } from "../../../constants";
import { settingsAPI } from "../../api/settings";
import { applyThemeAPI } from "../../api/applyTheme";
import { isTrustedUserEvent } from "../../utils/trustedEvents";
import { modController } from "../mod/modController";
import { renderMarketplaceInline } from "../mod/modBrowser";
import { SETTINGS_STYLES, SETTINGS_STYLE_ID } from "./settingsStyles";
import { TWO_COLUMNS_ICON, ONE_COLUMN_ICON, WIDE_LIST_ICON, NARROW_LIST_ICON } from "../../../utils/icons";
import { buildPlayerCategoryContent } from "./playerSettings";
import { buildControllerCategoryContent } from "./controllerSettings";
import { buildGeneralCategoryContent } from "./generalSettings";
import { buildServerCategoryContent } from "./serverSettings";
import { buildDownloadsCategoryContent } from "./downloadsSettings";
import { buildUpdatesCategoryContent } from "./updatesSettings";
import { settingsSearch } from "./settingsSearch";

const logger = getLogger("SettingsBuilder");
/** The themes that the Apply buttons are for. Plugins can change the names in the page, but not these. */
const themeButtons = new WeakMap<Element, string>();

const LIST_LAYOUT_CATEGORIES = new Set(["themes", "plugins", "marketplace"]);

function readListColumns(): "1" | "2" {
    try {
        return localStorage.getItem(STORAGE_KEYS.LIST_COLUMNS) === "1" ? "1" : "2";
    } catch {
        return "2";
    }
}

function readListWidth(): "narrow" | "wide" {
    try {
        return localStorage.getItem(STORAGE_KEYS.LIST_WIDTH) === "wide" ? "wide" : "narrow";
    } catch {
        return "narrow";
    }
}

let listColumns = readListColumns();
let listWidth = readListWidth();

function syncListLayoutUI(activeCategory?: string): void {
    const page = document.getElementById("enhanced");
    if (page) {
        page.setAttribute("data-list-columns", listColumns);
    }

    const current = activeCategory ?? page?.getAttribute("data-show") ?? "";
    const container = document.querySelector(".enhanced-page-container");
    if (container) {
        container.classList.toggle(
            "enhanced-wide-layout",
            listWidth === "wide" && LIST_LAYOUT_CATEGORIES.has(current)
        );
    }

    for (const btn of Array.from(document.querySelectorAll<HTMLElement>(".enhanced-columns-toggle-btn"))) {
        btn.innerHTML = listColumns === "2" ? TWO_COLUMNS_ICON : ONE_COLUMN_ICON;
        const label = listColumns === "2" ? "Switch to 1 column" : "Switch to 2 columns";
        btn.setAttribute("title", label);
        btn.setAttribute("aria-label", label);
        btn.setAttribute("aria-pressed", listColumns === "1" ? "true" : "false");
        btn.classList.toggle("active", listColumns === "1");
    }

    for (const btn of Array.from(document.querySelectorAll<HTMLElement>(".enhanced-width-toggle-btn"))) {
        btn.innerHTML = listWidth === "wide" ? NARROW_LIST_ICON : WIDE_LIST_ICON;
        const label = listWidth === "wide" ? "Switch to narrow list" : "Switch to wide list";
        btn.setAttribute("title", label);
        btn.setAttribute("aria-label", label);
        btn.setAttribute("aria-pressed", listWidth === "wide" ? "true" : "false");
        btn.classList.toggle("active", listWidth === "wide");
    }
}

function createLayoutControls(sectionKey: string): HTMLElement {
    const controls = document.createElement("div");
    controls.className = "enhanced-layout-controls";

    const columnsBtn = createButton({
        id: `enhanced-${sectionKey}-columns-btn`,
        label: "",
        className: "enhanced-columns-toggle-btn enhanced-icon-button",
        onClick: () => {
            listColumns = listColumns === "2" ? "1" : "2";
            try { localStorage.setItem(STORAGE_KEYS.LIST_COLUMNS, listColumns); } catch { /* ignore */ }
            syncListLayoutUI();
        },
    });

    const widthBtn = createButton({
        id: `enhanced-${sectionKey}-width-btn`,
        label: "",
        className: "enhanced-width-toggle-btn enhanced-icon-button",
        onClick: () => {
            listWidth = listWidth === "wide" ? "narrow" : "wide";
            try { localStorage.setItem(STORAGE_KEYS.LIST_WIDTH, listWidth); } catch { /* ignore */ }
            syncListLayoutUI();
        },
    });

    controls.appendChild(columnsBtn);
    controls.appendChild(widthBtn);
    return controls;
}

export interface NavItem {
    id: string;
    label: string;
    icon: string;
    summary?: string;
}

// Stremio's class names carry a build hash ("group-d0WuG") that changes with every Stremio Web
// update, so its elements are found by their stable prefix, and new elements copy the class
// names of Stremio's own ones. That keeps the Enhanced pages looking native after updates.
const classOf = (el: Element | null | undefined): string => el?.getAttribute("class") ?? "";
const joinClasses = (...classes: Array<string | null | undefined>): string =>
    classes.map((c) => c?.trim()).filter(Boolean).join(" ");

let navGroupConfig: { title: string; items: NavItem[] } | null = null;
let navObserver: MutationObserver | null = null;
let observedSettingsContent: Element | null = null;

function createDeveloperFooter(attrName: string, groupClass?: string, labelClass?: string): HTMLElement {
    const group = document.createElement("div");
    if (groupClass) {
        group.className = groupClass;
    }
    group.setAttribute(attrName, "footer");

    const label = document.createElement("div");
    if (labelClass) {
        label.className = labelClass;
    }
    label.appendChild(document.createTextNode("Developed by:"));

    const link = document.createElement("a");
    link.href = "https://github.com/REVENGE977";
    link.target = "_blank";
    link.rel = "noreferrer";
    link.className = "enhanced-nav-footer-link";
    link.textContent = "REVENGE977";
    link.addEventListener("click", (e) => {
        if (!isTrustedUserEvent(e)) return;
        e.preventDefault();
        shell.openExternal("https://github.com/REVENGE977").catch(() => {});
    });

    label.appendChild(link);
    group.appendChild(label);
    return group;
}

function injectDesktopNav(title: string, items: NavItem[]): boolean {
    const nav = document.querySelector(SELECTORS.NAV_MENU);
    if (!nav || nav.querySelector("[data-enhanced-nav]")) return false;

    const groups = Array.from(nav.querySelectorAll(':scope > div[class*="group-"]'));
    const sampleGroup = groups[0];
    const sampleItem = sampleGroup?.querySelector("a");
    if (!sampleGroup || !sampleItem) return false;

    const group = document.createElement("div");
    group.className = classOf(sampleGroup);
    group.setAttribute("data-enhanced-nav", "");

    const label = document.createElement("div");
    label.className = classOf(sampleGroup.firstElementChild);
    label.textContent = title;
    group.appendChild(label);

    const itemClass = Array.from(sampleItem.classList).filter((c) => !c.startsWith("selected-")).join(" ");
    const iconClass = classOf(sampleItem.querySelector("svg"));
    const labelClass = classOf(sampleItem.querySelector("div"));

    for (const item of items) {
        const link = document.createElement("a");
        link.className = itemClass;
        link.href = `${ENHANCED_ROUTE}/${item.id}`;
        link.setAttribute("data-enhanced-item", item.id);
        link.innerHTML = item.icon.replace(`class="icon"`, `class="${iconClass}"`);
        const text = document.createElement("div");
        text.className = labelClass;
        text.textContent = item.label;
        link.appendChild(text);
        group.appendChild(link);
    }

    nav.insertBefore(group, groups[groups.length - 1]);
    nav.appendChild(createDeveloperFooter("data-enhanced-nav", classOf(sampleGroup), classOf(sampleGroup.firstElementChild)));
    return true;
}

function injectHubNav(title: string, items: NavItem[]): boolean {
    const hub = document.querySelector(SELECTORS.SETTINGS_HUB);
    if (!hub || hub.querySelector("[data-enhanced-hub-nav]")) return false;

    const labels = Array.from(hub.querySelectorAll(':scope > div[class*="label-"]'));
    const cards = Array.from(hub.querySelectorAll(':scope > div[class*="card-"]'));
    const sampleLabel = labels[0];
    const sampleCard = cards[0];
    const sampleRow = sampleCard?.querySelector("a");
    if (!sampleLabel || !sampleCard || !sampleRow) return false;

    const label = document.createElement("div");
    label.className = classOf(sampleLabel);
    label.setAttribute("data-enhanced-hub-nav", "label");
    label.textContent = title;

    const card = document.createElement("div");
    card.className = classOf(sampleCard);
    card.setAttribute("data-enhanced-hub-nav", "card");

    const rowClass = Array.from(sampleRow.classList).filter((c) => !c.startsWith("selected-")).join(" ");
    const rowSvgs = Array.from(sampleRow.querySelectorAll("svg"));
    const iconClass = classOf(sampleRow.querySelector('svg[class*="icon-"]') ?? rowSvgs[0]);
    const textContainer = sampleRow.querySelector('div[class*="text-"]');
    const textClass = classOf(textContainer);
    const titleClass = classOf(textContainer?.querySelector('div[class*="title-"]') ?? textContainer?.firstElementChild);
    const summaryClass = classOf(textContainer?.querySelector('div[class*="summary-"]'));
    const sampleChevron =
        sampleRow.querySelector('svg[class*="chevron-"]') ??
        (rowSvgs.length > 1 ? rowSvgs[rowSvgs.length - 1] : null);

    for (const item of items) {
        const link = document.createElement("a");
        link.setAttribute("tabindex", "0");
        link.setAttribute("title", item.label);
        link.className = rowClass;
        link.href = `${ENHANCED_ROUTE}/${item.id}`;
        link.setAttribute("data-enhanced-item", item.id);
        link.innerHTML = item.icon.replace(`class="icon"`, `class="${iconClass}"`);

        const text = document.createElement("div");
        text.className = textClass;
        const titleEl = document.createElement("div");
        titleEl.className = titleClass;
        titleEl.textContent = item.label;
        text.appendChild(titleEl);
        if (item.summary && summaryClass) {
            const summaryEl = document.createElement("div");
            summaryEl.className = summaryClass;
            summaryEl.textContent = item.summary;
            text.appendChild(summaryEl);
        }
        link.appendChild(text);

        if (sampleChevron) {
            link.appendChild(sampleChevron.cloneNode(true));
        }

        card.appendChild(link);
    }

    const insertBeforeEl = labels.length > 0 ? labels[labels.length - 1] : null;
    if (insertBeforeEl && insertBeforeEl.parentElement === hub) {
        hub.insertBefore(label, insertBeforeEl);
        hub.insertBefore(card, insertBeforeEl);
    } else {
        hub.appendChild(label);
        hub.appendChild(card);
    }
    hub.appendChild(createDeveloperFooter("data-enhanced-hub-nav", undefined, classOf(sampleLabel)));
    return true;
}

function observeSettingsNav(content: Element): void {
    if (observedSettingsContent === content && navObserver) return;
    navObserver?.disconnect();
    observedSettingsContent = content;
    navObserver = new MutationObserver(() => {
        if (!observedSettingsContent?.isConnected) {
            navObserver?.disconnect();
            navObserver = null;
            observedSettingsContent = null;
            return;
        }
        settingsBuilder.syncNav();
        settingsSearch.sync(observedSettingsContent);
    });
    settingsSearch.attach(content);
    navObserver.observe(content, { childList: true, subtree: true });
}

// Stremio's "selected" class for sidebar items (also hashed), read from whichever item has it.
function selectedClass(): string {
    for (const item of Array.from(document.querySelectorAll(`${SELECTORS.NAV_MENU} a`))) {
        const found = Array.from(item.classList).find((c) => c.startsWith("selected-"));
        if (found) return found;
    }
    return CLASSES.SELECTED;
}

export const settingsBuilder = {
    /**
     * Add the styles the Enhanced pages need (once).
     */
    injectStyles: (): void => {
        if (document.getElementById(SETTINGS_STYLE_ID)) return;
        const style = document.createElement("style");
        style.id = SETTINGS_STYLE_ID;
        style.textContent = SETTINGS_STYLES;
        document.head.appendChild(style);
    },

    /**
     * Add a page to the settings panel. It lives next to Stremio's own settings page and is
     * shown instead of it while the address is #/settings/enhanced (see updateRoute).
     */
    addSection: (sectionId: string, title: string): void => {
        if (document.getElementById(sectionId)) return;
        const pane = document.querySelector(SELECTORS.SETTINGS_PANE);
        const stremioContainer = document.querySelector(SELECTORS.SETTINGS_PAGE_CONTAINER);
        const stremioPage = document.querySelector(SELECTORS.SETTINGS_PAGE);
        if (!pane || !stremioContainer) return;

        logger.info(`Adding section: ${sectionId} with title: ${title}`);
        settingsBuilder.injectStyles();
        const stremioHead = stremioPage?.querySelector('[class*="head-"]') ?? stremioPage?.firstElementChild;

        const container = document.createElement("div");
        container.className = joinClasses(classOf(stremioContainer), "enhanced-page-container");

        const page = document.createElement("div");
        page.className = joinClasses(classOf(stremioPage), "enhanced-page");
        page.id = sectionId;

        const backLink = document.createElement("a");
        backLink.setAttribute("tabindex", "0");
        backLink.setAttribute("title", "Settings");
        backLink.setAttribute("data-back", "true");
        backLink.className = "enhanced-back-link";
        backLink.href = "#/settings";
        backLink.innerHTML = `<svg class="enhanced-back-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg><div>Settings</div>`;
        page.appendChild(backLink);

        const head = document.createElement("div");
        head.className = joinClasses(classOf(stremioHead), "enhanced-head");
        const heading = document.createElement("h1");
        heading.className = joinClasses(classOf(stremioHead?.querySelector("h1")), "enhanced-title");
        heading.textContent = title;
        head.appendChild(heading);

        page.appendChild(head);
        container.appendChild(page);
        pane.appendChild(container);
        settingsBuilder.updateRoute();
    },

    /**
     * Re-inject the Enhanced navigation group into whichever menu Stremio is currently rendering
     * (the desktop sidebar <nav> on wide viewports, or the mobile hub on narrow viewports).
     */
    syncNav: (): void => {
        if (!navGroupConfig) return;
        const content = document.querySelector(SELECTORS.SETTINGS_CONTENT);
        if (content) {
            observeSettingsNav(content);
        }
        const injectedDesktop = injectDesktopNav(navGroupConfig.title, navGroupConfig.items);
        const injectedHub = injectHubNav(navGroupConfig.title, navGroupConfig.items);
        if (injectedDesktop || injectedHub) {
            settingsBuilder.updateRoute();
        }
    },

    /**
     * Add a group of links to the settings menu (both the desktop sidebar <nav> and the narrow
     * viewport hub menu), like Stremio's "Preferences" or "Help" groups.
     * Each item opens #/settings/enhanced/<id>. It goes above the last group ("Help").
     */
    addNavGroup: (title: string, items: NavItem[]): void => {
        navGroupConfig = { title, items };
        settingsSearch.setNavSummaries(items.map(({ id, label, summary }) => ({ id, label, summary })));
        const content = document.querySelector(SELECTORS.SETTINGS_CONTENT);
        if (content) {
            observeSettingsNav(content);
            settingsBuilder.syncNav();
            settingsSearch.sync(content);
        }
    },

    /**
     * Show the Enhanced page (and highlight its sidebar item) while the address is
     * #/settings/enhanced[/<id>]; otherwise leave Stremio's own page alone.
     */
    updateRoute: (): void => {
        const applyRouteState = (): boolean => {
            const content = document.querySelector(SELECTORS.SETTINGS_CONTENT);
            if (!content) return false;
            const match = location.hash.match(/^#\/settings\/enhanced(?:\/([a-z]+))?/);
            const current = match ? (match[1] || "themes") : "";
            const selected = selectedClass();

            content.classList.toggle("enhanced-open", !!match);
            const page = document.getElementById("enhanced");
            if (page) page.setAttribute("data-show", current);
            syncListLayoutUI(current);

            for (const link of Array.from(document.querySelectorAll(`${SELECTORS.NAV_MENU} [data-enhanced-item]`))) {
                link.classList.toggle(selected, link.getAttribute("data-enhanced-item") === current);
            }
            // Stremio shows its first page for addresses it doesn't know; unhighlight its item.
            if (match) {
                for (const link of Array.from(document.querySelectorAll(`${SELECTORS.NAV_MENU} a:not([data-enhanced-item])`))) {
                    link.classList.remove(selected);
                }
                if (current === "marketplace") {
                    renderMarketplaceInline();
                }
            }
            return !!match;
        };

        if (applyRouteState()) {
            // Re-sync after Stremio's React render pass so it doesn't re-highlight its first sidebar item.
            requestAnimationFrame(() => {
                applyRouteState();
            });
        }
    },

    /**
     * Add a category (Themes, Plugins, Marketplace, Downloads, Player, Controller, General, Streaming Server, Client Updates) to a page, styled like Stremio's own sections.
     * The category's icon is shown on its sidebar item instead.
     */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    addCategory: (title: string, sectionId: string, _icon: string, categoryKey?: string): void => {
        const section = document.getElementById(sectionId);
        if (!section) return;

        logger.info(`Adding category: ${title} to section: ${sectionId}`);
        const sample = document.querySelector(SELECTORS.SETTINGS_GROUP);
        const key = (categoryKey || title).toLowerCase();

        const category = document.createElement("div");
        category.className = joinClasses(classOf(sample), "enhanced-category");
        category.setAttribute("data-category", key);

        const heading = document.createElement("div");
        heading.className = joinClasses(classOf(sample?.firstElementChild), "enhanced-category-heading");
        const headingTitle = document.createElement("h2");
        headingTitle.className = joinClasses(classOf(sample?.querySelector("h2")), "enhanced-category-title");
        headingTitle.textContent = title;
        heading.appendChild(headingTitle);

        category.appendChild(heading);

        if (key === "themes") {
            const themesList = document.createElement("div");
            themesList.id = "enhanced-themes-list";
            const activateTheme = (targetEl: EventTarget | null) => {
                const target = (targetEl as HTMLElement | null)?.closest<HTMLElement>("[data-theme-file]");
                if (!target) return;
                const fileName = themeButtons.get(target);
                if (fileName) {
                    void applyThemeAPI.applyTheme(fileName);
                }
            };
            category.addEventListener("click", (e) => {
                if (!isTrustedUserEvent(e)) return;
                activateTheme(e.target);
            });
            category.addEventListener("keydown", (e: KeyboardEvent) => {
                if (!isTrustedUserEvent(e)) return;
                if (e.key !== "Enter" && e.key !== " ") return;
                const target = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-theme-file]");
                if (!target) return;
                e.preventDefault();
                activateTheme(target);
            });
            category.appendChild(themesList);
        } else if (key === "plugins") {
            const pluginsList = document.createElement("div");
            pluginsList.id = "enhanced-plugins-list";
            category.appendChild(pluginsList);
        } else if (key === "marketplace") {
            const marketplaceRow = document.createElement("div");
            marketplaceRow.className = "enhanced-option enhanced-toolbar-row";
            const marketplaceLayoutLabel = document.createElement("div");
            marketplaceLayoutLabel.className = "enhanced-option-heading";
            const marketplaceLayoutTitle = document.createElement("div");
            marketplaceLayoutTitle.className = "enhanced-option-label";
            marketplaceLayoutTitle.textContent = "View Layout";
            marketplaceLayoutLabel.appendChild(marketplaceLayoutTitle);
            marketplaceRow.appendChild(marketplaceLayoutLabel);
            marketplaceRow.appendChild(createLayoutControls("marketplace"));
            category.appendChild(marketplaceRow);

            const marketplaceContent = document.createElement("div");
            marketplaceContent.id = "enhanced-marketplace-content";
            category.appendChild(marketplaceContent);
        } else if (key === "downloads") {
            buildDownloadsCategoryContent(category);
        } else if (key === "player") {
            buildPlayerCategoryContent(category);
        } else if (key === "controller") {
            buildControllerCategoryContent(category);
        } else if (key === "general") {
            buildGeneralCategoryContent(category);
        } else if (key === "server") {
            buildServerCategoryContent(category);
        } else if (key === "updates") {
            buildUpdatesCategoryContent(category);
        }

        section.appendChild(category);
        syncListLayoutUI();
        if (key === "marketplace") {
            settingsBuilder.updateRoute();
        }
    },

    /**
     * Rebuild a category that is already on the page, so all of its controls show the saved settings again
     */
    rebuildCategory: (key: "player" | "controller"): void => {
        const category = document.querySelector<HTMLElement>(`#enhanced > [data-category="${key}"]`);
        if (!category) return;

        category.replaceChildren(...category.querySelectorAll(":scope > .enhanced-category-heading"));
        if (key === "player") {
            buildPlayerCategoryContent(category);
        } else {
            buildControllerCategoryContent(category);
        }
    },

    /**
     * Show the saved list layout again after it was changed outside of the layout buttons
     */
    reloadListLayout: (): void => {
        listColumns = readListColumns();
        listWidth = readListWidth();
        syncListLayoutUI();
    },

    /**
     * Add one or more buttons side-by-side in a single settings option row
     */
    addButtons: (buttons: Array<{ title: string; id: string }>, query: string, layoutSectionKey?: string): void => {
        const element = document.querySelector(query);
        if (!element) return;

        const optionDiv = document.createElement("div");
        optionDiv.classList.add(CLASSES.OPTION);
        if (layoutSectionKey) {
            optionDiv.classList.add("enhanced-toolbar-row");
        }

        const contentDiv = document.createElement("div");
        contentDiv.classList.add(CLASSES.CONTENT);

        for (const { title, id } of buttons) {
            contentDiv.appendChild(createButton({ id, label: title, title }));
        }

        optionDiv.appendChild(contentDiv);
        if (layoutSectionKey) {
            optionDiv.appendChild(createLayoutControls(layoutSectionKey));
        }
        const listEl = element.querySelector("#enhanced-themes-list, #enhanced-plugins-list");
        if (listEl) {
            element.insertBefore(optionDiv, listEl);
        } else {
            element.appendChild(optionDiv);
        }
        syncListLayoutUI();
    },

    /**
     * Add a button to the settings
     */
    addButton: (title: string, id: string, query: string, layoutSectionKey?: string): void => {
        settingsBuilder.addButtons([{ title, id }], query, layoutSectionKey);
    },

    /**
     * Record a theme Apply button in the WeakMap so trusted clicks resolve its file name
     * without trusting mutable DOM attributes.
     */
    registerThemeButton: (button: Element | null, fileName: string): void => {
        if (button) themeButtons.set(button, fileName);
    },

    /**
     * Add a theme or plugin item to the settings
     */
    addItem: (type: "theme" | "plugin", fileName: string, metaData: MetaData): void => {
        logger.info(`Adding ${type}: ${fileName}`);

        if (type === "theme") {
            if (document.querySelector(SELECTORS.THEMES_CATEGORY)) {
                settingsBuilder._addTheme(fileName, metaData);
            } else {
                Helpers.waitForElm(SELECTORS.THEMES_CATEGORY)
                    .then(() => settingsBuilder._addTheme(fileName, metaData))
                    .catch((err) => logger.error(`Failed to add theme: ${err}`));
            }
        } else if (type === "plugin") {
            if (document.querySelector(SELECTORS.PLUGINS_CATEGORY)) {
                void settingsBuilder._addPlugin(fileName, metaData);
            } else {
                Helpers.waitForElm(SELECTORS.PLUGINS_CATEGORY)
                    .then(() => settingsBuilder._addPlugin(fileName, metaData))
                    .catch((err) => logger.error(`Failed to add plugin: ${err}`));
            }
        }
    },

    /**
     * Remove an item from the settings
     */
    removeItem: (fileName: string): void => {
        const element = document.getElementsByName(`${fileName}-box`)[0];
        element?.remove();
    },

    _addPlugin: async (fileName: string, metaData: MetaData): Promise<void> => {
        let enabledPlugins: string[] = [];
        try {
            const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.ENABLED_PLUGINS) || "[]");
            if (Array.isArray(parsed)) enabledPlugins = parsed;
        } catch {
            enabledPlugins = [];
        }

        const pluginContainer = document.createElement("div");
        pluginContainer.innerHTML = getPluginItemTemplate(fileName, metaData, enabledPlugins.includes(fileName));
        pluginContainer.setAttribute("name", `${fileName}-box`);
        pluginContainer.setAttribute("data-metadata", JSON.stringify(metaData));
        modController.registerPluginCard(pluginContainer, fileName);

        const pluginsList = document.getElementById("enhanced-plugins-list") || document.querySelector(SELECTORS.PLUGINS_CATEGORY);
        pluginsList?.appendChild(pluginContainer);

        if (await settingsAPI.getRegisteredSettings(fileName.split(FILE_EXTENSIONS.PLUGIN)[0]) != null) {
            const optionBtn = document.getElementById(`${fileName}-settings`);
            if (optionBtn) optionBtn.style.display = "inline-flex";
        }

        modController.checkForItemUpdatesUI(fileName, pluginContainer);
    },

    _addTheme: (fileName: string, metaData: MetaData): void => {
        const currentTheme = localStorage.getItem(STORAGE_KEYS.CURRENT_THEME);

        const themeContainer = document.createElement("div");
        themeContainer.innerHTML = getThemeItemTemplate(fileName, metaData, currentTheme === fileName);
        themeContainer.setAttribute("name", `${fileName}-box`);
        themeContainer.setAttribute("data-metadata", JSON.stringify(metaData));
        const applyButton = themeContainer.querySelector("[data-theme-file]");
        if (applyButton) themeButtons.set(applyButton, fileName);

        const themesList = document.getElementById("enhanced-themes-list") || document.querySelector(SELECTORS.THEMES_CATEGORY);
        themesList?.appendChild(themeContainer);

        modController.checkForItemUpdatesUI(fileName, themeContainer);
    },
};
