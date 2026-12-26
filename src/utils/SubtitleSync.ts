export type SubtitleSlot = 'primary' | 'secondary';

export type SubtitleSyncSource = 'parsed' | 'ring-buffer' | 'bitmap' | 'none';

export type SubtitleAnchorEdge = 'start' | 'end';

export interface SubtitleCue {
    /** Native (undelayed) start time in seconds. */
    start: number;
    /** Native (undelayed) end time in seconds. */
    end: number;
    /** Clean, readable cue text (HTML/ASS tags stripped). */
    text: string;
}

export interface SubtitleTrackSummary {
    id: number;
    title: string;
    lang: string | null;
    codec: string | null;
    external: boolean;
    isImage: boolean;
    externalUrl: string | null;
}

export interface SubtitleSyncSnapshot {
    /** Playback time-pos captured when opening the picker. */
    anchorTimePos: number;
    paused: boolean;
    activeSlot: SubtitleSlot;
    primaryTrack: SubtitleTrackSummary | null;
    secondaryTrack: SubtitleTrackSummary | null;
    primaryDelay: number;
    secondaryDelay: number;
    currentDelay: number;
    source: SubtitleSyncSource;
    cues: SubtitleCue[];
    error?: string | null;
}

export interface FilteredCuesResult {
    items: Array<{
        cue: SubtitleCue;
        /** Effective video time this cue currently starts at (cue.start + currentDelay). */
        effectiveStart: number;
        /** Effective video time this cue currently ends at (cue.end + currentDelay). */
        effectiveEnd: number;
        /** Effective video time of the chosen anchor edge (start or end). */
        effectiveAnchor: number;
        /** Delay value that would align this cue's anchor edge with anchorTimePos. */
        resultingDelay: number;
        /** Delta relative to currentDelay (resultingDelay - currentDelay). */
        deltaFromCurrent: number;
    }>;
    closestIndex: number;
    totalCueCount: number;
}

export const MIN_SUB_DELAY = -600;
export const MAX_SUB_DELAY = 600;
export const DEFAULT_SYNC_WINDOW_SEC = 60;

const IMAGE_SUB_CODEC_RE = /\b(?:hdmv_pgs_subtitle|pgssub|dvd_subtitle|vobsub|dvb_subtitle|dvbsub|xsub|hdmv_text_subtitle)\b/i;

export function isImageSubtitleCodec(codec: unknown): boolean {
    if (typeof codec !== 'string') return false;
    return IMAGE_SUB_CODEC_RE.test(codec.trim());
}

export function clampSubtitleDelay(delaySec: number): number {
    if (!Number.isFinite(delaySec)) return 0;
    const clamped = Math.max(MIN_SUB_DELAY, Math.min(MAX_SUB_DELAY, delaySec));
    const rounded = Math.round(clamped * 100) / 100;
    return Object.is(rounded, -0) ? 0 : rounded;
}

export function getCueAnchorTime(cue: SubtitleCue, anchorEdge: SubtitleAnchorEdge = 'start'): number {
    if (anchorEdge === 'end' && Number.isFinite(cue.end) && cue.end >= cue.start) {
        return cue.end;
    }
    return cue.start;
}

/**
 * Calculates the exact subtitle delay (in seconds) needed so a cue timestamp
 * (`cue.start` or `cue.end`) aligns with `anchorTimePos` (displayed at `nativeTime + delay`).
 */
export function calculateSyncedDelay(anchorTimePos: number, cueNativeTime: number): number {
    if (!Number.isFinite(anchorTimePos) || !Number.isFinite(cueNativeTime)) {
        return 0;
    }
    return clampSubtitleDelay(anchorTimePos - cueNativeTime);
}

export function formatDelaySeconds(delaySec: number): string {
    const clean = clampSubtitleDelay(delaySec);
    if (clean === 0) return '0.00s';
    const sign = clean > 0 ? '+' : '';
    return `${sign}${clean.toFixed(2)}s`;
}

