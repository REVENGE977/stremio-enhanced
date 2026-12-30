import { createButton, createSubsectionTitle } from "../../../components/ui-controls/uiControls";
import type { DownloadProgress, DownloadsView, LibraryItem } from "../../../interfaces/Downloads";
import { downloadTitle, formatBytes } from "../../../utils/DownloadFormat";
import Helpers from "../../../utils/Helpers";
import { getLogger } from "../../../utils/logger";
import { downloadsAPI } from "../../api/downloads";
import { createFolderRow } from "./downloadFolderSetting";
import { createConfirmButton, createDiv, createRow, describe, updateSpeed } from "./downloadRowControls";

const logger = getLogger("DownloadsSettings");

let view: DownloadsView | null = null; // Stremio removes the settings page when it's left, and it's built again next time
let subscribed = false;

function createActions(download: DownloadProgress): HTMLElement[] {
    const { id, state } = download;
    if (state === "failed") {
        return [
            createButton({ label: "Retry", onClick: () => void downloadsAPI.retryDownload(id) }),
            createButton({
                label: "Remove",
                onClick: async () => {
                    if (await downloadsAPI.removeFailedDownload(id)) removeRow(id);
                },
            }),
        ];
    }
    const paused = state === "paused";
    return [
        createButton({
            label: paused ? "Resume" : "Pause",
            onClick: () => void (paused ? downloadsAPI.resumeDownload(id) : downloadsAPI.pauseDownload(id)),
        }),
        createConfirmButton("Cancel", "Cancel download?", async () => {
            await downloadsAPI.cancelDownload(id);
        }),
    ];
}

function removeRow(id: string): void {
    if (!view) return;
    view.rows.get(id)?.el.remove();
    view.rows.delete(id);
    view.activeEmpty.hidden = view.rows.size > 0;
}

function showDownload(download: DownloadProgress): void {
    if (!view) return;
    let row = view.rows.get(download.id);
    if (!row) {
        const { el, info, status, actions } = createRow(download.name, download.meta?.version);
        const bar = createDiv("enhanced-download-bar");
        const fill = createDiv("");
        bar.append(fill);
        info.append(bar);
        row = { el, status, bar, fill, actions, state: null, sample: null, speed: null };
        view.rows.set(download.id, row);
        view.active.append(el);
        view.activeEmpty.hidden = true;
    }

    if (download.state === "progressing") {
        updateSpeed(row, download.received);
    } else {
        row.sample = null;
        row.speed = null;
    }
    row.status.textContent = describe(download, row.speed);
    row.status.classList.toggle("is-error", download.state === "failed");
    row.bar.hidden = download.state === "failed";
    if (download.total) row.fill.style.width = `${Math.min(100, (download.received / download.total) * 100)}%`;

    // Only when they change, so they keep the focus and the "Cancel download?" question
    const kind = (state: DownloadProgress["state"] | null) => (state === "failed" || state === "paused" || !state ? state : "running");
    if (kind(row.state) !== kind(download.state)) row.actions.replaceChildren(...createActions(download));
    row.state = download.state;
}

function createSavedRow(item: LibraryItem): HTMLElement {
    const { el, status, actions } = createRow(downloadTitle(item), item.version);
    status.textContent = `${formatBytes(item.size)} · ${item.path}`;
    // Opens the stream itself, so progress is saved as usual. The player then uses the downloaded file.
    const playerLink = item.source && item.playerLink?.startsWith("#/player/") ? item.playerLink : null;
    if (playerLink) {
        actions.append(createButton({ label: "Play", onClick: () => { location.hash = playerLink; } }));
    }
    actions.append(
        createButton({
            label: "Show in Folder",
            onClick: async () => {
                if (!(await downloadsAPI.showDownload(item.path))) await loadSaved();
            },
        }),
        createConfirmButton("Delete", "Delete file?", async () => {
            if (!(await downloadsAPI.deleteDownloaded(item.videoId, item.token))) {
                void Helpers.createToast("download-delete", "Can't delete", "The file may be in use by a player.", "fail");
            }
            await loadSaved();
        })
    );
    return el;
}

async function loadSaved(): Promise<void> {
    const items = await downloadsAPI.getAllDownloaded();
    if (!view) return;
    view.saved.replaceChildren(
        ...(items.length ? items.map(createSavedRow) : [createDiv("enhanced-download-empty", "Finished downloads show up here.")])
    );
}

function onProgress(download: DownloadProgress): void {
    if (!view) return;
    if (!view.root.isConnected) {
        view = null;
        return;
    }
    if (download.state === "completed" || download.state === "cancelled") {
        removeRow(download.id);
        if (download.state === "completed") loadSaved().catch(err => logger.warn(`Could not list downloads: ${err}`));
    } else {
        showDownload(download);
    }
}

export function buildDownloadsCategoryContent(category: HTMLElement): void {
    const active = document.createElement("div");
    const activeEmpty = createDiv(
        "enhanced-download-empty",
        "Nothing is downloading. Right-click a stream, or open the options menu in the player, and choose \"Download to folder\"."
    );
    active.append(activeEmpty);
    const saved = document.createElement("div");
    category.append(createFolderRow(), createSubsectionTitle("In Progress"), active, createSubsectionTitle("Downloaded"), saved);
    const current: DownloadsView = { root: category, active, activeEmpty, saved, rows: new Map() };
    view = current;

    if (!subscribed) {
        subscribed = true;
        downloadsAPI.onDownloadProgress(onProgress);
    }
    downloadsAPI.getDownloads()
        .then(downloads => {
            if (view === current) downloads.forEach(showDownload);
        })
        .catch(err => logger.warn(`Could not list downloads: ${err}`));
    loadSaved().catch(err => logger.warn(`Could not list downloads: ${err}`));
}
