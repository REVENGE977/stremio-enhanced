import type { Session } from "electron";
import { externalPlayerController } from "../controllers/externalPlayerController";
import { subtitleProxyController, SUBTITLE_REQUEST_URLS } from "../controllers/subtitleProxyController";
import { getLogger } from "./logger";
import { isAllowedLocalFileUrl } from "./localFileGuard";

const logger = getLogger("WebRequestHook");
const MAX_LOGGED_BLOCKS = 20;
let loggedBlocks = 0;

/** Every name for this computer that Chromium doesn't already rewrite to 127.0.0.1. `localhost` also matches `localhost.` */
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "*.localhost", "0.0.0.0", "[::1]", "[::]", "[::ffff:7f00:1]", "[::ffff:0:0]"];
const LOOPBACK_URLS = LOOPBACK_HOSTS.map((host) => `http://${host}:*/*`);

/** VLC's HTTP interface can browse folders and open files, so the page isn't allowed to use it. */
function isVlcInterface(rawUrl: string): boolean {
    const vlcPort = externalPlayerController.getActiveVlcHttpPort();
    if (vlcPort === null) return false;
    try {
        const { hostname, port } = new URL(rawUrl);
        const host = hostname.replace(/\.$/, "");
        return Number(port) === vlcPort && (LOOPBACK_HOSTS.includes(host) || host.endsWith(".localhost"));
    } catch {
        return false;
    }
}

/** Electron keeps only one onBeforeRequest listener per session, so everything that needs one goes through here. */
export function installWebRequestHook(ses: Session): void {
    const filter = { urls: ["file://*", ...LOOPBACK_URLS, ...SUBTITLE_REQUEST_URLS] };
    ses.webRequest.onBeforeRequest(filter, (details, callback) => {
        const isFile = /^file:/i.test(details.url);
        if (isFile ? !isAllowedLocalFileUrl(details.url) : isVlcInterface(details.url)) {
            if (loggedBlocks < MAX_LOGGED_BLOCKS) {
                loggedBlocks++;
                logger.warn(`Blocked the page from loading ${isFile ? `a local file: ${details.url.slice(0, 300)}` : "VLC's HTTP interface"}`);
            }
            callback({ cancel: true });
            return;
        }
        if (isFile) {
            callback({ cancel: false });
            return;
        }

        const redirectURL = subtitleProxyController.getRedirectUrl(details.method, details.url);
        callback(redirectURL ? { redirectURL } : {});
    });
}
