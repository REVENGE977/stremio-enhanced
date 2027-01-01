import { app } from "electron";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { isAbsolute, join, relative, resolve } from "path";
import { VALID_EXTERNAL_PLAYERS, type ExternalPlayer } from "../interfaces/ExternalPlayerTypes";
import { getLogger } from "./logger";

const logger = getLogger("TrustedPaths");
const MAX_PATH_LENGTH = 1024;

interface TrustedPathsFile {
    downloadFolders: string[];
    playerPaths: Record<string, string>;
    mpvConfigPath: string | null;
    externalPlayer: ExternalPlayer | null;
}

/** Windows network (`\\server\share`) and device (`\\?\`, `\\.\`) paths. */
export function isNetworkPath(path: string): boolean {
    return process.platform === "win32" && /^[\\/]{2}/.test(path);
}

/** Absolute, and safe to show in a confirmation dialog without hiding part of it. */
export function isPresentablePath(path: unknown): path is string {
    return (
        typeof path === "string" &&
        path.length > 0 &&
        path.length <= MAX_PATH_LENGTH &&
        // Control characters, and Unicode marks that can reorder or hide the displayed text
        !/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/.test(path) &&
        isAbsolute(path)
    );
}

export function isInsideOrEqual(path: string, folder: string): boolean {
    const rel = relative(resolve(folder), resolve(path));
    return rel === "" || (!isAbsolute(rel) && !/^\.\.(?:[\\/]|$)/.test(rel));
}

/**
 * Paths the user picked or confirmed in a native dialog. They are kept by the main process because
 * localStorage can be written by any script on the page.
 */
class TrustedPaths {
    private static data: TrustedPathsFile | null = null;

    private static get file(): string {
        return join(app.getPath("userData"), "trusted-paths.json");
    }

    private static load(): TrustedPathsFile {
        if (this.data) return this.data;
        const data: TrustedPathsFile = {
            downloadFolders: [],
            playerPaths: Object.create(null),
            mpvConfigPath: null,
            externalPlayer: null,
        };
        try {
            if (existsSync(this.file)) {
                const parsed = JSON.parse(readFileSync(this.file, "utf8"));
                if (Array.isArray(parsed?.downloadFolders)) {
                    data.downloadFolders = parsed.downloadFolders.filter((f: unknown) => typeof f === "string");
                }
                for (const [player, path] of Object.entries(parsed?.playerPaths ?? {})) {
                    if (typeof path === "string") data.playerPaths[player] = path;
                }
                if (typeof parsed?.mpvConfigPath === "string") data.mpvConfigPath = parsed.mpvConfigPath;
                if (
                    typeof parsed?.externalPlayer === "string" &&
                    (VALID_EXTERNAL_PLAYERS as readonly string[]).includes(parsed.externalPlayer)
                ) {
                    data.externalPlayer = parsed.externalPlayer as ExternalPlayer;
                }
            }
        } catch (err) {
            logger.warn(`Could not read trusted paths: ${err}`);
        }
        this.data = data;
        return data;
    }

    private static save(): void {
        try {
            writeFileSync(this.file, JSON.stringify(this.load(), null, 2), "utf8");
        } catch (err) {
            logger.error(`Could not save trusted paths: ${err}`);
        }
    }

    public static isDownloadFolderTrusted(folder: string): boolean {
        return this.load().downloadFolders.some((trusted) => isInsideOrEqual(folder, trusted));
    }

    public static trustDownloadFolder(folder: string): void {
        if (this.isDownloadFolderTrusted(folder)) return;
        this.load().downloadFolders.push(resolve(folder));
        this.save();
    }

    public static getPlayerPath(player: string): string | null {
        return this.load().playerPaths[player] ?? null;
    }

    public static setPlayerPath(player: string, path: string | null): void {
        const { playerPaths } = this.load();
        if (path) playerPaths[player] = path;
        else delete playerPaths[player];
        this.save();
    }

    public static isMpvConfigTrusted(path: string): boolean {
        const { mpvConfigPath } = this.load();
        return mpvConfigPath !== null && relative(mpvConfigPath, resolve(path)) === "";
    }

    public static setMpvConfigPath(path: string | null): void {
        this.load().mpvConfigPath = path && resolve(path);
        this.save();
    }

    public static getExternalPlayer(): ExternalPlayer | null {
        return this.load().externalPlayer;
    }

    public static setExternalPlayer(player: ExternalPlayer | null): void {
        this.load().externalPlayer = player;
        this.save();
    }
}

export default TrustedPaths;
