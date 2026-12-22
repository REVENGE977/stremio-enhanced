/**
 * Utilities for preventing and repairing UTF-8-as-Windows-1252 double-encoding
 * (mojibake) in subtitle files — most notably caused by Stremio's subs5.strem.io
 * `/subencoding-stremio-utf8/` proxy misdetecting BOM-less UTF-8 files as CP1252.
 */

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Reverse lookup table mapping Windows-1252 (CP1252) Unicode code points
 * to their single-byte values (0x00–0xFF).
 *
 * Includes the 27 special CP1252 characters in 0x80–0x9F plus pass-through
 * mappings for the 5 unassigned C1 slots (0x81, 0x8D, 0x8F, 0x90, 0x9D)
 * which WHATWG / iconv-lite map 1:1 to U+0081..U+009D.
 */
const CP1252_CHAR_TO_BYTE: ReadonlyMap<number, number> = (() => {
    const map = new Map<number, number>();
    for (let b = 0x00; b <= 0x7f; b++) map.set(b, b);
    for (let b = 0xa0; b <= 0xff; b++) map.set(b, b);

    const cp1252High: Array<[number, number]> = [
        [0x20ac, 0x80], // €
        [0x0081, 0x81], // unassigned C1 pass-through
        [0x201a, 0x82], // ‚
        [0x0192, 0x83], // ƒ
        [0x201e, 0x84], // „
        [0x2026, 0x85], // …
        [0x2020, 0x86], // †
        [0x2021, 0x87], // ‡
        [0x02c6, 0x88], // ˆ
        [0x2030, 0x89], // ‰
        [0x0160, 0x8a], // Š
        [0x2039, 0x8b], // ‹
        [0x0152, 0x8c], // Œ
        [0x008d, 0x8d], // unassigned C1 pass-through
        [0x017d, 0x8e], // Ž
        [0x008f, 0x8f], // unassigned C1 pass-through
        [0x0090, 0x90], // unassigned C1 pass-through
        [0x2018, 0x91], // ‘
        [0x2019, 0x92], // ’
        [0x201c, 0x93], // “
        [0x201d, 0x94], // ”
        [0x2022, 0x95], // •
        [0x2013, 0x96], // –
        [0x2014, 0x97], // —
        [0x02dc, 0x98], // ˜
        [0x2122, 0x99], // ™
        [0x0161, 0x9a], // š
        [0x203a, 0x9b], // ›
        [0x0153, 0x9c], // œ
        [0x009d, 0x9d], // unassigned C1 pass-through
        [0x017e, 0x9e], // ž
        [0x0178, 0x9f], // Ÿ
    ];

    for (const [codePoint, byte] of cp1252High) {
        map.set(codePoint, byte);
    }
    return map;
})();

const SUBS_STREMIO_HOST_RE = /^subs\d*\.strem\.io$/i;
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
    if (!text || !NON_ASCII_RE.test(text)) {
        return text;
    }

    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) {
        const byte = CP1252_CHAR_TO_BYTE.get(text.charCodeAt(i));
        if (byte === undefined) {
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
