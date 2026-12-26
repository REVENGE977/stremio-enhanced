import { ipcRenderer } from "electron";
import DiscordPresence from "../../core/DiscordPresence";
import Helpers from "../../utils/Helpers";
import { showRichAlert } from "../../components/alert-modal/alertModal";
import { showPromptModal } from "../../components/prompt-modal/promptModal";
import { discordTracker } from "./discordTracker";
import { getMpvPlaybackState } from "./mpvPlaybackState";
import { getChapters } from "./player/chapterMarkers";
import { getActiveAudioMode, getActiveAudioModeLabel } from "./player/audioControls";
import {
    applySubtitleFont,
    applySubtitleFontOverrideAss,
    getCachedSystemFonts,
    getSubtitleFontOverrideAssState,
    getSubtitleFontState,
} from "./player/subtitleFontControl";
import { closeSubtitleSyncPicker, openSubtitleSyncPicker } from "./player/subtitleSyncControl";
import { getAutoPreloadPrefsState, getCurrentPreloadStatus } from "./player/nextEpisodePreloader";
import { checkSettings } from "./settings/settingsInjector";
import PlaybackState from "../../utils/PlaybackState";

const TEST_BRIDGE_IPC = {
    DISCORD_ACTIVITY: "test-bridge:discord-activity",
    PRELOAD_ACTION: "test-bridge:preload-action",
    PRELOAD_ACTION_RESULT: "test-bridge:preload-action-result",
} as const;

let installed = false;

/**
 * Dev-only preload bridge activated ONLY when `--test-bridge` is passed on the command line.
 * Captures DiscordPresence payloads and executes preload-scoped test actions over IPC.
 */
export function setupPreloadTestBridge(): void {
    if (installed) return;
    if (!process.argv.includes("--test-bridge") && process.env.STREMIO_TEST_BRIDGE !== "1") {
        return;
    }
    installed = true;

    DiscordPresence.onActivity((activity) => {
        ipcRenderer.send(TEST_BRIDGE_IPC.DISCORD_ACTIVITY, activity);
    });

    ipcRenderer.on(
        TEST_BRIDGE_IPC.PRELOAD_ACTION,
        async (_event, req: { requestId: string; action: string; payload?: any }) => {
            const reply = (result?: unknown, error?: string) => {
                ipcRenderer.send(TEST_BRIDGE_IPC.PRELOAD_ACTION_RESULT, {
                    requestId: req.requestId,
                    result,
                    error,
                });
            };

            try {
                switch (req.action) {
                    case "createToast": {
                        const { id, title, message, status, timeoutMs } = req.payload || {};
                        await Helpers.createToast(
                            String(id || "test-toast"),
                            String(title || "Test"),
                            String(message || "Message"),
                            status || "info",
                            typeof timeoutMs === "number" ? timeoutMs : 4000
                        );
                        reply({ shown: true });
                        break;
                    }
                    case "showRichAlert": {
                        const { alertType, title, bodyHtml, buttons } = req.payload || {};
                        // Do not block reply on user clicking a button; let the test inspect & dismiss it.
                        void showRichAlert(
                            alertType || "info",
                            String(title || "Test Alert"),
                            String(bodyHtml || "<p>Test body</p>"),
                            Array.isArray(buttons) ? buttons : ["OK"]
                        );
                        reply({ opened: true });
                        break;
                    }
                    case "showPrompt": {
                        const { id, title, message, defaultValue } = req.payload || {};
                        const promise = showPromptModal(
                            String(id || "test-prompt"),
                            String(title || "Test Prompt"),
                            String(message || "Enter value"),
                            String(defaultValue || "")
                        );
                        // Store promise resolution in window-scoped result holder for test verification
                        (globalThis as any).__lastTestPromptPromise = promise;
                        reply({ opened: true });
                        break;
                    }
                    case "awaitLastPrompt": {
                        const p = (globalThis as any).__lastTestPromptPromise as Promise<string | null> | undefined;
                        reply({ value: p ? await p : undefined });
                        break;
                    }
                    case "startDiscordTracker": {
                        discordTracker.init();
                        reply({ started: true });
                        break;
                    }
                    case "getMpvState": {
                        reply(getMpvPlaybackState());
                        break;
                    }
                    case "getPlayerState": {
                        const started = Date.now();
                        const state = await PlaybackState.getPlayerState();
                        reply({ state, elapsedMs: Date.now() - started });
                        break;
                    }
                    case "getChapters": {
                        reply(getChapters());
                        break;
                    }
                    case "checkSettings": {
                        checkSettings();
                        reply({ ok: true });
                        break;
                    }
                    case "getAudioModeState": {
                        reply({
                            mode: getActiveAudioMode(),
                            label: getActiveAudioModeLabel(),
                        });
                        break;
                    }
                    case "getSubtitleFontState": {
                        const cached = getCachedSystemFonts();
                        reply({
                            font: getSubtitleFontState(),
                            overrideAss: getSubtitleFontOverrideAssState(),
                            cachedSystemFontsCount: cached ? cached.length : 0,
                        });
                        break;
                    }
                    case "applySubtitleFont": {
                        const { font, overrideAss } = req.payload || {};
                        const appliedFont = font !== undefined ? await applySubtitleFont(font) : getSubtitleFontState();
                        const appliedAss = typeof overrideAss === "boolean"
                            ? await applySubtitleFontOverrideAss(overrideAss)
                            : getSubtitleFontOverrideAssState();
                        reply({ font: appliedFont, overrideAss: appliedAss });
                        break;
                    }
                    case "getPreloadState": {
                        reply({
                            prefs: getAutoPreloadPrefsState(),
                            status: getCurrentPreloadStatus(),
                        });
                        break;
                    }
                    case "openSubtitleSyncPicker": {
                        await openSubtitleSyncPicker(req.payload?.slot);
                        reply({ opened: true });
                        break;
                    }
                    case "closeSubtitleSyncPicker": {
                        closeSubtitleSyncPicker(req.payload?.restorePlayback !== false);
                        reply({ closed: true });
                        break;
                    }
                    default:
                        reply(undefined, `Unknown preload action: ${req.action}`);
                }
            } catch (err) {
                reply(undefined, err instanceof Error ? err.message : String(err));
            }
        }
    );
}
