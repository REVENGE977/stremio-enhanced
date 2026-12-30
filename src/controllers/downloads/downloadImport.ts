import { readdirSync, statSync } from "fs";
import { extname, join } from "path";
import type { DownloadMeta, ImportCandidate } from "../../interfaces/Downloads";
import DownloadLibrary from "../../utils/DownloadLibrary";
import { getLogger } from "../../utils/logger";
import { baseFolder } from "./downloadPaths";
import { VIDEO_EXT } from "./downloadSource";

const logger = getLogger("DownloadController");

/**
 * Finds video files under the download folder(s) that are not in the library yet, using the
 * layout the plugin writes: "<Series>/Season N/<Series> - S01E02.ext" and "<Movie>/<Movie>.ext".
 * Other files named like "Some.Show.S01E02.mkv" inside "<Series>/..." are recognised too.
 */
export function scanImportable(folders: (string | null | undefined)[]): ImportCandidate[] {
    const known = DownloadLibrary.paths();
    const roots = [...new Set(folders.map(f => {
        try { return baseFolder(f); } catch { return null; }
    }).filter((f): f is string => !!f))];
    const found: ImportCandidate[] = [];

    const walk = (dir: string, depth: number, trail: string[]) => {
        let entries;
        try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                if (depth < 3) walk(full, depth + 1, [...trail, entry.name]);
                continue;
            }
            if (!entry.isFile() || !VIDEO_EXT.test(entry.name) || known.has(full)) continue;
            const stem = entry.name.slice(0, -extname(entry.name).length);
            const ep = stem.match(/^(.*?)[\s._-]*S(\d{1,2})E(\d{1,3})/i);
            let size = 0;
            try { size = statSync(full).size; } catch { continue; }
            if (ep && trail.length) {
                found.push({ path: full, size, type: "series", name: trail[0], season: Number(ep[2]), episode: Number(ep[3]) });
            } else if (!ep && trail.length === 1 && trail[0] === stem) {
                found.push({ path: full, size, type: "movie", name: stem, season: null, episode: null });
            }
        }
    };
    roots.forEach(root => walk(root, 0, []));
    return found;
}

export function importFiles(items: { path: string; meta: DownloadMeta }[], folders: (string | null | undefined)[]): number {
    // Only files the scan would offer: video files inside the download folders, not yet in the library.
    const allowed = new Set(scanImportable(folders).map(c => c.path));
    let imported = 0;
    items.forEach(({ path, meta }) => {
        if (!allowed.has(path) || !meta?.videoId || !meta.metaId) return;
        DownloadLibrary.add(meta, path);
        imported++;
    });
    logger.info(`Imported ${imported} existing file(s) into the library`);
    return imported;
}
