import { fork, execFileSync, ChildProcess } from "child_process";
import { createWriteStream, existsSync, mkdirSync, chmodSync, unlinkSync, readFileSync, writeFileSync, readdirSync, renameSync, rmSync } from "fs";
import { join } from "path";
import { getLogger } from "./logger";
import Properties from "../core/Properties";
import http from "http";
import https from "https";
import { connect } from "net";
import { homedir } from "os";
import { shell } from "electron";
import { FFMPEG_URLS, MACOS_FFPROBE_URLS } from "../constants";
import Helpers from "./Helpers";

export interface StreamingServerStatus {
    exists: boolean;
    running: boolean;
    serverDir: string;
    serverPath: string;
    currentVersion: string | null;
    skippedVersion: string | null;
    ffmpegInstalled: boolean;
    stremioServiceRunning: boolean;
    stremioServiceInstalled: boolean;
}

export interface OptimizeServerSettingsResult {
    ok: boolean;
    liveApplied: boolean;
    updatedPaths: string[];
    error?: string;
}

export interface TorrentLimits {
    /** Bytes per second. */
    downloadLimit: number;
    maxConnections: number;
    /** Whether the download limit is low enough to slow down high-quality streams. */
    isLimited: boolean;
}

const OPTIMIZED_MIN_CACHE_BYTES = 10737418240; // 10 GB
// Stremio's default profile allows 3.5 MB/s, its "fast" one 37.5 MB/s.
const SLOW_TORRENT_LIMIT_BYTES = 20 * 1024 * 1024;

export function buildOptimizedServerPatch(settings: Record<string, any> = {}): Record<string, any> {
    let targetCache: number | null = OPTIMIZED_MIN_CACHE_BYTES;
    if (settings.cacheSize === null) {
        // null means Infinite in Stremio; respect infinite cache
        targetCache = null;
    } else if (typeof settings.cacheSize === "number" && Number.isFinite(settings.cacheSize)) {
        if (settings.cacheSize === 0) {
            // 0 means No caching in Stremio; respect disabled cache
            targetCache = 0;
        } else {
            // Never shrink cache if user allocated more than 10 GB
            targetCache = Math.max(settings.cacheSize, OPTIMIZED_MIN_CACHE_BYTES);
        }
    }

    return {
        // Boost connections to discover high-speed seeders faster (default is 35-55)
        btMaxConnections: Math.max(Number(settings.btMaxConnections) || 0, 200),
        // Remove default 2.5 MB/s and 3.5 MB/s swarm throttling (100 MB/s soft, 200 MB/s hard)
        btDownloadSpeedSoftLimit: Math.max(Number(settings.btDownloadSpeedSoftLimit) || 0, 104857600),
        btDownloadSpeedHardLimit: Math.max(Number(settings.btDownloadSpeedHardLimit) || 0, 209715200),
        btHandshakeTimeout: settings.btHandshakeTimeout || 20000,
        btRequestTimeout: settings.btRequestTimeout || 4000,
        btMinPeersForStable: settings.btMinPeersForStable || 5,
        // Enable full hardware-accelerated transcoding & 4K support
        transcodeHardwareAccel: true,
        transcodeHorsepower: 1.0,
        transcodeConcurrency: Math.max(Number(settings.transcodeConcurrency) || 0, 2),
        transcodeTrackConcurrency: Math.max(Number(settings.transcodeTrackConcurrency) || 0, 2),
        transcodeMaxWidth: Math.max(Number(settings.transcodeMaxWidth) || 0, 3840),
        transcodeMaxBitRate: settings.transcodeMaxBitRate || 0,
        cacheSize: targetCache,
    };
}

export function buildOptimizedServerSettings(settings: Record<string, any> = {}): Record<string, any> {
    return {
        ...settings,
        ...buildOptimizedServerPatch(settings),
    };
}

class StreamingServer {
    private static logger = getLogger("StreamingServer");
    public static latestServerJsUrl: string = "";

    // Use config directory instead of executable directory for cross-platform compatibility (especially AppImage)
    private static streamingServerDir = join(Properties.enhancedPath, "streamingserver");
    private static serverScriptPath = join(this.streamingServerDir, "server.js");
    private static logFilePath = join(Properties.enhancedPath, "stremio-server.log");
    private static serverProcess: ChildProcess | null = null;
    private static serverLogStream: ReturnType<typeof createWriteStream> | null = null;
    private static pendingServerJsVersion: string | null = null;

