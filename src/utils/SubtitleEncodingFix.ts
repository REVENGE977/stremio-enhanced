/**
 * Utilities for preventing and repairing UTF-8-as-Windows-1252 double-encoding
 * (mojibake) in subtitle files — most notably caused by Stremio's subs5.strem.io
 * `/subencoding-stremio-utf8/` proxy misdetecting BOM-less UTF-8 files as CP1252.
 */

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Fast reverse lookup mapping Windows-1252 (CP1252) Unicode code points
 * to their single-byte values (0x00–0xFF), or -1 if unmapped.
 *
 * Includes the 27 special CP1252 characters in 0x80–0x9F plus pass-through
 * mappings for the 5 unassigned C1 slots (0x81, 0x8D, 0x8F, 0x90, 0x9D)
 * which WHATWG / iconv-lite map 1:1 to U+0081..U+009D.
 */
const CP1252_LATIN1 = (() => {
    const table = new Int16Array(256);
    table.fill(-1);
    for (let b = 0x00; b <= 0x7f; b++) table[b] = b;
    for (let b = 0xa0; b <= 0xff; b++) table[b] = b;
    table[0x81] = 0x81;
    table[0x8d] = 0x8d;
    table[0x8f] = 0x8f;
    table[0x90] = 0x90;
    table[0x9d] = 0x9d;
    return table;
})();

function cp1252HighCodePointToByte(cp: number): number {
    switch (cp) {
        case 0x20ac: return 0x80; // €
        case 0x201a: return 0x82; // ‚
        case 0x0192: return 0x83; // ƒ
        case 0x201e: return 0x84; // „
        case 0x2026: return 0x85; // …
        case 0x2020: return 0x86; // †
        case 0x2021: return 0x87; // ‡
        case 0x02c6: return 0x88; // ˆ
        case 0x2030: return 0x89; // ‰
        case 0x0160: return 0x8a; // Š
        case 0x2039: return 0x8b; // ‹
        case 0x0152: return 0x8c; // Œ
        case 0x017d: return 0x8e; // Ž
        case 0x2018: return 0x91; // ‘
        case 0x2019: return 0x92; // ’
        case 0x201c: return 0x93; // “
        case 0x201d: return 0x94; // ”
        case 0x2022: return 0x95; // •
        case 0x2013: return 0x96; // –
        case 0x2014: return 0x97; // —
        case 0x02dc: return 0x98; // ˜
        case 0x2122: return 0x99; // ™
        case 0x0161: return 0x9a; // š
        case 0x203a: return 0x9b; // ›
        case 0x0153: return 0x9c; // œ
        case 0x017e: return 0x9e; // ž
        case 0x0178: return 0x9f; // Ÿ
        default: return -1;
    }
}

