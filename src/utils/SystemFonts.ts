import { execFile } from 'child_process';
import { existsSync, readdirSync } from 'fs';
import { homedir } from 'os';
import { extname, join } from 'path';
import { normalizeSystemFontList } from './SubtitleFont';

const FONT_FILE_EXTS = new Set(['.ttf', '.otf', '.ttc', '.otc', '.woff', '.woff2']);
const EXEC_TIMEOUT_MS = 4000;
const EXEC_MAX_BUFFER = 8 * 1024 * 1024;

let cachedSystemFonts: string[] | null = null;
let inflightPromise: Promise<string[]> | null = null;

function execFileText(cmd: string, args: string[]): Promise<string> {
    return new Promise((resolve) => {
        execFile(cmd, args, { timeout: EXEC_TIMEOUT_MS, maxBuffer: EXEC_MAX_BUFFER, windowsHide: true }, (err, stdout) => {
            if (err || typeof stdout !== 'string') {
                resolve('');
                return;
            }
            resolve(stdout);
        });
    });
}

function cleanWindowsRegistryFontName(rawName: string): string[] {
    // Strip format suffixes like "(TrueType)", "(OpenType)", "(All res)"
    const withoutFormat = rawName.replace(/\s*\([^)]*\)\s*$/g, '').trim();
    if (!withoutFormat) return [];

    // TTC entries sometimes list multiple families separated by " & " (e.g. "Cambria & Cambria Math")
    const parts = withoutFormat.split(/\s+&\s+/);
    const results: string[] = [];

    for (const part of parts) {
        // Strip common trailing style qualifiers so we get base family names
        const base = part
            .replace(
                /\s+(?:Bold|Italic|Oblique|Regular|Medium|Light|Semilight|SemiLight|Semibold|SemiBold|Demibold|DemiBold|Extrabold|ExtraBold|Ultrabold|UltraBold|Extralight|ExtraLight|Ultralight|UltraLight|Thin|Black|Heavy|Narrow|Condensed|Extended|Normal|Book|Roman)(?:\s+(?:Bold|Italic|Oblique|Regular|Medium|Light|Semilight|SemiLight|Semibold|SemiBold|Black|Heavy|Condensed|Narrow))*$/i,
                ''
            )
            .trim();
        if (base) results.push(base);
    }

    return results;
}

async function queryWindowsFontsFallback(): Promise<string[]> {
    const keys = [
        'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts',
        'HKCU\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts',
    ];
    const outputs = await Promise.all(keys.map((key) => execFileText('reg', ['query', key])));
    const families: string[] = [];

    for (const out of outputs) {
        for (const line of out.split(/\r?\n/)) {
            const match = line.match(/^\s+(.+?)\s+REG_SZ\s+.+$/);
            if (!match) continue;
            for (const name of cleanWindowsRegistryFontName(match[1].trim())) {
                families.push(name);
            }
        }
    }

    return normalizeSystemFontList(families);
}

async function queryLinuxFontsFallback(): Promise<string[]> {
    const out = await execFileText('fc-list', [':', 'family']);
    const families: string[] = [];
    for (const line of out.split(/\r?\n/)) {
        for (const part of line.split(',')) {
            const trimmed = part.trim();
            if (trimmed) families.push(trimmed);
        }
    }
    return normalizeSystemFontList(families);
}

function scanFontDirFilenames(dirs: string[]): string[] {
    const families: string[] = [];
    for (const dir of dirs) {
        if (!existsSync(dir)) continue;
        try {
            for (const entry of readdirSync(dir)) {
                const ext = extname(entry).toLowerCase();
                if (!FONT_FILE_EXTS.has(ext)) continue;
                const base = entry.slice(0, -ext.length)
                    .replace(/[-_](?:Bold|Italic|Regular|Medium|Light|Semibold|Thin|Black|Heavy|Oblique|Condensed|Expanded|ExtraBold|ExtraLight)+$/i, '')
                    .replace(/([a-z])([A-Z])/g, '$1 $2')
                    .replace(/[_-]+/g, ' ')
                    .trim();
                if (base) families.push(base);
            }
        } catch {
            // Ignore unreadable font directory
        }
    }
    return normalizeSystemFontList(families);
}

async function queryMacFontsFallback(): Promise<string[]> {
    const fcList = await queryLinuxFontsFallback();
    if (fcList.length > 0) return fcList;
    return scanFontDirFilenames([
        '/System/Library/Fonts',
        '/System/Library/Fonts/Supplemental',
        '/Library/Fonts',
        join(homedir(), 'Library', 'Fonts'),
    ]);
}

/**
 * Main-process fallback for listing installed system fonts when Chromium's
 * `window.queryLocalFonts()` API is unavailable or returns empty.
 */
export async function getSystemFontsFallback(): Promise<string[]> {
    if (cachedSystemFonts) return cachedSystemFonts;
    if (inflightPromise) return inflightPromise;

    inflightPromise = (async () => {
        let list: string[] = [];
        try {
            if (process.platform === 'win32') {
                list = await queryWindowsFontsFallback();
            } else if (process.platform === 'darwin') {
                list = await queryMacFontsFallback();
            } else {
                list = await queryLinuxFontsFallback();
                if (list.length === 0) {
                    list = scanFontDirFilenames([
                        '/usr/share/fonts',
                        '/usr/local/share/fonts',
                        join(homedir(), '.local', 'share', 'fonts'),
                        join(homedir(), '.fonts'),
                    ]);
                }
            }
        } catch {
            list = [];
        }
        if (list.length > 0) {
            cachedSystemFonts = list;
        }
        inflightPromise = null;
        return list;
    })();

    return inflightPromise;
}
