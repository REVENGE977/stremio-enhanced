import type { DownloadMark, DownloadProgress } from "../../../interfaces/Downloads";
import Helpers from "../../../utils/Helpers";
import { getLogger } from "../../../utils/logger";
import { streamKey } from "../../../utils/StreamKey";
import { downloadsAPI } from "../../api/downloads";
import { createMarkIcon, ID_ATTR, updateMarkIcon } from "./markIcon";
import { MARK_CLASS, MARK_STYLES } from "./markStyles";

const logger = getLogger("DownloadMarks");

const UPDATE_DELAY_MS = 120;

let marks = new Map<string, DownloadMark>();
let observer: MutationObserver | null = null;
let timer: number | null = null;
let loadCount = 0;

/** Finds the rows of the streams in `marks`. React reuses rows for other streams, so their ID can change. */
async function findRows(): Promise<void> {
    await Helpers._eval(`
        (() => {
            const marks = ${JSON.stringify(Array.from(marks, ([id, { key, videoId }]) => ({ id, key, videoId })))};
            const link = (url) => { try { return new URL(url).href; } catch { return null; } };
            const findMark = ({ stream, videoId }) => {
                if (typeof stream.url === 'string') return marks.find((m) => m.key === link(stream.url));
                if (typeof stream.infoHash !== 'string') return undefined;
                const hash = stream.infoHash.toLowerCase() + '/';
                if (typeof stream.fileIdx === 'number') return marks.find((m) => m.key === hash + stream.fileIdx);
                return marks.find((m) => m.key.startsWith(hash) && (!videoId || m.videoId === videoId));
            };
            for (const el of document.querySelectorAll('[class*="stream-"]')) {
                const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
                let props = null;
                for (let fiber = key ? el[key] : null, i = 0; fiber && i < 12 && !props; fiber = fiber.return, i++) {
                    const p = fiber.memoizedProps;
                    if (p && p.stream && typeof p.stream === 'object' && 'addonName' in p) props = p;
                }
                const mark = props && el.querySelector('[class*="heading-"]') ? findMark(props) : undefined;
                if (mark) el.setAttribute('${ID_ATTR}', mark.id);
                else el.removeAttribute('${ID_ATTR}');
            }
        })()
    `);
    showStates();
}

function showStates(): void {
    document.querySelectorAll(`.${MARK_CLASS}`).forEach(el => {
        if (!marks.has(el.closest(`[${ID_ATTR}]`)?.getAttribute(ID_ATTR) ?? "")) el.remove();
    });
    document.querySelectorAll(`[${ID_ATTR}]`).forEach(row => {
        const mark = marks.get(row.getAttribute(ID_ATTR)!);
        const heading = row.querySelector('[class*="heading-"]');
        if (!mark || !heading) return;
        let el = heading.querySelector<HTMLElement>(`.${MARK_CLASS}`);
        if (!el) {
            el = createMarkIcon();
            heading.append(el);
        }
        updateMarkIcon(el, mark);
    });
}

function scheduleUpdate(): void {
    if (timer !== null) return;
    timer = window.setTimeout(() => {
        timer = null;
        findRows().catch(err => logger.warn(`Could not mark downloaded streams: ${err}`));
    }, UPDATE_DELAY_MS);
}

function isDetailRoute(): boolean {
    return /^#\/(detail|metadetails)\//.test(location.hash);
}

/** Only watches pages that list streams, and only while there's something to mark. */
function updateObserver(): void {
    const needed = isDetailRoute() && marks.size > 0;
    if (needed && !observer) {
        observer = new MutationObserver(scheduleUpdate);
        observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    } else if (!needed && observer) {
        observer.disconnect();
        observer = null;
    }
}

function toMark({ sourceUrl, infoHash, fileIdx, videoId, state, received, total }: DownloadProgress): DownloadMark | null {
    if (state === "failed" || state === "cancelled" || state === "completed") return null;
    // Until the torrent is opened, it may not be known yet which of its files is downloaded
    const key = streamKey({ url: sourceUrl, infoHash, fileIdx }) ?? (infoHash ? `${infoHash}/` : null);
    if (!key) return null;
    return {
        key,
        videoId: videoId ?? null,
        state: state === "paused" ? "paused" : "downloading",
        percent: total ? Math.min(100, Math.floor((received / total) * 100)) : 0,
    };
}

async function load(): Promise<void> {
    const count = ++loadCount;
    const [saved, active] = await Promise.all([downloadsAPI.getAllDownloaded(), downloadsAPI.getDownloads()]);
    if (count !== loadCount) return;
    marks = new Map();
    for (const { source, videoId, token } of saved) {
        const key = source && streamKey(source);
        if (key) marks.set(token, { key, videoId, state: "downloaded", percent: 100 });
    }
    for (const download of active) {
        const mark = toMark(download);
        if (mark) marks.set(download.id, mark);
    }
    updateObserver();
    if (isDetailRoute()) scheduleUpdate();
}

function reload(): void {
    load().catch(err => logger.warn(`Could not read the downloads: ${err}`));
}

function onProgress(download: DownloadProgress): void {
    const mark = toMark(download);
    const previous = marks.get(download.id);
    if (!mark) {
        reload(); // finished, failed, or cancelled
        return;
    }
    marks.set(download.id, mark);
    if (previous?.key === mark.key) {
        if (isDetailRoute()) showStates();
        return;
    }
    updateObserver();
    if (isDetailRoute()) scheduleUpdate();
}

/** Shows which streams of a movie or episode are being downloaded or were downloaded. */
export function setupDownloadMarks(): void {
    const style = document.createElement("style");
    style.textContent = MARK_STYLES;
    document.head.appendChild(style);

    reload();
    // Loaded again for each page, because files can also be deleted outside of the app
    window.addEventListener("hashchange", () => {
        if (isDetailRoute()) reload();
        else updateObserver();
    });
    downloadsAPI.onDownloadProgress(onProgress);
}