const SUBS_STREMIO_HOST_RE = /^subs\d*\.strem\.io$/i;
const SUBS_URL_FAST_RE = /[/@]subs\d*\.strem\.io(?:[:/?#]|$)/i;
const SUBENCODING_SEGMENT = '/subencoding-stremio-utf8/';
const NON_ASCII_RE = /[^\x00-\x7f]/;
const UNEXPECTED_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;

export interface Subs5SubtitleInfo {
    /** True when the outer URL is Stremio's local `/subtitles.vtt?from=...` wrapper. */
    isLocalVtt: boolean;
    /** The `subs*.strem.io` URL with `/subencoding-stremio-utf8/`. */
    subs5Url: string;
    /** The same `subs*.strem.io` URL without `/subencoding-stremio-utf8/`. */
    rawSubs5Url: string;
}

export function decodeStrictUtf8(bytes: Uint8Array): string | null {
    try {
        return utf8FatalDecoder.decode(bytes);
    } catch {
        return null;
    }
}

/**
 * Returns true if `bytes` is strictly valid UTF-8.
 */
export function isValidUtf8(bytes: Uint8Array): boolean {
    return decodeStrictUtf8(bytes) !== null;
}

/**
 * Strict whole-file reversal of UTF-8-as-Windows-1252 double-encoding (mojibake).
 *
 * Only modifies `text` when:
 *  1. `text` contains at least one non-ASCII character,
 *  2. Every character in `text` maps cleanly to a Windows-1252 byte,
 *  3. Re-decoding the resulting byte buffer as strict UTF-8 succeeds,
 *  4. The decoded result actually differs and introduces no unexpected control chars.
 *
 * Any legitimate accented text (e.g. `café`, `¿Qué?`, `über`) fails step 3 and is
 * returned untouched.
 */
export function repairUtf8Mojibake(text: string): string {
    if (!text) {
        return text;
    }

    const firstNonAsciiMatch = NON_ASCII_RE.exec(text);
    if (!firstNonAsciiMatch) {
        return text;
    }

    // Fast-reject non-Latin UTF-8 (Arabic, Greek, Cyrillic, CJK, emoji, etc.) before allocating.
    const firstIdx = firstNonAsciiMatch.index;
    const firstCp = text.charCodeAt(firstIdx);
    const firstByte = firstCp < 256 ? CP1252_LATIN1[firstCp] : cp1252HighCodePointToByte(firstCp);
    if (firstByte < 0) {
        return text;
    }

    const len = text.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < firstIdx; i++) {
        bytes[i] = text.charCodeAt(i);
    }
    bytes[firstIdx] = firstByte;

    for (let i = firstIdx + 1; i < len; i++) {
        const cp = text.charCodeAt(i);
        if (cp < 0x80) {
            bytes[i] = cp;
            continue;
        }
        const byte = cp < 256 ? CP1252_LATIN1[cp] : cp1252HighCodePointToByte(cp);
        if (byte < 0) {
            return text;
        }
        bytes[i] = byte;
    }

    let decoded: string;
    try {
        decoded = utf8FatalDecoder.decode(bytes);
    } catch {
        return text;
    }

    if (decoded === text) {
        return text;
    }

    // Reject if reversal introduced unexpected C0/C1 control characters not present in input.
    if (UNEXPECTED_CONTROL_RE.test(decoded) && !UNEXPECTED_CONTROL_RE.test(text)) {
        return text;
    }

    return decoded;
}

/**
 * Returns true if `parsed` points to Stremio's local streaming server `/subtitles.vtt` endpoint.
 */
export function isLocalSubtitlesVttUrl(parsed: URL): boolean {
    const host = parsed.hostname.toLowerCase();
    return (
        (host === '127.0.0.1' || host === 'localhost') &&
        parsed.port === '11470' &&
        parsed.pathname === '/subtitles.vtt'
    );
}

/**
 * Extracts `subs*.strem.io/.../subencoding-stremio-utf8/...` info from either a direct
 * subs5 URL or a local `http://127.0.0.1:11470/subtitles.vtt?from=...` URL.
 */
export function extractSubs5Info(rawUrl: string): Subs5SubtitleInfo | null {
    if (!rawUrl || !rawUrl.includes('subencoding-stremio-utf8')) {
        return null;
    }

    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return null;
    }

    if (isLocalSubtitlesVttUrl(parsed)) {
        const fromParam = parsed.searchParams.get('from');
        if (!fromParam) return null;
        const inner = extractDirectSubs5Info(fromParam);
        if (!inner) return null;
        return {
            isLocalVtt: true,
            subs5Url: inner.subs5Url,
            rawSubs5Url: inner.rawSubs5Url,
        };
    }

    return extractDirectSubs5Info(rawUrl);
}

function extractDirectSubs5Info(rawUrl: string): Subs5SubtitleInfo | null {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return null;
    }

    if (!SUBS_STREMIO_HOST_RE.test(parsed.hostname)) {
        return null;
    }

    if (!parsed.pathname.includes(SUBENCODING_SEGMENT)) {
        return null;
    }

    const rawParsed = new URL(parsed.toString());
    rawParsed.pathname = rawParsed.pathname.replace(SUBENCODING_SEGMENT, '/');

    return {
        isLocalVtt: false,
        subs5Url: parsed.toString(),
        rawSubs5Url: rawParsed.toString(),
    };
}

/**
 * Rewrites the `from` query parameter on a local `/subtitles.vtt?from=...` URL.
 */
export function rewriteLocalVttFrom(localVttUrl: string, newFromUrl: string): string {
    const parsed = new URL(localVttUrl);
    parsed.searchParams.set('from', newFromUrl);
    return parsed.toString();
}

/**
 * Returns true if a renderer request URL should be routed through the subtitle proxy.
 */
export function isSubtitleRequestUrl(rawUrl: string): boolean {
    if (!rawUrl) return false;
    // Fast pre-filter avoids allocating a URL object for 99%+ of non-subtitle requests on *.strem.io.
    if (!rawUrl.includes('/subtitles.vtt') && !SUBS_URL_FAST_RE.test(rawUrl)) {
        return false;
    }

    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return false;
    }

    if (isLocalSubtitlesVttUrl(parsed)) {
        return true;
    }

    return SUBS_STREMIO_HOST_RE.test(parsed.hostname);
}
