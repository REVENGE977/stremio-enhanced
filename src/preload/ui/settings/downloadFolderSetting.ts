import { createButton, createOptionRow } from "../../../components/ui-controls/uiControls";
import { STORAGE_KEYS } from "../../../constants";
import { formatBytes } from "../../../utils/DownloadFormat";
import { getLogger } from "../../../utils/logger";
import { downloadsAPI } from "../../api/downloads";
import { createDiv } from "./downloadRowControls";

const logger = getLogger("DownloadsSettings");

export function createFolderRow(): HTMLElement {
    const buttons = createDiv("enhanced-download-actions");
    const row = createOptionRow({ label: "Download Folder", description: " ", content: buttons });
    const description = row.querySelector<HTMLElement>(".enhanced-option-description")!;

    const show = async () => {
        const custom = localStorage.getItem(STORAGE_KEYS.DOWNLOAD_FOLDER);
        reset.style.display = custom ? "" : "none";
        const folder = custom || await downloadsAPI.getDownloadsPath();
        const space = await downloadsAPI.getDiskSpace(custom);
        const note = space ? `${formatBytes(space.free)} free` : "This folder isn't available right now";
        description.textContent = `${folder} (${note}). Applies to new downloads.`;
    };
    const change = createButton({
        label: "Change",
        onClick: async () => {
            const folder = await downloadsAPI.chooseDownloadFolder(localStorage.getItem(STORAGE_KEYS.DOWNLOAD_FOLDER));
            if (!folder) return;
            localStorage.setItem(STORAGE_KEYS.DOWNLOAD_FOLDER, folder);
            await show();
        },
    });
    const reset = createButton({
        label: "Reset",
        title: "Use the default folder",
        onClick: async () => {
            localStorage.removeItem(STORAGE_KEYS.DOWNLOAD_FOLDER);
            await show();
        },
    });
    buttons.append(change, reset);
    show().catch(err => logger.warn(`Could not show the download folder: ${err}`));
    return row;
}