    private static getFFmpegUrl(): string {
        const platform =
            process.platform === "win32" || process.platform === "darwin"
                ? process.platform
                : "linux";

        if (process.arch !== "x64" && process.arch !== "arm64") throw new Error(`Unsupported architecture: ${process.arch}`);

        return FFMPEG_URLS[platform][process.arch];
    }

    private static getMacOSFFprobeUrl(): string {
        if (process.arch !== "x64" && process.arch !== "arm64") throw new Error(`Unsupported architecture: ${process.arch}`);
        return MACOS_FFPROBE_URLS[process.arch];
    }

    // Get the directory where server.js should be placed
    public static getStreamingServerDir(): string {
        return this.streamingServerDir;
    }

    // Check if server.js exists
    public static serverJsExists(): boolean {
        return existsSync(this.serverScriptPath);
    }

    // Open the streaming server directory in the file manager
    public static openStreamingServerDir(): void {
        if (!existsSync(this.streamingServerDir)) {
            mkdirSync(this.streamingServerDir, { recursive: true });
        }
        shell.openPath(this.streamingServerDir);
    }

    public static isManagedProcessRunning(): boolean {
        return this.serverProcess !== null && !this.serverProcess.killed;
    }

    /** Quick check for anything listening on the streaming server's port. */
    public static isPortOpen(timeoutMs = 300): Promise<boolean> {
        return new Promise((resolve) => {
            const socket = connect({ host: "127.0.0.1", port: 11470 });
            const finish = (open: boolean) => {
                socket.destroy();
                resolve(open);
            };
            socket.setTimeout(timeoutMs, () => finish(false));
            socket.once("connect", () => finish(true));
            socket.once("error", () => finish(false));
        });
    }

    /** Waits until the streaming server answers. Resolves to false if it doesn't within `timeoutMs`. */
    public static async waitUntilOnline(timeoutMs: number): Promise<boolean> {
        const startedAt = Date.now();
        while (Date.now() - startedAt < timeoutMs) {
            if (await this.isPortOpen() && await this.isOnline()) return true;
            // It normally starts within seconds. After that, the user is probably still setting it up.
            const delay = Date.now() - startedAt < 15_000 ? 200 : 1000;
            await new Promise((resolve) => setTimeout(resolve, delay));
        }
        return false;
    }

    /** The running server's torrent limits, or null if it can't be reached. */
    public static async getTorrentLimits(
        settingsEndpoint = "http://127.0.0.1:11470/settings"
    ): Promise<TorrentLimits | null> {
        const live = await this.requestLocalServerSettings(settingsEndpoint, "GET");
        const values = live.ok ? live.data?.values : null;
        if (!values || typeof values !== "object") return null;
        const downloadLimit = Number(values.btDownloadSpeedHardLimit);
        const maxConnections = Number(values.btMaxConnections);
        if (!Number.isFinite(downloadLimit) || !Number.isFinite(maxConnections)) return null;
        return {
            downloadLimit,
            maxConnections,
            isLimited: downloadLimit > 0 && downloadLimit < SLOW_TORRENT_LIMIT_BYTES,
        };
    }

    public static async isOnline(): Promise<boolean> {
        return new Promise((resolve) => {
            const req = http.get("http://127.0.0.1:11470/settings", { timeout: 1500 }, (res) => {
                res.resume();
                resolve((res.statusCode ?? 0) > 0 && (res.statusCode ?? 0) < 500);
            });
            req.on("timeout", () => {
                req.destroy();
                resolve(false);
            });
            req.on("error", () => {
                resolve(false);
            });
        });
    }

    public static async getStatus(
        stremioServiceRunning: boolean,
        stremioServiceInstalled = false
    ): Promise<StreamingServerStatus> {
        const exists = this.serverJsExists();
        const online = await this.isOnline();
        const running = online || this.isManagedProcessRunning() || stremioServiceRunning;

        const currentVersionPath = join(this.streamingServerDir, "version.txt");
        let currentVersion: string | null = null;
        if (existsSync(currentVersionPath)) {
            try {
                const raw = readFileSync(currentVersionPath, "utf8").trim();
                if (raw) currentVersion = raw;
            } catch {
                // ignore
            }
        }

        const skipVersionPath = join(Properties.enhancedPath, "skip_server_version.txt");
        let skippedVersion: string | null = null;
        if (existsSync(skipVersionPath)) {
            try {
                const raw = readFileSync(skipVersionPath, "utf8").trim();
                if (raw) skippedVersion = raw;
            } catch {
                // ignore
            }
        }

        const ffmpegInstalled = existsSync(this.getFFmpegPath()) && existsSync(this.getFFprobePath());

        return {
            exists,
            running,
            serverDir: this.streamingServerDir,
            serverPath: this.serverScriptPath,
            currentVersion,
            skippedVersion,
            ffmpegInstalled,
            stremioServiceRunning,
            stremioServiceInstalled,
        };
    }

