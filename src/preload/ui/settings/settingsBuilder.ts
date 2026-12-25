import { shell } from "electron";
import Helpers from "../../../utils/Helpers";
import { MetaData } from "../../../interfaces/MetaData";
import { getPluginItemTemplate } from "../../../components/plugin-item/pluginItem";
import { getThemeItemTemplate } from "../../../components/theme-item/themeItem";
import { getLogger } from "../../../utils/logger";
import { SELECTORS, CLASSES, STORAGE_KEYS, FILE_EXTENSIONS, ENHANCED_ROUTE } from "../../../constants";
import { settingsAPI } from "../../api/settings";
import { applyThemeAPI } from "../../api/applyTheme";
import { modController } from "../mod/modController";
import { renderMarketplaceInline } from "../mod/modBrowser";
import { SETTINGS_STYLES, SETTINGS_STYLE_ID } from "./settingsStyles";
import { TWO_COLUMNS_ICON, ONE_COLUMN_ICON, WIDE_LIST_ICON, NARROW_LIST_ICON } from "../../../utils/icons";
import { mpvPlayerAPI } from "../../api/mpvPlayer";
import { isEmbeddedMpvEnabled } from "../mpvShellBridge";
import { isThumbnailPreviewEnabled, setThumbnailPreviewEnabledState } from "../player/thumbnailPreview";
import { isChapterMarkersEnabled, setChapterMarkersEnabledState } from "../player/chapterMarkers";
import { setShaderControlsState, syncShaderSettingsUI } from "../player/shaderControls";
import { SUBTITLE_SIZE_STEP_PRESETS, setSubtitleSizeStepState } from "../player/subtitleSizeControl";
import { buildControllerCategoryContent } from "./controllerSettings";
import { buildGeneralCategoryContent } from "./generalSettings";
import { buildServerCategoryContent } from "./serverSettings";
import { buildUpdatesCategoryContent } from "./updatesSettings";
import { settingsSearch } from "./settingsSearch";

const logger = getLogger("SettingsBuilder");

const LIST_LAYOUT_CATEGORIES = new Set(["themes", "plugins", "marketplace"]);

let listColumns: "1" | "2" = (() => {
    try {
        return localStorage.getItem(STORAGE_KEYS.LIST_COLUMNS) === "1" ? "1" : "2";
    } catch {
        return "2";
    }
})();

let listWidth: "narrow" | "wide" = (() => {
    try {
        return localStorage.getItem(STORAGE_KEYS.LIST_WIDTH) === "wide" ? "wide" : "narrow";
    } catch {
        return "narrow";
    }
})();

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

    const columnsBtn = document.createElement("div");
    columnsBtn.id = `enhanced-${sectionKey}-columns-btn`;
    columnsBtn.setAttribute("tabindex", "0");
    columnsBtn.setAttribute("role", "button");
    columnsBtn.classList.add(CLASSES.BUTTON, CLASSES.BUTTON_CONTAINER, "button", "enhanced-columns-toggle-btn", "enhanced-icon-button");
    const toggleColumns = () => {
        listColumns = listColumns === "2" ? "1" : "2";
        try { localStorage.setItem(STORAGE_KEYS.LIST_COLUMNS, listColumns); } catch { /* ignore */ }
        syncListLayoutUI();
    };
    columnsBtn.addEventListener("click", toggleColumns);
    columnsBtn.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggleColumns();
        }
    });

    const widthBtn = document.createElement("div");
    widthBtn.id = `enhanced-${sectionKey}-width-btn`;
    widthBtn.setAttribute("tabindex", "0");
    widthBtn.setAttribute("role", "button");
    widthBtn.classList.add(CLASSES.BUTTON, CLASSES.BUTTON_CONTAINER, "button", "enhanced-width-toggle-btn", "enhanced-icon-button");
    const toggleWidth = () => {
        listWidth = listWidth === "wide" ? "narrow" : "wide";
        try { localStorage.setItem(STORAGE_KEYS.LIST_WIDTH, listWidth); } catch { /* ignore */ }
        syncListLayoutUI();
    };
    widthBtn.addEventListener("click", toggleWidth);
    widthBtn.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggleWidth();
        }
    });

    controls.appendChild(columnsBtn);
    controls.appendChild(widthBtn);
    return controls;
}

