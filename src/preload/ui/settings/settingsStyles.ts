/**
 * Styles for the Stremio Enhanced settings pages.
 *
 * Stremio's own class names carry a build hash (e.g. "option-vFOAS") that changes whenever Stremio
 * Web updates, which broke these pages before. The page layout copies Stremio's class names at
 * runtime (see settingsBuilder), and the option rows, buttons and links use the stable classes
 * below. Colours use Stremio Web 5.1's variable names, with the older names as fallbacks.
 */
export const SETTINGS_STYLE_ID = "enhanced-settings-style";

export const SETTINGS_STYLES = `
.enhanced-page-container { display: none; }
.enhanced-open:not(.enhanced-searching) .enhanced-page-container { display: block; }
.enhanced-open:not(.enhanced-searching) [class*="pane-"] > :not(.enhanced-page-container) { display: none !important; }

:where(.enhanced-page) {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
    width: 100%;
    max-width: 52rem;
    margin: 0 auto;
    padding: 1.5rem 1.25rem 3rem;
    box-sizing: border-box;
}
:where(.enhanced-head) {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
}
:where(.enhanced-title) {
    margin: 0;
    font-size: 1.75rem;
    font-weight: 700;
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
}
:where(.enhanced-category) {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
}
:where(.enhanced-category-heading) {
    display: flex;
    align-items: center;
}
:where(.enhanced-category-title) {
    margin: 0;
    font-size: 1.1rem;
    font-weight: 600;
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
}

.enhanced-back-link {
    display: none;
    align-items: center;
    gap: 0.35rem;
    align-self: flex-start;
    padding: 0.35rem 0.75rem 0.35rem 0.4rem;
    margin-bottom: 0.25rem;
    border-radius: var(--border-radius, 0.75rem);
    color: var(--foreground-color-secondary, rgba(255, 255, 255, 0.7));
    font-size: 0.95rem;
    font-weight: 600;
    text-decoration: none;
    cursor: pointer;
    transition: color 0.15s, background-color 0.15s;
}
.enhanced-back-link:hover {
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
    background: var(--surface-background-color, var(--overlay-color, rgba(255, 255, 255, 0.08)));
}
.enhanced-back-icon {
    width: 1.25rem;
    height: 1.25rem;
    flex-shrink: 0;
}
.enhanced-nav-footer-link {
    display: inline !important;
    width: auto !important;
    height: auto !important;
    min-height: 0 !important;
    overflow: visible !important;
    padding: 0 !important;
    margin: 0 0 0 0.35em !important;
    border: none !important;
    border-radius: 0 !important;
    background: transparent !important;
    color: inherit !important;
    font: inherit;
    letter-spacing: inherit;
    text-transform: none;
    text-decoration: none;
    cursor: pointer;
    transition: color 0.15s ease;
}
.enhanced-nav-footer-link:hover {
    color: var(--foreground-color-primary, #fff) !important;
    text-decoration: underline;
}
[class*="settings-content-"]:not(:has(> nav)) .enhanced-back-link {
    display: inline-flex;
}

#enhanced[data-show="themes"] > .enhanced-category:not([data-category="themes"]),
#enhanced[data-show="plugins"] > .enhanced-category:not([data-category="plugins"]),
#enhanced[data-show="marketplace"] > .enhanced-category:not([data-category="marketplace"]),
#enhanced[data-show="downloads"] > .enhanced-category:not([data-category="downloads"]),
#enhanced[data-show="player"] > .enhanced-category:not([data-category="player"]),
#enhanced[data-show="controller"] > .enhanced-category:not([data-category="controller"]),
#enhanced[data-show="general"] > .enhanced-category:not([data-category="general"]),
#enhanced[data-show="server"] > .enhanced-category:not([data-category="server"]),
#enhanced[data-show="updates"] > .enhanced-category:not([data-category="updates"]) { display: none; }

.enhanced-subsection-title {
    color: var(--foreground-color-secondary, rgba(255, 255, 255, 0.6));
    font-size: 0.85rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    margin: 1.25rem 0 0.6rem 0.2rem;
}
.enhanced-subsection-title:first-of-type { margin-top: 0.25rem; }

.enhanced-option {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.9rem 1.1rem;
    margin-bottom: 0.5rem;
    border-radius: var(--border-radius, 0.75rem);
    background: var(--surface-background-color, var(--overlay-color, rgba(255, 255, 255, 0.05)));
}
.enhanced-option-heading { flex: 1; min-width: 0; }
.enhanced-option-label {
    color: var(--foreground-color-primary, var(--primary-foreground-color, rgba(255, 255, 255, 0.9)));
    font-size: 1rem;
}
.enhanced-option-description {
    font-size: 0.85rem;
    color: var(--foreground-color-secondary, rgba(255, 255, 255, 0.55));
    margin-top: 0.25rem;
    line-height: 1.4;
}
/* Stremio Web sets font-size: 1rem on every element, which makes inline tags larger than their text. */
.enhanced-option-description * { font-size: inherit; }
.enhanced-option-content { flex: none; display: flex; align-items: center; gap: 0.5rem; }
.enhanced-option-input-group {
    flex: 0 1 24rem;
    min-width: 14rem;
    display: flex;
    align-items: center;
    gap: 0.6rem;
}
.enhanced-text-input {
    flex: 1;
    min-width: 0;
    height: 2.4rem;
    padding: 0 0.85rem;
    border-radius: 0.45rem;
    border: 1px solid rgba(255, 255, 255, 0.12);
    background: rgba(255, 255, 255, 0.07);
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
    font-size: 0.9rem;
    outline: none;
    box-sizing: border-box;
}
.enhanced-text-input:focus {
    border-color: var(--accent-color, var(--primary-accent-color, #7b5bf5));
}

.enhanced-option-content .button,
.enhanced-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0.55rem 1.2rem;
    border-radius: 2rem;
    background: var(--surface-background-color, var(--overlay-color, rgba(255, 255, 255, 0.08)));
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
}
.enhanced-option-content .button:hover,
.enhanced-button:hover { background: var(--accent-color, var(--primary-accent-color, #7b5bf5)); }

.enhanced-download {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.75rem 1rem;
    padding: 0.9rem 1.1rem;
    margin-bottom: 0.5rem;
    border-radius: var(--border-radius, 0.75rem);
    background: var(--surface-background-color, var(--overlay-color, rgba(255, 255, 255, 0.05)));
}
.enhanced-download-info { flex: 1 1 16rem; min-width: 0; }
.enhanced-download-name {
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
    font-size: 1rem;
    overflow-wrap: anywhere;
}
.enhanced-download-version {
    margin-top: 0.2rem;
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
    font-size: 0.85rem;
    opacity: 0.8;
    overflow-wrap: anywhere;
}
.enhanced-download-status {
    margin-top: 0.25rem;
    color: var(--foreground-color-secondary, rgba(255, 255, 255, 0.55));
    font-size: 0.85rem;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
}
.enhanced-download-status.is-error { color: #ff8787; }
.enhanced-download-bar {
    height: 0.3rem;
    margin-top: 0.6rem;
    border-radius: 1rem;
    background: rgba(255, 255, 255, 0.14);
    overflow: hidden;
}
.enhanced-download-bar > div {
    width: 0;
    height: 100%;
    border-radius: inherit;
    background: var(--accent-color, var(--primary-accent-color, #7b5bf5));
    transition: width 0.4s linear;
}
.enhanced-download-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.enhanced-download-actions .enhanced-button.is-confirming { background: #c92a2a; }
.enhanced-download-empty {
    padding: 0.4rem 0.2rem;
    color: var(--foreground-color-secondary, rgba(255, 255, 255, 0.55));
    font-size: 0.9rem;
}

.enhanced-link {
    display: block;
    padding: 0.8rem 1rem;
    border-radius: var(--border-radius, 0.75rem);
    background: var(--surface-background-color, var(--overlay-color, rgba(255, 255, 255, 0.05)));
    cursor: pointer;
}
.enhanced-link a { color: inherit; text-decoration: none; }
.enhanced-link-label { color: var(--foreground-color-primary, var(--primary-foreground-color, #fff)); font-weight: 600; }
.enhanced-link:hover { background: var(--accent-color, var(--primary-accent-color, #7b5bf5)); }

.marketplace-item-card {
    transition: border-color 0.2s, background-color 0.2s;
}
.marketplace-item-card:hover {
    border-color: rgba(255, 255, 255, 0.16) !important;
    background-color: rgba(255, 255, 255, 0.06) !important;
}
.marketplace-title {
    white-space: normal !important;
    overflow: visible !important;
    text-overflow: unset !important;
    word-break: break-word !important;
    max-width: none !important;
}
.marketplace-repo-btn:hover {
    background: rgba(255, 255, 255, 0.16) !important;
    color: #fff !important;
}
.enhanced-shader-group-title {
    color: var(--foreground-color-secondary, rgba(255, 255, 255, 0.6));
    font-size: 0.78rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    margin: 0.9rem 0 0.45rem 0.2rem;
}
.enhanced-shader-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
    gap: 0.65rem;
    margin-bottom: 0.5rem;
}
.enhanced-shader-card {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 0.35rem;
    padding: 0.85rem 1rem;
    border-radius: var(--border-radius, 0.75rem);
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: var(--surface-background-color, var(--overlay-color, rgba(255, 255, 255, 0.05)));
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
    text-align: left;
    cursor: pointer;
    transition: border-color 0.2s, background-color 0.2s, opacity 0.2s;
}
.enhanced-shader-card:hover:not(:disabled) {
    border-color: rgba(255, 255, 255, 0.22);
    background: rgba(255, 255, 255, 0.09);
}
.enhanced-shader-card.active {
    border-color: var(--accent-color, var(--primary-accent-color, #7b5bf5));
    background: rgba(123, 91, 245, 0.18);
}
.enhanced-shader-card:disabled {
    opacity: 0.65;
    cursor: wait;
}
.enhanced-shader-card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
}
.enhanced-shader-card-name {
    font-weight: 600;
    font-size: 0.94rem;
}
.enhanced-shader-card-desc {
    font-size: 0.8rem;
    line-height: 1.35;
    color: var(--foreground-color-secondary, rgba(255, 255, 255, 0.58));
}
.enhanced-shader-badge {
    font-size: 0.72rem;
    font-weight: 700;
    padding: 0.14rem 0.5rem;
    border-radius: 999px;
    flex-shrink: 0;
}
.enhanced-shader-badge.ready {
    background: rgba(81, 207, 102, 0.18);
    color: #8ce99a;
}
.enhanced-shader-badge.download {
    background: rgba(255, 255, 255, 0.12);
    color: rgba(255, 255, 255, 0.82);
}
.enhanced-shader-badge.loading {
    background: rgba(252, 196, 25, 0.2);
    color: #ffe066;
}
.enhanced-patch-notes {
    margin-top: 0.9rem;
    padding: 1rem 1.15rem;
    border-radius: var(--border-radius, 0.75rem);
    background: var(--surface-background-color, var(--overlay-color, rgba(255, 255, 255, 0.05)));
    border: 1px solid rgba(255, 255, 255, 0.08);
    max-height: 300px;
    overflow-y: auto;
    font-size: 0.88rem;
    line-height: 1.5;
}
#mods-list,
#enhanced-plugins-list,
#enhanced-themes-list {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1rem;
    width: 100%;
    box-sizing: border-box;
    align-items: stretch;
}
#enhanced-plugins-list > [name$="-box"],
#enhanced-themes-list > [name$="-box"] {
    display: flex;
    min-width: 0;
}
#enhanced-plugins-list > [name$="-box"] > .enhanced-mod-card,
#enhanced-themes-list > [name$="-box"] > .enhanced-mod-card {
    width: 100%;
    margin-bottom: 0 !important;
}
#mods-list > :not(.marketplace-item-card),
#enhanced-plugins-list > :not([name$="-box"]),
#enhanced-themes-list > :not([name$="-box"]) {
    grid-column: 1 / -1;
}
@media (max-width: 720px) {
    #mods-list,
    #enhanced-plugins-list,
    #enhanced-themes-list {
        grid-template-columns: 1fr;
    }
    .enhanced-option {
        flex-wrap: wrap;
    }
}
.enhanced-toolbar-row {
    flex-wrap: wrap;
}
.enhanced-layout-controls {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 0.65rem;
    flex-wrap: wrap;
}
.enhanced-icon-button {
    width: 2.35rem;
    height: 2.35rem;
    padding: 0;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.1);
    box-sizing: border-box;
}
.enhanced-icon-button.active {
    background: var(--accent-color, var(--primary-accent-color, #7b5bf5));
    border-color: transparent;
}
#enhanced[data-list-columns="1"] #mods-list,
#enhanced[data-list-columns="1"] #enhanced-plugins-list,
#enhanced[data-list-columns="1"] #enhanced-themes-list {
    grid-template-columns: 1fr;
}
.enhanced-page-container.enhanced-wide-layout,
.enhanced-page-container.enhanced-wide-layout > #enhanced,
.enhanced-page-container.enhanced-wide-layout > #enhanced > .enhanced-category {
    max-width: none !important;
    width: 100% !important;
    flex: 1 1 100% !important;
    box-sizing: border-box;
}
#enhanced .enhanced-button:focus-visible,
#enhanced .enhanced-link:focus-visible,
#enhanced .enhanced-icon-button:focus-visible,
#enhanced .enhanced-shader-card:focus-visible,
#enhanced .enhanced-action-btn:focus-visible,
#enhanced .enhanced-icon-action:focus-visible,
#enhanced .marketplace-repo-btn:focus-visible,
#enhanced .enhanced-toggle:focus-visible,
#enhanced select:focus-visible,
#enhanced input:focus-visible {
    outline: 2px solid var(--accent-color, var(--primary-accent-color, #7b5bf5)) !important;
    outline-offset: 2px !important;
}
#enhanced .marketplace-item-card:focus-within,
#enhanced .enhanced-option:focus-within {
    border-color: var(--accent-color, var(--primary-accent-color, #7b5bf5)) !important;
}
.enhanced-markdown {
    font-size: 0.9rem;
    line-height: 1.55;
    color: #d4d4d8;
    overflow: visible !important;
}
.enhanced-markdown > :first-child { margin-top: 0; }
.enhanced-markdown > :last-child { margin-bottom: 0; }
.enhanced-markdown h1,
.enhanced-markdown h2,
.enhanced-markdown h3,
.enhanced-markdown h4,
.enhanced-markdown h5,
.enhanced-markdown h6 {
    color: #fff;
    font-weight: 700;
    line-height: 1.3;
    margin: 12px 0 6px;
    overflow: visible !important;
}
.enhanced-markdown h1 { font-size: 1.15rem; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 3px; }
.enhanced-markdown h2 { font-size: 1.03rem; border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 2px; }
.enhanced-markdown h3 { font-size: 0.95rem; }
.enhanced-markdown h4 { font-size: 0.9rem; }
.enhanced-markdown p { margin: 5px 0; overflow: visible !important; }
.enhanced-markdown ul,
.enhanced-markdown ol {
    display: block !important;
    overflow: visible !important;
    margin: 5px 0 8px 0 !important;
    padding: 0 0 0 1.5rem !important;
}
.enhanced-markdown ul { list-style: disc outside !important; list-style-type: disc !important; }
.enhanced-markdown ol { list-style: decimal outside !important; list-style-type: decimal !important; }
.enhanced-markdown li {
    display: list-item !important;
    overflow: visible !important;
    list-style: inherit !important;
    list-style-type: inherit !important;
    margin: 3px 0 !important;
    color: #e4e4e7;
}
.enhanced-markdown li::marker { color: rgba(255, 255, 255, 0.72); }
.enhanced-markdown li > ul { list-style-type: circle !important; margin: 3px 0 3px 0 !important; }
.enhanced-markdown li > ol { margin: 3px 0 3px 0 !important; }
.enhanced-markdown a { color: #a78bfa; text-decoration: underline; }
.enhanced-markdown code {
    background: rgba(255,255,255,0.1);
    padding: 1px 5px;
    border-radius: 4px;
    font-size: 0.86em;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
.enhanced-markdown pre {
    background: rgba(0,0,0,0.35);
    border: 1px solid rgba(255,255,255,0.08);
    border-radius: 6px;
    padding: 8px 10px;
    overflow-x: auto;
    white-space: pre;
    margin: 6px 0;
}
.enhanced-markdown pre code { background: transparent; padding: 0; }
.enhanced-markdown details { margin: 8px 0; padding: 8px 12px; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 6px; }
.enhanced-markdown summary { cursor: pointer; font-weight: 600; color: #fff; }
.enhanced-markdown summary { list-style: none; }
.enhanced-markdown summary::before { content: "\\25B8"; display: inline-block; width: 1.1em; transition: transform 0.15s ease; transform-origin: 0.3em 55%; }
.enhanced-markdown details[open] > summary::before { transform: rotate(90deg); }
.enhanced-markdown blockquote {
    margin: 6px 0;
    padding: 4px 10px;
    border-left: 3px solid rgba(167,139,250,0.65);
    color: rgba(255,255,255,0.72);
    background: rgba(255,255,255,0.03);
    border-radius: 0 4px 4px 0;
}
.enhanced-markdown hr {
    border: none;
    border-top: 1px solid rgba(255,255,255,0.12);
    margin: 10px 0;
}
.enhanced-markdown table {
    width: 100%;
    border-collapse: collapse;
    margin: 6px 0;
    font-size: 0.86rem;
}
.enhanced-markdown th,
.enhanced-markdown td {
    border: 1px solid rgba(255,255,255,0.12);
    padding: 5px 8px;
    text-align: left;
}
.enhanced-markdown th {
    background: rgba(255,255,255,0.06);
    color: #fff;
    font-weight: 600;
}
.enhanced-markdown img { max-width: 100%; height: auto; border-radius: 6px; }
.enhanced-search-result {
    position: relative;
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    min-height: 4.25rem;
    padding: 0.75rem 1.25rem;
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
    text-decoration: none;
    box-sizing: border-box;
    cursor: pointer;
    border-radius: 0.75rem;
    transition: background-color 0.15s;
}
.enhanced-search-result:hover,
.enhanced-search-result:focus-visible {
    background-color: var(--surface-background-color, rgba(255, 255, 255, 0.08));
}
.enhanced-search-result-text {
    flex: 1;
    min-width: 0;
}
.enhanced-search-result-label {
    line-height: 1.4;
}
.enhanced-search-result-crumb {
    margin-top: 0.1rem;
    font-size: 0.875rem;
    line-height: 1.45;
    opacity: 0.6;
}
.enhanced-search-result-chevron {
    flex: none;
    width: 1rem;
    height: 1rem;
    opacity: 0.6;
}
@keyframes enhancedSearchHitPulse {
    0% { box-shadow: 0 0 0 2px var(--accent-color, var(--primary-accent-color, #7b5bf5)); background-color: rgba(123, 91, 245, 0.22); }
    100% { box-shadow: 0 0 0 0 transparent; }
}
.enhanced-search-hit {
    animation: enhancedSearchHitPulse 1.8s ease-out;
}
.enhanced-option.enhanced-font-option {
    flex-wrap: wrap;
    position: relative;
    overflow: visible !important;
}
.enhanced-option.enhanced-font-option.is-font-open {
    z-index: 40;
}
.enhanced-font-controls {
    flex: 0 1 24rem;
    min-width: 15rem;
    display: flex;
    align-items: center;
    gap: 0.55rem;
    position: relative;
    overflow: visible !important;
}
.enhanced-font-combobox {
    position: relative;
    flex: 1;
    min-width: 0;
    overflow: visible !important;
}
.enhanced-font-input {
    width: 100%;
    height: 2.5rem;
    padding: 0 2.15rem 0 0.85rem;
    border-radius: 0.55rem;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(255, 255, 255, 0.07);
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
    font-size: 0.9rem;
    outline: none;
    box-sizing: border-box;
    transition: border-color 0.15s, background-color 0.15s;
}
.enhanced-font-input:focus {
    border-color: var(--accent-color, var(--primary-accent-color, #7b5bf5));
    background: rgba(255, 255, 255, 0.1);
}
.enhanced-font-input::placeholder {
    color: rgba(255, 255, 255, 0.45);
}
.enhanced-font-chevron {
    position: absolute;
    right: 0.6rem;
    top: 50%;
    transform: translateY(-50%);
    width: 1rem;
    height: 1rem;
    color: rgba(255, 255, 255, 0.55);
    pointer-events: none;
    transition: transform 0.15s ease;
}
.enhanced-font-option.is-font-open .enhanced-font-chevron {
    transform: translateY(-50%) rotate(180deg);
}
.enhanced-font-reset-btn.is-disabled {
    opacity: 0.42;
    pointer-events: none;
}
.enhanced-font-dropdown {
    position: fixed !important;
    inset: auto;
    right: auto !important;
    margin: 0 !important;
    max-height: 310px !important;
    overflow-y: auto !important;
    overflow-x: hidden !important;
    padding: 6px !important;
    box-sizing: border-box !important;
    border-radius: 12px !important;
    background: rgba(16, 15, 26, 0.98) !important;
    border: 1px solid rgba(255, 255, 255, 0.16) !important;
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.78) !important;
    backdrop-filter: blur(16px) !important;
    z-index: 2147483647 !important;
    display: none;
    color: #f4f4f5 !important;
    scrollbar-width: thin !important;
    scrollbar-color: rgba(255, 255, 255, 0.24) transparent !important;
}
.enhanced-font-dropdown.is-open,
.enhanced-font-dropdown:popover-open {
    display: block !important;
}
.enhanced-font-dropdown::-webkit-scrollbar {
    width: 6px;
}
.enhanced-font-dropdown::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.24);
    border-radius: 999px;
}
.enhanced-font-group-label {
    padding: 6px 10px 4px !important;
    font-size: 11px !important;
    font-weight: 700 !important;
    letter-spacing: 0.06em !important;
    text-transform: uppercase !important;
    color: rgba(255, 255, 255, 0.48) !important;
    user-select: none !important;
    overflow: visible !important;
}
.enhanced-font-item {
    display: flex !important;
    align-items: center !important;
    justify-content: space-between !important;
    gap: 8px !important;
    padding: 8px 10px !important;
    border-radius: 8px !important;
    color: #f4f4f5 !important;
    font-size: 14px !important;
    line-height: 1.35 !important;
    cursor: pointer !important;
    user-select: none !important;
    overflow: visible !important;
    transition: background-color 0.1s ease !important;
}
.enhanced-font-item:hover,
.enhanced-font-item.is-highlighted {
    background: rgba(123, 91, 245, 0.28) !important;
    color: #ffffff !important;
}
.enhanced-font-item.is-selected {
    background: rgba(123, 91, 245, 0.2) !important;
}
.enhanced-font-item-name {
    min-width: 0 !important;
    flex: 1 1 auto !important;
    overflow: hidden !important;
    text-overflow: ellipsis !important;
    white-space: nowrap !important;
}
.enhanced-font-item-tag {
    flex: none !important;
    font-family: ui-sans-serif, system-ui, -apple-system, sans-serif !important;
    font-size: 11px !important;
    font-weight: 600 !important;
    padding: 2px 7px !important;
    border-radius: 999px !important;
    background: rgba(255, 255, 255, 0.1) !important;
    color: rgba(255, 255, 255, 0.74) !important;
    overflow: visible !important;
}
.enhanced-font-item.is-selected .enhanced-font-item-tag {
    background: rgba(123, 91, 245, 0.45) !important;
    color: #ede9fe !important;
}
.enhanced-font-more {
    text-align: center !important;
    padding: 8px 10px !important;
    margin-top: 4px !important;
    border-radius: 8px !important;
    font-size: 12.5px !important;
    font-weight: 600 !important;
    color: #c4b5fd !important;
    background: rgba(123, 91, 245, 0.16) !important;
    cursor: pointer !important;
    user-select: none !important;
    overflow: visible !important;
}
.enhanced-font-more:hover {
    background: rgba(123, 91, 245, 0.28) !important;
    color: #ffffff !important;
}
.enhanced-font-preview {
    flex: 1 0 100%;
    margin-top: 0.2rem;
    padding: 0.65rem 0.95rem;
    border-radius: 0.6rem;
    background: linear-gradient(135deg, rgba(10, 10, 16, 0.78), rgba(24, 22, 36, 0.72));
    border: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    flex-wrap: wrap;
}
.enhanced-font-preview-sample {
    font-size: 1.04rem;
    color: #ffffff;
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.95), 0 0 8px rgba(0, 0, 0, 0.85);
    line-height: 1.35;
}
.enhanced-font-preview-badge {
    font-size: 0.74rem;
    font-weight: 600;
    padding: 2px 9px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.09);
    color: rgba(255, 255, 255, 0.75);
    white-space: nowrap;
}
`;
