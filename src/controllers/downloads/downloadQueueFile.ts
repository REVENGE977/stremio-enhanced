import { app } from "electron";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import type { DownloadJob, DownloadState, SavedJob } from "../../interfaces/Downloads";
import { getLogger } from "../../utils/logger";

const logger = getLogger("DownloadController");

export const ACTIVE_OR_PAUSED: DownloadState[] = ["queued", "preparing", "progressing", "paused"];

function queueFile(): string {
    return join(app.getPath("userData"), "downloads-queue.json");
}

/** Saves unfinished jobs so they continue after a reload or an app restart. Failed ones are kept to be retried. */
export function writeQueue(jobs: Iterable<DownloadJob>): void {
    const unfinished = [...jobs]
        .filter(j => ACTIVE_OR_PAUSED.includes(j.state) || (j.state === "failed" && !j.isPreload))
        .map(({ id, name, source, relativePath, folder, serverUrl, meta, isPreload, preloadMode, skipLibraryAdd, partial, keepExisting, url, target, userPaused, state, error }): SavedJob =>
            ({
                id, name, source, relativePath, folder, serverUrl, meta, isPreload, preloadMode, skipLibraryAdd, partial, keepExisting, url, target, userPaused,
                ...(state === "failed" ? { failed: true, error } : {}),
            }));
    try {
        writeFileSync(queueFile(), JSON.stringify(unfinished, null, 2));
    } catch (err) {
        logger.error(`Could not save the download queue: ${err}`);
    }
}

export function readQueue(): SavedJob[] {
    try {
        if (existsSync(queueFile())) {
            const parsed = JSON.parse(readFileSync(queueFile(), "utf-8"));
            if (Array.isArray(parsed)) return parsed;
        }
    } catch (err) {
        logger.error(`Could not read the download queue: ${err}`);
    }
    return [];
}