function buildPlayerCategoryContent(category: HTMLElement): void {
    const createSub = (title: string): HTMLElement => {
        const sub = document.createElement("div");
        sub.className = "enhanced-subsection-title";
        sub.textContent = title;
        return sub;
    };

    if (!isEmbeddedMpvEnabled()) {
        const note = document.createElement("div");
        note.className = "enhanced-option";
        note.innerHTML = `
            <div class="enhanced-option-heading">
                <div class="enhanced-option-label">Embedded MPV Unavailable</div>
                <div class="enhanced-option-description">Thumbnail preview, chapter markers, Stats for Nerds, and GLSL shaders require the embedded libmpv player.</div>
            </div>
        `;
        category.appendChild(note);
        return;
    }

    category.appendChild(createSub("Playback & Overlay"));

    // Thumbnail Preview (ThumbFast) toggle
    const thumbOption = document.createElement("div");
    thumbOption.className = "enhanced-option";
    thumbOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Thumbnail Preview (ThumbFast)</div>
            <div class="enhanced-option-description">Show frame preview thumbnails when hovering or scrubbing the seek bar.</div>
        </div>
        <div class="enhanced-option-content">
            <div id="thumbnailpreviewToggle" tabindex="0" role="switch" title="Thumbnail Preview (ThumbFast)"
                class="toggle-container-lZfHP button-container-zVLH6${isThumbnailPreviewEnabled() ? " checked" : ""}"
                aria-checked="${isThumbnailPreviewEnabled() ? "true" : "false"}"
                style="cursor: pointer;">
                <div class="toggle-toOWM"></div>
            </div>
        </div>
    `;
    const thumbToggle = thumbOption.querySelector<HTMLElement>("#thumbnailpreviewToggle");
    const onToggleThumb = () => {
        const next = !isThumbnailPreviewEnabled();
        setThumbnailPreviewEnabledState(next);
        mpvPlayerAPI.setThumbnailPreview(next).catch(() => {});
    };
    thumbToggle?.addEventListener("click", onToggleThumb);
    thumbToggle?.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggleThumb();
        }
    });
    category.appendChild(thumbOption);

    // Chapter Markers toggle
    const chapterOption = document.createElement("div");
    chapterOption.className = "enhanced-option";
    chapterOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Chapter Markers on Seek Bar</div>
            <div class="enhanced-option-description">Show chapter ticks on the seek bar, chapter titles in tooltips, and skip chapters with Alt+Left / Alt+Right.</div>
        </div>
        <div class="enhanced-option-content">
            <div id="chaptermarkersToggle" tabindex="0" role="switch" title="Chapter Markers on Seek Bar"
                class="toggle-container-lZfHP button-container-zVLH6${isChapterMarkersEnabled() ? " checked" : ""}"
                aria-checked="${isChapterMarkersEnabled() ? "true" : "false"}"
                style="cursor: pointer;">
                <div class="toggle-toOWM"></div>
            </div>
        </div>
    `;
    const chapterToggle = chapterOption.querySelector<HTMLElement>("#chaptermarkersToggle");
    const onToggleChapter = () => {
        const next = !isChapterMarkersEnabled();
        setChapterMarkersEnabledState(next);
        mpvPlayerAPI.setChapterMarkers(next).catch(() => {});
    };
    chapterToggle?.addEventListener("click", onToggleChapter);
    chapterToggle?.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggleChapter();
        }
    });
    category.appendChild(chapterOption);

    // Frame Interpolation (Smooth Motion) toggle
    let frameInterpolationEnabled = false;
    const interpOption = document.createElement("div");
    interpOption.className = "enhanced-option";
    interpOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Frame Interpolation (Smooth Motion)</div>
            <div class="enhanced-option-description">Blend intermediate frames using MPV temporal interpolation (video-sync=display-resample, tscale=oversample) for smoother high-refresh playback.</div>
        </div>
        <div class="enhanced-option-content">
            <div id="frameinterpolationToggle" tabindex="0" role="switch" title="Frame Interpolation"
                class="toggle-container-lZfHP button-container-zVLH6"
                aria-checked="false"
                style="cursor: pointer;">
                <div class="toggle-toOWM"></div>
            </div>
        </div>
    `;
    const interpToggle = interpOption.querySelector<HTMLElement>("#frameinterpolationToggle");
    const syncInterpUI = (enabled: boolean) => {
        frameInterpolationEnabled = enabled;
        interpToggle?.classList.toggle("checked", enabled);
        interpToggle?.setAttribute("aria-checked", enabled ? "true" : "false");
    };
    const onToggleInterp = () => {
        const next = !frameInterpolationEnabled;
        syncInterpUI(next);
        mpvPlayerAPI.setFrameInterpolation(next).catch(() => {});
    };
    interpToggle?.addEventListener("click", onToggleInterp);
    interpToggle?.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggleInterp();
        }
    });
    category.appendChild(interpOption);

    // Video Aspect Ratio selector
    const aspectOption = document.createElement("div");
    aspectOption.className = "enhanced-option";
    aspectOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Video Aspect Ratio</div>
            <div class="enhanced-option-description">Override the video aspect ratio or crop to fill ultrawide screens. During playback, press <b>Shift+A</b> to cycle presets live.</div>
        </div>
        <div class="enhanced-option-content">
            <select id="aspectratioSelect" class="search-input-bAgAh text-input-hnLiz plugin-setting-select"
                style="min-width: 170px; padding: 0 15px; cursor: pointer; background-color: rgba(255, 255, 255, 0.08); color: white; border: 1px solid transparent; border-radius: 20px; outline: none; appearance: auto; box-sizing: border-box; height: 40px;">
                <option value="default" style="background-color: #1a1a1a; color: white;">Default (Auto)</option>
                <option value="16:9" style="background-color: #1a1a1a; color: white;">16:9</option>
                <option value="16:10" style="background-color: #1a1a1a; color: white;">16:10</option>
                <option value="21:9" style="background-color: #1a1a1a; color: white;">21:9 (Ultrawide)</option>
                <option value="4:3" style="background-color: #1a1a1a; color: white;">4:3</option>
                <option value="fill" style="background-color: #1a1a1a; color: white;">Crop to Fill</option>
            </select>
        </div>
    `;
    const aspectSelect = aspectOption.querySelector<HTMLSelectElement>("#aspectratioSelect");
    aspectSelect?.addEventListener("change", () => {
        mpvPlayerAPI.setAspectRatio(aspectSelect.value).catch(() => {});
    });
    category.appendChild(aspectOption);

    // Subtitle Size Increment selector
    const subStepOption = document.createElement("div");
    subStepOption.className = "enhanced-option";
    const subStepOptionsHtml = SUBTITLE_SIZE_STEP_PRESETS
        .map((step) => `<option value="${step}" style="background-color: #1a1a1a; color: white;">${step}%${step === 5 ? " (Default)" : ""}</option>`)
        .join("\n                ");
    subStepOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Subtitle Size Increment</div>
            <div class="enhanced-option-description">Step amount used by the <b>-</b> / <b>+</b> buttons in the player Subtitles menu (10%–400%). Click the percentage in the menu to enter any custom size.</div>
        </div>
        <div class="enhanced-option-content">
            <select id="subsizestepSelect" class="search-input-bAgAh text-input-hnLiz plugin-setting-select"
                style="min-width: 170px; padding: 0 15px; cursor: pointer; background-color: rgba(255, 255, 255, 0.08); color: white; border: 1px solid transparent; border-radius: 20px; outline: none; appearance: auto; box-sizing: border-box; height: 40px;">
                ${subStepOptionsHtml}
            </select>
        </div>
    `;
    const subStepSelect = subStepOption.querySelector<HTMLSelectElement>("#subsizestepSelect");
    if (subStepSelect) {
        subStepSelect.value = "5";
        subStepSelect.addEventListener("change", () => {
            const nextStep = Number(subStepSelect.value);
            setSubtitleSizeStepState(nextStep);
            mpvPlayerAPI.setSubSizeStep(nextStep).catch(() => {});
        });
    }
    category.appendChild(subStepOption);

    // Stats for Nerds & Quick Shader shortcut reference
    const statsOption = document.createElement("div");
    statsOption.className = "enhanced-option";
    statsOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Stats for Nerds &amp; Quick Shader Menu</div>
            <div class="enhanced-option-description">During playback, press <b>I</b> to toggle live codec/HDR/hwdec/cache telemetry, <b>Shift+A</b> to cycle aspect ratio, or <b>Ctrl+Shift+U</b> to switch GLSL shaders live.</div>
        </div>
    `;
    category.appendChild(statsOption);

    // Custom MPV config path
    const mpvConfigOption = document.createElement("div");
    mpvConfigOption.id = "mpvConfigLocationRow";
    mpvConfigOption.className = "enhanced-option";
    mpvConfigOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Custom MPV config</div>
            <div class="enhanced-option-description">Path to custom mpv.conf file (takes effect after restarting the application).</div>
        </div>
        <div class="enhanced-option-input-group">
            <input id="mpvConfigLocationInput" type="text" class="enhanced-text-input"
                placeholder="Path to custom mpv.conf" spellcheck="false" autocomplete="off" />
            <div id="mpvConfigLocationBrowseBtn" tabindex="0" role="button" title="Browse"
                class="${CLASSES.BUTTON} ${CLASSES.BUTTON_CONTAINER} button">Browse</div>
        </div>
    `;
    const mpvConfigInput = mpvConfigOption.querySelector<HTMLInputElement>("#mpvConfigLocationInput");
    const mpvConfigBrowseBtn = mpvConfigOption.querySelector<HTMLElement>("#mpvConfigLocationBrowseBtn");
    const commitMpvConfigPath = () => {
        if (!mpvConfigInput) return;
        const value = mpvConfigInput.value.trim();
        mpvConfigInput.value = value;
        mpvPlayerAPI.setMpvConfigLocation(value).catch(() => {});
    };
    mpvConfigInput?.addEventListener("change", commitMpvConfigPath);
    mpvConfigInput?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            commitMpvConfigPath();
            mpvConfigInput.blur();
        }
    });
    const onBrowseMpvConfig = () => {
        mpvPlayerAPI.browseMpvConfigFile().then((selected) => {
            if (selected && mpvConfigInput) {
                mpvConfigInput.value = selected;
            }
        }).catch(() => {});
    };
    mpvConfigBrowseBtn?.addEventListener("click", onBrowseMpvConfig);
    mpvConfigBrowseBtn?.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onBrowseMpvConfig();
        }
    });
    category.appendChild(mpvConfigOption);

    // Upscaling & GLSL Shaders subsection
    category.appendChild(createSub("Upscaling & GLSL Shaders"));
    const shadersGrid = document.createElement("div");
    shadersGrid.id = "enhanced-shaders-grid";
    category.appendChild(shadersGrid);

    syncShaderSettingsUI();
    mpvPlayerAPI.getPlayerPrefs().then((prefs) => {
        setThumbnailPreviewEnabledState(prefs.thumbnailPreview);
        setChapterMarkersEnabledState(prefs.chapterMarkers);
        setShaderControlsState(prefs.shaderPreset, prefs.shaderPresets);
        syncInterpUI(Boolean(prefs.frameInterpolation));
        if (aspectSelect && prefs.aspectRatio) {
            aspectSelect.value = prefs.aspectRatio;
        }
        if (mpvConfigInput && typeof prefs.mpvConfigLocation === "string") {
            mpvConfigInput.value = prefs.mpvConfigLocation;
        }
        if (subStepSelect && typeof prefs.subSizeStep === "number") {
            setSubtitleSizeStepState(prefs.subSizeStep);
            const matched = Array.from(subStepSelect.options).find(
                (opt) => Number(opt.value) === prefs.subSizeStep
            );
            if (matched) {
                subStepSelect.value = matched.value;
            } else {
                const customOpt = document.createElement("option");
                customOpt.value = String(prefs.subSizeStep);
                customOpt.textContent = `Custom (${prefs.subSizeStep}%)`;
                customOpt.style.backgroundColor = "#1a1a1a";
                customOpt.style.color = "white";
                subStepSelect.appendChild(customOpt);
                subStepSelect.value = customOpt.value;
            }
        }
    }).catch(() => {});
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
let navSyncRaf: number | null = null;

function createDeveloperFooter(attrName: string, groupClass?: string, labelClass?: string): HTMLElement {
    const group = document.createElement("div");
    if (groupClass) {
        group.className = groupClass;
    }
    group.setAttribute(attrName, "footer");

    const label = document.createElement("div");
    label.className = labelClass || "label-Wehn8";
    label.appendChild(document.createTextNode("Developed by:"));

    const link = document.createElement("a");
    link.href = "https://github.com/REVENGE977";
    link.target = "_blank";
    link.rel = "noreferrer";
    link.className = "enhanced-nav-footer-link";
    link.textContent = "REVENGE977";
    link.addEventListener("click", (e) => {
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
    if (navSyncRaf !== null) {
        cancelAnimationFrame(navSyncRaf);
        navSyncRaf = null;
    }
    observedSettingsContent = content;
    navObserver = new MutationObserver(() => {
        if (!observedSettingsContent?.isConnected) {
            navObserver?.disconnect();
            navObserver = null;
            observedSettingsContent = null;
            if (navSyncRaf !== null) {
                cancelAnimationFrame(navSyncRaf);
                navSyncRaf = null;
            }
            return;
        }
        // Coalesce burst DOM mutations in Settings into a single animation-frame sync.
        if (navSyncRaf !== null) return;
        navSyncRaf = requestAnimationFrame(() => {
            navSyncRaf = null;
            if (!observedSettingsContent?.isConnected) return;
            settingsBuilder.syncNav();
            settingsSearch.sync(observedSettingsContent);
        });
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
        Helpers.waitForElm(SELECTORS.SETTINGS_PAGE_CONTAINER).then(() => {
            if (document.getElementById(sectionId)) return;
            logger.info(`Adding section: ${sectionId} with title: ${title}`);
            settingsBuilder.injectStyles();

            const pane = document.querySelector(SELECTORS.SETTINGS_PANE);
            const stremioContainer = document.querySelector(SELECTORS.SETTINGS_PAGE_CONTAINER);
            const stremioPage = document.querySelector(SELECTORS.SETTINGS_PAGE);
            if (!pane || !stremioContainer) return;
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
            backLink.className = joinClasses("enhanced-back-link", CLASSES.BUTTON_CONTAINER);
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
        }).catch(err => logger.error(`Failed to add section: ${err}`));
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
        Helpers.waitForElm(SELECTORS.SETTINGS_CONTENT).then((content) => {
            observeSettingsNav(content);
            settingsBuilder.syncNav();
            settingsSearch.sync(content);
        }).catch(err => logger.error(`Failed to add nav group: ${err}`));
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
     * Add a category (Themes, Plugins, Marketplace, Player, Controller, General, Streaming Server, Client Updates) to a page, styled like Stremio's own sections.
     * The category's icon is shown on its sidebar item instead.
     */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    addCategory: (title: string, sectionId: string, _icon: string, categoryKey?: string): void => {
        Helpers.waitForElm(`#${sectionId}`).then(() => {
            logger.info(`Adding category: ${title} to section: ${sectionId}`);
            const section = document.getElementById(sectionId);
            if (!section) return;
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
                category.addEventListener("click", (e) => {
                    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-theme-file]");
                    const fileName = target?.getAttribute("data-theme-file");
                    if (fileName) {
                        void applyThemeAPI.applyTheme(fileName);
                    }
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
        }).catch(err => logger.error(`Failed to add category: ${err}`));
    },

    /**
     * Add one or more buttons side-by-side in a single settings option row
     */
    addButtons: (buttons: Array<{ title: string; id: string }>, query: string, layoutSectionKey?: string): void => {
        Helpers.waitForElm(query).then(() => {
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
                const buttonDiv = document.createElement("div");
                buttonDiv.setAttribute("tabindex", "0");
                buttonDiv.setAttribute("title", title);
                buttonDiv.classList.add(CLASSES.BUTTON, CLASSES.BUTTON_CONTAINER, "button");
                buttonDiv.id = id;
                buttonDiv.textContent = title;
                contentDiv.appendChild(buttonDiv);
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
        }).catch(err => logger.error(`Failed to add button(s): ${err}`));
    },

    /**
     * Add a button to the settings
     */
    addButton: (title: string, id: string, query: string, layoutSectionKey?: string): void => {
        settingsBuilder.addButtons([{ title, id }], query, layoutSectionKey);
    },

    /**
     * Add a theme or plugin item to the settings
     */
    addItem: (type: "theme" | "plugin", fileName: string, metaData: MetaData): void => {
        logger.info(`Adding ${type}: ${fileName}`);
        
        if (type === "theme") {
            Helpers.waitForElm(SELECTORS.THEMES_CATEGORY).then(() => {
                settingsBuilder._addTheme(fileName, metaData);
            }).catch(err => logger.error(`Failed to add theme: ${err}`));
        } else if (type === "plugin") {
            Helpers.waitForElm(SELECTORS.PLUGINS_CATEGORY).then(() => {
                settingsBuilder._addPlugin(fileName, metaData);
            }).catch(err => logger.error(`Failed to add plugin: ${err}`));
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

        const pluginsList = document.getElementById("enhanced-plugins-list") || document.querySelector(SELECTORS.PLUGINS_CATEGORY);
        pluginsList?.appendChild(pluginContainer);

        if(await settingsAPI.getRegisteredSettings(fileName.split(FILE_EXTENSIONS.PLUGIN)[0]) != null) {
            let optionBtn = document.getElementById(`${fileName}-settings`);
            if(optionBtn) optionBtn.style.display = "flex";
        }
        
        modController.checkForItemUpdatesUI(fileName);
    },

    _addTheme: (fileName: string, metaData: MetaData): void => {
        const currentTheme = localStorage.getItem(STORAGE_KEYS.CURRENT_THEME);

        const themeContainer = document.createElement("div");
        themeContainer.innerHTML = getThemeItemTemplate(fileName, metaData, currentTheme === fileName);
        themeContainer.setAttribute("name", `${fileName}-box`);

        const themesList = document.getElementById("enhanced-themes-list") || document.querySelector(SELECTORS.THEMES_CATEGORY);
        themesList?.appendChild(themeContainer);
        
        modController.checkForItemUpdatesUI(fileName);
    }
};