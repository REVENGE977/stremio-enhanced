import type { BrowserWindow } from "electron";
import { URLS } from "../constants";
import { getLogger } from "./logger";
import { isStremioWebUrl } from "./stremioOrigin";

const logger = getLogger("NavigationGuard");

/** Keeps the main window on Stremio Web. Links to anything else are handed to `openExternally`. */
export function keepWindowOnStremio(win: BrowserWindow, openExternally: (url: string) => void): void {
    const { webContents } = win;

    webContents.on("will-navigate", (event) => {
        if (isStremioWebUrl(event.url)) return;
        event.preventDefault();
        logger.info("Opening a link outside of Stremio Web externally.");
        openExternally(event.url);
    });

    webContents.on("will-redirect", (event) => {
        if (!event.isMainFrame || isStremioWebUrl(event.url)) return;
        event.preventDefault();
        logger.warn("Blocked a redirect away from Stremio Web.");
    });

    // Fallback for navigations the events above don't report (e.g. history or programmatic loads).
    webContents.on("did-navigate", (_event, url) => {
        if (isStremioWebUrl(url)) return;
        logger.warn("Window left Stremio Web; loading it again.");
        win.loadURL(URLS.STREMIO_WEB).catch((err) => logger.error(`Could not return to Stremio Web: ${err}`));
    });
}