export function formatSubtitleTimestamp(seconds: number): string {
    if (!Number.isFinite(seconds)) return '0:00';
    const neg = seconds < 0;
    const abs = Math.abs(seconds);
    const hrs = Math.floor(abs / 3600);
    const mins = Math.floor((abs % 3600) / 60);
    const secs = abs % 60;
    const secStr = secs.toFixed(1).padStart(4, '0');
    const prefix = neg ? '-' : '';
    if (hrs > 0) {
        return `${prefix}${hrs}:${String(mins).padStart(2, '0')}:${secStr}`;
    }
    return `${prefix}${mins}:${secStr}`;
}

function decodeHtmlEntities(text: string): string {
    return text
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&#(\d+);/g, (_m, dec) => {
            const cp = Number(dec);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
        })
        .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
            const cp = parseInt(hex, 16);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
        });
}

function cleanCueText(raw: string, isAss = false): string {
    if (!raw) return '';
    let s = raw;
    if (isAss) {
        // Drop ASS vector drawing commands (e.g. {\p1}m 0 0 l 100 100{\p0})
        if (/\{\\[^}]*\\?p[1-9]\d*[^}]*\}/i.test(s)) {
            s = s.replace(/\{\\[^}]*\\?p[1-9]\d*[^}]*\}[\s\S]*?(?:\{\\[^}]*\\?p0[^}]*\}|$)/gi, '');
        }
        s = s.replace(/\\h/g, ' ').replace(/\\[Nn]/g, '\n');
    }
    // Strip ASS/SSA override blocks {...} and HTML/VTT markup tags <...>
    s = s.replace(/\{[^}]*\}/g, '');
    s = s.replace(/<[^>]*>/g, '');
    s = decodeHtmlEntities(s);

    const lines = s
        .split(/\r?\n/)
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .filter((line) => line.length > 0);

    return lines.join(' / ').trim();
}

export function cleanObservedSubtitleText(raw: string): string {
    return cleanCueText(raw, true);
}

function parseClockTimestamp(raw: string): number {
    const cleaned = raw.trim().replace(',', '.');
    const parts = cleaned.split(':');
    if (parts.length === 3) {
        const h = Number(parts[0]);
        const m = Number(parts[1]);
        const s = Number(parts[2]);
        if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s) && h >= 0 && m >= 0 && s >= 0) {
            return h * 3600 + m * 60 + s;
        }
        return NaN;
    }
    if (parts.length === 2) {
        const m = Number(parts[0]);
        const s = Number(parts[1]);
        if (Number.isFinite(m) && Number.isFinite(s) && m >= 0 && s >= 0) {
            return m * 60 + s;
        }
        return NaN;
    }
    return NaN;
}

function parseAssSubtitles(text: string): SubtitleCue[] {
    const lines = text.split('\n');
    let inEvents = false;
    let startCol = 1;
    let endCol = 2;
    let textCol = 9;
    let formatCount = 10;
    const cues: SubtitleCue[] = [];

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith(';')) continue;

        if (line.startsWith('[') && line.endsWith(']')) {
            inEvents = line.toLowerCase() === '[events]';
            continue;
        }

        if (!inEvents) continue;

        if (/^format\s*:/i.test(line)) {
            const cols = line
                .slice(line.indexOf(':') + 1)
                .split(',')
                .map((c) => c.trim().toLowerCase());
            const sIdx = cols.indexOf('start');
            const eIdx = cols.indexOf('end');
            const tIdx = cols.indexOf('text');
            if (sIdx !== -1) startCol = sIdx;
            if (eIdx !== -1) endCol = eIdx;
            if (tIdx !== -1) textCol = tIdx;
            formatCount = cols.length;
            continue;
        }

        if (!/^dialogue\s*:/i.test(line)) continue;
        const body = line.slice(line.indexOf(':') + 1);

        // Split only up to textCol commas so commas inside dialogue text stay intact
        const fields: string[] = [];
        let cursor = 0;
        const maxSplits = Math.max(textCol, formatCount - 1);
        for (let i = 0; i < maxSplits; i++) {
            const comma = body.indexOf(',', cursor);
            if (comma === -1) break;
            fields.push(body.slice(cursor, comma).trim());
            cursor = comma + 1;
        }
        fields.push(body.slice(cursor));

        if (fields.length <= Math.max(startCol, endCol, textCol)) continue;
        const start = parseClockTimestamp(fields[startCol]);
        const end = parseClockTimestamp(fields[endCol]);
        if (!Number.isFinite(start)) continue;

        const cleaned = cleanCueText(fields[textCol], true);
        if (!cleaned) continue;

        cues.push({
            start,
            end: Number.isFinite(end) && end >= start ? end : start + 2,
            text: cleaned,
        });
    }

    return normalizeCueList(cues);
}

