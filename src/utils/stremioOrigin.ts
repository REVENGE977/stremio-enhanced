import { URLS } from "../constants";

const STREMIO_ORIGIN = new URL(URLS.STREMIO_WEB).origin;

/** True only for pages served by Stremio Web itself. `blob:` URLs report the same origin, so check the protocol too. */
export function isStremioWebUrl(rawUrl: unknown): boolean {
    if (typeof rawUrl !== "string") return false;
    try {
        const url = new URL(rawUrl);
        return url.protocol === "https:" && url.origin === STREMIO_ORIGIN;
    } catch {
        return false;
    }
}
