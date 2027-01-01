import { ALREADY_DOWNLOADING, STORAGE_KEYS } from "../../../constants";
import type { StreamContext } from "../../../interfaces/Downloads";
import Helpers from "../../../utils/Helpers";
import { getLogger } from "../../../utils/logger";
import { createDownloadRequest, isPlaylistUrl } from "../../../utils/StreamDownload";
import { isSameStream } from "../../../utils/StreamKey";
import { downloadsAPI } from "../../api/downloads";

const logger = getLogger("DownloadMenus");

/** Adds a stream to the download queue, and tells the user how that went. True if it's downloading or downloaded now. */
export async function startDownload(context: StreamContext): Promise<boolean> {
    const fail = (message: string) => {
        void Helpers.createToast("download-start", "Can't download", message, "fail", 6000);
        return false;
    };
    try {
        const request = createDownloadRequest(context, localStorage.getItem(STORAGE_KEYS.DOWNLOAD_FOLDER));
        if (!request) return fail("This stream can't be downloaded.");
        if (request.source.url && isPlaylistUrl(request.source.url)) {
            return fail("This is a live or segmented stream, which can't be downloaded as a file.");
        }
        const downloaded = await downloadsAPI.getAllDownloaded();
        if (downloaded.some(item => item.videoId === request.meta?.videoId && item.source && isSameStream(item.source, request.source))) {
            fail(`You already downloaded this stream of ${request.name}.`);
            return true;
        }
        const [result] = await downloadsAPI.enqueueDownloads([request]);
        if (!result?.success) {
            fail(result?.error ?? "The download could not be started.");
            return result?.error === ALREADY_DOWNLOADING;
        }
        void Helpers.createToast("download-start", "Download added", `${request.name}\nFollow it under Settings > Downloads.`, "success", 5000);
        return true;
    } catch (err) {
        logger.error(`Could not start the download: ${err}`);
        return fail("The download could not be started.");
    }
}
