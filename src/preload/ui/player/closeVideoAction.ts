import { ipcRenderer } from "electron";
import { IPC_CHANNELS, STORAGE_KEYS } from "../../../constants";
import type { StreamContext, TorrentRef } from "../../../interfaces/Downloads";
import { getDownloadIcon } from "../../../utils/icons";
import { getLogger } from "../../../utils/logger";
import { getPlayingTorrent, isDownloadable } from "../../../utils/StreamDownload";
import { isTrustedUserEvent } from "../../utils/trustedEvents";
import { readPlayerContext } from "../downloads/menuContext";
import { startDownload } from "../downloads/startDownload";

const logger = getLogger("CloseVideoAction");

export type CloseVideoAction = "stop" | "keep";

const BUTTON_ID = "enhanced-background-download";
const BUTTON_LABEL = "Close and download in background";
// The second one is from before Stremio Web's player got its own top bar
const BACK_BUTTON = '[class*="player-nav-"] > [class*="player-button-"]:first-child, '
    + `[class*="player-container"] [class*="back-button"]:not(#${BUTTON_ID})`;

// Stremio may still report the previous stream right after the address changed, so it's asked a few times
const READ_ATTEMPTS = 12;
const READ_INTERVAL_MS = 800;

let context: StreamContext | null = null;
let playingHref: string | null = null;
let buttonObserver: MutationObserver | null = null;
let isStarting = false;

export function getCloseVideoAction(): CloseVideoAction {
    return localStorage.getItem(STORAGE_KEYS.CLOSE_VIDEO_ACTION) === "keep" ? "keep" : "stop";
}

export function setCloseVideoAction(action: CloseVideoAction): void {
    localStorage.setItem(STORAGE_KEYS.CLOSE_VIDEO_ACTION, action);
}

function reportTorrent(torrent: TorrentRef | null): void {
    ipcRenderer.send(IPC_CHANNELS.PLAYING_TORRENT_CHANGED, torrent, getCloseVideoAction() === "stop");
}

/** Leaves the player only if the download could be started, so that the video isn't lost otherwise. */
async function downloadInBackground(): Promise<void> {
    if (!context || isStarting) return;
    isStarting = true;
    const href = location.href;
    try {
        if (await startDownload(context) && location.href === href) {
            document.querySelector<HTMLElement>(BACK_BUTTON)?.click();
        }
    } finally {
        isStarting = false;
    }
}

function createButton(backButton: HTMLElement): HTMLElement {
    const button = document.createElement("div");
    button.id = BUTTON_ID;
    button.className = backButton.className;
    button.tabIndex = -1; // Like Stremio's own buttons there, so that Space keeps pausing the video
    button.title = BUTTON_LABEL;
    button.setAttribute("role", "button");
    button.setAttribute("aria-label", BUTTON_LABEL);
    button.innerHTML = getDownloadIcon().replace('class="icon"', `class="${backButton.querySelector("svg")?.getAttribute("class") ?? ""}"`);
    button.addEventListener("click", (e) => {
        if (!isTrustedUserEvent(e)) return;
        e.stopPropagation();
        void downloadInBackground();
    });
    return button;
}

function syncButton(): void {
    const button = document.getElementById(BUTTON_ID);
    const backButton = context && getCloseVideoAction() === "stop" && isDownloadable(context)
        ? document.querySelector<HTMLElement>(BACK_BUTTON)
        : null;
    if (!backButton) button?.remove();
    else if (button?.previousElementSibling !== backButton) {
        button?.remove();
        backButton.after(createButton(backButton));
    }
}

async function followStream(href: string): Promise<void> {
    for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
        const latest = await readPlayerContext();
        if (playingHref !== href) return;
        if (latest) {
            context = latest;
            reportTorrent(getPlayingTorrent(latest));
            syncButton();
        }
        await new Promise((resolve) => setTimeout(resolve, READ_INTERVAL_MS));
        if (playingHref !== href) return;
    }
}

function onRouteChange(): void {
    const href = location.hash.startsWith("#/player") ? location.href : null;
    if (href === playingHref) return;
    playingHref = href;
    context = null;
    if (!href) {
        buttonObserver?.disconnect();
        buttonObserver = null;
        reportTorrent(null);
        syncButton();
        return;
    }
    ipcRenderer.send(IPC_CHANNELS.PLAYER_OPENING);
    if (!buttonObserver) {
        // Stremio can build its top bar again at any time
        buttonObserver = new MutationObserver(syncButton);
        buttonObserver.observe(document.body, { childList: true, subtree: true });
    }
    followStream(href).catch((err) => logger.warn(`Could not read what's playing: ${err}`));
}

/** Stops or continues the download of a video when it's closed, and adds a button to continue just that one. */
export function setupCloseVideoAction(): void {
    window.addEventListener("hashchange", onRouteChange);
    window.addEventListener("popstate", onRouteChange);
    onRouteChange();
}
