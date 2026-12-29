import { existsSync } from "fs";
import { chmod, copyFile, mkdir, readFile, readdir, rm, rmdir, writeFile } from "fs/promises";
import { basename, dirname, join } from "path";
import Updater, { GitHubReleaseAsset, LatestClientRelease, ReleaseFetchOptions } from "./Updater";
import { downloadVerified, ExpectedFile, FetchLike, fileMatches, parseSha256Digest } from "../utils/updateDownload";
import {
    cleanMacLeftovers,
    getAppImageRelaunchEnv,
    getMacBundlePath,
    getUpdateMode,
    InstallType,
    installAppImage,
    installMacUpdate,
    RELAUNCH_SCRIPT,
    RunCommand,
    selectUpdateAsset,
    SpawnDetached,
    UpdateMode,
} from "../utils/updateInstall";
import { isNewerVersion } from "../utils/version";

export type UpdateStatus = "idle" | "downloading" | "ready" | "installing" | "error";

export interface UpdateState {
    status: UpdateStatus;
    mode: UpdateMode;
    version: string | null;
    received: number;
    total: number;
    error: string | null;
    /** True when a verified download exists that the user can open and install by hand. */
    hasFile: boolean;
}

export type UpdateCheckOptions = ReleaseFetchOptions;

export interface UpdateCheckResult {
    release: LatestClientRelease;
    hasUpdate: boolean;
    /** False while the release has no file for this install type yet. */
    hasAsset: boolean;
}

export interface UpdateManagerDeps {
    updatesDir: string;
    downloadsDir: string;
    currentVersion: string;
    installType: InstallType;
    arch: string;
    execPath: string;
    /** Options the app was started with, passed on when it reopens. */
    launchArgs: string[];
    bundleId: string;
    env: NodeJS.ProcessEnv;
    fetchImpl: FetchLike;
    run: RunCommand;
    spawnDetached: SpawnDetached;
    /** Open a file with its default handler. Resolves with an error message, or "" on success. */
    openPath: (path: string) => Promise<string>;
    showItemInFolder: (path: string) => void;
    quit: () => void;
    onState: (state: UpdateState) => void;
    log: (level: "info" | "warn" | "error", message: string) => void;
}

interface DownloadedUpdate extends ExpectedFile {
    path: string;
    version: string;
}

const RELEASE_DOWNLOAD_PREFIX = "https://github.com/REVENGE977/stremio-enhanced/releases/download/";
const PROGRESS_INTERVAL_MS = 250;
const PENDING_FILE = "pending-install.json";

function describeError(err: unknown): string {
    const { code, message } = err as NodeJS.ErrnoException;
    if (code === "ENOSPC") return "There isn't enough free disk space for the update.";
    if (code === "EACCES" || code === "EPERM") return `The app isn't allowed to write the update file (${code}).`;
    return message || String(err);
}

/** Downloads, verifies and installs app updates. Runs in the main process. */
export class UpdateManager {
    private state: UpdateState;
    private release: LatestClientRelease | null = null;
    private includePreviews = false;
    private checkSeq = 0;
    private downloaded: DownloadedUpdate | null = null;
    private activeDownload: Promise<UpdateState> | null = null;

    constructor(private readonly deps: UpdateManagerDeps) {
        this.state = {
            status: "idle",
            mode: getUpdateMode(deps.installType),
            version: null,
            received: 0,
            total: 0,
            error: null,
            hasFile: false,
        };
    }

    public getState(): UpdateState {
        return { ...this.state };
    }

    /** Report an install that didn't finish last time, and delete files that are no longer needed. */
    public async init(): Promise<void> {
        const { updatesDir, currentVersion, installType, execPath, log } = this.deps;
        const pendingPath = join(updatesDir, PENDING_FILE);
        try {
            const pending = JSON.parse(await readFile(pendingPath, "utf8"));
            await rm(pendingPath, { force: true });
            if (typeof pending?.version === "string" && isNewerVersion(pending.version, currentVersion)) {
                log("error", `Update to v${pending.version} did not complete; still running v${currentVersion}.`);
                const file = pending.file;
                if (typeof file?.path === "string" && existsSync(file.path)) {
                    this.downloaded = { path: file.path, size: file.size, sha256: file.sha256, version: pending.version };
                }
                this.setState({
                    status: "error",
                    version: pending.version,
                    error: `The last attempt to install v${pending.version} didn't finish.`,
                });
            } else {
                log("info", `Now running v${currentVersion}.`);
            }
        } catch {
            // No install was pending
        }

        for (const entry of await readdir(updatesDir, { withFileTypes: true }).catch(() => [])) {
            if (!entry.isDirectory()) continue;
            const path = join(updatesDir, entry.name);
            if (entry.name.startsWith("mount-")) {
                // Only removes empty folders, so a disk image that is still mounted is left alone
                await rmdir(path).catch(() => {});
            } else if (!isNewerVersion(entry.name, currentVersion)) {
                await rm(path, { recursive: true, force: true }).catch(() => {});
            }
        }

        const bundlePath = installType === "mac" ? getMacBundlePath(execPath) : null;
        if (bundlePath) await cleanMacLeftovers(bundlePath).catch(() => {});
    }