    public static async fetchLatestServerVersion(): Promise<{ version: string; downloadUrl: string } | null> {
        try {
            const tomlContent = await this.fetchText("https://raw.githubusercontent.com/Stremio/stremio-service/refs/heads/master/Cargo.toml");
            const match = tomlContent.match(/\[package\.metadata\.server\][\s\S]*?version\s*=\s*"([^"]+)"/);
            if (!match || !match[1]) {
                return null;
            }
            let version = match[1].trim();
            if (!version.startsWith("v")) {
                version = `v${version}`;
            }
            const downloadUrl = `https://dl.strem.io/server/${version}/desktop/server.js`;
            this.latestServerJsUrl = downloadUrl;
            return { version, downloadUrl };
        } catch (error) {
            this.logger.warn(`Failed to fetch latest server version: ${error}`);
            return null;
        }
    }

    public static prepareServerUpdate(version: string): void {
        const trimmed = version.trim();
        if (!trimmed) {
            this.pendingServerJsVersion = null;
            return;
        }
        if (!existsSync(this.streamingServerDir)) {
            mkdirSync(this.streamingServerDir, { recursive: true });
        }
        const normalized = trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
        this.pendingServerJsVersion = normalized;
        // Stop any running managed server.js so the user can replace the file cleanly on Windows
        // and so restarting afterwards loads the new version and commits version.txt.
        if (this.isManagedProcessRunning()) {
            this.stop();
        }
    }

    public static skipServerVersion(version: string): void {
        try {
            if (!existsSync(Properties.enhancedPath)) {
                mkdirSync(Properties.enhancedPath, { recursive: true });
            }
            writeFileSync(join(Properties.enhancedPath, "skip_server_version.txt"), version, "utf8");
        } catch (err) {
            this.logger.warn(`Failed to save skipped server version: ${err}`);
        }
    }

    // Check if system ffmpeg/ffprobe are available and working
    private static getSystemBinaryPath(binary: string): string | null {
        if (process.platform === "win32") {
            return null;
        }
        try {
            const result = execFileSync("which", [binary], { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
            const path = result.trim();
            if (path && existsSync(path)) {
                this.logger.info(`Found system ${binary} at: ${path}`);
                return path;
            }
        } catch {
            // which command failed, binary not found
        }
        return null;
    }

    // Get the best available ffmpeg path (prefer system, fallback to downloaded)
    private static getFFmpegPath(): string {
        // First, try system ffmpeg
        const systemFFmpeg = this.getSystemBinaryPath("ffmpeg");
        if (systemFFmpeg) {
            return systemFFmpeg;
        }

        // Fall back to downloaded version
        const downloadedPath = process.platform == "win32"
            ? join(this.streamingServerDir, "ffmpeg.exe")
            : join(this.streamingServerDir, "ffmpeg");
        return downloadedPath;
    }

    // Get the best available ffprobe path (prefer system, fallback to downloaded)
    private static getFFprobePath(): string {
        // First, try system ffprobe
        const systemFFprobe = this.getSystemBinaryPath("ffprobe");
        if (systemFFprobe) {
            return systemFFprobe;
        }

        // Fall back to downloaded version
        const downloadedPath = process.platform == "win32"
            ? join(this.streamingServerDir, "ffprobe.exe")
            : join(this.streamingServerDir, "ffprobe");
        return downloadedPath;
    }

    private static async downloadFile(url: string, dest: string, maxRedirects = 6): Promise<void> {
        return new Promise((resolve, reject) => {
            let settled = false;
            const file = createWriteStream(dest);

            const fail = (err: Error) => {
                if (settled) return;
                settled = true;
                file.destroy();
                try {
                    if (existsSync(dest)) unlinkSync(dest);
                } catch {
                    // Ignore cleanup error
                }
                reject(err);
            };

            file.on("error", (err) => fail(err));

            const request = (downloadUrl: string, redirectsLeft: number) => {
                const client = downloadUrl.startsWith("http:") ? http : https;
                const req = client.get(downloadUrl, { headers: { "User-Agent": "Stremio-Enhanced" }, timeout: 30000 }, (res) => {
                    // Handle redirects (GitHub releases use redirects)
                    if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                        res.resume();
                        if (redirectsLeft <= 0) {
                            fail(new Error(`Too many redirects downloading ${url}`));
                            return;
                        }
                        const redirectUrl = new URL(res.headers.location, downloadUrl).toString();
                        this.logger.info(`Following redirect to: ${redirectUrl}`);
                        request(redirectUrl, redirectsLeft - 1);
                        return;
                    }

                    if (res.statusCode !== 200) {
                        res.resume();
                        fail(new Error(`Failed to download ${url}: HTTP ${res.statusCode}`));
                        return;
                    }

                    res.pipe(file);
                    file.on("finish", () => {
                        if (settled) return;
                        settled = true;
                        file.close(() => resolve());
                    });
                    res.on("error", (err) => fail(err));
                });
                req.on("timeout", () => {
                    req.destroy(new Error(`Timed out downloading ${downloadUrl}`));
                });
                req.on("error", (err) => fail(err));
            };

            request(url, maxRedirects);
        });
    }

    private static async downloadAndExtractFFmpeg(): Promise<boolean> {
        const archiveUrl = this.getFFmpegUrl();
        const archivePath = join(this.streamingServerDir, (process.platform == "win32" || process.platform == "darwin") ? "ffmpeg-release.zip" : "ffmpeg-release.tar.xz");
        
        const ffmpegPath = process.platform == "win32"
            ? join(this.streamingServerDir, "ffmpeg.exe")
            : join(this.streamingServerDir, "ffmpeg");
        const ffprobePath = process.platform == "win32"
            ? join(this.streamingServerDir, "ffprobe.exe")
            : join(this.streamingServerDir, "ffprobe");

        try {
            this.logger.info(`Downloading FFmpeg from ${archiveUrl}...`);
            await this.downloadFile(archiveUrl, archivePath);
            this.logger.info("FFmpeg archive downloaded. Extracting...");

            if (process.platform === "linux") {
                const listOutput = execFileSync("tar", ["-tf", archivePath], { encoding: "utf8" });
                const firstEntry = listOutput.trim().split("\n")[0] || "";
                const extractDir = firstEntry.split("/")[0];
                if (!extractDir || extractDir.includes("..") || extractDir.includes("/") || extractDir.includes("\\")) {
                    throw new Error(`Invalid archive root directory: ${extractDir}`);
                }

                execFileSync("tar", ["-xf", archivePath, "-C", this.streamingServerDir], { encoding: "utf8" });

                const extractedDir = join(this.streamingServerDir, extractDir);
                renameSync(join(extractedDir, "ffmpeg"), ffmpegPath);
                renameSync(join(extractedDir, "ffprobe"), ffprobePath);

                chmodSync(ffmpegPath, 0o755);
                chmodSync(ffprobePath, 0o755);

                rmSync(extractedDir, { recursive: true, force: true });
                unlinkSync(archivePath);

                this.logger.info("FFmpeg and FFprobe extracted successfully.");
                return existsSync(ffmpegPath) && existsSync(ffprobePath);
            } else if (process.platform === "darwin") {
                execFileSync("unzip", ["-o", archivePath, "-d", this.streamingServerDir], { encoding: "utf8" });
                chmodSync(ffmpegPath, 0o755);
                unlinkSync(archivePath);

                this.logger.info(`FFmpeg extracted successfully. Downloading FFprobe from ${this.getMacOSFFprobeUrl()}...`);

                const ffprobeArchivePath = join(this.streamingServerDir, "ffprobe-release.zip");
                await this.downloadFile(this.getMacOSFFprobeUrl(), ffprobeArchivePath);
                this.logger.info("FFprobe archive downloaded. Extracting...");

                execFileSync("unzip", ["-o", ffprobeArchivePath, "-d", this.streamingServerDir], { encoding: "utf8" });
                chmodSync(ffprobePath, 0o755);
                unlinkSync(ffprobeArchivePath);
                return existsSync(ffmpegPath) && existsSync(ffprobePath);
            } else if (process.platform === "win32") {
                const { createReadStream } = require('fs');
                // Slow to load, so only loaded when FFmpeg is actually downloaded.
                const unzipper = await import("unzipper");
                await new Promise<void>((resolve, reject) => {
                    const readStream = createReadStream(archivePath);
                    readStream.on('error', reject);
                    readStream
                        .pipe(unzipper.Extract({ path: this.streamingServerDir }))
                        .on('close', resolve)
                        .on('error', reject);
                });

                const expectedDirName = process.arch === "arm64"
                    ? "ffmpeg-master-latest-winarm64-gpl"
                    : "ffmpeg-master-latest-win64-gpl";
                const entries = readdirSync(this.streamingServerDir, { withFileTypes: true });
                const matchedDir = entries.find(d => d.isDirectory() && d.name === expectedDirName)
                    ?? entries.find(d => d.isDirectory() && d.name.startsWith("ffmpeg-") && !d.name.includes(".."));
                const extDir = matchedDir ? join(this.streamingServerDir, matchedDir.name) : join(this.streamingServerDir, expectedDirName);
                const ffmpegSource = join(extDir, "bin", "ffmpeg.exe");
                const ffprobeSource = join(extDir, "bin", "ffprobe.exe");

                if (existsSync(ffmpegSource)) {
                    renameSync(ffmpegSource, ffmpegPath);
                }
                if (existsSync(ffprobeSource)) {
                    renameSync(ffprobeSource, ffprobePath);
                }
                if (existsSync(extDir)) {
                    rmSync(extDir, { recursive: true, force: true });
                }

                if (existsSync(archivePath)) unlinkSync(archivePath);
                return existsSync(ffmpegPath) && existsSync(ffprobePath);
            }

            return false;
        } catch (error) {
            this.logger.error(`Failed to download/extract FFmpeg: ${error}`);
            // Cleanup on failure
            for (const p of [archivePath, join(this.streamingServerDir, "ffprobe-release.zip")]) {
                if (existsSync(p)) {
                    try { unlinkSync(p); } catch {}
                }
            }
            return false;
        }
    }

    public static async ensureStreamingServerFiles(): Promise<"ready" | "missing_server_js" | "missing_ffmpeg"> {
        try {
            // Create directory if it doesn't exist
            if (!existsSync(this.streamingServerDir)) {
                this.logger.info(`Creating streaming server directory: ${this.streamingServerDir}`);
                mkdirSync(this.streamingServerDir, { recursive: true });
            }

            // Check if server.js exists (user must download manually)
            if (!existsSync(this.serverScriptPath)) {
                this.logger.warn("server.js not found. User needs to download it manually.");
                return "missing_server_js";
            }

            // Check if we need to download ffmpeg/ffprobe
            // Only download if system versions are not available
            const systemFFmpeg = this.getSystemBinaryPath("ffmpeg");
            const systemFFprobe = this.getSystemBinaryPath("ffprobe");

            if (systemFFmpeg && systemFFprobe) {
                this.logger.info("Using system ffmpeg and ffprobe.");
            } else {
                // Need to download ffmpeg binaries
                const downloadedFFmpeg = process.platform == "win32"
                    ? join(this.streamingServerDir, "ffmpeg.exe")
                    : join(this.streamingServerDir, "ffmpeg");
                const downloadedFFprobe = process.platform == "win32"
                    ? join(this.streamingServerDir, "ffprobe.exe")
                    : join(this.streamingServerDir, "ffprobe");

                if (!existsSync(downloadedFFmpeg) || !existsSync(downloadedFFprobe)) {
                    this.logger.info("System ffmpeg/ffprobe not found. Downloading...");
                    const success = await this.downloadAndExtractFFmpeg();
                    if (!success) {
                        this.logger.error("Failed to download FFmpeg binaries and system ffmpeg not available.");
                        return "missing_ffmpeg";
                    }
                }
            }

            this.logger.info("All streaming server files are ready.");
            return "ready";

        } catch (error) {
            this.logger.error(`Failed to ensure streaming server files: ${error}`);
            return "missing_ffmpeg";
        }
    }

    public static async streamingServerDirExists() {
        // Check if server.js exists and we have ffmpeg/ffprobe available (either system or downloaded)
        if (!existsSync(this.streamingServerDir) || !existsSync(this.serverScriptPath)) {
            return false;
        }

        const ffmpegPath = this.getFFmpegPath();
        const ffprobePath = this.getFFprobePath();

        if (!existsSync(ffmpegPath) || !existsSync(ffprobePath)) {
            return false;
        }

        return true;
    }

    private static async fetchText(url: string, maxRedirects = 6): Promise<string> {
        return new Promise((resolve, reject) => {
            const request = (fetchUrl: string, redirectsLeft: number) => {
                const client = fetchUrl.startsWith("http:") ? http : https;
                const req = client.get(fetchUrl, { headers: { "User-Agent": "Stremio-Enhanced" }, timeout: 15000 }, (res) => {
                    if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                        res.resume();
                        if (redirectsLeft <= 0) {
                            reject(new Error(`Too many redirects fetching ${url}`));
                            return;
                        }
                        request(new URL(res.headers.location, fetchUrl).toString(), redirectsLeft - 1);
                        return;
                    }
                    if (res.statusCode !== 200) {
                        res.resume();
                        reject(new Error(`HTTP ${res.statusCode}`));
                        return;
                    }
                    let data = '';
                    res.on('data', chunk => data += chunk);
                    res.on('end', () => resolve(data));
                    res.on('error', err => reject(err));
                });
                req.on("timeout", () => {
                    req.destroy(new Error(`Timed out fetching ${fetchUrl}`));
                });
                req.on("error", err => reject(err));
            };
            request(url, maxRedirects);
        });
    }

    public static async checkServerJsUpdate(): Promise<boolean> {
        try {
            this.logger.info("Checking for server.js updates...");
            const tomlContent = await this.fetchText("https://raw.githubusercontent.com/Stremio/stremio-service/refs/heads/master/Cargo.toml");
            const match = tomlContent.match(/\[package\.metadata\.server\][\s\S]*?version\s*=\s*"([^"]+)"/);
            
            if (!match || !match[1]) {
                this.logger.warn("Could not extract server.js version from Cargo.toml");
                return false;
            }
            
            const rawLatest = match[1].trim();
            const latestVersion = rawLatest.startsWith("v") ? rawLatest : `v${rawLatest}`;
            const normalizedLatest = latestVersion.replace(/^v/i, "");
            const skipVersionPath = join(Properties.enhancedPath, "skip_server_version.txt");
            const currentVersionPath = join(this.streamingServerDir, "version.txt");
            const declinedVersionPath = join(Properties.enhancedPath, "declined_server_version.txt");
            
            if (existsSync(skipVersionPath)) {
                const skippedVersion = readFileSync(skipVersionPath, "utf8").trim().replace(/^v/i, "");
                if (skippedVersion === normalizedLatest) {
                    this.logger.info(`User skipped update to ${latestVersion}`);
                    return false;
                }
            }
            
            let currentVersion = "";
            if (existsSync(currentVersionPath)) {
                currentVersion = readFileSync(currentVersionPath, "utf8").trim().replace(/^v/i, "");
            }
            
            if (currentVersion === normalizedLatest && existsSync(this.serverScriptPath)) {
                this.logger.info(`server.js is up to date (${latestVersion})`);
                return false;
            }
            
            const downloadUrl = `https://dl.strem.io/server/${latestVersion}/desktop/server.js`;
            this.latestServerJsUrl = downloadUrl;

            const isMissing = !existsSync(this.serverScriptPath);
            if (!isMissing && currentVersion && !Helpers.isNewerVersion(normalizedLatest, currentVersion)) {
                this.logger.info(`Installed server.js (${currentVersion}) is not older than ${normalizedLatest}`);
                return false;
            }


            // A server.js placed by hand may have no version.txt. We can't tell how old it is, so ask
            // only once per server version instead of on every launch.
            const isVersionUnknown = !isMissing && !currentVersion;
            if (isVersionUnknown && existsSync(declinedVersionPath)) {
                const declinedVersion = readFileSync(declinedVersionPath, "utf8").trim().replace(/^v/i, "");
                if (declinedVersion === normalizedLatest) {
                    this.logger.info(`Installed server.js version is unknown and ${latestVersion} was already declined.`);
                    return false;
                }
            }

            // server.js is never downloaded by the app (licensing), so don't suggest that it will be.
            const promptMessage = isMissing 
                ? `The local streaming server (server.js) version ${latestVersion} is required to play videos. You need to download the file and place it in a folder yourself. Do you want to set it up now? The next step shows you how.`
                : isVersionUnknown
                    ? `The app can't tell which version of the Stremio local server (server.js) you have. The latest is ${latestVersion}. Do you want to see how to update it yourself?`
                    : `A new version of the Stremio local server (${latestVersion}) is available. Do you want to see how to update it yourself?`;

            const response = await Helpers.showSetupAlert(
                "question",
                "Server Update",
                promptMessage,
                ["Yes", "No", "No and don't ask again"]
            );
            
            if (response === 0) { // Yes
                this.pendingServerJsVersion = latestVersion;
                if (!isMissing) {
                    this.logger.info(`Server update to ${latestVersion} requested. Keeping existing server.js until replaced.`);
                    return true;
                }
            } else if (response === 2) { // No and don't ask again
                writeFileSync(skipVersionPath, latestVersion, "utf8");
                this.logger.info(`Saved skip preference for version ${latestVersion}`);
            } else if (isVersionUnknown) { // No
                writeFileSync(declinedVersionPath, latestVersion, "utf8");
            }
            return false;
        } catch (error) {
            this.logger.error("Failed to check for server.js updates: " + error);
            return false;
        }
    }

    private static requestLocalServerSettings(
        endpoint: string,
        method: "GET" | "POST",
        body?: Record<string, any>
    ): Promise<{ ok: boolean; data?: any }> {
        return new Promise((resolve) => {
            try {
                const payload = body !== undefined ? JSON.stringify(body) : undefined;
                const url = new URL(endpoint);
                const req = http.request(
                    {
                        hostname: url.hostname,
                        port: url.port,
                        path: url.pathname + url.search,
                        method,
                        timeout: 3000,
                        headers: payload !== undefined
                            ? {
                                "Content-Type": "application/json",
                                "Content-Length": Buffer.byteLength(payload),
                            }
                            : undefined,
                    },
                    (res) => {
                        let raw = "";
                        res.setEncoding("utf8");
                        res.on("data", (chunk) => {
                            raw += chunk;
                        });
                        res.on("end", () => {
                            const status = res.statusCode ?? 0;
                            const ok = status >= 200 && status < 300;
                            if (!ok) {
                                resolve({ ok: false });
                                return;
                            }
                            try {
                                resolve({ ok: true, data: raw ? JSON.parse(raw) : {} });
                            } catch {
                                resolve({ ok: true, data: {} });
                            }
                        });
                        res.on("error", () => resolve({ ok: false }));
                    }
                );
                req.on("timeout", () => {
                    req.destroy();
                    resolve({ ok: false });
                });
                req.on("error", () => resolve({ ok: false }));
                if (payload !== undefined) {
                    req.write(payload);
                }
                req.end();
            } catch {
                resolve({ ok: false });
            }
        });
    }

    public static async optimizeServerSettings(
        settingsEndpoint = "http://127.0.0.1:11470/settings",
        customTargetDirs?: string[]
    ): Promise<OptimizeServerSettingsResult> {
        let liveApplied = false;
        const updatedPaths: string[] = [];

        // If the streaming server is currently running, apply settings via its live HTTP API
        // so changes take effect immediately and persist to its active server-settings.json.
        const currentLive = await this.requestLocalServerSettings(settingsEndpoint, "GET");
        if (currentLive.ok) {
            const liveValues =
                currentLive.data && typeof currentLive.data.values === "object" && currentLive.data.values !== null
                    ? currentLive.data.values
                    : {};
            const patch = buildOptimizedServerPatch(liveValues);
            const postRes = await this.requestLocalServerSettings(settingsEndpoint, "POST", patch);
            if (postRes.ok) {
                liveApplied = true;
                this.logger.info(`Applied optimized streaming server settings live via ${settingsEndpoint}`);
                return { ok: true, liveApplied: true, updatedPaths };
            }
        }

        const targetDirs: string[] = customTargetDirs ? [...customTargetDirs] : [this.streamingServerDir];

        // Add standard platform-specific Stremio server settings paths
        if (!customTargetDirs) {
            if (process.platform === "win32") {
                const appData = process.env.APPDATA || join(homedir(), "AppData", "Roaming");
                const localAppData = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
                targetDirs.push(join(appData, "stremio", "stremio-server"));
                targetDirs.push(join(localAppData, "stremio-server"));
            } else if (process.platform === "darwin") {
                targetDirs.push(join(homedir(), "Library", "Application Support", "stremio-server"));
            } else if (process.platform === "linux") {
                if (process.env.FLATPAK_ID) {
                    const flatpakServerDir = process.env.APP_PATH || join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "stremio-server");
                    targetDirs.push(flatpakServerDir);
                } else {
                    targetDirs.push(join(homedir(), ".stremio-server"));
                    targetDirs.push(join(homedir(), ".var", "app", "com.stremio.Service", "data", "stremio-server"));
                    targetDirs.push(join(homedir(), ".var", "app", "com.stremio.Stremio", "data", "stremio-server"));
                }
            }
        }

        const seenDirs = new Set<string>();
        for (const dir of targetDirs) {
            if (seenDirs.has(dir)) continue;
            seenDirs.add(dir);
            try {
                if (!existsSync(dir)) {
                    if (dir === this.streamingServerDir) {
                        mkdirSync(dir, { recursive: true });
                    } else {
                        continue;
                    }
                }

                const settingsPath = join(dir, "server-settings.json");
                let settings: Record<string, any> = {};

                if (existsSync(settingsPath)) {
                    try {
                        settings = JSON.parse(readFileSync(settingsPath, "utf8"));
                    } catch {
                        settings = {};
                    }
                }

                const updatedSettings = buildOptimizedServerSettings(settings);
                writeFileSync(settingsPath, JSON.stringify(updatedSettings, null, 4), "utf8");
                updatedPaths.push(settingsPath);
                this.logger.info(`Optimized streaming server settings in: ${settingsPath}`);
            } catch (err) {
                this.logger.warn(`Could not optimize server settings in ${dir}: ${err}`);
            }
        }

        const ok = liveApplied || updatedPaths.length > 0;
        return {
            ok,
            liveApplied,
            updatedPaths,
            ...(ok ? {} : { error: "Could not update streaming server settings." }),
        };
    }

    public static commitPendingServerVersion(): void {
        if (!this.pendingServerJsVersion || !existsSync(this.serverScriptPath)) return;
        try {
            if (!existsSync(this.streamingServerDir)) {
                mkdirSync(this.streamingServerDir, { recursive: true });
            }
            writeFileSync(join(this.streamingServerDir, "version.txt"), this.pendingServerJsVersion, "utf8");
            this.pendingServerJsVersion = null;
        } catch (err) {
            this.logger.warn(`Failed to write server.js version.txt: ${err}`);
        }
    }

    public static stop(): void {
        if (this.serverProcess) {
            this.logger.info("Shutting down streaming server...");
            try {
                if (!this.serverProcess.killed) this.serverProcess.kill("SIGINT");
            } catch {
                // Ignore kill errors
            }
            this.serverProcess = null;
        }
        if (this.serverLogStream) {
            try {
                this.serverLogStream.end();
            } catch {
                // Ignore stream close errors
            }
            this.serverLogStream = null;
        }
    }

    public static start(): boolean {
        if (!existsSync(this.streamingServerDir)) {
            this.logger.warn(`Streaming server directory not found, creating: ${this.streamingServerDir}.`);
            mkdirSync(this.streamingServerDir, { recursive: true });
        }

        if (!existsSync(this.serverScriptPath)) {
            this.logger.error("Server script not found: " + this.serverScriptPath);
            return false;
        }

        this.commitPendingServerVersion();

        const ffmpegPath = this.getFFmpegPath();
        const ffprobePath = this.getFFprobePath();

        if (!existsSync(ffmpegPath)) {
            this.logger.error(`FFmpeg not found: ${ffmpegPath}`);
        }

        if (!existsSync(ffprobePath)) {
            this.logger.error(`FFprobe not found: ${ffprobePath}`);
        }

        this.logger.info(`Using FFmpeg: ${ffmpegPath}`);
        this.logger.info(`Using FFprobe: ${ffprobePath}`);

        this.stop();
        const logStream = createWriteStream(this.logFilePath, { flags: "a" });
        this.serverLogStream = logStream;

        const serverEnv: NodeJS.ProcessEnv = {
            ...process.env,
            FFMPEG_BIN: ffmpegPath,
            FFPROBE_BIN: ffprobePath,
            SETTINGS_PATH: this.streamingServerDir,
        };
        if (process.env.FLATPAK_ID) {
            serverEnv.APP_PATH = process.env.APP_PATH || join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "stremio-server");
        }
        const child = fork(this.serverScriptPath, [], {
            stdio: ["ignore", "pipe", "pipe", "ipc"],
            env: serverEnv,
            execArgv: [...process.execArgv, "--require", join(__dirname, "serverDrivePathFix.js")],
        });
        this.serverProcess = child;

        if (child.stdout) child.stdout.pipe(logStream);
        if (child.stderr) child.stderr.pipe(logStream);
        child.once("exit", () => {
            if (this.serverProcess === child) {
                this.serverProcess = null;
            }
        });

        this.logger.info("Streaming server started with PID: " + child.pid);
        return true;
    }
}

export default StreamingServer;
