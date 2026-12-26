export const MAX_SUB_FONT_LENGTH = 128;

/**
 * Curated subtitle-friendly font presets shown at the top of the picker.
 * Installed system fonts detected via Chromium's Local Font Access API appear below.
 */
export const POPULAR_SUBTITLE_FONTS: readonly string[] = [
    'Arial',
    'Segoe UI',
    'Helvetica Neue',
    'Roboto',
    'Open Sans',
    'Noto Sans',
    'Trebuchet MS',
    'Verdana',
    'Tahoma',
    'DejaVu Sans',
    'Liberation Sans',
    'Calibri',
    'Georgia',
    'Consolas',
];

const CSS_GENERIC_FAMILIES = new Set([
    'serif',
    'sans-serif',
    'monospace',
    'cursive',
    'fantasy',
    'system-ui',
    'ui-sans-serif',
    'ui-serif',
    'ui-monospace',
    'ui-rounded',
]);

// Reject ASCII control characters, quotes, backslashes, and CSS/shell metacharacters while
// keeping full Unicode support (CJK, Arabic, Cyrillic, accented Latin) for international fonts.
const DISALLOWED_FONT_CHARS_RE = /[\x00-\x1f\x7f;{}<>\\"`$|]/;

/**
 * Validates and normalizes a user-supplied or persisted subtitle font family name.
 * Returns `null` for Default (empty, "default", or invalid input).
 */
export function sanitizeSubFont(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    if (DISALLOWED_FONT_CHARS_RE.test(raw)) return null;
    const trimmed = raw.replace(/ +/g, ' ').trim();
    if (!trimmed) return null;
    if (trimmed.toLowerCase() === 'default') return null;
    if (trimmed.length > MAX_SUB_FONT_LENGTH) return null;
    return trimmed;
}

/**
 * Returns true if `raw` is a valid non-empty mpv `sub-font` value (used by mpvSecurity).
 */
export function isValidSubFontValue(raw: unknown): raw is string {
    if (typeof raw !== 'string') return false;
    if (raw.length === 0 || raw.length > MAX_SUB_FONT_LENGTH) return false;
    if (!raw.trim()) return false;
    return !DISALLOWED_FONT_CHARS_RE.test(raw);
}

/**
 * Deduplicates and cleans a list of system font family names:
 *  - Drops Windows vertical CJK variants (`@Meiryo`, `@Yu Gothic`, etc.)
 *  - Drops macOS hidden/internal system fonts (`.SF NS`, `.AppleSystemUIFont`, etc.)
 *  - Deduplicates case-insensitively while preserving display casing
 *  - Sorts alphabetically
 */
export function normalizeSystemFontList(families: Iterable<string>): string[] {
    const byLower = new Map<string, string>();
    for (const raw of families) {
        if (typeof raw !== 'string') continue;
        const cleaned = sanitizeSubFont(raw);
        if (!cleaned) continue;
        // Skip internal/vertical font aliases that break horizontal subtitle rendering
        if (cleaned.startsWith('@') || cleaned.startsWith('.')) continue;
        const key = cleaned.toLowerCase();
        if (!byLower.has(key)) {
            byLower.set(key, cleaned);
        }
    }
    return Array.from(byLower.values()).sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: 'base' })
    );
}

/**
 * Formats a validated font family name into a safe CSS `font-family` value for HTML subtitles
 * and settings previews.
 */
export function formatCssFontFamily(font: string): string {
    const cleaned = sanitizeSubFont(font);
    if (!cleaned) return '';
    const lower = cleaned.toLowerCase();
    if (CSS_GENERIC_FAMILIES.has(lower)) {
        return lower;
    }
    const escaped = cleaned.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `"${escaped}", sans-serif`;
}