    public async check(options: UpdateCheckOptions = {}): Promise<UpdateCheckResult> {
        const seq = ++this.checkSeq;
        const includePreviews = Boolean(options.includePreviews);
        if (includePreviews !== this.includePreviews) {
            this.includePreviews = includePreviews;
            this.release = null;
        }
        const release = await Updater.fetchLatestClientRelease(this.deps.fetchImpl, { includePreviews });

        if (seq === this.checkSeq) {
            this.release = release;

            const busy = this.state.status === "downloading" || this.state.status === "installing";
            if (!busy && this.state.version && this.state.version !== release.version) {
                this.downloaded = null;
                this.setState({ status: "idle", version: null, received: 0, total: 0, error: null });
            }
        }

        return {
            release,
            hasUpdate: isNewerVersion(release.version, this.deps.currentVersion),
            // Without an asset list (API unreachable) we can't tell, so don't rule it out
            hasAsset: !release.assets || this.findAsset(release) !== null,
        };
    }

    public download(): Promise<UpdateState> {
        if (this.activeDownload) return this.activeDownload;
        if (this.state.status === "ready" || this.state.status === "installing") return Promise.resolve(this.getState());

        this.activeDownload = this.runDownload().finally(() => {
            this.activeDownload = null;
        });
        return this.activeDownload;
    }

    private async runDownload(): Promise<UpdateState> {
        const { updatesDir, currentVersion, fetchImpl, log } = this.deps;
        this.downloaded = null;
        this.setState({ status: "downloading", received: 0, total: 0, error: null });
        try {
            if (this.state.mode !== "restart" && this.state.mode !== "reveal") {
                throw new Error("This copy of the app can't update itself. Get the new version from the release page.");
            }

            const release = this.release?.assets
                ? this.release
                : await Updater.fetchPublishedRelease(fetchImpl, { includePreviews: this.includePreviews });
            this.release = release;
            if (!isNewerVersion(release.version, currentVersion)) {
                throw new Error("The new release isn't published yet. Try again later.");
            }

            const asset = this.findAsset(release);
            if (!asset) throw new Error(`v${release.version} has no download for your system yet. Try again later.`);
            const { fileName, expected } = this.validateAsset(asset);

            const dest = join(updatesDir, release.version, fileName);
            this.setState({ version: release.version, total: expected.size });

            if (await fileMatches(dest, expected)) {
                log("info", `Using the copy of ${fileName} that was already downloaded.`);
            } else {
                log("info", `Downloading ${fileName} (${expected.size} bytes)...`);
                let lastUpdate = 0;
                await downloadVerified({
                    url: asset.browser_download_url,
                    dest,
                    ...expected,
                    fetchImpl,
                    onProgress: (received) => {
                        const now = Date.now();
                        if (now - lastUpdate < PROGRESS_INTERVAL_MS) return;
                        lastUpdate = now;
                        this.setState({ received });
                    },
                });
                log("info", `Downloaded and verified ${dest}`);
            }

            if (this.deps.installType === "linux-appimage") {
                // If the app can't replace itself, the user gets this file and it has to start
                await chmod(dest, 0o755).catch((err) => log("warn", `Couldn't make ${dest} executable: ${describeError(err)}`));
            }

            this.downloaded = { path: dest, version: release.version, ...expected };
            this.setState({ status: "ready", received: expected.size });
        } catch (err) {
            this.fail("Download failed", err);
        }
        return this.getState();
    }

    /** Install the downloaded update. On success the app quits (or, for portable copies, shows the new file). */
    public async install(): Promise<UpdateState> {
        if (this.state.status !== "ready" || !this.downloaded) return this.getState();
        const update = this.downloaded;
        this.setState({ status: "installing", error: null });

        try {
            // It may have been sitting on disk for a while
            if (!(await fileMatches(update.path, update))) {
                await rm(update.path, { force: true }).catch(() => {});
                this.downloaded = null;
                throw new Error("The downloaded update was changed or damaged. Download it again.");
            }
        } catch (err) {
            this.fail("Install failed", err);
            return this.getState();
        }

        this.deps.log("info", `Installing v${update.version} (${this.deps.installType})...`);
        try {
            await this.runInstaller(update);
        } catch (err) {
            await this.clearPending();
            this.fail("Install failed", err);
            await this.openDownloaded();
        }
        return this.getState();
    }

