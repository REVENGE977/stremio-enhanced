import { homedir } from "os";
import { shell } from "electron"
import { createWriteStream, mkdirSync, readFileSync, unlinkSync } from "fs";
import { getLogger } from "../utils/logger";
import { basename, join } from "path";
import { URLS } from "../constants";
import Helpers from "../utils/Helpers";

export interface GitHubReleaseAsset {
    name: string;
    browser_download_url: string;
}

export interface LatestClientRelease {
    version: string;
    releaseUrl: string;
    tagName?: string;
    releaseName?: string;
    publishedAt?: string;
    body?: string;
    assets?: GitHubReleaseAsset[];
}

class Updater {
    private static logger = getLogger("Updater");
    private static versionCache: string | null = null;
    private static latestReleaseCache: LatestClientRelease | null = null;

    public static getLatestClientRelease(): LatestClientRelease | null {
        return this.latestReleaseCache;
    }

    /**
     * Extract a client version token (e.g. "1.3.1" or "5.0.27-enhanced.3") from a string.
     */
    public static extractVersionToken(raw?: string | null): string | null {
        if (!raw) return null;
        const match = raw.trim().match(/\bv?(\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9._-]+)?)\b/i);
        return match && match[1] ? match[1] : null;
    }

    /**
     * Extract a version string from JSON release data or a plain version file.
     */
    public static extractClientVersionFromRemote(content: string): string | null {
        const trimmed = content.trim();
        if (!trimmed) return null;

        if (trimmed.startsWith("{")) {
            try {
                const parsed = JSON.parse(trimmed);
                const fromVersion = this.extractVersionToken(typeof parsed.version === "string" ? parsed.version : null);
                if (fromVersion) return fromVersion;

                const fromReleaseName = this.extractVersionToken(typeof parsed.name === "string" ? parsed.name : null);
                if (fromReleaseName) return fromReleaseName;

                const fromTagName = this.extractVersionToken(typeof parsed.tag_name === "string" ? parsed.tag_name : null);
                if (fromTagName) return fromTagName;
            } catch {
                // Fall through to plain text parsing
            }
        }

        for (const line of trimmed.split(/\r?\n/)) {
            const l = line.trim();
            if (!l || l.startsWith("#")) continue;
            if (/^v?\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9._-]+)?$/.test(l)) {
                return l.replace(/^v/i, "");
            }
        }

        return null;
    }

    /**
     * Fetch the latest client release metadata (including patch notes and assets)
     * from GitHub Releases, falling back to the raw version file.
     */
    public static async fetchLatestClientRelease(): Promise<LatestClientRelease | null> {
        let bestCandidate: LatestClientRelease | null = null;
        let releaseCandidate: LatestClientRelease | null = null;

        try {
            const response = await fetch(URLS.RELEASES_API, { cache: "no-store" });
            if (response.ok) {
                const data = await response.json();
                if (data && !data.draft) {
                    const version =
                        this.extractVersionToken(typeof data.name === "string" ? data.name : null) ||
                        this.extractVersionToken(typeof data.tag_name === "string" ? data.tag_name : null);
                    if (version) {
                        const releaseUrl =
                            typeof data.html_url === "string" && data.html_url.trim()
                                ? data.html_url.trim()
                                : URLS.RELEASES_PAGE;
                        releaseCandidate = {
                            version,
                            releaseUrl,
                            tagName: typeof data.tag_name === "string" ? data.tag_name : undefined,
                            releaseName: typeof data.name === "string" ? data.name : undefined,
                            publishedAt: typeof data.published_at === "string" ? data.published_at : undefined,
                            body: typeof data.body === "string" ? data.body : undefined,
                            assets: Array.isArray(data.assets) ? data.assets : undefined,
                        };
                        bestCandidate = releaseCandidate;
                    }
                }
            }
        } catch (error) {
            this.logger.warn(`Failed to fetch latest release from API: ${(error as Error).message}`);
        }

        try {
            const response = await fetch(URLS.VERSION_CHECK, { cache: "no-store" });
            if (response.ok) {
                const text = await response.text();
                const version = this.extractClientVersionFromRemote(text);
                if (version && (!bestCandidate || Helpers.isNewerVersion(version, bestCandidate.version))) {
                    bestCandidate = {
                        version,
                        releaseUrl: releaseCandidate?.releaseUrl || URLS.RELEASES_PAGE,
                        tagName: releaseCandidate?.tagName,
                        releaseName: releaseCandidate?.releaseName,
                        publishedAt: releaseCandidate?.publishedAt,
                        body: releaseCandidate?.body,
                        assets: releaseCandidate?.assets,
                    };
                }
            }
        } catch (error) {
            this.logger.warn(`Failed to fetch version file: ${(error as Error).message}`);
        }

        if (bestCandidate) {
            this.latestReleaseCache = bestCandidate;
            this.logger.info(`Latest version available: v${bestCandidate.version}`);
        }
        return bestCandidate;
    }

    /**
     * Get the current installed version
     */
    public static getCurrentVersion(): string {
        if (this.versionCache) {
            return this.versionCache;
        }
        
        try {
            this.versionCache = readFileSync(
                join(__dirname, "../", "../", "version"), 
                "utf-8"
            ).trim();
            return this.versionCache;
        } catch (error) {
            this.logger.error(`Failed to read version file: ${(error as Error).message}`);
            return "0.0.0";
        }
    }

    public static async downloadAndExecuteUpdate(btnElement: HTMLElement, cachedAssets?: GitHubReleaseAsset[]): Promise<void> {
        let filePath: string | null = null;
        let downloadCompleted = false;
        try {
            btnElement.innerText = "Finding Download...";
            btnElement.style.pointerEvents = "none";

            const asset = await this.getDownloadUrl(cachedAssets);
            if (!asset) {
                throw new Error("Could not find a valid download for your Operating System.");
            }
            if (!/^https:\/\//i.test(asset.url)) {
                throw new Error("Disallowed update download URL protocol.");
            }
            const safeAssetName = basename(asset.name).replace(/[\0/\\]/g, "");
            if (!safeAssetName || safeAssetName === "." || safeAssetName === "..") {
                throw new Error("Invalid update asset filename.");
            }

            this.logger.info(`Downloading update: ${safeAssetName}...`);
            btnElement.innerText = "Downloading...";

            let downloadsPath = join(homedir(), 'Downloads');
            if (process.type === 'renderer') {
                try {
                    const { downloadsAPI } = require("../preload/api/downloads");
                    const resolved = await downloadsAPI.getDownloadsPath();
                    if (typeof resolved === 'string' && resolved.length > 0) {
                        downloadsPath = resolved;
                    }
                } catch {
                    // Fall back to ~/Downloads
                }
            }
            mkdirSync(downloadsPath, { recursive: true });
            filePath = join(downloadsPath, safeAssetName);

            const response = await fetch(asset.url);
            if (!response.ok) throw new Error(`Download failed: ${response.statusText}`);

            const contentLengthHeader = response.headers.get("content-length");
            const totalBytes = contentLengthHeader ? parseInt(contentLengthHeader, 10) : 0;
            const hasTotal = Number.isFinite(totalBytes) && totalBytes > 0;

            await this.streamResponseToFile(response, filePath, (downloadedBytes) => {
                if (hasTotal) {
                    const pct = Math.min(100, Math.floor((downloadedBytes / totalBytes) * 100));
                    btnElement.innerText = `Downloading... ${pct}%`;
                } else {
                    const mb = (downloadedBytes / (1024 * 1024)).toFixed(1);
                    btnElement.innerText = `Downloading... ${mb} MB`;
                }
            });

            downloadCompleted = true;
            this.logger.info(`Download complete: ${filePath}`);
            btnElement.innerText = "Downloaded!";

            const isSetupOrMac = safeAssetName.includes("Setup") || safeAssetName.endsWith(".dmg");

            if (isSetupOrMac) {
                this.logger.info("Installer or DMG detected. Executing/Mounting...");
                const openErr = await shell.openPath(filePath);
                if (openErr) {
                    this.logger.warn(`Failed to open installer (${openErr}). Highlighting in file explorer...`);
                    shell.showItemInFolder(filePath);
                }
            } else {
                this.logger.info("Non-setup file detected. Highlighting in file explorer...");
                shell.showItemInFolder(filePath);
            }

        } catch (error) {
            if (filePath && !downloadCompleted) {
                try { unlinkSync(filePath); } catch { /* ignore cleanup errors */ }
            }
            this.logger.error(`Update failed: ${(error as Error).message}`);
            btnElement.innerText = "Download Failed";
            btnElement.style.pointerEvents = "auto";
        }
    }

    private static async streamResponseToFile(
        response: Response,
        filePath: string,
        onProgress: (downloadedBytes: number) => void
    ): Promise<void> {
        const writeStream = createWriteStream(filePath);
        let streamError: Error | null = null;
        const streamDone = new Promise<void>((resolve, reject) => {
            writeStream.on("finish", resolve);
            writeStream.on("error", (err) => {
                streamError = err;
                reject(err);
            });
        });
        // Prevent unhandled rejection if writeStream errors before we await streamDone
        streamDone.catch(() => {});

        let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
        try {
            if (!response.body) {
                const buffer = Buffer.from(await response.arrayBuffer());
                writeStream.write(buffer);
                onProgress(buffer.byteLength);
                writeStream.end();
                await streamDone;
                return;
            }

            reader = response.body.getReader();
            let downloadedBytes = 0;
            let lastUpdateAt = 0;

            while (true) {
                const { done, value } = await reader.read();
                if (streamError) throw streamError;
                if (done) break;
                if (!value || value.byteLength === 0) continue;

                if (writeStream.destroyed || writeStream.closed) {
                    throw streamError || new Error("Write stream closed unexpectedly");
                }
                if (!writeStream.write(value)) {
                    if (streamError) throw streamError;
                    if (writeStream.destroyed || writeStream.closed) {
                        throw new Error("Write stream closed unexpectedly");
                    }
                    await new Promise<void>((resolve, reject) => {
                        const onDrain = () => { cleanup(); resolve(); };
                        const onError = (err: Error) => { cleanup(); reject(err); };
                        const onClose = () => { cleanup(); reject(new Error("Write stream closed unexpectedly")); };
                        const cleanup = () => {
                            writeStream.removeListener("drain", onDrain);
                            writeStream.removeListener("error", onError);
                            writeStream.removeListener("close", onClose);
                        };
                        writeStream.once("drain", onDrain);
                        writeStream.once("error", onError);
                        writeStream.once("close", onClose);
                    });
                }

                downloadedBytes += value.byteLength;
                const now = Date.now();
                if (now - lastUpdateAt >= 100) {
                    lastUpdateAt = now;
                    onProgress(downloadedBytes);
                }
            }

            onProgress(downloadedBytes);
            writeStream.end();
            await streamDone;
        } catch (error) {
            if (reader) {
                reader.cancel().catch(() => {});
            }
            writeStream.destroy();
            if (!writeStream.closed) {
                await new Promise<void>((resolve) => writeStream.once("close", () => resolve()));
            }
            throw error;
        }
    }

    private static async getDownloadUrl(cachedAssets?: GitHubReleaseAsset[]): Promise<{ url: string, name: string } | null> {
        try {
            let assets: GitHubReleaseAsset[] = cachedAssets ?? [];
            if (assets.length === 0) {
                const response = await fetch(URLS.RELEASES_API);
                if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);

                const data = await response.json();
                assets = Array.isArray(data.assets) ? data.assets : [];
            }

            const currentPlatform = process.platform;
            const currentArch = process.arch;

            let targetAsset: GitHubReleaseAsset | undefined;

            if (currentPlatform === "win32") {
                const isArm64 = (a: GitHubReleaseAsset) => a.name.toLowerCase().includes("arm64");
                if (currentArch === "arm64") {
                    targetAsset = assets.find((a) => isArm64(a) && a.name.includes("Setup") && a.name.endsWith(".exe"))
                        || assets.find((a) => isArm64(a) && a.name.endsWith(".exe"))
                        // Fall back to x64 installer on Windows ARM64 (emulated) when no native arm64 build exists
                        || assets.find((a) => !isArm64(a) && a.name.includes("Setup") && a.name.endsWith(".exe"))
                        || assets.find((a) => !isArm64(a) && a.name.endsWith(".exe"));
                } else {
                    targetAsset = assets.find((a) => !isArm64(a) && a.name.includes("Setup") && a.name.endsWith(".exe"))
                        || assets.find((a) => !isArm64(a) && a.name.endsWith(".exe"));
                }
            }
            else if (currentPlatform === "darwin") {
                if (currentArch === "arm64") {
                    targetAsset = assets.find((a) => a.name.includes("arm64") && a.name.endsWith(".dmg"));
                } else {
                    targetAsset = assets.find((a) => !a.name.includes("arm64") && a.name.endsWith(".dmg"));
                }
            }
            else if (currentPlatform === "linux") {
                if (currentArch === "arm64") {
                    targetAsset = assets.find((a) => a.name.includes("arm64") && a.name.endsWith(".AppImage"));
                } else {
                    targetAsset = assets.find((a) => !a.name.includes("arm64") && a.name.endsWith(".AppImage"));
                }
            }

            if (targetAsset) {
                return { url: targetAsset.browser_download_url, name: targetAsset.name };
            }
            return null;

        } catch (error) {
            this.logger.error(`Failed to fetch release assets: ${(error as Error).message}`);
            return null;
        }
    }
}

export default Updater;
