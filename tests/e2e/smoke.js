/**
 * Live Electron E2E smoke test using Stremio Enhanced's dev-only `--test-bridge`.
 *
 * Usage:
 *   npm run dist && npm run test:e2e
 *   npm run test:e2e -- --clean
 */
const path = require("node:path");
const assert = require("node:assert/strict");
const { launchApp, waitForStremioReady, waitFor, runStep, sleep } = require("./harness");

async function main() {
    const session = await launchApp({ defaultWithServer: false });
    const { api, screenshotsDir } = session;

    try {
        await runStep("1. Stremio Web loads, profile active & embedded libmpv initializes", async () => {
            const { state, profile: p } = await waitForStremioReady(api);
            assert.equal(state.mpv.available, true, `Expected embedded libmpv available, got: ${JSON.stringify(state.mpv)}`);
            return `loggedIn=${p.loggedIn}, addons=${p.addonCount}, plugins=${p.enabledPluginsCount}, theme=${p.currentTheme}`;
        });

        await api("POST", "/clear-logs");

        await runStep("2. Settings single-observer injection & UI controls", async () => {
            await api("POST", "/navigate", { hash: "#/settings/enhanced/player" });
            const info = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const enhanced = document.getElementById('enhanced');
                        if (!enhanced) return null;
                        const categories = enhanced.querySelectorAll('.enhanced-category').length;
                        const toggles = enhanced.querySelectorAll('.enhanced-toggle').length;
                        const selects = enhanced.querySelectorAll('.enhanced-ui-select').length;
                        const staleToggle = enhanced.querySelector('.toggle-container-lZfHP');
                        const staleSelect = enhanced.querySelector('.search-input-bAgAh');
                        return { categories, toggles, selects, hasStale: Boolean(staleToggle || staleSelect) };
                    })()`,
                });
                return r.result && r.result.categories === 8 ? r.result : null;
            }, "Enhanced settings page with 8 categories", 15000);

            assert.equal(info.categories, 8);
            assert.ok(info.toggles >= 10, `Expected >=10 toggles, got ${info.toggles}`);
            assert.ok(info.selects >= 5, `Expected >=5 selects, got ${info.selects}`);
            assert.equal(info.hasStale, false, "Found stale Stremio CSS hashes inside #enhanced");

            await sleep(300);
            await api("POST", "/screenshot", { path: path.join(screenshotsDir, "01-settings-player.png") });
            return `${info.categories} categories, ${info.toggles} toggles, ${info.selects} selects`;
        });

        await runStep("3. Native Stremio React Toasts + rapid toastId deduplication", async () => {
            await api("POST", "/preload-action", {
                action: "createToast",
                payload: { id: "e2e-toast", title: "Aspect Ratio", message: "16:9", status: "info", timeoutMs: 8000 },
            });
            await sleep(150);
            await api("POST", "/preload-action", {
                action: "createToast",
                payload: { id: "e2e-toast", title: "Aspect Ratio", message: "21:9 (Ultrawide)", status: "success", timeoutMs: 8000 },
            });

            const toastInfo = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const c = document.querySelector('[class*="toasts-container-"]');
                        if (!c || c.children.length === 0) return null;
                        const texts = Array.from(c.children).map(el => el.textContent || '');
                        const matching = texts.filter(t => t.includes('Aspect Ratio'));
                        return matching.length > 0 ? { total: c.children.length, matching } : null;
                    })()`,
                });
                return r.result && r.result.matching.some(t => t.includes("21:9 (Ultrawide)")) ? r.result : null;
            }, "native Stremio React toast", 8000);

            assert.equal(toastInfo.matching.length, 1, `Expected 1 deduplicated Aspect Ratio toast, got ${JSON.stringify(toastInfo.matching)}`);
            await api("POST", "/screenshot", { path: path.join(screenshotsDir, "02-native-toast.png") });
        });

        await runStep("4. Unified Rich Alert Modal & Prompt Modal", async () => {
            await api("POST", "/preload-action", {
                action: "showRichAlert",
                payload: {
                    alertType: "info",
                    title: "E2E Release Notes",
                    bodyHtml: `<div class="enhanced-markdown"><h2>Test Heading</h2><ul><li>Item 1</li><li>Item 2</li></ul></div>`,
                    buttons: ["OK", "Close"],
                },
            });

            await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `Boolean(document.querySelector('.enhanced-modal-dialog .enhanced-markdown h2'))`,
                });
                return r.result === true;
            }, "Rich alert modal to appear", 5000);

            await api("POST", "/screenshot", { path: path.join(screenshotsDir, "03-rich-alert-modal.png") });
            await api("POST", "/keys", { keyCode: "Escape" });

            await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `!document.querySelector('.enhanced-modal-dialog')`,
                });
                return r.result === true;
            }, "Rich alert modal to close on Escape", 5000);

            await api("POST", "/preload-action", {
                action: "showPrompt",
                payload: { id: "e2e", title: "Enter Name", message: "Type a test string", defaultValue: "hello-e2e" },
            });

            await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const input = document.getElementById('prompt-modal-e2e-input');
                        if (!input) return false;
                        input.value = 'confirmed-value';
                        return true;
                    })()`,
                });
                return r.result === true;
            }, "Prompt modal input", 5000);

            await api("POST", "/eval", {
                code: `document.getElementById('prompt-modal-e2e-save')?.click(); true;`,
            });

            const promptRes = await api("POST", "/preload-action", { action: "awaitLastPrompt" });
            assert.equal(promptRes.result?.value, "confirmed-value");
        });

        await runStep("5. Main-world localStorage profile hook syncs escExitFullscreen", async () => {
            const origRes = await api("GET", "/state");
            const originalVal = origRes.escExitFullscreen !== false;
            const flippedVal = !originalVal;

            await api("POST", "/eval", {
                code: `(() => {
                    const p = JSON.parse(localStorage.getItem('profile') || '{"settings":{}}');
                    p.settings = { ...(p.settings || {}), escExitFullscreen: ${JSON.stringify(flippedVal)} };
                    localStorage.setItem('profile', JSON.stringify(p));
                    return true;
                })()`,
            });
            await waitFor(async () => {
                const s = await api("GET", "/state");
                return s.escExitFullscreen === flippedVal;
            }, `escExitFullscreen to flip to ${flippedVal}`, 4000);

            await api("POST", "/eval", {
                code: `(() => {
                    const p = JSON.parse(localStorage.getItem('profile') || '{"settings":{}}');
                    p.settings = { ...(p.settings || {}), escExitFullscreen: ${JSON.stringify(originalVal)} };
                    localStorage.setItem('profile', JSON.stringify(p));
                    return true;
                })()`,
            });
            await waitFor(async () => {
                const s = await api("GET", "/state");
                return s.escExitFullscreen === originalVal;
            }, `escExitFullscreen to restore to ${originalVal}`, 4000);
        });

        await runStep("6. Discord RPC Exploring on #/detail/movie/tt0133093 (zero metadetails-container errors)", async () => {
            await api("POST", "/clear-logs");
            await api("POST", "/preload-action", { action: "startDiscordTracker" });
            await api("POST", "/navigate", { hash: "#/detail/movie/tt0133093" });

            const exploring = await waitFor(async () => {
                const s = await api("GET", "/state");
                return s.discordActivities.find(
                    (entry) => entry.activity?.state === "Exploring" && typeof entry.activity?.details === "string"
                );
            }, "Discord Exploring activity for The Matrix", 15000);

            assert.match(exploring.activity.details, /Matrix/i);

            const finalState = await api("GET", "/state");
            const metaTimeoutErr = finalState.consoleErrors.find((e) =>
                e.message.includes("metadetails-container")
            );
            assert.equal(metaTimeoutErr, undefined, `Unexpected metadetails-container error: ${JSON.stringify(metaTimeoutErr)}`);
            return `details="${exploring.activity.details}", consoleErrors=${finalState.consoleErrors.length}`;
        });

        console.log("\n[E2E] ALL SMOKE TESTS PASSED!");
    } finally {
        await session.close();
    }
}

main().catch((err) => {
    console.error("\n[E2E] FAILED:", err);
    process.exit(1);
});
