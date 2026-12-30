import { STORAGE_KEYS } from "../../../constants";
import type { StreamContext } from "../../../interfaces/Downloads";
import Helpers from "../../../utils/Helpers";
import { getLogger } from "../../../utils/logger";
import { createDownloadRequest, isPlaylistUrl } from "../../../utils/StreamDownload";
import { isSameStream } from "../../../utils/StreamKey";
import { downloadsAPI } from "../../api/downloads";

const logger = getLogger("DownloadMenus");

/** Adds a stream to the download queue, and tells the user how that went. */
export async function startDownload(context: StreamContext): Promise<void> {
    const fail = (message: string) => void Helpers.createToast("download-start", "Can't download", message, "fail", 6000);
    try {
        const request = createDownloadRequest(context, localStorage.getItem(STORAGE_KEYS.DOWNLOAD_FOLDER));
        if (!request) return fail("This stream can't be downloaded.");
        if (request.source.url && isPlaylistUrl(request.source.url)) {
            return fail("This is a live or segmented stream, which can't be downloaded as a file.");
        }
        const downloaded = await downloadsAPI.getAllDownloaded();
        if (downloaded.some(item => item.videoId === request.meta?.videoId && item.source && isSameStream(item.source, request.source))) {
            return fail(`You already downloaded this stream of ${request.name}.`);
        }
        const [result] = await downloadsAPI.enqueueDownloads([request]);
        if (!result?.success) return fail(result?.error ?? "The download could not be started.");
        void Helpers.createToast("download-start", "Download added", `${request.name}\nFollow it under Settings > Downloads.`, "success", 5000);
    } catch (err) {
        logger.error(`Could not start the download: ${err}`);
        fail("The download could not be started.");
    }
}
