import { webFrame } from 'electron';
import { mpvPlayerAPI } from '../../api/mpvPlayer';
import { formatCssFontFamily, normalizeSystemFontList, sanitizeSubFont } from '../../../utils/SubtitleFont';

interface LocalFontDataLike {
    family?: string;
}

const FONT_ATTR = 'data-enhanced-subfont';
const CUE_FONT_STYLE_ID = 'stremio-enhanced-cue-font';

let initialized = false;
let observer: MutationObserver | null = null;
let applyScheduled = false;
let currentSubFont: string | null = null;
let currentSubFontOverrideAss = false;
let cachedInstalledFonts: string[] | null = null;
let fontsLoadPromise: Promise<string[]> | null = null;

function isPlayerRoute(): boolean {
    const hash = window.location.hash || '';
    if (hash.startsWith('#/player') || hash.includes('/player/')) return true;
    return document.querySelector('[class*="player-container"]') !== null;
}

function isInsideExcludedUi(el: HTMLElement): boolean {
    return Boolean(
        el.closest(
            '#stremio-enhanced-bridge-host, #stremio-enhanced-stats-hud, #stremio-enhanced-shader-popover, ' +
            '#stremio-enhanced-subsync-backdrop, #stremio-enhanced-subsync-picker, ' +
            '#stremio-enhanced-thumb-preview, #stremio-enhanced-virtual-cursor, ' +
            '[class*="control-bar"], [class*="menu-container"], [class*="nav-bar"], [class*="buffering-loader"], ' +
            '[class*="indicator-layer"], [class*="volume-change-indicator"]'
        )
    );
}

function clearHtmlSubtitlesFont(): void {
    const tagged = document.querySelectorAll<HTMLElement>(`[${FONT_ATTR}="true"]`);
    for (const el of Array.from(tagged)) {
        el.style.removeProperty('font-family');
        el.removeAttribute(FONT_ATTR);
    }
}

function applyHtmlSubtitlesFont(): void {
    if (!currentSubFont) {
        clearHtmlSubtitlesFont();
        return;
    }
    if (!isPlayerRoute()) return;

    const cssFont = formatCssFontFamily(currentSubFont);
    if (!cssFont) return;

    const root =
        document.querySelector<HTMLElement>('[class*="video-container"]') ||
        document.querySelector<HTMLElement>('[class*="player-container"]');
    if (!root) return;

    const candidates = root.querySelectorAll<HTMLElement>('[style*="font-size"], [class*="subtitle"]');
    for (const el of Array.from(candidates)) {
        if (isInsideExcludedUi(el)) continue;

        const hasInlineFontSize = Boolean(el.style.fontSize);
        const isSubtitleClass = typeof el.className === 'string' && /subtitle/i.test(el.className);
        if (!hasInlineFontSize && !isSubtitleClass) continue;

        // For inline font-size nodes without a subtitle class, verify they belong to a non-interactive
        // overlay (matching @stremio/stremio-video's withHTMLSubtitles overlay with pointer-events: none).
        if (!isSubtitleClass) {
            let inOverlay = false;
            let curr: HTMLElement | null = el;
            while (curr && curr !== root) {
                if (curr.style.pointerEvents === 'none' || window.getComputedStyle(curr).pointerEvents === 'none') {
                    inOverlay = true;
                    break;
                }
                curr = curr.parentElement;
            }
            if (!inOverlay) continue;
        }

        if (
            el.style.getPropertyValue('font-family') !== cssFont ||
            el.style.getPropertyPriority('font-family') !== 'important'
        ) {
            el.style.setProperty('font-family', cssFont, 'important');
        }
        el.setAttribute(FONT_ATTR, 'true');
    }
}

function scheduleApplyHtmlSubtitlesFont(): void {
    if (!currentSubFont || applyScheduled || !isPlayerRoute()) return;
    applyScheduled = true;
    requestAnimationFrame(() => {
        applyScheduled = false;
        applyHtmlSubtitlesFont();
    });
}

function syncObserver(): void {
    if (currentSubFont && isPlayerRoute()) {
        if (!observer && document.body) {
            const target = document.getElementById('app') || document.body;
            observer = new MutationObserver((mutations) => {
                if (!currentSubFont || !isPlayerRoute()) {
                    syncObserver();
                    return;
                }
                for (const m of mutations) {
                    const targetEl = m.target instanceof HTMLElement ? m.target : m.target.parentElement;
                    if (targetEl && isInsideExcludedUi(targetEl)) continue;
                    if (m.type === 'childList') {
                        scheduleApplyHtmlSubtitlesFont();
                        return;
                    }
                    if (m.attributeName === 'style' && targetEl?.closest('[class*="video-container"]')) {
                        scheduleApplyHtmlSubtitlesFont();
                        return;
                    }
                }
            });
            observer.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
        }
        scheduleApplyHtmlSubtitlesFont();
    } else {
        if (observer) {
            observer.disconnect();
            observer = null;
        }
        if (!currentSubFont) {
            clearHtmlSubtitlesFont();
        }
    }
}

export function getSubtitleFontState(): string | null {
    return currentSubFont;
}

export function getSubtitleFontOverrideAssState(): boolean {
    return currentSubFontOverrideAss;
}

