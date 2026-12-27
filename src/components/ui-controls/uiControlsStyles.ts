export const UI_CONTROLS_STYLE_ID = "enhanced-ui-controls-styles";

export const UI_CONTROLS_STYLES = `
/* Toggle switch styled with Stremio CSS variables (zero hashed class dependencies) */
.enhanced-toggle {
    position: relative;
    display: inline-flex;
    align-items: center;
    width: 3.1rem;
    height: 1.75rem;
    padding: 0.2rem;
    border-radius: 999px;
    background-color: var(--surface-background-color, rgba(255, 255, 255, 0.16));
    border: 1px solid rgba(255, 255, 255, 0.14);
    cursor: pointer;
    box-sizing: border-box;
    flex-shrink: 0;
    outline: none;
    transition: background-color 0.18s ease, border-color 0.18s ease;
}
.enhanced-toggle:hover {
    border-color: rgba(255, 255, 255, 0.28);
}
.enhanced-toggle.checked {
    background-color: var(--accent-color, var(--primary-accent-color, #7b5bf5));
    border-color: transparent;
}
.enhanced-toggle-thumb {
    width: 1.25rem;
    height: 1.25rem;
    border-radius: 50%;
    background-color: var(--foreground-color-primary, #fff);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4);
    transform: translateX(0);
    transition: transform 0.18s ease;
    pointer-events: none;
}
.enhanced-toggle.checked .enhanced-toggle-thumb {
    transform: translateX(1.35rem);
}
.enhanced-toggle:focus-visible {
    outline: 2px solid var(--accent-color, var(--primary-accent-color, #7b5bf5));
    outline-offset: 2px;
}

/* Select dropdown */
.enhanced-ui-select {
    min-width: 170px;
    height: 40px;
    padding: 0 38px 0 16px;
    border-radius: 20px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    background-color: rgba(255, 255, 255, 0.08);
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='rgba(255,255,255,0.78)' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 14px center;
    background-size: 13px 13px;
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
    font-size: 0.92rem;
    outline: none;
    appearance: none;
    -webkit-appearance: none;
    cursor: pointer;
    box-sizing: border-box;
    transition: border-color 0.15s ease, background-color 0.15s ease;
}
.enhanced-ui-select:hover {
    background-color: rgba(255, 255, 255, 0.12);
}
.enhanced-ui-select:focus-visible {
    border-color: var(--accent-color, var(--primary-accent-color, #7b5bf5));
    outline: 2px solid var(--accent-color, var(--primary-accent-color, #7b5bf5));
    outline-offset: 2px;
}
.enhanced-ui-select option {
    background-color: #1a1a24;
    color: #fff;
}

/* Text input */
.enhanced-input {
    width: 100%;
    height: 40px;
    padding: 0 14px;
    border-radius: 0.5rem;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background-color: rgba(255, 255, 255, 0.07);
    color: var(--foreground-color-primary, var(--primary-foreground-color, #fff));
    font-size: 0.94rem;
    outline: none;
    box-sizing: border-box;
    transition: border-color 0.15s ease, background-color 0.15s ease;
}
.enhanced-input:focus {
    border-color: var(--accent-color, var(--primary-accent-color, #7b5bf5));
    background-color: rgba(255, 255, 255, 0.1);
}
.enhanced-input::placeholder {
    color: rgba(255, 255, 255, 0.45);
}

/* Slider row */
.enhanced-slider-wrap {
    display: flex;
    align-items: center;
    gap: 12px;
}
.enhanced-slider {
    -webkit-appearance: none;
    appearance: none;
    width: 160px;
    height: 20px;
    margin: 0;
    padding: 0;
    border: none;
    background: transparent !important;
    overflow: visible !important;
    outline: none;
    cursor: pointer;
}
.enhanced-slider::-webkit-slider-runnable-track {
    height: 6px;
    border-radius: 999px;
    background: linear-gradient(
        to right,
        var(--accent-color, var(--primary-accent-color, #7b5bf5)) var(--slider-progress, 0%),
        rgba(255, 255, 255, 0.22) var(--slider-progress, 0%)
    );
}
.enhanced-slider:hover::-webkit-slider-runnable-track {
    background: linear-gradient(
        to right,
        var(--accent-color, var(--primary-accent-color, #7b5bf5)) var(--slider-progress, 0%),
        rgba(255, 255, 255, 0.3) var(--slider-progress, 0%)
    );
}
.enhanced-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 16px;
    height: 16px;
    margin-top: -5px;
    border-radius: 50%;
    background: var(--accent-color, var(--primary-accent-color, #7b5bf5));
    border: 2px solid var(--foreground-color-primary, #fff);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.45);
    cursor: pointer;
    transition: transform 0.12s ease, box-shadow 0.12s ease;
}
.enhanced-slider::-webkit-slider-thumb:hover {
    transform: scale(1.12);
    box-shadow: 0 0 0 4px rgba(123, 91, 245, 0.28);
}
.enhanced-slider:focus-visible::-webkit-slider-thumb {
    box-shadow: 0 0 0 4px rgba(123, 91, 245, 0.45);
}
.enhanced-slider-value {
    min-width: 48px;
    text-align: right;
    font-variant-numeric: tabular-nums;
    opacity: 0.9;
}

/* Mod (Theme / Plugin / Marketplace) cards & action buttons */
.enhanced-mod-card {
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 0.85rem;
    padding: 1.1rem 1.25rem;
    border-radius: var(--border-radius, 0.75rem);
    background-color: var(--surface-background-color, rgba(255, 255, 255, 0.05));
    border: 1px solid rgba(255, 255, 255, 0.08);
    transition: border-color 0.2s ease, background-color 0.2s ease;
}
.enhanced-mod-card:hover {
    border-color: rgba(255, 255, 255, 0.16);
    background-color: rgba(255, 255, 255, 0.07);
}
.enhanced-mod-card:focus-within {
    border-color: var(--accent-color, var(--primary-accent-color, #7b5bf5));
}
.enhanced-mod-body {
    display: flex;
    align-items: flex-start;
    gap: 1rem;
    min-width: 0;
}
.enhanced-mod-logo {
    width: 4rem;
    height: 4rem;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.35);
    border-radius: 0.45rem;
    overflow: hidden;
    padding: 0.25rem;
    box-sizing: border-box;
    color: var(--foreground-color-primary, #fff);
}
.enhanced-mod-logo img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    border-radius: 4px;
}
.enhanced-mod-info {
    flex: 1;
    min-width: 0;
}
.enhanced-mod-header {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 0.55rem;
    margin-bottom: 0.35rem;
}
.enhanced-mod-name {
    font-size: 1.15rem;
    font-weight: 700;
    color: var(--foreground-color-primary, #fff);
    line-height: 1.35;
    word-break: break-word;
}
.enhanced-mod-version {
    font-size: 0.8rem;
    font-weight: 500;
    color: var(--foreground-color-secondary, rgba(255, 255, 255, 0.52));
    white-space: nowrap;
}
.enhanced-mod-badge {
    font-size: 0.72rem;
    text-transform: uppercase;
    font-weight: 600;
    padding: 0.15rem 0.5rem;
    border-radius: 0.25rem;
    background: rgba(115, 91, 242, 0.25);
    color: #c4b5fd;
    border: 1px solid rgba(115, 91, 242, 0.4);
    white-space: nowrap;
}
.enhanced-mod-desc {
    font-size: 0.88rem;
    color: var(--foreground-color-secondary, rgba(255, 255, 255, 0.75));
    line-height: 1.48;
    word-break: break-word;
}
.enhanced-mod-footer {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 0.65rem;
    margin-top: auto;
    padding-top: 0.75rem;
    border-top: 1px solid rgba(255, 255, 255, 0.07);
    box-sizing: border-box;
}
.enhanced-mod-footer.align-start {
    justify-content: flex-start;
}
.enhanced-action-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 6.2rem;
    padding: 0.5rem 1.15rem;
    border-radius: 0.4rem;
    font-size: 0.88rem;
    font-weight: 700;
    color: #fff;
    cursor: pointer;
    user-select: none;
    transition: filter 0.15s ease, background-color 0.15s ease;
    box-sizing: border-box;
}
.enhanced-action-btn:focus-visible {
    outline: 2px solid var(--accent-color, var(--primary-accent-color, #7b5bf5));
    outline-offset: 2px;
}
.enhanced-action-btn.is-install {
    background-color: var(--action-background-color, var(--action-color, var(--accent-color, var(--primary-accent-color, #735bf2))));
}
.enhanced-action-btn.is-install:hover:not(.disabled) {
    filter: brightness(1.1);
}
.enhanced-action-btn.is-uninstall {
    background-color: rgba(220, 38, 38, 0.78);
}
.enhanced-action-btn.is-uninstall:hover:not(.disabled) {
    background-color: rgba(220, 38, 38, 0.95);
}
.enhanced-action-btn.is-applied,
.enhanced-action-btn.disabled {
    background-color: var(--surface-background-color, rgba(255, 255, 255, 0.12));
    color: rgba(255, 255, 255, 0.75);
    cursor: default;
}
.enhanced-action-btn.is-update {
    background-color: #d99b1e;
    color: #111;
}
.enhanced-action-btn.is-update:hover {
    filter: brightness(1.08);
}
.enhanced-icon-action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2.2rem;
    height: 2.2rem;
    border-radius: 0.45rem;
    background: rgba(255, 255, 255, 0.08);
    color: var(--foreground-color-primary, #fff);
    cursor: pointer;
    transition: background-color 0.15s ease;
}
.enhanced-icon-action:hover {
    background: rgba(255, 255, 255, 0.16);
}
.enhanced-icon-action:focus-visible {
    outline: 2px solid var(--accent-color, var(--primary-accent-color, #7b5bf5));
    outline-offset: 2px;
}
.enhanced-icon-action svg {
    width: 1.2rem;
    height: 1.2rem;
    fill: currentColor;
}
`;

export function injectUiControlStyles(): void {
    if (document.getElementById(UI_CONTROLS_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = UI_CONTROLS_STYLE_ID;
    style.textContent = UI_CONTROLS_STYLES;
    document.head.appendChild(style);
}
