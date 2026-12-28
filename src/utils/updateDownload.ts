import { createHash } from "crypto";
import { createReadStream } from "fs";
import { mkdir, open, rename, rm, stat } from "fs/promises";
import { dirname } from "path";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ExpectedFile {
    size: number;
    sha256: string;
}

export interface DownloadOptions extends ExpectedFile {
    url: string;
    dest: string;
    fetchImpl: FetchLike;
    onProgress?: (received: number) => void;
    /** Give up when no data arrives for this long. */
    stallTimeoutMs?: number;
}

/** GitHub reports asset checksums as "sha256:<hex>". */
export function parseSha256Digest(digest: unknown): string | null {
    const match = typeof digest === "string" ? digest.trim().match(/^sha256:([a-f0-9]{64})$/i) : null;
    return match ? match[1].toLowerCase() : null;
}

export async function fileMatches(path: string, expected: ExpectedFile): Promise<boolean> {
    try {
        if ((await stat(path)).size !== expected.size) return false;
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(path)) hash.update(chunk);
        return hash.digest("hex") === expected.sha256;
    } catch {
        return false;
    }
}

/** Stream a file to disk. It only appears at `dest` once its size and SHA-256 are both correct. */
export async function downloadVerified(opts: DownloadOptions): Promise<void> {
    const { url, dest, size, sha256, fetchImpl, onProgress, stallTimeoutMs = 60_000 } = opts;
    const partPath = `${dest}.part`;
    const abort = new AbortController();
    let stalled = false;
    let timer: NodeJS.Timeout | undefined;
    const resetTimer = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            stalled = true;
            abort.abort();
        }, stallTimeoutMs);
    };

    await mkdir(dirname(dest), { recursive: true });
    const file = await open(partPath, "w");
    let complete = false;
    try {
        resetTimer();
        const response = await fetchImpl(url, { signal: abort.signal });
        if (!response.ok || !response.body) {
            throw new Error(`GitHub returned an error for the download (HTTP ${response.status}).`);
        }

        const hash = createHash("sha256");
        const reader = response.body.getReader();
        let received = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            resetTimer();
            received += value.byteLength;
            if (received > size) {
                abort.abort();
                throw new Error("The downloaded file is larger than expected.");
            }
            hash.update(value);
            await file.writeFile(value);
            onProgress?.(received);
        }

        if (received !== size) throw new Error("The download stopped before it was complete.");
        if (hash.digest("hex") !== sha256) {
            throw new Error("The downloaded file doesn't match GitHub's checksum, so it was discarded.");
        }
        complete = true;
    } catch (err) {
        if (stalled) throw new Error("The download stalled. Check your connection and try again.");
        throw err;
    } finally {
        clearTimeout(timer);
        await file.close();
        if (!complete) await rm(partPath, { force: true }).catch(() => {});
    }
    await rename(partPath, dest);
}
