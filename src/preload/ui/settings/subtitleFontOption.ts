import Helpers from "../../../utils/Helpers";
import { CLASSES } from "../../../constants";
import {
    applySubtitleFont,
    getCachedSystemFonts,
    getSubtitleFontState,
    loadInstalledSystemFonts,
} from "../player/subtitleFontControl";
import {
    formatCssFontFamily,
    POPULAR_SUBTITLE_FONTS,
    sanitizeSubFont,
} from "../../../utils/SubtitleFont";

type FontDropdownItem = {
    value: string | null;
    label: string;
    tag?: string;
    previewFont?: string | null;
};

const INITIAL_SYSTEM_LIMIT = 80;

/**
 * Builds the Subtitle Font combobox option row with searchable portal dropdown
 * (Popular Presets + installed system fonts + custom entry) and live preview.
 */
export function createSubtitleFontOptionRow(): HTMLElement {
    const subFontOption = document.createElement("div");
    subFontOption.id = "subfontOptionRow";
    subFontOption.className = "enhanced-option enhanced-font-option";
    subFontOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Subtitle Font</div>
            <div class="enhanced-option-description">Choose an installed system font, preset, or type any custom font family name. Applies live during playback for embedded MPV and addon HTML subtitles.</div>
        </div>
        <div class="enhanced-font-controls">
            <div class="enhanced-font-combobox">
                <input id="subfontInput" type="text" class="enhanced-font-input"
                    placeholder="Default (Stremio / MPV)" autocomplete="off" spellcheck="false"
                    aria-label="Subtitle Font" role="combobox" aria-autocomplete="list" aria-expanded="false" />
                <svg class="enhanced-font-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <polyline points="6 9 12 15 18 9"></polyline>
                </svg>
            </div>
            <div id="subfontResetBtn" tabindex="0" role="button" title="Reset to Default font"
                class="${CLASSES.BUTTON} button enhanced-font-reset-btn">Default</div>
        </div>
        <div class="enhanced-font-preview">
            <span id="subfontPreviewText" class="enhanced-font-preview-sample">The quick brown fox jumps over the lazy dog.</span>
            <span id="subfontPreviewBadge" class="enhanced-font-preview-badge">Default (Stremio / MPV)</span>
        </div>
    `;

    // Portal dropdown directly to document.body (in Top Layer when supported) so Stremio Web's
    // global `div { overflow: hidden }` rules can never clip the dropdown menu invisible.
    document.getElementById("subfontDropdown")?.remove();
    const subFontDropdown = document.createElement("div");
    subFontDropdown.id = "subfontDropdown";
    subFontDropdown.className = "enhanced-font-dropdown";
    subFontDropdown.setAttribute("role", "listbox");
    try {
        subFontDropdown.setAttribute("popover", "manual");
    } catch {
        // Fallback to fixed z-index: 2147483647 on document.body
    }

    const subFontInput = subFontOption.querySelector<HTMLInputElement>("#subfontInput")!;
    const subFontResetBtn = subFontOption.querySelector<HTMLElement>("#subfontResetBtn")!;
    const subFontPreviewText = subFontOption.querySelector<HTMLElement>("#subfontPreviewText")!;
    const subFontPreviewBadge = subFontOption.querySelector<HTMLElement>("#subfontPreviewBadge")!;

    let dropdownOpen = false;
    let showAllSystemFonts = false;
    let isLoadingFonts = false;
    let systemFonts: string[] = getCachedSystemFonts() ?? [];
    let dropdownItems: FontDropdownItem[] = [];
    let highlightedFontIdx = -1;
    let outsideClickHandler: ((e: PointerEvent) => void) | null = null;
    let repositionHandler: (() => void) | null = null;
    let routeCloseHandler: (() => void) | null = null;

    const updateLivePreview = (font: string | null) => {
        const cleaned = sanitizeSubFont(font);
        if (cleaned) {
            subFontPreviewText.style.fontFamily = formatCssFontFamily(cleaned);
            subFontPreviewBadge.textContent = cleaned;
        } else {
            subFontPreviewText.style.removeProperty("font-family");
            subFontPreviewBadge.textContent = "Default (Stremio / MPV)";
        }
    };

    const positionFontDropdown = () => {
        if (!dropdownOpen) return;
        if (!subFontInput.isConnected) {
            closeFontDropdown(false);
            return;
        }
        const rect = subFontInput.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
            closeFontDropdown(false);
            return;
        }
        const dropdownWidth = Math.max(240, Math.round(rect.width));
        const maxLeft = Math.max(12, window.innerWidth - dropdownWidth - 12);
        const left = Math.max(12, Math.min(Math.round(rect.left), maxLeft));
        const spaceBelow = window.innerHeight - rect.bottom - 12;
        const spaceAbove = rect.top - 12;
        const openUp = spaceBelow < 220 && spaceAbove > spaceBelow;
        const maxHeight = Math.max(140, Math.min(310, Math.floor(openUp ? spaceAbove - 6 : spaceBelow - 6)));

        subFontDropdown.style.left = `${left}px`;
        subFontDropdown.style.width = `${dropdownWidth}px`;
        subFontDropdown.style.maxHeight = `${maxHeight}px`;
        if (openUp) {
            subFontDropdown.style.top = "auto";
            subFontDropdown.style.bottom = `${Math.round(window.innerHeight - rect.top + 6)}px`;
        } else {
            subFontDropdown.style.bottom = "auto";
            subFontDropdown.style.top = `${Math.round(rect.bottom + 6)}px`;
        }
    };

    const closeFontDropdown = (restoreInput = false) => {
        if (!dropdownOpen) return;
        dropdownOpen = false;
        showAllSystemFonts = false;
        highlightedFontIdx = -1;
        subFontDropdown.classList.remove("is-open");
        try {
            const popEl = subFontDropdown as HTMLElement & { hidePopover?: () => void };
            if (typeof popEl.hidePopover === "function" && subFontDropdown.matches(":popover-open")) {
                popEl.hidePopover();
            }
        } catch {
            // Ignore popover hide errors
        }
        subFontOption.classList.remove("is-font-open");
        subFontInput.setAttribute("aria-expanded", "false");
        if (outsideClickHandler) {
            document.removeEventListener("pointerdown", outsideClickHandler, true);
            outsideClickHandler = null;
        }
        if (repositionHandler) {
            window.removeEventListener("resize", repositionHandler);
            window.removeEventListener("scroll", repositionHandler, true);
            repositionHandler = null;
        }
        if (routeCloseHandler) {
            window.removeEventListener("hashchange", routeCloseHandler);
            window.removeEventListener("popstate", routeCloseHandler);
            routeCloseHandler = null;
        }
        if (restoreInput) {
            const active = getSubtitleFontState();
            subFontInput.value = active ?? "";
            updateLivePreview(active);
        }
    };

    const commitFontSelection = (nextFont: string | null) => {
        const normalized = sanitizeSubFont(nextFont);
        closeFontDropdown(false);
        subFontInput.value = normalized ?? "";
        void applySubtitleFont(normalized);
    };

    const updateFontHighlight = (scrollIntoView: boolean) => {
        const rows = Array.from(subFontDropdown.querySelectorAll<HTMLElement>("[data-font-idx]"));
        for (let i = 0; i < rows.length; i++) {
            const isHi = i === highlightedFontIdx;
            rows[i].classList.toggle("is-highlighted", isHi);
            if (isHi && scrollIntoView) {
                rows[i].scrollIntoView({ block: "nearest" });
            }
        }
    };

    const renderFontDropdown = (filterText: string) => {
        const query = filterText.trim().toLowerCase();
        const activeFont = getSubtitleFontState();
        const activeLower = activeFont?.toLowerCase() ?? null;
        const installedSet = new Set(systemFonts.map((f) => f.toLowerCase()));
        const popularSet = new Set(POPULAR_SUBTITLE_FONTS.map((f) => f.toLowerCase()));

        dropdownItems = [];
        const sections: Array<{ heading: string | null; items: FontDropdownItem[] }> = [];

        if (!query || "default".includes(query) || "stremio".includes(query) || "mpv".includes(query)) {
            sections.push({
                heading: null,
                items: [{
                    value: null,
                    label: "Default (Stremio / MPV)",
                    tag: activeFont === null ? "Active" : undefined,
                    previewFont: null,
                }],
            });
        }

        const sanitizedQuery = sanitizeSubFont(filterText);
        if (
            sanitizedQuery &&
            !installedSet.has(sanitizedQuery.toLowerCase()) &&
            !popularSet.has(sanitizedQuery.toLowerCase())
        ) {
            sections.push({
                heading: "Custom Font",
                items: [{
                    value: sanitizedQuery,
                    label: `Use "${sanitizedQuery}"`,
                    tag: "Custom",
                    previewFont: sanitizedQuery,
                }],
            });
        }

        const popularMatches = POPULAR_SUBTITLE_FONTS.filter((name) =>
            !query || name.toLowerCase().includes(query)
        );
        if (popularMatches.length > 0) {
            sections.push({
                heading: "Popular Presets",
                items: popularMatches.map((name) => {
                    const lower = name.toLowerCase();
                    const isSelected = activeLower === lower;
                    const tag = isSelected
                        ? "Active"
                        : installedSet.size > 0 && installedSet.has(lower)
                            ? "Installed"
                            : "Preset";
                    return { value: name, label: name, tag, previewFont: name };
                }),
            });
        }

        const filteredSystem = systemFonts.filter((name) => {
            const lower = name.toLowerCase();
            if (popularSet.has(lower)) return false;
            if (query && !lower.includes(query)) return false;
            return true;
        });

        const maxVisible = query || showAllSystemFonts ? 160 : INITIAL_SYSTEM_LIMIT;
        const visibleSystem = filteredSystem.slice(0, maxVisible);
        const hiddenCount = filteredSystem.length - visibleSystem.length;

        if (visibleSystem.length > 0) {
            sections.push({
                heading: `Installed System Fonts (${filteredSystem.length})`,
                items: visibleSystem.map((name) => ({
                    value: name,
                    label: name,
                    tag: activeLower === name.toLowerCase() ? "Active" : undefined,
                    previewFont: name,
                })),
            });
        }

        let html = "";
        for (const sec of sections) {
            if (sec.heading) {
                html += `<div class="enhanced-font-group-label">${Helpers.escapeHtml(sec.heading)}</div>`;
            }
            for (const item of sec.items) {
                const idx = dropdownItems.length;
                dropdownItems.push(item);
                const isSelected = (item.value === null && activeFont === null) ||
                    (item.value !== null && activeLower === item.value.toLowerCase());
                const cssFamily = item.previewFont ? formatCssFontFamily(item.previewFont) : "";
                const fontStyle = cssFamily ? ` style="font-family:${Helpers.escapeHtml(cssFamily)};"` : "";
                const tagHtml = item.tag
                    ? `<span class="enhanced-font-item-tag">${Helpers.escapeHtml(item.tag)}</span>`
                    : "";
                html += `<div class="enhanced-font-item${isSelected ? " is-selected" : ""}" role="option" data-font-idx="${idx}">` +
                    `<span class="enhanced-font-item-name"${fontStyle}>${Helpers.escapeHtml(item.label)}</span>${tagHtml}</div>`;
            }
        }

        if (isLoadingFonts && systemFonts.length === 0) {
            html += `<div class="enhanced-font-group-label" style="text-align:center;padding:10px;">Loading installed system fonts...</div>`;
        } else if (hiddenCount > 0) {
            html += `<div class="enhanced-font-more" data-font-show-all="true">Show ${hiddenCount} more installed fonts (or type to filter)</div>`;
        } else if (dropdownItems.length === 0) {
            html += `<div class="enhanced-font-group-label" style="text-align:center;padding:10px;">No matching fonts found</div>`;
        }

        subFontDropdown.innerHTML = html;
        highlightedFontIdx = dropdownItems.length > 0 ? 0 : -1;
        updateFontHighlight(false);

        subFontDropdown.querySelectorAll<HTMLElement>("[data-font-idx]").forEach((row) => {
            const idx = Number(row.getAttribute("data-font-idx"));
            row.addEventListener("mouseenter", () => {
                highlightedFontIdx = idx;
                updateFontHighlight(false);
            });
            row.addEventListener("mousedown", (e) => {
                e.preventDefault();
                e.stopPropagation();
                const picked = dropdownItems[idx];
                if (picked) {
                    commitFontSelection(picked.value);
                    subFontInput.blur();
                }
            });
        });

        subFontDropdown.querySelector<HTMLElement>("[data-font-show-all]")?.addEventListener("mousedown", (e) => {
            e.preventDefault();
            e.stopPropagation();
            showAllSystemFonts = true;
            renderFontDropdown(subFontInput.value);
        });
    };

    const openFontDropdown = () => {
        const host = document.body || document.documentElement;
        if (host && subFontDropdown.parentElement !== host) {
            host.appendChild(subFontDropdown);
        }

        if (!dropdownOpen) {
            dropdownOpen = true;
            subFontDropdown.classList.add("is-open");
            subFontOption.classList.add("is-font-open");
            subFontInput.setAttribute("aria-expanded", "true");
            try {
                const popEl = subFontDropdown as HTMLElement & { showPopover?: () => void };
                if (typeof popEl.showPopover === "function" && !subFontDropdown.matches(":popover-open")) {
                    popEl.showPopover();
                }
            } catch {
                // Fallback to fixed z-index: 2147483647 on document.body
            }
            outsideClickHandler = (e: PointerEvent) => {
                const target = e.target as Node | null;
                if (target && (subFontOption.contains(target) || subFontDropdown.contains(target))) return;
                closeFontDropdown(false);
            };
            repositionHandler = () => positionFontDropdown();
            routeCloseHandler = () => closeFontDropdown(false);
            document.addEventListener("pointerdown", outsideClickHandler, true);
            window.addEventListener("resize", repositionHandler);
            window.addEventListener("scroll", repositionHandler, true);
            window.addEventListener("hashchange", routeCloseHandler);
            window.addEventListener("popstate", routeCloseHandler);
        }

        positionFontDropdown();

        const isShowingActiveFont = (getSubtitleFontState() ?? "") === subFontInput.value;
        renderFontDropdown(isShowingActiveFont ? "" : subFontInput.value);

        if (systemFonts.length === 0 && !isLoadingFonts) {
            isLoadingFonts = true;
            renderFontDropdown(isShowingActiveFont ? "" : subFontInput.value);
            loadInstalledSystemFonts()
                .then((loaded) => { systemFonts = loaded; })
                .catch(() => {})
                .finally(() => {
                    isLoadingFonts = false;
                    if (dropdownOpen && subFontDropdown.isConnected) {
                        const showingSaved = (getSubtitleFontState() ?? "") === subFontInput.value;
                        renderFontDropdown(showingSaved ? "" : subFontInput.value);
                        positionFontDropdown();
                    }
                });
        }
    };

    subFontDropdown.addEventListener("mousedown", (e) => {
        e.preventDefault();
    });

    subFontInput.addEventListener("focus", () => openFontDropdown());
    subFontInput.addEventListener("click", () => openFontDropdown());
    subFontInput.addEventListener("input", () => {
        if (!dropdownOpen) openFontDropdown();
        renderFontDropdown(subFontInput.value);
        updateLivePreview(subFontInput.value);
    });
    subFontInput.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "ArrowDown") {
            e.preventDefault();
            if (!dropdownOpen) {
                openFontDropdown();
                return;
            }
            if (dropdownItems.length > 0) {
                highlightedFontIdx = (highlightedFontIdx + 1) % dropdownItems.length;
                updateFontHighlight(true);
                updateLivePreview(dropdownItems[highlightedFontIdx].previewFont ?? null);
            }
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            if (dropdownOpen && dropdownItems.length > 0) {
                highlightedFontIdx = (highlightedFontIdx - 1 + dropdownItems.length) % dropdownItems.length;
                updateFontHighlight(true);
                updateLivePreview(dropdownItems[highlightedFontIdx].previewFont ?? null);
            }
        } else if (e.key === "Enter") {
            e.preventDefault();
            const raw = subFontInput.value.trim();
            if (!raw) {
                commitFontSelection(null);
                subFontInput.blur();
                return;
            }
            if (dropdownOpen && highlightedFontIdx >= 0 && dropdownItems[highlightedFontIdx]) {
                commitFontSelection(dropdownItems[highlightedFontIdx].value);
            } else {
                commitFontSelection(raw);
            }
            subFontInput.blur();
        } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            closeFontDropdown(true);
            subFontInput.blur();
        }
    });
    subFontInput.addEventListener("blur", () => {
        if (!dropdownOpen) return;
        const raw = subFontInput.value.trim();
        const saved = getSubtitleFontState();
        if (!raw) {
            if (saved !== null) {
                commitFontSelection(null);
            } else {
                closeFontDropdown(true);
            }
            return;
        }
        const cleaned = sanitizeSubFont(raw);
        if (cleaned && cleaned !== saved) {
            commitFontSelection(cleaned);
        } else {
            closeFontDropdown(true);
        }
    });

    const onResetSubFont = () => commitFontSelection(null);
    subFontResetBtn.addEventListener("click", onResetSubFont);
    subFontResetBtn.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onResetSubFont();
        }
    });

    return subFontOption;
}
