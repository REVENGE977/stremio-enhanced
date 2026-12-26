import { webFrame } from "electron";

export type EnhancedToastStatus = "success" | "fail" | "info";
type NativeToastType = "success" | "error" | "info";

let bridgeInstallPromise: Promise<boolean> | null = null;

const INSTALL_BRIDGE_SCRIPT = `
(() => {
    if (window.__STREMIO_TOAST_BRIDGE__) return true;

    const getFiber = (el) => {
        if (!el) return null;
        const key = Object.keys(el).find(
            (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')
        );
        return key ? el[key] : null;
    };

    const isToastApi = (obj) =>
        Boolean(
            obj &&
            typeof obj === 'object' &&
            typeof obj.show === 'function' &&
            typeof obj.clear === 'function' &&
            (typeof obj.addFilter === 'function' || typeof obj.removeFilter === 'function')
        );

    const extractToastFromFiber = (fiber) => {
        if (!fiber) return null;
        if (fiber.memoizedProps && isToastApi(fiber.memoizedProps.value)) {
            return fiber.memoizedProps.value;
        }
        let hook = fiber.memoizedState;
        let steps = 0;
        while (hook && steps < 60) {
            steps++;
            const ms = hook.memoizedState;
            if (isToastApi(ms)) return ms;
            if (Array.isArray(ms) && isToastApi(ms[0])) return ms[0];
            hook = hook.next;
        }
        return null;
    };

    let cachedToast = null;
    let cachedContainer = null;

    const findToastContext = () => {
        const liveContainer = document.querySelector('[class*="toasts-container-"]');
        if (
            cachedToast &&
            typeof cachedToast.show === 'function' &&
            cachedContainer &&
            cachedContainer.isConnected &&
            (!liveContainer || liveContainer === cachedContainer)
        ) {
            return cachedToast;
        }
        cachedToast = null;
        cachedContainer = null;

        const roots = [
            liveContainer,
            document.getElementById('app'),
            document.body && document.body.firstElementChild,
        ].filter(Boolean);

        const visitedUp = new Set();
        const visitedDown = new Set();

        for (const rootEl of roots) {
            const start = getFiber(rootEl);
            if (!start) continue;

            // ToastProvider renders [class*="toasts-container-"] directly inside itself.
            let up = start;
            let upSteps = 0;
            while (up && upSteps < 60) {
                upSteps++;
                if (!visitedUp.has(up)) {
                    visitedUp.add(up);
                    const found = extractToastFromFiber(up);
                    if (found) {
                        cachedToast = found;
                        cachedContainer = liveContainer || rootEl;
                        return found;
                    }
                }
                up = up.return;
            }

            // Bounded downward BFS from #app as fallback.
            const queue = [start];
            let visitedCount = 0;
            while (queue.length > 0 && visitedCount < 400) {
                const node = queue.shift();
                if (!node || visitedDown.has(node)) continue;
                visitedDown.add(node);
                visitedCount++;
                const found = extractToastFromFiber(node);
                if (found) {
                    cachedToast = found;
                    cachedContainer = liveContainer || rootEl;
                    return found;
                }
                if (node.child) queue.push(node.child);
                if (node.sibling) queue.push(node.sibling);
            }
        }

        return null;
    };

    const dismissExistingById = (toastId) => {
        if (!toastId) return;
        const container = document.querySelector('[class*="toasts-container-"]');
        if (!container) return;

        const children = Array.from(container.children);
        for (const child of children) {
            let matches = child.getAttribute('data-enhanced-toast-id') === toastId;
            let onClose = null;

            const fiber = getFiber(child);
            if (fiber) {
                let cur = fiber;
                let steps = 0;
                while (cur && steps < 8) {
                    steps++;
                    const props = cur.memoizedProps;
                    if (props) {
                        if (props.dataset && props.dataset.enhancedToastId === toastId) {
                            matches = true;
                        }
                        if (props['data-enhanced-toast-id'] === toastId) {
                            matches = true;
                        }
                        if (!onClose && typeof props.onClose === 'function') {
                            onClose = props.onClose;
                        }
                    }
                    cur = cur.return;
                }
            }

            if (matches) {
                if (typeof onClose === 'function') {
                    try {
                        onClose({ type: 'close', reactEvent: null, nativeEvent: null });
                        continue;
                    } catch {}
                }
                try {
                    child.click();
                } catch {}
            }
        }
    };

    window.__STREMIO_TOAST_BRIDGE__ = {
        show: (payload) => {
            const toast = findToastContext();
            if (!toast) return false;
            try {
                if (payload.toastId) {
                    dismissExistingById(payload.toastId);
                }
                toast.show({
                    type: payload.type,
                    title: payload.title,
                    message: payload.message,
                    timeout: payload.timeout,
                    dataset: payload.toastId ? { enhancedToastId: payload.toastId } : undefined,
                });
                return true;
            } catch {
                cachedToast = null;
                return false;
            }
        },
        clear: () => {
            const toast = findToastContext();
            if (!toast) return false;
            try {
                toast.clear();
                return true;
            } catch {
                cachedToast = null;
                return false;
            }
        },
    };
    return true;
})();
`;

function mapStatusToNativeType(status: EnhancedToastStatus): NativeToastType {
    if (status === "fail") return "error";
    return status;
}

export async function installStremioToastBridge(): Promise<boolean> {
    if (!webFrame || typeof webFrame.executeJavaScript !== "function") {
        return false;
    }
    if (!bridgeInstallPromise) {
        bridgeInstallPromise = webFrame
            .executeJavaScript(INSTALL_BRIDGE_SCRIPT)
            .then((ok) => Boolean(ok))
            .catch(() => {
                bridgeInstallPromise = null;
                return false;
            });
    }
    return bridgeInstallPromise;
}

/**
 * Displays a toast notification using Stremio Web's native React ToastProvider.
 * Deduplicates existing toasts with the same `toastId` via React's own close handler.
 */
export async function showNativeToast(
    toastId: string,
    title: string,
    message: string,
    status: EnhancedToastStatus,
    timeoutMs: number = 3000
): Promise<boolean> {
    if (!webFrame || typeof webFrame.executeJavaScript !== "function") {
        return false;
    }

    const installed = await installStremioToastBridge();
    if (!installed) return false;

    const payload = {
        toastId: String(toastId || ""),
        type: mapStatusToNativeType(status),
        title: String(title ?? ""),
        message: String(message ?? ""),
        timeout: Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.round(timeoutMs) : 3000,
    };

    const invoke = async (): Promise<boolean> => {
        try {
            const shown = await webFrame.executeJavaScript(
                `Boolean(window.__STREMIO_TOAST_BRIDGE__ && window.__STREMIO_TOAST_BRIDGE__.show(${JSON.stringify(payload)}))`
            );
            return Boolean(shown);
        } catch {
            return false;
        }
    };

    if (await invoke()) return true;

    // Retry once briefly in case Stremio Web's React root was still mounting.
    await new Promise((r) => setTimeout(r, 250));
    return invoke();
}