function parseSrtOrVttSubtitles(text: string): SubtitleCue[] {
    const blocks = text.split(/\n{2,}/);
    const cues: SubtitleCue[] = [];

    for (const block of blocks) {
        const lines = block
            .split('\n')
            .map((l) => l.trimEnd());
        const firstNonEmpty = lines.find((l) => l.trim().length > 0)?.trim() || '';
        if (!firstNonEmpty) continue;
        if (
            firstNonEmpty.startsWith('WEBVTT') ||
            firstNonEmpty.startsWith('NOTE') ||
            firstNonEmpty.startsWith('STYLE') ||
            firstNonEmpty.startsWith('REGION')
        ) {
            continue;
        }

        const arrowIdx = lines.findIndex((l) => l.includes('-->'));
        if (arrowIdx === -1) continue;

        const timeLine = lines[arrowIdx];
        const arrowPos = timeLine.indexOf('-->');
        const rawStart = timeLine.slice(0, arrowPos).trim();
        const rawEnd = timeLine.slice(arrowPos + 3).trim().split(/\s+/)[0] || '';

        const start = parseClockTimestamp(rawStart);
        const end = parseClockTimestamp(rawEnd);
        if (!Number.isFinite(start)) continue;

        const payload = lines.slice(arrowIdx + 1).join('\n');
        const cleaned = cleanCueText(payload, false);
        if (!cleaned) continue;

        cues.push({
            start,
            end: Number.isFinite(end) && end >= start ? end : start + 2,
            text: cleaned,
        });
    }

    return normalizeCueList(cues);
}

function normalizeCueList(rawCues: SubtitleCue[]): SubtitleCue[] {
    if (rawCues.length === 0) return [];
    const sorted = rawCues.slice().sort((a, b) => a.start - b.start || a.end - b.end);
    const deduped: SubtitleCue[] = [];
    for (const cue of sorted) {
        const prev = deduped[deduped.length - 1];
        if (
            prev &&
            prev.text.toLowerCase() === cue.text.toLowerCase() &&
            Math.abs(prev.start - cue.start) < 0.35
        ) {
            if (cue.end > prev.end) prev.end = cue.end;
            continue;
        }
        deduped.push({ ...cue });
    }
    return deduped;
}

/**
 * Parses SRT, WebVTT, or ASS/SSA subtitle text into sorted, deduplicated native-time cues.
 */
export function parseSubtitleText(rawText: string): SubtitleCue[] {
    if (typeof rawText !== 'string' || !rawText.trim()) return [];
    const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

    if (/^\[script info\]/im.test(normalized) || (/^\[events\]/im.test(normalized) && /^dialogue\s*:/im.test(normalized))) {
        const assCues = parseAssSubtitles(normalized);
        if (assCues.length > 0) return assCues;
    }

    return parseSrtOrVttSubtitles(normalized);
}

/**
 * Filters and scores subtitle cues for the one-click sync picker.
 *
 * - When `query` is non-empty: searches across ALL cues (even beyond ±60s) and ranks by closeness
 *   to `anchorTimePos` so users can recover from large desyncs (e.g. missing recaps).
 * - When `query` is empty: returns cues whose effective display time (`cue.start + currentDelay`)
 *   falls within `±windowSec` of `anchorTimePos` (or all cues if `windowSec` is null), in
 *   chronological order, with `closestIndex` pointing to the cue nearest `anchorTimePos`.
 */
