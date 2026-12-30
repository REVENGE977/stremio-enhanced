import { createWriteStream, statSync } from "fs";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import type { DownloadJob } from "../../interfaces/Downloads";
import { getLogger } from "../../utils/logger";
import { findTailStart } from "../../utils/PartialMedia";

const logger = getLogger("DownloadController");

/** Passes on the first `limit` bytes, and counts every byte as received. */
export function countUpTo(job: DownloadJob, limit: number) {
    return async function* (source: AsyncIterable<Buffer>) {
        let remaining = limit;
        for await (const data of source) {
            const chunk = data.subarray(0, remaining);
            remaining -= chunk.length;
            job.received += chunk.length;
            yield chunk;
            if (remaining <= 0) return;
        }
    };
}

/** Downloads the last part of a video if players need it before they can start. Returns null if there's none. */
export async function downloadTail(
    job: DownloadJob,
    headPath: string,
    headBytes: number,
    fullSize: number,
    path: string,
    signal: AbortSignal
): Promise<number | null> {
    const tailStart = findTailStart(headPath, headBytes, fullSize);
    if (tailStart === null) return null;
    try {
        const res = await fetch(job.url!, { signal, headers: { Range: `bytes=${tailStart}-` } });
        if (res.status !== 206 || !res.body) {
            void res.body?.cancel().catch(() => {});
            throw new Error(`HTTP ${res.status}`);
        }
        await pipeline(Readable.fromWeb(res.body as any), createWriteStream(path));
        if (statSync(path).size !== fullSize - tailStart) throw new Error("incomplete response");
        return tailStart;
    } catch (err) {
        if (signal.aborted) throw err;
        // Not needed: the player gets it from the network then
        logger.warn(`Could not preload the end of ${job.id}: ${(err as Error).message}`);
        return null;
    }
}
