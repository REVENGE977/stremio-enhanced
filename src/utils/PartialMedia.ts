import { closeSync, createReadStream, openSync, readSync } from "fs";
import http from "http";
import { Readable } from "stream";
import { getLogger } from "./logger";

const logger = getLogger("PartialMedia");

/** A video whose start (and usually its last part) is on disk, while the rest has to come from its source. */
export interface PartialMedia {
    fullSize: number;
    contentType: string;
    headPath: string;
    headBytes: number;
    tailPath?: string | null;
    /** Where the bytes in `tailPath` start in the full file. */
    tailStart?: number | null;
    /** Where to get the rest from, best one first. All of them must be the same file. */
    sourceUrls: string[];
    /** Called when the rest can't be loaded anymore. */
    onSourceFailed?: (reason: string) => void;
}

export interface ByteRange {
    start: number;
    end: number;
    isRequested: boolean;
}

const DEFAULT_TAIL_BYTES = 2 * 1024 * 1024;
const MAX_TAIL_BYTES = 64 * 1024 * 1024;
const RESPONSE_TIMEOUT_MS = 60_000;
const MAX_RETRY_DELAY_MS = 5000;
// With the delays below, this keeps trying for about a minute. The player has video buffered for that long.
const MAX_FAILURES = 14;

/** The source answered, but it can't provide this file anymore. Trying again won't help. */
class SourceUnavailableError extends Error {}

/** Parses a Range header. Returns null if it can't be satisfied. */
export function parseByteRange(header: string | undefined, size: number): ByteRange | null {
    if (!header) return { start: 0, end: size - 1, isRequested: false };
    const match = /^bytes=(\d*)-(\d*)$/.exec(header);
    if (!match || (!match[1] && !match[2])) return null;
    const start = match[1] ? Number(match[1]) : Math.max(size - Number(match[2]), 0);
    const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    return start <= end && start < size ? { start, end, isRequested: true } : null;
}

/** The total size from a "Content-Range: bytes 0-99/1000" header. */
export function parseTotalSize(contentRange: string | null): number | null {
    const total = Number(/\/(\d+)\s*$/.exec(contentRange || "")?.[1]);
    return Number.isFinite(total) && total > 0 ? total : null;
}

/**
 * Where the last part of a video starts that players read before they can start it, or null if there's none to fetch.
 * An MP4 without its index at the start has it right after the video data. Other formats keep small tables there.
 */
export function findTailStart(headPath: string, headBytes: number, fullSize: number): number | null {
    let tailStart = Math.max(fullSize - DEFAULT_TAIL_BYTES, 0);
    let fd: number | null = null;
    try {
        fd = openSync(headPath, "r");
        const box = Buffer.alloc(16);
        for (let offset = 0; offset + 16 <= headBytes;) {
            if (readSync(fd, box, 0, 16, offset) < 16) break;
            const type = box.toString("latin1", 4, 8);
            if (offset === 0 && type !== "ftyp") break; // Not an MP4
            if (type === "moov") return null;
            const size32 = box.readUInt32BE(0);
            const size = size32 === 1 ? Number(box.readBigUInt64BE(8)) : size32;
            if (size < 8) break;
            offset += size;
            if (type === "mdat") {
                tailStart = offset;
                break;
            }
        }
    } catch (err) {
        logger.warn(`Could not read the start of ${headPath}: ${err}`);
    } finally {
        if (fd !== null) closeSync(fd);
    }
    const isUseful = tailStart > headBytes && tailStart < fullSize && fullSize - tailStart <= MAX_TAIL_BYTES;
    return isUseful ? tailStart : null;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        const done = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", done);
            resolve();
        };
        const timer = setTimeout(done, ms);
        signal.addEventListener("abort", done, { once: true });
        if (signal.aborted) done();
    });
}

/** Writes a chunk and waits until there's room for the next one. */
function writeChunk(res: http.ServerResponse, chunk: Uint8Array, signal: AbortSignal): Promise<void> {
    if (signal.aborted || res.write(chunk)) return Promise.resolve();
    return new Promise((resolve) => {
        const done = () => {
            res.off("drain", done);
            signal.removeEventListener("abort", done);
            resolve();
        };
        res.on("drain", done);
        signal.addEventListener("abort", done, { once: true });
        if (signal.aborted) done();
    });
}

