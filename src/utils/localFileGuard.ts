import * as fs from "fs";
import { fileURLToPath } from "url";
import Properties from "../core/Properties";
import { isInsideOrEqual, isNetworkPath } from "./TrustedPaths";

/**
 * True for files in the themes folder, which is all the page needs: the active theme, and any images or fonts next to
 * it. Without web security, plugins could otherwise read every file on the computer.
 */
export function isAllowedLocalFileUrl(rawUrl: string, themesPath = Properties.themesPath): boolean {
    try {
        const path = fileURLToPath(rawUrl);
        // A network path contacts its server, unless the user's own themes folder is on it.
        if (isNetworkPath(path) && !isNetworkPath(themesPath)) return false;
        if (!isInsideOrEqual(path, themesPath)) return false;
        // Also resolve symlinks on local paths when the file exists so a symlink inside themes/ cannot escape it.
        if (!isNetworkPath(path) && !isNetworkPath(themesPath) && fs.existsSync(path) && fs.existsSync(themesPath)) {
            try {
                if (!isInsideOrEqual(fs.realpathSync(path), fs.realpathSync(themesPath))) return false;
            } catch {
                return false;
            }
        }
        return true;
    } catch {
        return false;
    }
}
