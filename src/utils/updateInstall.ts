import { spawn } from "child_process";
import { constants as fsConstants, existsSync, realpathSync } from "fs";
import { access, chmod, copyFile, mkdtemp, readdir, realpath, rename, rm, rmdir } from "fs/promises";
import { basename, dirname, join, win32 } from "path";
import type { GitHubReleaseAsset } from "../core/Updater";

/** How this copy of the app was installed, which decides how it can be updated. */
export type InstallType = "mac" | "win-setup" | "win-portable" | "linux-appimage" | "flatpak" | "manual";

/**
 * restart: swapped in place, then reopened. reveal: the file is handed to the user.
 * manual: only the release page can help. managed: a package manager owns updates.
 */
export type UpdateMode = "restart" | "reveal" | "manual" | "managed";

export interface InstallContext {
    platform: string;
    execPath: string;
    isPackaged: boolean;
    env: NodeJS.ProcessEnv;
    exists?: (path: string) => boolean;
}

/** Runs a system tool and resolves with its stdout, rejecting on a non-zero exit. */
export type RunCommand = (file: string, args: string[]) => Promise<string>;

export function getMacBundlePath(execPath: string): string | null {
    const match = execPath.match(/^(.+?\.app)\/Contents\/MacOS\//);
    return match ? match[1] : null;
}

/** execPath has its symlinks resolved but APPDIR doesn't, e.g. when TMPDIR goes through a symlink. */
function isInsideAppDir(execPath: string, appDir: string): boolean {
    let resolved = appDir;
    try {
        resolved = realpathSync(appDir);
    } catch {
        // Compare the path as given
    }
    return [appDir, resolved].some((dir) => execPath.startsWith(`${dir.replace(/\/+$/, "")}/`));
}

export function detectInstallType(ctx: InstallContext): InstallType {
    const exists = ctx.exists ?? existsSync;
    if (ctx.env.FLATPAK_ID) return "flatpak";
    if (!ctx.isPackaged) return "manual";

    if (ctx.platform === "win32") {
        if (ctx.env.PORTABLE_EXECUTABLE_FILE) return "win-portable";
        // The NSIS installer leaves its uninstaller next to the app; the unpacked .zip has none.
        const exeName = win32.basename(ctx.execPath);
        return exists(win32.join(win32.dirname(ctx.execPath), `Uninstall ${exeName}`)) ? "win-setup" : "manual";
    }
    if (ctx.platform === "darwin") {
        return getMacBundlePath(ctx.execPath) ? "mac" : "manual";
    }
    if (ctx.platform === "linux" && ctx.env.APPIMAGE) {
        // APPIMAGE is inherited by child processes, so make sure it describes this app
        // and not some other AppImage (a terminal or launcher) that started a tar.gz copy.
        // AppImages always set both, so without APPDIR we can't tell and must not replace that file.
        const appDir = ctx.env.APPDIR;
        return appDir && isInsideAppDir(ctx.execPath, appDir) ? "linux-appimage" : "manual";
    }
    return "manual";
}

export function getUpdateMode(type: InstallType): UpdateMode {
    switch (type) {
        case "mac":
        case "win-setup":
        case "linux-appimage":
            return "restart";
        case "win-portable":
            return "reveal";
        case "flatpak":
            return "managed";
        default:
            return "manual";
    }
}

/** Pick the release file that matches this install type and CPU, never a different kind of package. */
export function selectUpdateAsset(
    assets: GitHubReleaseAsset[] | undefined,
    type: InstallType,
    arch: string
): GitHubReleaseAsset | null {
    if (!Array.isArray(assets)) return null;
    const isArm64 = (a: GitHubReleaseAsset) => /arm64|aarch64/i.test(a.name);
    const pick = (matches: (a: GitHubReleaseAsset) => boolean, arm64: boolean) =>
        assets.find((a) => typeof a?.name === "string" && matches(a) && isArm64(a) === arm64) ?? null;
    const wantArm64 = arch === "arm64";

    switch (type) {
        case "mac":
            return pick((a) => a.name.endsWith(".dmg"), wantArm64);
        case "linux-appimage":
            return pick((a) => a.name.endsWith(".AppImage"), wantArm64);
        case "win-setup":
        case "win-portable": {
            const isSetup = type === "win-setup";
            const matches = (a: GitHubReleaseAsset) => a.name.endsWith(".exe") && /setup/i.test(a.name) === isSetup;
            // Windows on ARM can run the x64 build when a release has no native one.
            return pick(matches, wantArm64) ?? (wantArm64 ? pick(matches, false) : null);
        }
        default:
            return null;
    }
}

/** Replace `target` with `staged`, putting the original back if the second step fails. */
export async function swapInPlace(
    target: string,
    staged: string,
    backup: string,
    renameImpl: (from: string, to: string) => Promise<void> = rename
): Promise<void> {
    await renameImpl(target, backup);
    try {
        await renameImpl(staged, target);
    } catch (err) {
        await renameImpl(backup, target);
        throw err;
    }
}

const MAC_PERMISSION_HINT =
    "macOS did not allow the app to replace itself. You can allow it in System Settings > Privacy & Security > App Management, or drag the new version into Applications yourself.";

function isPermissionError(err: unknown): boolean {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === "EPERM" || code === "EACCES" || code === "EROFS";
}

function macTempPrefix(bundlePath: string): string {
    return `.${basename(bundlePath, ".app")}.`;
}

export interface MacInstallOptions {
    dmgPath: string;
    bundlePath: string;
    bundleId: string;
    workDir: string;
    run: RunCommand;
}

/**
 * Copy the app out of a verified DMG and swap it with the running bundle.
 * Everything that can fail happens before the app quits, so errors can still be shown.
 * Resolves with the path of the previous version, to be deleted once the app has exited.
 */
export async function installMacUpdate(opts: MacInstallOptions): Promise<string> {
    const { dmgPath, bundlePath, bundleId, workDir, run } = opts;
    if (bundlePath.includes("/AppTranslocation/") || bundlePath.startsWith("/Volumes/")) {
        throw new Error("Move Stremio Enhanced to your Applications folder first, then reopen it and update again.");
    }

    const parent = dirname(bundlePath);
    try {
        await access(parent, fsConstants.W_OK);
    } catch {
        throw new Error(`You don't have permission to change ${parent}. Drag the new version there yourself.`);
    }

    const prefix = macTempPrefix(bundlePath);
    // Staged next to the target so the swap is a rename on the same volume.
    const staged = join(parent, `${prefix}update-${process.pid}.app`);
    const backup = join(parent, `${prefix}old-${process.pid}.app`);
    const mountPoint = await mkdtemp(join(workDir, "mount-"));

    try {
        await run("/usr/bin/hdiutil", ["attach", dmgPath, "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mountPoint]);
        try {
            const apps = (await readdir(mountPoint)).filter((name) => name.endsWith(".app"));
            if (apps.length !== 1) throw new Error("The downloaded disk image does not contain the app.");
            const source = join(mountPoint, apps[0]);

            const foundId = await run("/usr/bin/plutil", [
                "-extract", "CFBundleIdentifier", "raw", "-o", "-", join(source, "Contents", "Info.plist"),
            ]);
            if (foundId.trim() !== bundleId) throw new Error("The downloaded disk image contains a different app.");

            await run("/usr/bin/ditto", [source, staged]);
        } finally {
            await run("/usr/bin/hdiutil", ["detach", mountPoint, "-force"]).catch(() => "");
        }

        // The DMG's SHA-256 was checked against GitHub's before we got here. Files the app writes are not
        // normally quarantined, so this usually has nothing to remove (xattr then exits non-zero).
        await run("/usr/bin/xattr", ["-dr", "com.apple.quarantine", staged]).catch(() => "");
        await swapInPlace(bundlePath, staged, backup);
        return backup;
    } catch (err) {
        await rm(staged, { recursive: true, force: true }).catch(() => {});
        if (isPermissionError(err)) throw new Error(MAC_PERMISSION_HINT);
        throw err;
    } finally {
        // Not recursive: if detaching failed this must never delete through the mount.
        await rmdir(mountPoint).catch(() => {});
    }
}

/** Delete copies left next to the app bundle by an update that was interrupted. */
export async function cleanMacLeftovers(bundlePath: string): Promise<void> {
    const parent = dirname(bundlePath);
    const prefix = macTempPrefix(bundlePath);
    for (const name of await readdir(parent)) {
        const rest = name.startsWith(prefix) ? name.slice(prefix.length) : "";
        if (/^(?:old|update)-\d+\.app$/.test(rest)) {
            await rm(join(parent, name), { recursive: true, force: true });
        }
    }
}

/** Replace the AppImage on disk. The running copy keeps its old file open, so this is safe while it runs. */
export async function installAppImage(downloaded: string, appImagePath: string): Promise<string> {
    const target = await realpath(appImagePath);
    const staged = `${target}.update-${process.pid}`;
    try {
        await copyFile(downloaded, staged);
        await chmod(staged, 0o755);
        await rename(staged, target);
        return target;
    } catch (err) {
        await rm(staged, { force: true }).catch(() => {});
        if (isPermissionError(err)) {
            throw new Error(`You don't have permission to replace ${target}. Replace it with the downloaded file yourself.`);
        }
        throw err;
    }
}

/**
 * Waits for the app to exit, removes the previous version and opens the new one.
 * Paths are passed as arguments, never written into the script.
 * $1 = pid, $2 = app to open, $3 = path to delete (may be empty), $4 = "mac" to go through LaunchServices,
 * anything after that = launch options for the app
 */
export const RELAUNCH_SCRIPT = `
i=0
while kill -0 "$1" 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -ge 300 ] && exit 1
    sleep 0.2
done
[ -n "$3" ] && rm -rf -- "$3"
target=$2
mode=$4
shift 4
if [ "$mode" = "mac" ]; then
    [ "$#" -gt 0 ] && exec /usr/bin/open "$target" --args "$@"
    exec /usr/bin/open "$target"
fi
# Close files inherited from the old version, or they keep its AppImage mounted while the new one runs.
# Needs bash (as AppRun does), because dash can't close descriptors above 9.
command -v bash >/dev/null 2>&1 && exec bash -c '
    for f in /proc/$$/fd/*; do
        n=\${f##*/}
        [ "$n" -gt 2 ] && eval "exec $n>&-"
    done
    exec "$0" "$@"
' "$target" "$@"
exec "$target" "$@"
`;

/** Launch options to keep across a restart, without the stremio:// link the app may have been opened with. */
export function getRelaunchArgs(argv: string[]): string[] {
    return argv.slice(1).filter((arg) => !arg.startsWith("stremio://"));
}

/**
 * The environment for reopening an updated AppImage, without what the old one added to it. Its AppRun puts
 * folders of its mount in front of these lists, and that mount (in the shared /tmp) is gone after the restart.
 */
export function getAppImageRelaunchEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const { APPIMAGE, APPDIR, ARGV0, OWD, ...clean } = env;
    if (!APPDIR) return clean;
    for (const key of ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "GSETTINGS_SCHEMA_DIR"]) {
        const value = clean[key];
        if (!value) continue;
        const kept = value.split(":").filter((dir) => !isInsideAppDir(`${dir}/`, APPDIR));
        if (kept.length > 0) clean[key] = kept.join(":");
        else delete clean[key];
    }
    return clean;
}

export type SpawnDetached = (file: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<void>;

/** Start a process that outlives the app. Resolves once it is running. */
export const spawnDetached: SpawnDetached = (file, args, env) =>
    new Promise((resolve, reject) => {
        const child = spawn(file, args, {
            detached: true,
            stdio: "ignore",
            // The current folder may be inside the app (or AppImage mount) being replaced.
            cwd: process.platform === "win32" ? dirname(file) : "/",
            env: env ?? process.env,
        });
        child.once("error", reject);
        child.once("spawn", () => {
            child.unref();
            resolve();
        });
    });
