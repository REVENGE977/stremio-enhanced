import { BrowserWindow, dialog, webFrame } from "electron";
import logger from "./logger";
import { TIMEOUTS } from "../constants";
import { isNewerVersion } from "./version";
import { showNativeToast } from "../preload/ui/stremioToastBridge";

class Helpers {
    public static async showAlert(
        alertType: "info" | "warning" | "error" | "question" | "none",
        title: string,
        message: string,
        buttons: string[]
    ): Promise<number> {
        return this.showMessageBox({
            type: alertType,
            title,
            message,
            buttons,
            cancelId: buttons.length > 1 ? 1 : 0,
        });
    }

    /**
     * Shows an alert about setting up the streaming server. It's attached to the main window, so it can't get lost
     * behind it, and the window can't be used until it's answered. `closeButton` is the button that closing the
     * alert counts as.
     */
    public static async showSetupAlert(
        alertType: "info" | "warning" | "error" | "question" | "none",
        title: string,
        message: string,
        buttons: string[],
        closeButton = buttons.length > 1 ? 1 : 0
    ): Promise<number> {
        // An alert attached to a hidden or minimized window might not be visible either.
        const window = BrowserWindow.getAllWindows().find((win) => win.isVisible() && !win.isMinimized());
        return this.showMessageBox({ type: alertType, title, message, buttons, cancelId: closeButton }, window);
    }

    private static async showMessageBox(options: Electron.MessageBoxOptions, window?: BrowserWindow): Promise<number> {
        try {
            const { response } = await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
            return response;
        } catch (error) {
            logger.error("Error displaying alert: " + (error as Error).message);
            return -1;
        }
    }

    public static waitForElm(selector: string, timeout: number = TIMEOUTS.ELEMENT_WAIT): Promise<Element> {
        return new Promise((resolve, reject) => {
            const existingElement = document.querySelector(selector);
            if (existingElement) {
                return resolve(existingElement);
            }

            let settled = false;
            const observer = new MutationObserver(() => {
                const element = document.querySelector(selector);
                if (element && !settled) {
                    settled = true;
                    clearTimeout(timer);
                    observer.disconnect();
                    resolve(element);
                }
            });

            observer.observe(document.body, {
                childList: true,
                subtree: true,
            });

            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                observer.disconnect();
                reject(new Error(`Timeout waiting for element with selector: ${selector}`));
            }, timeout);
        });
    }

    /**
     * Prevents React in the page from crashing when the browser moves DOM nodes while the
     * HTML5 player switches audio tracks. Runs in the page's main world.
     */
    public static patchReactDom(): void {
        webFrame.executeJavaScript(`
            if (!window._patchedReactDomPage) {
                window._patchedReactDomPage = true;
                const originalRemoveChild = Node.prototype.removeChild;
                Node.prototype.removeChild = function (child) {
                    if (location.href.includes('#/player') && child && child.parentNode !== this) {
                        return child;
                    }
                    return originalRemoveChild.call(this, child);
                };
            }
        `).catch((err) => logger.error(`Failed to patch React DOM: ${err}`));
    }

    public static async createToast(
        toastId: string,
        title: string,
        message: string,
        status: "success" | "fail" | "info",
        timeoutMs: number = 3000
    ) {
        const shown = await showNativeToast(toastId, title, message, status, timeoutMs);
        if (!shown) {
            logger.warn(`Could not display native Stremio toast (${toastId}): ToastProvider unavailable.`);
        }
    }

    public static escapeHtml(text: unknown): string {
        return String(text ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    /**
     * Execute JavaScript in Stremio Web's main world with `core` (`getState` / `dispatch`) in scope.
     * Uses Electron's `webFrame.executeJavaScript` directly instead of `<script>` tag injection.
     */
    public static async _eval(js: string, timeoutMs = 10000): Promise<unknown> {
        if (!webFrame || typeof webFrame.executeJavaScript !== "function") {
            return { error: "Core unavailable" };
        }

        const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.round(timeoutMs) : 10000;
        const maxAttempts = Math.max(1, Math.min(300, Math.floor(safeTimeout / 30)));

        const code = `
            (async () => {
                if (!window.__permanentCore) {
                    window.__permanentCore = { getState: null, dispatch: null };
                }

                const readLiveCore = () => {
                    const liveCore = window.core || (window.services && window.services.core);
                    if (liveCore) {
                        if (typeof liveCore.getState === 'function' && !window.__permanentCore.getState) {
                            window.__permanentCore.getState = liveCore.getState.bind(liveCore);
                        }
                        if (typeof liveCore.dispatch === 'function' && !window.__permanentCore.dispatch) {
                            window.__permanentCore.dispatch = liveCore.dispatch.bind(liveCore);
                        }
                    }
                    const activeGetState = (liveCore && liveCore.getState) || window.__permanentCore.getState;
                    const activeDispatch = (liveCore && liveCore.dispatch) || window.__permanentCore.dispatch;
                    if (!activeGetState && !activeDispatch) return null;
                    return { getState: activeGetState, dispatch: activeDispatch };
                };

                let core = readLiveCore();
                for (let attempt = 0; !core && attempt < ${maxAttempts}; attempt++) {
                    await new Promise((r) => setTimeout(r, 30));
                    core = readLiveCore();
                }

                if (!core) {
                    return { error: 'Core unavailable' };
                }

                try {
                    const result = eval(${JSON.stringify(js)});
                    return result instanceof Promise ? await result : result;
                } catch (evalError) {
                    return { error: evalError instanceof Error ? evalError.message : String(evalError) };
                }
            })()
        `;

        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
            const timeoutPromise = new Promise<unknown>((resolve) => {
                timer = setTimeout(() => resolve({ error: "Core unavailable" }), safeTimeout);
            });
            return await Promise.race([
                webFrame.executeJavaScript(code).catch((err) => ({
                    error: err instanceof Error ? err.message : String(err),
                })),
                timeoutPromise,
            ]);
        } finally {
            if (timer !== null) clearTimeout(timer);
        }
    }

    public static getFileNameFromUrl(url: string): string {
        try {
            const pathname = new URL(url).pathname;
            const raw = pathname.split("/").pop() || "";
            return raw.replace(/[/\\\0]/g, "");
        } catch {
            const clean = url.split(/[?#]/)[0];
            const raw = clean.split(/[/\\]/).pop() || "";
            return raw.replace(/[/\\\0]/g, "");
        }
    }

    public static formatTime(seconds: number): string {
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        const remainingSeconds = Math.floor(seconds % 60);

        return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`;
    }

    /**
     * Compare two semantic version strings
     * @returns true if version1 > version2
     */
    public static isNewerVersion(version1: string, version2: string): boolean {
        return isNewerVersion(version1, version2);
    }
}

export default Helpers;
