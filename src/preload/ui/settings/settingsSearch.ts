import { ENHANCED_ROUTE, SELECTORS } from "../../../constants";

export interface EnhancedNavSummary {
    id: string;
    label: string;
    summary?: string;
}

interface EnhancedSearchEntry {
    id: string;
    category: string;
    label: string;
    crumb: string;
    keywords: string;
}

const CHEVRON_SVG = `<svg viewBox="0 0 512 512" aria-hidden="true"><path d="M184 112l144 144-144 144" style="fill:none;stroke:currentcolor;stroke-linecap:round;stroke-linejoin:round;stroke-width:48"></path></svg>`;

const RESULT_ATTR = "data-enhanced-search-result";
const SEARCH_ID_ATTR = "data-enhanced-search-id";
const HIDDEN_EMPTY_ATTR = "data-enhanced-hidden-empty";
const ORIG_COUNT_ATTR = "data-enhanced-orig-count";
const ORIG_QUERY_ATTR = "data-enhanced-orig-query";
const RENDER_KEY_ATTR = "data-enhanced-search-key";

let navSummaries: EnhancedNavSummary[] = [];
let attachedContent: Element | null = null;
let inputListener: ((e: Event) => void) | null = null;
let keydownListener: ((e: Event) => void) | null = null;
let hitTimer: number | null = null;

function cleanText(text: string | null | undefined): string {
    return (text ?? "").replace(/\s+/g, " ").trim();
}

function getSearchInput(content: Element): HTMLInputElement | null {
    const inputs = Array.from(content.querySelectorAll<HTMLInputElement>(SELECTORS.SETTINGS_SEARCH_INPUT));
    for (const input of inputs) {
        if (!input.closest("#enhanced")) return input;
    }
    return null;
}

