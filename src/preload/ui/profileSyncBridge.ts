import { ipcRenderer, webFrame } from "electron";
import { IPC_CHANNELS } from "../../constants";

const PROFILE_CHANGED_EVENT = "stremio-enhanced-profile-changed";
let bridgeInstalled = false;
let syncInitialized = false;

/**
 * Wraps `Storage.prototype.setItem` / `removeItem` in Stremio Web's main world (before app boot)
 * so writes to `localStorage["profile"]` immediately notify preload without polling or global click listeners.
 */
export function installProfileStorageSyncBridge(): void {
    if (bridgeInstalled) return;
    if (!webFrame || typeof webFrame.executeJavaScript !== "function") return;
    bridgeInstalled = true;

    webFrame
        .executeJavaScript(`
            (() => {
                if (window.__STREMIO_PROFILE_SYNC_INSTALLED__) return;
                window.__STREMIO_PROFILE_SYNC_INSTALLED__ = true;

                const notify = () => {
                    try {
                        window.dispatchEvent(new CustomEvent(${JSON.stringify(PROFILE_CHANGED_EVENT)}));
                    } catch {}
                };

                const origSetItem = Storage.prototype.setItem;
                Storage.prototype.setItem = function (key, value) {
                    const result = origSetItem.call(this, key, value);
                    if (this === window.localStorage && key === 'profile') {
                        notify();
                    }
                    return result;
                };

                const origRemoveItem = Storage.prototype.removeItem;
                Storage.prototype.removeItem = function (key) {
                    const result = origRemoveItem.call(this, key);
                    if (this === window.localStorage && key === 'profile') {
                        notify();
                    }
                    return result;
                };
            })();
        `)
        .catch(() => {});
}

export function syncEscExitFullscreenSetting(): void {
    try {
        const raw = localStorage.getItem("profile");
        if (!raw) {
            ipcRenderer.send(IPC_CHANNELS.SET_ESC_EXIT_FULLSCREEN, true);
            return;
        }
        const parsed = JSON.parse(raw);
        const enabled = parsed?.settings?.escExitFullscreen !== false;
        ipcRenderer.send(IPC_CHANNELS.SET_ESC_EXIT_FULLSCREEN, enabled);
    } catch {
        ipcRenderer.send(IPC_CHANNELS.SET_ESC_EXIT_FULLSCREEN, true);
    }
}

export function setupEscExitFullscreenSync(): void {
    if (syncInitialized) return;
    syncInitialized = true;

    installProfileStorageSyncBridge();
    syncEscExitFullscreenSetting();

    window.addEventListener(PROFILE_CHANGED_EVENT, () => {
        syncEscExitFullscreenSetting();
    });

    window.addEventListener("storage", (e) => {
        if (!e.key || e.key === "profile") {
            syncEscExitFullscreenSetting();
        }
    });
}
