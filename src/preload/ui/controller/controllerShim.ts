import { webFrame } from "electron";
import { STORAGE_KEYS } from "../../../constants";

let shimInstalled = false;

function buildMainWorldShimScript(initialSuppressed: boolean): string {
    return `
(() => {
    'use strict';
    if (window.__STREMIO_ENHANCED_GAMEPAD_SHIM__) {
        window.__STREMIO_ENHANCED_GAMEPAD_SHIM__.setSuppressed(${initialSuppressed ? "true" : "false"});
        return;
    }

    let suppressed = ${initialSuppressed ? "true" : "false"};
    const origGetGamepads = typeof Navigator !== 'undefined' && Navigator.prototype && typeof Navigator.prototype.getGamepads === 'function'
        ? Navigator.prototype.getGamepads
        : (navigator && typeof navigator.getGamepads === 'function' ? navigator.getGamepads.bind(navigator) : null);

    if (typeof Navigator !== 'undefined' && Navigator.prototype && origGetGamepads) {
        try {
            Object.defineProperty(Navigator.prototype, 'getGamepads', {
                configurable: true,
                writable: true,
                value: function getGamepads() {
                    if (suppressed) {
                        return [null, null, null, null];
                    }
                    return origGetGamepads.call(this);
                }
            });
        } catch (_) {
            // Ignore if non-configurable
        }
    }

    // Swallow gamepadconnected / gamepaddisconnected events before Stremio Web sees them while suppressed
    const blockEvent = (e) => {
        if (suppressed) {
            e.stopImmediatePropagation();
        }
    };
    window.addEventListener('gamepadconnected', blockEvent, true);
    window.addEventListener('gamepaddisconnected', blockEvent, true);

    window.__STREMIO_ENHANCED_GAMEPAD_SHIM__ = {
        setSuppressed(next) {
            suppressed = Boolean(next);
        },
        isSuppressed() {
            return suppressed;
        }
    };
})();
`;
}

function readInitialEnabledFromStorage(): boolean {
    try {
        const raw = localStorage.getItem(STORAGE_KEYS.CONTROLLER_CONFIG);
        if (!raw) return false;
        const parsed = JSON.parse(raw);
        return Boolean(parsed?.enabled);
    } catch {
        return false;
    }
}

/**
 * Installs a lightweight main-world shim BEFORE Stremio Web boots so that when
 * Enhanced Controller Support is enabled, Stremio's built-in Gamepad API handler
 * receives empty gamepad lists and never double-fires.
 */
export function setupControllerShim(): void {
    if (shimInstalled) return;
    shimInstalled = true;

    const initialSuppressed = readInitialEnabledFromStorage();
    const script = buildMainWorldShimScript(initialSuppressed);

    webFrame.executeJavaScript(script).catch(() => {
        document.addEventListener("DOMContentLoaded", () => {
            webFrame.executeJavaScript(script).catch(() => {});
        }, { once: true });
    });
}

export function setNativeGamepadSuppressed(suppressed: boolean): void {
    webFrame.executeJavaScript(
        `window.__STREMIO_ENHANCED_GAMEPAD_SHIM__?.setSuppressed(${suppressed ? "true" : "false"});`
    ).catch(() => {});
}