export function filterCuesForPicker(
    cues: readonly SubtitleCue[],
    anchorTimePos: number,
    currentDelay: number,
    options?: {
        windowSec?: number | null;
        query?: string;
        maxItems?: number;
        anchorEdge?: SubtitleAnchorEdge;
    }
): FilteredCuesResult {
    const windowSec = options?.windowSec === undefined ? DEFAULT_SYNC_WINDOW_SEC : options.windowSec;
    const query = (options?.query || '').trim().toLowerCase();
    const maxItems = options?.maxItems ?? 120;
    const anchorEdge: SubtitleAnchorEdge = options?.anchorEdge === 'end' ? 'end' : 'start';
    const safeAnchor = Number.isFinite(anchorTimePos) ? anchorTimePos : 0;
    const safeDelay = Number.isFinite(currentDelay) ? currentDelay : 0;

    const mapped = cues.map((cue) => {
        const nativeEnd = Number.isFinite(cue.end) && cue.end >= cue.start ? cue.end : cue.start;
        const nativeAnchor = getCueAnchorTime(cue, anchorEdge);
        const effectiveStart = cue.start + safeDelay;
        const effectiveEnd = nativeEnd + safeDelay;
        const effectiveAnchor = nativeAnchor + safeDelay;
        const resultingDelay = calculateSyncedDelay(safeAnchor, nativeAnchor);
        const deltaFromCurrent = clampSubtitleDelay(resultingDelay - safeDelay);
        return {
            cue,
            effectiveStart,
            effectiveEnd,
            effectiveAnchor,
            resultingDelay,
            deltaFromCurrent,
        };
    });

    let selected: typeof mapped;
    if (query) {
        const tokens = query.split(/\s+/).filter(Boolean);
        selected = mapped
            .filter((item) => {
                const hay = item.cue.text.toLowerCase();
                return tokens.every((t) => hay.includes(t));
            })
            .sort((a, b) => Math.abs(a.effectiveAnchor - safeAnchor) - Math.abs(b.effectiveAnchor - safeAnchor))
            .slice(0, maxItems);
    } else if (windowSec !== null && Number.isFinite(windowSec) && windowSec > 0) {
        selected = mapped.filter(
            (item) =>
                Math.abs(item.effectiveAnchor - safeAnchor) <= windowSec ||
                Math.abs(item.effectiveStart - safeAnchor) <= windowSec
        );
        if (selected.length > maxItems) {
            // Keep a balanced slice centered around the cue closest to anchorTimePos
            let nearestIdx = 0;
            let bestDist = Infinity;
            for (let i = 0; i < selected.length; i++) {
                const dist = Math.abs(selected[i].effectiveAnchor - safeAnchor);
                if (dist < bestDist) {
                    bestDist = dist;
                    nearestIdx = i;
                }
            }
            const half = Math.floor(maxItems / 2);
            const startIdx = Math.max(0, Math.min(selected.length - maxItems, nearestIdx - half));
            selected = selected.slice(startIdx, startIdx + maxItems);
        }
    } else {
        // Full track view (capped around nearest position so giant files stay snappy)
        if (mapped.length > maxItems) {
            let nearestIdx = 0;
            let bestDist = Infinity;
            for (let i = 0; i < mapped.length; i++) {
                const dist = Math.abs(mapped[i].effectiveAnchor - safeAnchor);
                if (dist < bestDist) {
                    bestDist = dist;
                    nearestIdx = i;
                }
            }
            const half = Math.floor(maxItems / 2);
            const startIdx = Math.max(0, Math.min(mapped.length - maxItems, nearestIdx - half));
            selected = mapped.slice(startIdx, startIdx + maxItems);
        } else {
            selected = mapped;
        }
    }

    let closestIndex = -1;
    let bestDistance = Infinity;
    for (let i = 0; i < selected.length; i++) {
        const dist = Math.abs(selected[i].effectiveAnchor - safeAnchor);
        if (dist < bestDistance) {
            bestDistance = dist;
            closestIndex = i;
        }
    }

    return {
        items: selected,
        closestIndex,
        totalCueCount: cues.length,
    };
}