export function syncSubtitleFontSettingsUI(): void {
    const input = document.getElementById('subfontInput') as HTMLInputElement | null;
    if (input && document.activeElement !== input) {
        input.value = currentSubFont ?? '';
    }

    const resetBtn = document.getElementById('subfontResetBtn');
    if (resetBtn) {
        resetBtn.classList.toggle('is-disabled', currentSubFont === null);
        resetBtn.setAttribute('aria-disabled', currentSubFont === null ? 'true' : 'false');
    }

    const previewText = document.getElementById('subfontPreviewText');
    if (previewText) {
        if (currentSubFont) {
            previewText.style.fontFamily = formatCssFontFamily(currentSubFont);
        } else {
            previewText.style.removeProperty('font-family');
        }
    }

    const previewBadge = document.getElementById('subfontPreviewBadge');
    if (previewBadge) {
        previewBadge.textContent = currentSubFont ? currentSubFont : 'Default (Stremio / MPV)';
    }

    const assToggle = document.getElementById('subfontOverrideAssToggle');
    if (assToggle) {
        assToggle.classList.toggle('checked', currentSubFontOverrideAss);
        assToggle.setAttribute('aria-checked', currentSubFontOverrideAss ? 'true' : 'false');
    }
}

/** Embedded subtitles in the HTML5 player are drawn by Chromium, which only ::cue rules can style. */
function applyCueFont(): void {
    const cssFont = currentSubFont ? formatCssFontFamily(currentSubFont) : '';
    let style = document.getElementById(CUE_FONT_STYLE_ID);
    if (!cssFont) {
        style?.remove();
        return;
    }
    if (!style) {
        style = document.createElement('style');
        style.id = CUE_FONT_STYLE_ID;
        document.head.appendChild(style);
    }
    style.textContent = `video::cue { font-family: ${cssFont} !important; }`;
}

export function setSubtitleFontState(font: string | null): void {
    currentSubFont = sanitizeSubFont(font);
    applyCueFont();
    syncObserver();
    syncSubtitleFontSettingsUI();
}

export function setSubtitleFontOverrideAssState(enabled: boolean): void {
    currentSubFontOverrideAss = Boolean(enabled);
    syncSubtitleFontSettingsUI();
}

export async function applySubtitleFont(font: string | null): Promise<string | null> {
    const normalized = sanitizeSubFont(font);
    setSubtitleFontState(normalized);
    try {
        const applied = await mpvPlayerAPI.setSubFont(normalized);
        setSubtitleFontState(applied);
        return applied;
    } catch {
        return normalized;
    }
}

export async function applySubtitleFontOverrideAss(enabled: boolean): Promise<boolean> {
    const next = Boolean(enabled);
    setSubtitleFontOverrideAssState(next);
    try {
        const applied = await mpvPlayerAPI.setSubFontOverrideAss(next);
        setSubtitleFontOverrideAssState(applied);
        return applied;
    } catch {
        return next;
    }
}

async function queryChromiumLocalFonts(): Promise<string[]> {
    // 1. Try direct Chromium Local Font Access API on current window (fast, zero-IPC)
    try {
        const queryFn = (window as Window & { queryLocalFonts?: () => Promise<LocalFontDataLike[]> }).queryLocalFonts;
        if (typeof queryFn === 'function') {
            const entries = await queryFn.call(window);
            if (Array.isArray(entries) && entries.length > 0) {
                const families = entries.map((f) => (f && typeof f.family === 'string' ? f.family : ''));
                const normalized = normalizeSystemFontList(families);
                if (normalized.length > 0) return normalized;
            }
        }
    } catch {
        // Fall through to main-world call with userGesture=true
    }

    // 2. Try Chromium Local Font Access API in main world with explicit Electron userGesture=true
    try {
        const rawFamilies = await webFrame.executeJavaScript(
            `(async () => {
                if (typeof window.queryLocalFonts !== 'function') return [];
                const fonts = await window.queryLocalFonts();
                if (!Array.isArray(fonts)) return [];
                const seen = new Set();
                const out = [];
                for (let i = 0; i < fonts.length; i++) {
                    const fam = fonts[i] && typeof fonts[i].family === 'string' ? fonts[i].family : '';
                    if (fam && !seen.has(fam)) {
                        seen.add(fam);
                        out.push(fam);
                    }
                }
                return out;
            })()`,
            true
        );
        if (Array.isArray(rawFamilies) && rawFamilies.length > 0) {
            const normalized = normalizeSystemFontList(rawFamilies as string[]);
            if (normalized.length > 0) return normalized;
        }
    } catch {
        // Fall through to OS fallback
    }

    return [];
}

/**
 * Loads all installed system font families using Chromium's Local Font Access API
 * (`window.queryLocalFonts()`), caching results for the session and falling back to
 * main-process OS enumeration if the Chromium API is unavailable.
 */
export async function loadInstalledSystemFonts(forceRefresh = false): Promise<string[]> {
    if (cachedInstalledFonts && !forceRefresh) {
        return cachedInstalledFonts;
    }
    if (fontsLoadPromise && !forceRefresh) {
        return fontsLoadPromise;
    }

    fontsLoadPromise = (async () => {
        let fonts = await queryChromiumLocalFonts();
        if (fonts.length === 0) {
            fonts = await mpvPlayerAPI.getSystemFonts().catch(() => []);
            fonts = normalizeSystemFontList(fonts);
        }
        if (fonts.length > 0) {
            cachedInstalledFonts = fonts;
        }
        fontsLoadPromise = null;
        return fonts;
    })();

    return fontsLoadPromise;
}

export function getCachedSystemFonts(): string[] | null {
    return cachedInstalledFonts;
}

export function setupSubtitleFontControl(): void {
    if (initialized) return;
    initialized = true;

    window.addEventListener('hashchange', syncObserver);
    window.addEventListener('popstate', syncObserver);
    syncObserver();
}
