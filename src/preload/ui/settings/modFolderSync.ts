import { existsSync, FSWatcher, readdirSync, watch } from "fs";
import { join } from "path";
import { settingsBuilder } from "./settingsBuilder";
import properties from "../../../core/Properties";
import { getLogger } from "../../../utils/logger";
import ExtractMetaData from "../../../utils/ExtractMetaData";
import { FILE_EXTENSIONS } from "../../../constants";

const logger = getLogger("ModFolderSync");

/** Copying or saving a file fires several events, so wait for them to settle. */
const SYNC_DELAY_MS = 300;

type ModType = "theme" | "plugin";

const FOLDERS: Record<ModType, { path: string; extension: string; listId: string }> = {
    theme: { path: properties.themesPath, extension: FILE_EXTENSIONS.THEME, listId: "enhanced-themes-list" },
    plugin: { path: properties.pluginsPath, extension: FILE_EXTENSIONS.PLUGIN, listId: "enhanced-plugins-list" },
};
const MOD_TYPES = Object.keys(FOLDERS) as ModType[];

const watchers = new Map<ModType, FSWatcher>();
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let active = false;

/** The mod files in a folder, or null if the folder exists but can't be read right now. */
function listModFiles(type: ModType): string[] | null {
    const { path, extension } = FOLDERS[type];
    if (!existsSync(path)) return [];
    try {
        return readdirSync(path).filter((file) => file.endsWith(extension));
    } catch {
        return null;
    }
}

function syncList(type: ModType): void {
    const { path, listId } = FOLDERS[type];
    const list = document.getElementById(listId);
    const files = list && listModFiles(type);
    if (!list || !files) return;

    const findCards = () => new Map(
        Array.from(list.children)
            .map((card): [string, Element] => [card.getAttribute("name") ?? "", card])
            .filter(([name]) => name.endsWith("-box"))
    );

    const installed = new Set(files.map((file) => `${file}-box`));
    for (const [name, card] of findCards()) {
        if (!installed.has(name)) card.remove();
    }

    // Go backwards, so the card that a new one belongs in front of is already in place.
    let next: Element | null = null;
    for (const file of [...files].reverse()) {
        const name = `${file}-box`;
        let card = findCards().get(name);
        const metaData = ExtractMetaData.extractMetadataFromFile(join(path, file));

        // A file that's still being written can't be parsed yet. Keep its card if it has one.
        const isValid = metaData && !(type === "theme" && metaData.name.toLowerCase() === "default");
        if (isValid && card?.getAttribute("data-metadata") !== JSON.stringify(metaData)) {
            card?.remove();
            settingsBuilder.addItem(type, file, { ...metaData });
            card = findCards().get(name);
            if (card && next) list.insertBefore(card, next);
        }
        next = card ?? next;
    }
}

/** Makes the theme and plugin lists in the settings match the files in their folders. */
export function syncModLists(): void {
    MOD_TYPES.forEach(syncList);
}

function scheduleSync(): void {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
        syncTimer = null;
        syncModLists();
    }, SYNC_DELAY_MS);
}

function closeWatcher(type: ModType): void {
    watchers.get(type)?.close();
    watchers.delete(type);
}

function openWatchers(): void {
    for (const type of MOD_TYPES) {
        const { path } = FOLDERS[type];
        // A watcher stops working once its folder is deleted, even if the folder comes back.
        if (!existsSync(path)) closeWatcher(type);
        else if (!watchers.has(type)) {
            try {
                const watcher = watch(path, () => {
                    if (!existsSync(path)) closeWatcher(type);
                    scheduleSync();
                });
                watcher.on("error", (err) => {
                    logger.warn(`Stopped watching ${path}: ${err.message}`);
                    closeWatcher(type);
                    scheduleSync();
                });
                watchers.set(type, watcher);
            } catch (err) {
                logger.warn(`Could not watch ${path}: ${(err as Error).message}`);
            }
        }
    }
}

/** Covers folders that can't be watched or were recreated: users come back to the app after adding a file. */
function onWindowFocus(): void {
    openWatchers();
    scheduleSync();
}

/** Keeps the lists up to date while the settings are open. */
export function startModFolderSync(): void {
    if (active) return;
    active = true;
    openWatchers();
    window.addEventListener("focus", onWindowFocus);
    scheduleSync();
}

export function stopModFolderSync(): void {
    if (!active) return;
    active = false;
    window.removeEventListener("focus", onWindowFocus);
    MOD_TYPES.forEach(closeWatcher);
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = null;
}