function collectSearchEntries(): EnhancedSearchEntry[] {
    const entries: EnhancedSearchEntry[] = [];
    const seen = new Set<string>();
    const page = document.getElementById("enhanced");

    // Always index Enhanced categories themselves so searching page names works immediately
    for (const item of navSummaries) {
        const key = `cat:${item.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({
            id: key,
            category: item.id,
            label: item.label,
            crumb: "Stremio Enhanced",
            keywords: `${item.id} ${item.label} ${item.summary ?? ""}`.toLowerCase(),
        });
    }

    if (!page) return entries;

    let autoIdx = 0;
    const ensureTargetId = (el: HTMLElement, category: string, hint: string): string => {
        const existing = el.getAttribute(SEARCH_ID_ATTR);
        if (existing) return existing;
        const slug = hint.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || String(++autoIdx);
        let candidate = `${category}-${slug}`;
        while (seen.has(`id:${candidate}`)) {
            candidate = `${category}-${slug}-${++autoIdx}`;
        }
        el.setAttribute(SEARCH_ID_ATTR, candidate);
        return candidate;
    };

    const categories = Array.from(page.querySelectorAll<HTMLElement>(":scope > .enhanced-category"));
    for (const categoryEl of categories) {
        const category = categoryEl.getAttribute("data-category") || "";
        if (!category) continue;
        const categoryTitle = cleanText(categoryEl.querySelector(".enhanced-category-title")?.textContent) || category;

        // Option rows (toggles, selects, inputs, action button rows)
        const options = Array.from(categoryEl.querySelectorAll<HTMLElement>(".enhanced-option"));
        for (const opt of options) {
            if (opt.style.display === "none" || opt.hidden) continue;
            const labelEl = opt.querySelector(".enhanced-option-label");
            const descEl = opt.querySelector(".enhanced-option-description");
            const label = cleanText(labelEl?.textContent);
            const desc = cleanText(descEl?.textContent);

            const buttons = Array.from(opt.querySelectorAll<HTMLElement>("button, .enhanced-button, [role='button']"))
                .filter((b) => b.style.display !== "none" && !b.hidden);
            const buttonTexts = buttons.map((b) => cleanText(b.textContent || b.getAttribute("title"))).filter(Boolean);
            const selectOptions = Array.from(opt.querySelectorAll<HTMLOptionElement>("select option"))
                .map((o) => cleanText(o.textContent))
                .filter(Boolean);

            if (label) {
                const targetId = ensureTargetId(opt, category, label);
                const key = `id:${targetId}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    entries.push({
                        id: targetId,
                        category,
                        label,
                        crumb: `Stremio Enhanced › ${categoryTitle}`,
                        keywords: `${category} ${categoryTitle} ${label} ${desc} ${buttonTexts.join(" ")} ${selectOptions.join(" ")}`.toLowerCase(),
                    });
                }
            } else {
                // Action button rows without a heading label (e.g. Open Themes Folder, Check for Client Updates)
                for (const btn of buttons) {
                    const btnLabel = cleanText(btn.textContent || btn.getAttribute("title"));
                    if (!btnLabel) continue;
                    const targetId = ensureTargetId(btn, category, btnLabel);
                    const key = `id:${targetId}`;
                    if (!seen.has(key)) {
                        seen.add(key);
                        entries.push({
                            id: targetId,
                            category,
                            label: btnLabel,
                            crumb: `Stremio Enhanced › ${categoryTitle}`,
                            keywords: `${category} ${categoryTitle} ${btnLabel} ${cleanText(btn.getAttribute("title"))}`.toLowerCase(),
                        });
                    }
                }
            }
        }

        // Shader preset cards in Player settings
        const shaderCards = Array.from(categoryEl.querySelectorAll<HTMLElement>(".enhanced-shader-card"));
        for (const card of shaderCards) {
            const name = cleanText(card.querySelector(".enhanced-shader-card-name")?.textContent);
            if (!name) continue;
            const desc = cleanText(card.querySelector(".enhanced-shader-card-desc")?.textContent);
            const targetId = ensureTargetId(card, category, `shader-${name}`);
            const key = `id:${targetId}`;
            if (!seen.has(key)) {
                seen.add(key);
                entries.push({
                    id: targetId,
                    category,
                    label: name,
                    crumb: `Stremio Enhanced › ${categoryTitle} › Shaders`,
                    keywords: `shader upscaling glsl ${category} ${categoryTitle} ${name} ${desc}`.toLowerCase(),
                });
            }
        }

        // Installed themes & plugins cards
        const modCards = Array.from(
            categoryEl.querySelectorAll<HTMLElement>("#enhanced-themes-list [name$='-box'], #enhanced-plugins-list [name$='-box']")
        );
        for (const card of modCards) {
            const name = cleanText(card.querySelector('.enhanced-mod-name, [class*="name-"]')?.textContent);
            if (!name) continue;
            const desc = cleanText(card.querySelector('.enhanced-mod-desc, [class*="description-"]')?.textContent);
            const targetId = ensureTargetId(card, category, name);
            const key = `id:${targetId}`;
            if (!seen.has(key)) {
                seen.add(key);
                entries.push({
                    id: targetId,
                    category,
                    label: name,
                    crumb: `Stremio Enhanced › ${categoryTitle}`,
                    keywords: `${category} ${categoryTitle} ${name} ${desc}`.toLowerCase(),
                });
            }
        }
    }

    return entries;
}

function matchEntries(entries: EnhancedSearchEntry[], query: string): EnhancedSearchEntry[] {
    const tokens = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return [];

    const scored: Array<{ entry: EnhancedSearchEntry; score: number }> = [];
    for (const entry of entries) {
        const haystack = `${entry.label} ${entry.crumb} ${entry.keywords}`.toLowerCase();
        if (!tokens.every((token) => haystack.includes(token))) continue;

        const labelLower = entry.label.toLowerCase();
        const fullQuery = tokens.join(" ");
        let score = 0;
        if (labelLower === fullQuery) score = 100;
        else if (labelLower.startsWith(fullQuery)) score = 75;
        else if (labelLower.includes(fullQuery)) score = 50;
        else if (tokens.every((t) => labelLower.includes(t))) score = 35;
        else if (entry.id.startsWith("cat:")) score = 20;
        else score = 10;

        scored.push({ entry, score });
    }

    scored.sort((a, b) => b.score - a.score || a.entry.label.localeCompare(b.entry.label));
    return scored.map((s) => s.entry);
}

function clearReactSearchInput(input: HTMLInputElement): void {
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (nativeSetter) {
        nativeSetter.call(input, "");
    } else {
        input.value = "";
    }
    input.dispatchEvent(new Event("input", { bubbles: true }));
}

