/**
 * Loaded into the streaming server's process before server.js (see StreamingServer.start).
 *
 * server.js turns the cache folder into a namespaced path before using it. In the Node version bundled with
 * Electron, fs calls fail with EISDIR for a namespaced drive root (\\?\D:\), so choosing a whole drive as the
 * cache location is rejected. It works in the older Node version Stremio ships. Keep drive roots as D:\ instead.
 */
import path from "path";

if (process.platform === "win32") {
    const toNamespacedPath = path.toNamespacedPath;
    path.toNamespacedPath = (value: string) => {
        const driveRoot = typeof value === "string" ? /^(?:\\\\\?\\)?([a-z]:)[\\/]$/i.exec(value) : null;
        return driveRoot ? `${driveRoot[1]}\\` : toNamespacedPath(value);
    };
}
