import * as crypto from 'crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { getLogger } from './logger';

const logger = getLogger('ExternalSubtitleDownloader');

const DEFAULT_MAX_SUBTITLES = 6;
const DEFAULT_TIMEOUT_MS = 3000;
const MAX_SUBTITLE_BYTES = 5 * 1024 * 1024;
const STALE_DIR_AGE_MS = 24 * 60 * 60 * 1000;

export interface ExternalSubtitleInput {
    url: string;
    lang?: string;
}

export interface DownloadedSubtitlesResult {
    tempDir: string | null;
    files: string[];
}

export function inferSubtitleExtension(
    contentType: string | null | undefined,
    bodyText: string,
    url: string
): '.vtt' | '.ass' | '.ssa' | '.srt' {
    const trimmed = bodyText.replace(/^\uFEFF/, '').trimStart();
    if (/^WEBVTT\b/i.test(trimmed)) return '.vtt';
    if (/^\[Script Info\]/i.test(trimmed)) return '.ass';

    const ct = (contentType || '').toLowerCase();
    if (ct.includes('text/vtt') || ct.includes('webvtt')) return '.vtt';
    if (ct.includes('text/x-ssa') || ct.includes('x-ass')) return '.ass';

    const cleanUrl = url.split('?')[0].toLowerCase();
    if (cleanUrl.endsWith('.vtt')) return '.vtt';
    if (cleanUrl.endsWith('.ass')) return '.ass';
    if (cleanUrl.endsWith('.ssa')) return '.ssa';

    return '.srt';
}

function sanitizeLangTag(lang: string | undefined): string {
    const cleaned = String(lang || 'sub')
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '')
        .slice(0, 16);
    return cleaned || 'sub';
}

/**
 * Builds VLC CLI arguments for local subtitle files.
 * VLC's `--sub-file` only accepts a single local filesystem path (not http(s) URLs);
 * any additional local subtitle tracks are attached via `--input-slave=<fileUri1>#<fileUri2>`.
 */
export function buildVlcSubtitleArgs(localFiles: string[]): string[] {
    if (!Array.isArray(localFiles) || localFiles.length === 0) return [];

    const args = [`--sub-file=${localFiles[0]}`];
    if (localFiles.length > 1) {
        const slaveUris = localFiles.slice(1).map((filePath) => pathToFileURL(filePath).href);
        args.push(`--input-slave=${slaveUris.join('#')}`);
    }
    return args;
}

export function cleanupExternalSubtitlesDir(tempDir: string | null | undefined): void {
    if (!tempDir || !existsSync(tempDir)) return;
    try {
        rmSync(tempDir, { recursive: true, force: true });
    } catch {
        // Ignore cleanup errors if player still holds a file handle briefly
    }
}

export function pruneStaleSubtitleDirs(tempRootDir: string): void {
    if (!existsSync(tempRootDir)) return;
    const cutoff = Date.now() - STALE_DIR_AGE_MS;
    try {
        for (const name of readdirSync(tempRootDir)) {
            const full = join(tempRootDir, name);
            try {
                const st = statSync(full);
                if (st.isDirectory() && st.mtimeMs < cutoff) {
                    rmSync(full, { recursive: true, force: true });
                }
            } catch {
                // Ignore individual entry errors
            }
        }
    } catch {
        // Ignore scan errors
    }
}

/**
 * Downloads remote HTTP(S) subtitle tracks to a per-session local temp folder so
 * external players like VLC (whose `--sub-file` only supports local paths) can load them cleanly.
 */
export async function downloadSubtitlesForExternalPlayer(
    subtitles: ExternalSubtitleInput[],
    tempRootDir: string,
    options?: { maxFiles?: number; timeoutMs?: number }
): Promise<DownloadedSubtitlesResult> {
    if (!Array.isArray(subtitles) || subtitles.length === 0) {
        return { tempDir: null, files: [] };
    }

    const maxFiles = options?.maxFiles ?? DEFAULT_MAX_SUBTITLES;
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    const unique: ExternalSubtitleInput[] = [];
    const seenUrls = new Set<string>();
    for (const sub of subtitles) {
        if (!sub?.url || seenUrls.has(sub.url)) continue;
        seenUrls.add(sub.url);
        unique.push(sub);
        if (unique.length >= maxFiles) break;
    }

    if (unique.length === 0) {
        return { tempDir: null, files: [] };
    }

    pruneStaleSubtitleDirs(tempRootDir);

    const sessionId = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const sessionDir = join(tempRootDir, sessionId);
    mkdirSync(sessionDir, { recursive: true });

    const results = await Promise.all(
        unique.map(async (sub, index): Promise<string | null> => {
            try {
                const res = await fetch(sub.url, {
                    signal: AbortSignal.timeout(timeoutMs),
                    redirect: 'follow',
                });
                if (!res.ok) return null;

                const contentLength = Number(res.headers.get('content-length') || 0);
                if (contentLength > MAX_SUBTITLE_BYTES) return null;

                const buf = Buffer.from(await res.arrayBuffer());
                if (buf.byteLength === 0 || buf.byteLength > MAX_SUBTITLE_BYTES) return null;

                const text = buf.toString('utf8');
                const ext = inferSubtitleExtension(res.headers.get('content-type'), text, sub.url);
                const prefix = String(index + 1).padStart(2, '0');
                const langTag = sanitizeLangTag(sub.lang);
                const outPath = join(sessionDir, `${prefix}-${langTag}${ext}`);
                writeFileSync(outPath, buf);
                return outPath;
            } catch {
                return null;
            }
        })
    );

    const files = results.filter((p): p is string => p !== null);
    if (files.length === 0) {
        cleanupExternalSubtitlesDir(sessionDir);
        logger.info('No remote subtitles could be downloaded for external player; launching without external sub files.');
        return { tempDir: null, files: [] };
    }

    logger.info(`Downloaded ${files.length}/${unique.length} external subtitle(s) to ${sessionDir}`);
    return { tempDir: sessionDir, files };
}
