import { app, BrowserWindow, dialog } from "electron";
import { existsSync, statSync } from "fs";
import { homedir } from "os";
import { extname, isAbsolute, join, relative, resolve } from "path";
import TrustedPaths, { isInsideOrEqual, isPresentablePath } from "../../utils/TrustedPaths";

// The only extensions a download may be saved with. Never let a page or server pick anything else.
export const MEDIA_EXT = /\.(mkv|mp4|avi|webm|mov|m4v|ts|m2ts|mts|wmv|flv|mpg|mpeg|ogv|3gp|srt|vtt|ass|ssa|sub)$/i;
const FALLBACK_EXT = ".mkv";

// Electron returns the home folder itself when the system has no XDG "Downloads" entry
// (e.g. no ~/.config/user-dirs.dirs); never drop files straight into the home folder.
export function downloadsRoot(): string {
    const dir = resolve(app.getPath("downloads"));
    return dir === resolve(homedir()) ? join(dir, "Downloads") : dir;
}

// Keeps every path segment free of characters that are invalid on common filesystems.
function sanitizeSegment(segment: string): string {
    return segment
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
        .replace(/^\.+/, "_")
        .trim()
        .slice(0, 180) || "_";
}

export function isFolderAllowed(folder: string): boolean {
    return (
        isInsideOrEqual(folder, downloadsRoot()) ||
        isInsideOrEqual(folder, join(app.getPath("userData"), "preload-cache")) ||
        TrustedPaths.isDownloadFolderTrusted(folder)
    );
}

// A folder approved by the user (absolute and existing) or the default downloads folder.
export function baseFolder(folder?: string | null): string {
    if (!folder) return downloadsRoot();
    if (typeof folder !== "string" || !isAbsolute(folder)) throw new Error(`Download folder not found: ${folder}`);
    const dir = resolve(folder);
    // Checked before touching the disk: looking up a network path already contacts its server.
    if (!isFolderAllowed(dir)) throw new Error(`Download folder not approved: ${folder}`);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
        throw new Error(`Download folder not found: ${folder}`);
    }
    return dir;
}

export function resolveTarget(relativePath: string, folder?: string | null): string {
    const root = resolve(baseFolder(folder));
    const segments = relativePath.split(/[\\/]+/).filter(Boolean).map(sanitizeSegment);
    const target = resolve(root, ...segments);
    const rel = relative(root, target);
    if (!rel || rel === ".." || rel.startsWith("..") || isAbsolute(rel)) {
        throw new Error("Download path escapes the downloads folder");
    }
    return target;
}

export function withMediaExtension(path: string, ext: string): string {
    if (MEDIA_EXT.test(ext)) return `${path}${ext}`;
    return MEDIA_EXT.test(path) ? path : `${path}${FALLBACK_EXT}`;
}

/** `path`, or "path (2)" and so on if a file, a partial download, or `isTaken` already uses it. */
export function findFreePath(path: string, isTaken: (path: string) => boolean): string {
    const extension = extname(path);
    const stem = path.slice(0, -extension.length);
    let free = path;
    for (let n = 2; existsSync(free) || existsSync(`${free}.part`) || isTaken(free); n++) free = `${stem} (${n})${extension}`;
    return free;
}

const refusedFolders = new Set<string>(); // for this session, so a page can't keep asking
let folderPrompts: Promise<void> = Promise.resolve();

/** Asks the user about custom folders they haven't chosen in the app's own folder dialog. */
export function requestFolderAccess(folders: unknown[], sender: Electron.WebContents): Promise<void> {
    const ask = async () => {
        for (const folder of new Set(folders)) {
            if (!isPresentablePath(folder)) continue;
            const dir = resolve(folder);
            if (isFolderAllowed(dir) || refusedFolders.has(dir)) continue;
            const win = BrowserWindow.fromWebContents(sender);
            const options: Electron.MessageBoxOptions = {
                type: "question",
                title: "Download folder",
                message: "Allow downloads to be saved in this folder?",
                detail: `${dir}\n\nOnly allow this if you chose this folder yourself.`,
                buttons: ["Allow", "Cancel"],
                defaultId: 1,
                cancelId: 1,
                noLink: true,
            };
            const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
            if (response === 0) TrustedPaths.trustDownloadFolder(dir);
            else refusedFolders.add(dir);
        }
    };
    // One at a time, so simultaneous requests for the same folder only ask once
    const result = folderPrompts.then(ask);
    folderPrompts = result.catch(() => {});
    return result;
}
