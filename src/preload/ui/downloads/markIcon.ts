import type { DownloadMark, DownloadMarkState } from "../../../interfaces/Downloads";
import { getLogger } from "../../../utils/logger";
import { downloadsAPI } from "../../api/downloads";
import { MARK_CLASS } from "./markStyles";

const logger = getLogger("DownloadMarks");

/** On the row of a marked stream. */
export const ID_ATTR = "data-enhanced-download-id";

const DOUBLE_CLICK_MS = 600;

const TITLES: Record<DownloadMarkState, (percent: number) => string> = {
    downloading: (percent) => `Downloading (${percent}%). Click to stop.`,
    paused: (percent) => `Download stopped at ${percent}%. Click to resume.`,
    downloaded: () => "Downloaded",
};

/** The icon of a mark. Clicking it stops or resumes the download. */
export function createMarkIcon(): HTMLElement {
    const el = document.createElement("div");
    el.className = MARK_CLASS;
    let lastClick = 0;
    // The row around it plays the stream, unless the event doesn't get there
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click"]) {
        el.addEventListener(type, (e) => {
            if (el.dataset.state === "downloaded" || (e as MouseEvent).button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            if (type !== "click" || Date.now() - lastClick < DOUBLE_CLICK_MS) return;
            lastClick = Date.now();
            const id = el.closest(`[${ID_ATTR}]`)?.getAttribute(ID_ATTR);
            if (!id) return;
            const done = el.dataset.state === "paused" ? downloadsAPI.resumeDownload(id) : downloadsAPI.pauseDownload(id);
            done.catch(err => logger.warn(`Could not stop or resume the download: ${err}`));
        });
    }
    return el;
}

export function updateMarkIcon(el: HTMLElement, mark: DownloadMark): void {
    el.dataset.state = mark.state;
    el.style.setProperty("--enhanced-download-percent", `${mark.percent}%`);
    el.title = TITLES[mark.state](mark.percent);
}