function revealSearchTarget(entry: EnhancedSearchEntry): void {
    if (hitTimer !== null) {
        window.clearTimeout(hitTimer);
        hitTimer = null;
    }
    document.querySelectorAll(".enhanced-search-hit").forEach((el) => el.classList.remove("enhanced-search-hit"));

    const attempt = (retriesLeft: number) => {
        const target = entry.id.startsWith("cat:")
            ? document.querySelector<HTMLElement>(`#enhanced > .enhanced-category[data-category="${entry.category}"]`)
            : document.querySelector<HTMLElement>(`[${SEARCH_ID_ATTR}="${entry.id}"]`);

        if (!target) {
            if (retriesLeft > 0) {
                window.setTimeout(() => attempt(retriesLeft - 1), 60);
            }
            return;
        }

        target.scrollIntoView({ block: "center", behavior: "smooth" });
        target.classList.add("enhanced-search-hit");
        const focusable = target.matches('[tabindex="0"], button, select, input')
            ? target
            : target.querySelector<HTMLElement>('[tabindex="0"], button, select, input');
        try {
            focusable?.focus({ preventScroll: true });
        } catch {
            // ignore focus errors
        }

        hitTimer = window.setTimeout(() => {
            target.classList.remove("enhanced-search-hit");
            hitTimer = null;
        }, 1850);
    };

    window.requestAnimationFrame(() => attempt(10));
}

function buildResultElement(
    entry: EnhancedSearchEntry,
    sampleNative: HTMLElement | null,
    content: Element
): HTMLAnchorElement {
    const link = document.createElement("a");
    link.href = `${ENHANCED_ROUTE}/${entry.category}`;
    link.setAttribute(RESULT_ATTR, "true");
    link.setAttribute("data-enhanced-category", entry.category);
    link.setAttribute("tabindex", "0");

    if (sampleNative) {
        link.className = sampleNative.className;
        const sampleText = sampleNative.querySelector('div[class*="text-"]');
        const sampleLabel = sampleNative.querySelector('div[class*="label-"]');
        const sampleCrumb = sampleNative.querySelector('div[class*="crumb-"]');
        const sampleChevron = sampleNative.querySelector("svg");

        const textWrap = document.createElement("div");
        textWrap.className = sampleText?.className ?? "enhanced-search-result-text";
        const labelEl = document.createElement("div");
        labelEl.className = sampleLabel?.className ?? "enhanced-search-result-label";
        labelEl.textContent = entry.label;
        const crumbEl = document.createElement("div");
        crumbEl.className = sampleCrumb?.className ?? "enhanced-search-result-crumb";
        crumbEl.textContent = entry.crumb;
        textWrap.appendChild(labelEl);
        textWrap.appendChild(crumbEl);
        link.appendChild(textWrap);

        if (sampleChevron) {
            link.appendChild(sampleChevron.cloneNode(true));
        }
    } else {
        link.className = "enhanced-search-result";
        const textWrap = document.createElement("div");
        textWrap.className = "enhanced-search-result-text";
        const labelEl = document.createElement("div");
        labelEl.className = "enhanced-search-result-label";
        labelEl.textContent = entry.label;
        const crumbEl = document.createElement("div");
        crumbEl.className = "enhanced-search-result-crumb";
        crumbEl.textContent = entry.crumb;
        textWrap.appendChild(labelEl);
        textWrap.appendChild(crumbEl);
        link.appendChild(textWrap);

        const chevronWrap = document.createElement("span");
        chevronWrap.innerHTML = CHEVRON_SVG;
        const svg = chevronWrap.firstElementChild;
        if (svg) {
            svg.classList.add("enhanced-search-result-chevron");
            link.appendChild(svg);
        }
    }

    const navigateToEntry = (e: Event) => {
        if (e instanceof MouseEvent && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();

        const searchInput = getSearchInput(content);
        if (searchInput) {
            clearReactSearchInput(searchInput);
        }
        content.classList.remove("enhanced-searching");
        location.hash = `${ENHANCED_ROUTE}/${entry.category}`;
        revealSearchTarget(entry);
    };

    link.addEventListener("click", navigateToEntry);
    link.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            navigateToEntry(e);
        }
    });

    return link;
}

function updateResultsCount(
    resultsEl: Element,
    nativeCount: number,
    enhancedCount: number,
    query: string
): void {
    const countEl = resultsEl.querySelector<HTMLElement>(SELECTORS.SETTINGS_RESULTS_COUNT);
    if (!countEl) return;

    const total = nativeCount + enhancedCount;
    const word = total === 1 ? "result" : "results";
    const nextText = `${total} ${word} for "${query}"`;

    if (countEl.getAttribute(ORIG_QUERY_ATTR) !== query) {
        countEl.setAttribute(ORIG_QUERY_ATTR, query);
        if (countEl.textContent !== nextText) {
            countEl.setAttribute(ORIG_COUNT_ATTR, countEl.textContent ?? "");
        }
    }

    if (enhancedCount > 0) {
        if (countEl.textContent !== nextText) {
            countEl.textContent = nextText;
        }
    } else {
        const orig = countEl.getAttribute(ORIG_COUNT_ATTR);
        if (orig !== null && countEl.textContent !== orig) {
            countEl.textContent = orig;
        }
    }
}