    private async runInstaller(update: DownloadedUpdate): Promise<void> {
        const { installType, execPath, env, spawnDetached } = this.deps;
        const pid = String(process.pid);

        switch (installType) {
            case "win-setup":
                await this.writePending(update);
                // Same flags electron-updater uses: wait for this copy to close, install silently, reopen
                await spawnDetached(update.path, ["--updated", "/S", "--force-run"]);
                break;

            case "mac": {
                const bundlePath = getMacBundlePath(execPath);
                if (!bundlePath) throw new Error("Couldn't find the app's location.");
                const backup = await installMacUpdate({
                    dmgPath: update.path,
                    bundlePath,
                    bundleId: this.deps.bundleId,
                    workDir: this.deps.updatesDir,
                    run: this.deps.run,
                });
                await this.relaunchAfterExit([pid, bundlePath, backup, "mac"]);
                break;
            }

            case "linux-appimage": {
                if (!env.APPIMAGE) throw new Error("Couldn't find the AppImage's location.");
                const target = await installAppImage(update.path, env.APPIMAGE);
                await this.relaunchAfterExit([pid, target, "", "linux"], getAppImageRelaunchEnv(env));
                break;
            }

            case "win-portable":
                await this.deliverPortable(update);
                return;

            default:
                throw new Error("This copy of the app can't update itself.");
        }

        this.deps.log("info", "Quitting to finish the update.");
        this.deps.quit();
    }

    /** The new version is already in place here, so failing to reopen it is not an install failure. */
    private async relaunchAfterExit(args: string[], env?: NodeJS.ProcessEnv): Promise<void> {
        try {
            await this.deps.spawnDetached("/bin/sh", ["-c", RELAUNCH_SCRIPT, "stremio-enhanced-update", ...args, ...this.deps.launchArgs], env);
        } catch (err) {
            this.deps.log("warn", `Updated, but the app can't reopen itself: ${describeError(err)}`);
        }
    }

    /** Put the new portable .exe next to the current one, or in Downloads if that folder is read-only. */
    private async deliverPortable(update: DownloadedUpdate): Promise<void> {
        const { env, downloadsDir, showItemInFolder, log } = this.deps;
        const currentExe = env.PORTABLE_EXECUTABLE_FILE;
        const folders = [currentExe ? dirname(currentExe) : null, downloadsDir];
        for (const folder of folders) {
            if (!folder) continue;
            const target = join(folder, basename(update.path));
            // The running .exe is locked and must not be the copy target
            if (currentExe && target.toLowerCase() === currentExe.toLowerCase()) continue;
            try {
                await copyFile(update.path, target);
                log("info", `Saved the new portable version to ${target}`);
                showItemInFolder(target);
                this.setState({ status: "ready" });
                return;
            } catch (err) {
                log("warn", `Couldn't save to ${folder}: ${describeError(err)}`);
            }
        }
        throw new Error("Couldn't save the new version next to the current one or in Downloads.");
    }

    /** Let the user install by hand: open the DMG or installer, or show the file in its folder. */
    public async openDownloaded(): Promise<boolean> {
        const update = this.downloaded;
        if (!update || !(await fileMatches(update.path, update))) return false;
        const { installType, openPath, showItemInFolder, log } = this.deps;
        if (installType === "mac" || installType === "win-setup") {
            const error = await openPath(update.path);
            if (!error) return true;
            log("warn", `Couldn't open ${update.path}: ${error}`);
        }
        showItemInFolder(update.path);
        return true;
    }

    private findAsset(release: LatestClientRelease): GitHubReleaseAsset | null {
        return selectUpdateAsset(release.assets, this.deps.installType, this.deps.arch);
    }

    private validateAsset(asset: GitHubReleaseAsset): { fileName: string; expected: ExpectedFile } {
        if (!asset.browser_download_url?.startsWith(RELEASE_DOWNLOAD_PREFIX)) {
            throw new Error("The update has an unexpected download address.");
        }
        const fileName = asset.name;
        if (!/^[\w.+ -]+$/.test(fileName) || fileName.startsWith(".")) {
            throw new Error("The update has an invalid file name.");
        }
        const sha256 = parseSha256Digest(asset.digest);
        if (!sha256 || !Number.isSafeInteger(asset.size) || !asset.size || asset.size <= 0) {
            throw new Error("GitHub didn't provide a checksum for the update, so it can't be verified.");
        }
        return { fileName, expected: { size: asset.size, sha256 } };
    }

    private async writePending(update: DownloadedUpdate): Promise<void> {
        const { updatesDir, log } = this.deps;
        const { version, path, size, sha256 } = update;
        try {
            await mkdir(updatesDir, { recursive: true });
            await writeFile(join(updatesDir, PENDING_FILE), JSON.stringify({ version, file: { path, size, sha256 } }), "utf8");
        } catch (err) {
            log("warn", `Couldn't record the pending update: ${describeError(err)}`);
        }
    }

    private async clearPending(): Promise<void> {
        await rm(join(this.deps.updatesDir, PENDING_FILE), { force: true }).catch(() => {});
    }

    private fail(what: string, err: unknown): void {
        const error = describeError(err);
        this.deps.log("error", `${what}: ${(err as Error)?.stack || error}`);
        this.setState({ status: "error", error });
    }

    private setState(patch: Partial<UpdateState>): void {
        this.state = { ...this.state, ...patch, hasFile: this.downloaded !== null };
        this.deps.onState(this.getState());
    }
}
