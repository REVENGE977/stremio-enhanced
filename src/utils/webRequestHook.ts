import type { Session } from "electron";
import { subtitleProxyController, SUBTITLE_REQUEST_URLS } from "../controllers/subtitleProxyController";
import { getLogger } from "./logger";
import { isAllowedLocalFileUrl } from "./localFileGuard";

const logger = getLogger("WebRequestHook");
const MAX_LOGGED_BLOCKS = 20;
let loggedBlocks = 0;

/** Electron keeps only one onBeforeRequest listener per session, so everything that needs one goes through here. */
export function installWebRequestHook(ses: Session): void {
    ses.webRequest.onBeforeRequest({ urls: ["file://*", ...SUBTITLE_REQUEST_URLS] }, (details, callback) => {
        if (/^file:/i.test(details.url)) {
            const allowed = isAllowedLocalFileUrl(details.url);
            if (!allowed && loggedBlocks < MAX_LOGGED_BLOCKS) {
                loggedBlocks++;
                logger.warn(`Blocked the page from loading a local file: ${details.url.slice(0, 300)}`);
            }
            callback({ cancel: !allowed });
            return;
        }

        const redirectURL = subtitleProxyController.getRedirectUrl(details.method, details.url);
        callback(redirectURL ? { redirectURL } : {});
    });
}