export const settingsSearch = {
    setNavSummaries: (items: EnhancedNavSummary[]): void => {
        navSummaries = items;
    },

    attach: (content: Element): void => {
        if (attachedContent === content) return;

        if (attachedContent && inputListener) {
            attachedContent.removeEventListener("input", inputListener, true);
        }
        if (attachedContent && keydownListener) {
            attachedContent.removeEventListener("keydown", keydownListener, true);
        }

        attachedContent = content;

        inputListener = (e: Event) => {
            const target = e.target as HTMLElement | null;
            if (!target || target.tagName !== "INPUT") return;
            if (!target.matches(SELECTORS.SETTINGS_SEARCH_INPUT) || target.closest("#enhanced")) return;
            const query = (target as HTMLInputElement).value.trim();
            content.classList.toggle("enhanced-searching", query.length > 0);
            window.requestAnimationFrame(() => settingsSearch.sync(content));
        };

        keydownListener = (e: Event) => {
            if ((e as KeyboardEvent).key !== "Escape") return;
            const target = e.target as HTMLElement | null;
            if (target && target.matches(SELECTORS.SETTINGS_SEARCH_INPUT) && !target.closest("#enhanced")) {
                content.classList.remove("enhanced-searching");
            }
        };

        content.addEventListener("input", inputListener, true);
        content.addEventListener("keydown", keydownListener, true);
    },

    sync: (content?: Element | null): void => {
        const root = content ?? document.querySelector(SELECTORS.SETTINGS_CONTENT);
        if (!root) return;

        settingsSearch.attach(root);

        const searchInput = getSearchInput(root);
        const query = (searchInput?.value ?? "").trim();
        const resultsEl = root.querySelector<HTMLElement>(SELECTORS.SETTINGS_RESULTS);

        const isSearching = query.length > 0 && Boolean(resultsEl);
        root.classList.toggle("enhanced-searching", isSearching);

        if (!resultsEl || !isSearching) return;

        const groupEl = resultsEl.querySelector<HTMLElement>(SELECTORS.SETTINGS_RESULTS_GROUP);
        if (!groupEl) return;

        const entries = collectSearchEntries();
        const matches = matchEntries(entries, query);
        const nativeRows = Array.from(
            groupEl.querySelectorAll<HTMLElement>(`:scope > [data-page]:not([${RESULT_ATTR}])`)
        );
        const renderKey = `${query}|${nativeRows.length}|${matches.map((m) => m.id).join(",")}`;

        if (resultsEl.getAttribute(RENDER_KEY_ATTR) === renderKey) {
            return;
        }
        resultsEl.setAttribute(RENDER_KEY_ATTR, renderKey);

        // Remove previously injected Enhanced rows
        groupEl.querySelectorAll(`[${RESULT_ATTR}]`).forEach((el) => el.remove());

        const emptyEl = resultsEl.querySelector<HTMLElement>(SELECTORS.SETTINGS_RESULTS_EMPTY);
        if (matches.length > 0) {
            if (emptyEl && !emptyEl.hasAttribute(HIDDEN_EMPTY_ATTR)) {
                emptyEl.setAttribute(HIDDEN_EMPTY_ATTR, emptyEl.style.display);
                emptyEl.style.display = "none";
            }

            const sampleNative = nativeRows[0] ?? null;
            const fragment = document.createDocumentFragment();
            for (const entry of matches) {
                fragment.appendChild(buildResultElement(entry, sampleNative, root));
            }
            groupEl.appendChild(fragment);
        } else if (emptyEl && emptyEl.hasAttribute(HIDDEN_EMPTY_ATTR)) {
            emptyEl.style.display = emptyEl.getAttribute(HIDDEN_EMPTY_ATTR) || "";
            emptyEl.removeAttribute(HIDDEN_EMPTY_ATTR);
        }

        updateResultsCount(resultsEl, nativeRows.length, matches.length, query);
    },
};