/** Sends bytes `from`..`to` of a file and returns how many were sent. That's fewer if the file is shorter or unreadable. */
async function sendFromFile(
    res: http.ServerResponse,
    path: string,
    from: number,
    to: number,
    signal: AbortSignal
): Promise<number> {
    let sent = 0;
    const stream = createReadStream(path, { start: from, end: to, highWaterMark: 256 * 1024 });
    try {
        for await (const chunk of stream) {
            if (signal.aborted) break;
            await writeChunk(res, chunk, signal);
            sent += chunk.length;
        }
    } catch (err) {
        logger.warn(`Could not read ${path}: ${err}`);
    } finally {
        stream.destroy();
    }
    return sent;
}

async function openSource(url: string, from: number, to: number, fullSize: number, signal: AbortSignal): Promise<Readable> {
    const attempt = new AbortController();
    const timer = setTimeout(() => attempt.abort(new Error("The source didn't respond in time")), RESPONSE_TIMEOUT_MS);
    try {
        const response = await fetch(url, {
            signal: AbortSignal.any([signal, attempt.signal]),
            headers: { Range: `bytes=${from}-${to}` },
        });
        const contentRange = response.headers.get("content-range");
        const isSameFile = response.status === 206
            && Number(/^bytes (\d+)-/.exec(contentRange || "")?.[1]) === from
            && (parseTotalSize(contentRange) ?? fullSize) === fullSize;
        if (isSameFile && response.body) return Readable.fromWeb(response.body as any);

        void response.body?.cancel().catch(() => {});
        const isTemporary = [408, 425, 429].includes(response.status) || response.status >= 500;
        if (isTemporary) throw new Error(`HTTP ${response.status}`);
        throw new SourceUnavailableError(
            response.ok ? "The source returned a different file" : `HTTP ${response.status}`
        );
    } finally {
        clearTimeout(timer);
    }
}

/** Sends bytes `from`..`to` from the source, reconnecting where it left off when the connection drops. */
async function sendFromSource(
    res: http.ServerResponse,
    media: PartialMedia,
    from: number,
    to: number,
    signal: AbortSignal
): Promise<void> {
    let position = from;
    let failures = 0;
    let sourceIndex = 0;
    while (position <= to && !signal.aborted) {
        const startedAt = position;
        try {
            const stream = await openSource(media.sourceUrls[sourceIndex], position, to, media.fullSize, signal);
            for await (const data of stream) {
                const chunk: Uint8Array = data.subarray(0, to - position + 1);
                await writeChunk(res, chunk, signal);
                position += chunk.length;
                if (signal.aborted || position > to) break;
            }
            if (position <= to) throw new Error("The connection closed early");
        } catch (err) {
            if (signal.aborted) return;
            if (err instanceof SourceUnavailableError) {
                sourceIndex += 1;
                if (sourceIndex >= media.sourceUrls.length) throw err;
                continue;
            }
            failures = position > startedAt ? 1 : failures + 1;
            if (failures > MAX_FAILURES) throw err;
            await wait(Math.min(250 * 2 ** (failures - 1), MAX_RETRY_DELAY_MS), signal);
        }
    }
}

/** Serves a partly downloaded video as if it was complete. */
export async function sendPartialMedia(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    media: PartialMedia
): Promise<void> {
    const range = parseByteRange(req.headers.range, media.fullSize);
    if (!range) {
        res.writeHead(416, { "Content-Range": `bytes */${media.fullSize}` });
        res.end();
        return;
    }
    res.writeHead(range.isRequested ? 206 : 200, {
        "Content-Type": media.contentType,
        "Content-Length": range.end - range.start + 1,
        "Accept-Ranges": "bytes",
        ...(range.isRequested ? { "Content-Range": `bytes ${range.start}-${range.end}/${media.fullSize}` } : {}),
    });
    if (req.method === "HEAD") {
        res.end();
        return;
    }

    const closed = new AbortController();
    res.on("close", () => closed.abort());
    const { signal } = closed;

    let position = range.start;
    if (position < media.headBytes) {
        const to = Math.min(range.end, media.headBytes - 1);
        position += await sendFromFile(res, media.headPath, position, to, signal);
    }

    const tailStart = media.tailPath && media.tailStart ? media.tailStart : media.fullSize;
    try {
        if (position < tailStart) {
            const to = Math.min(range.end, tailStart - 1);
            await sendFromSource(res, media, position, to, signal);
            position = Math.max(position, to + 1);
        }
        if (position <= range.end && media.tailPath && !signal.aborted) {
            position += await sendFromFile(res, media.tailPath, position - tailStart, range.end - tailStart, signal);
        }
        // Only if the file with the last part is gone
        await sendFromSource(res, media, position, range.end, signal);
        if (!signal.aborted) res.end();
    } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        logger.warn(`Could not load the rest of a partly preloaded video: ${reason}`);
        media.onSourceFailed?.(reason);
        res.destroy();
    }
}
