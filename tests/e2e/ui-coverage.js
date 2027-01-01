/**
 * Live Electron E2E coverage test for all refactored UI views & series playback:
 *   - Settings re-entry duplicate/double-bind guard (#1)
 *   - Themes tab (defaultTheme.ts, themeItem.ts)
 *   - Plugins tab (pluginItem.ts) & Plugin Settings Modal (pluginSettingsModal.ts)
 *   - Marketplace tab (marketplaceTab.ts, marketplaceItem.ts) + live search filter
 *   - Enhanced UI controls (.enhanced-ui-select, subtitleFontOption) & Settings Search (settingsSearch.ts)
 *   - TV Series Discord RPC (Exploring, Watching Sx Ey, Paused in Sx Ey) + chapter check
 *
 * Usage:
 *   npm run dist && npm run test:e2e:ui
 */
const path = require("node:path");
const assert = require("node:assert/strict");
const { launchApp, waitForStremioReady, waitFor, runStep, sleep } = require("./harness");

async function main() {
    const session = await launchApp({ defaultWithServer: true });
    const { api, screenshotsDir, isTempProfile } = session;

    try {
        await runStep("1. App ready with cloned profile", async () => {
            const { state, profile: p } = await waitForStremioReady(api);
            assert.equal(state.mpv.available, true);
            if (isTempProfile) {
                await api("POST", "/eval", {
                    code: `localStorage.setItem('externalPlayer', 'disabled'); true;`,
                });
            }
            return `loggedIn=${p.loggedIn}, plugins=${p.enabledPluginsCount}, theme=${p.currentTheme}`;
        });

        await api("POST", "/clear-logs");

        await runStep("2. Settings re-entry produces zero duplicate categories, nav links, or double-bound listeners", async () => {
            await api("POST", "/navigate", { hash: "#/settings/enhanced/player" });
            await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `document.querySelectorAll('#enhanced > .enhanced-category').length === 9`,
                });
                return r.result === true;
            }, "initial Enhanced settings mount", 15000);

            // Leave Settings completely and come back
            await api("POST", "/navigate", { hash: "#/" });
            await sleep(400);
            await api("POST", "/navigate", { hash: "#/settings/enhanced/general" });

            const counts = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const pages = document.querySelectorAll('#enhanced').length;
                        const categories = document.querySelectorAll('#enhanced > .enhanced-category').length;
                        const navItems = document.querySelectorAll('[data-enhanced-item]').length;
                        return pages === 1 && categories === 9 && navItems === 9
                            ? { pages, categories, navItems }
                            : null;
                    })()`,
                });
                return r.result;
            }, "clean re-mounted Enhanced settings", 10000);

            // Click a toggle once and confirm it flips exactly once (not twice from double-binding)
            const before = (await api("POST", "/eval", {
                code: `document.getElementById('closeToTray')?.classList.contains('checked')`,
            })).result;
            await api("POST", "/eval", {
                code: `document.getElementById('closeToTray')?.click(); true;`,
            });
            await sleep(150);
            const after = (await api("POST", "/eval", {
                code: `document.getElementById('closeToTray')?.classList.contains('checked')`,
            })).result;
            assert.notEqual(before, after, "Toggle should flip once on click (not double-bound)");
            // Flip back
            await api("POST", "/eval", {
                code: `document.getElementById('closeToTray')?.click(); true;`,
            });

            return `pages=${counts.pages}, categories=${counts.categories}, nav=${counts.navItems}, single-click toggle ok`;
        });

        await runStep("3. Themes tab renders Default + installed theme cards cleanly", async () => {
            await api("POST", "/navigate", { hash: "#/settings/enhanced/themes" });
            const info = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const cat = document.querySelector('#enhanced > .enhanced-category[data-category="themes"]');
                        if (!cat) return null;
                        const hasDefault = Boolean(cat.querySelector('[data-theme-file="Default"]'));
                        const cards = cat.querySelectorAll('.enhanced-mod-card').length;
                        const hasApplied = Boolean(cat.querySelector('.enhanced-action-btn.disabled'));
                        return hasDefault ? { cards, hasApplied } : null;
                    })()`,
                });
                return r.result;
            }, "Themes category content", 8000);

            await sleep(250);
            await api("POST", "/screenshot", { path: path.join(screenshotsDir, "05-settings-themes.png") });
            return `${info.cards} theme cards, appliedBtn=${info.hasApplied}`;
        });

        await runStep("4. Plugins tab & Plugin Settings Modal (unified modal)", async () => {
            await api("POST", "/navigate", { hash: "#/settings/enhanced/plugins" });
            const info = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const cat = document.querySelector('#enhanced > .enhanced-category[data-category="plugins"]');
                        if (!cat) return null;
                        const cards = cat.querySelectorAll('.enhanced-mod-card').length;
                        const gears = Array.from(cat.querySelectorAll('[id$="-settings"]'))
                            .filter(el => window.getComputedStyle(el).display !== 'none')
                            .map(el => el.id);
                        return cards > 0 ? { cards, visibleGears: gears } : null;
                    })()`,
                });
                return r.result;
            }, "Plugins category content", 8000);

            let modalDetail = "no plugin with settings schema";
            if (info.visibleGears.length > 0) {
                const gearId = info.visibleGears[0];
                await api("POST", "/eval", {
                    code: `document.getElementById(${JSON.stringify(gearId)})?.click(); true;`,
                });
                const modalInfo = await waitFor(async () => {
                    const r = await api("POST", "/eval", {
                        code: `(() => {
                            const dlg = document.querySelector('.enhanced-modal-dialog');
                            if (!dlg) return null;
                            const controls = dlg.querySelectorAll('.plugin-setting-toggle, .plugin-setting-input, .enhanced-option').length;
                            return { id: dlg.closest('.enhanced-modal-backdrop')?.id || dlg.id, controls };
                        })()`,
                    });
                    return r.result;
                }, "Plugin settings modal to open", 5000);

                await sleep(200);
                await api("POST", "/screenshot", { path: path.join(screenshotsDir, "06-plugin-settings-modal.png") });
                await api("POST", "/keys", { keyCode: "Escape" });
                await waitFor(async () => {
                    const r = await api("POST", "/eval", { code: `!document.querySelector('.enhanced-modal-dialog')` });
                    return r.result === true;
                }, "Plugin settings modal to close on Escape", 5000);
                modalDetail = `opened ${gearId} (${modalInfo.controls} setting controls) & closed via Escape`;
            }

            return `${info.cards} plugin cards; ${modalDetail}`;
        });

        await runStep("5. Marketplace tab loads registry cards & search filter works", async () => {
            await api("POST", "/navigate", { hash: "#/settings/enhanced/marketplace" });
            const initial = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const cards = document.querySelectorAll('#mods-list .enhanced-mod-card').length;
                        const input = document.getElementById('marketplace-search-input');
                        const name = document.querySelector('#mods-list .enhanced-mod-name')?.textContent;
                        return cards > 5 && input && name ? { cards, name } : null;
                    })()`,
                });
                return r.result;
            }, "Marketplace registry cards to load", 20000, 300);

            await sleep(250);
            await api("POST", "/screenshot", { path: path.join(screenshotsDir, "07-settings-marketplace.png") });

            // Filter by the name of the first card
            await api("POST", "/eval", {
                code: `(() => {
                    const input = document.getElementById('marketplace-search-input');
                    input.value = ${JSON.stringify(initial.name)};
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    return true;
                })()`,
            });
            const filtered = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const visible = Array.from(document.querySelectorAll('#mods-list .enhanced-mod-card'))
                            .filter(el => window.getComputedStyle(el).display !== 'none').length;
                        return visible > 0 && visible < ${initial.cards} ? visible : null;
                    })()`,
                });
                return r.result;
            }, "Marketplace search to narrow results", 5000);

            return `${initial.cards} registry cards loaded, search("${initial.name}") -> ${filtered}`;
        });

        await runStep("6. Enhanced selects, Subtitle Font combobox & Settings Search jump", async () => {
            await api("POST", "/navigate", { hash: "#/settings/enhanced/player" });
            const selectInfo = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const ar = document.getElementById('aspectratioSelect');
                        const subFont = document.getElementById('subfontInput');
                        if (!ar || !subFont) return null;
                        return {
                            arOptions: ar.options ? ar.options.length : 0,
                            arValue: ar.value,
                            hasSubFont: Boolean(subFont),
                        };
                    })()`,
                });
                return r.result;
            }, "Player settings selects", 8000);

            assert.ok(selectInfo.arOptions >= 4, `Expected >=4 aspect ratio options, got ${selectInfo.arOptions}`);

            // Focus subtitle font combobox -> verify portal dropdown opens with font options, then close
            await api("POST", "/eval", {
                code: `document.getElementById('subfontInput')?.focus(); document.getElementById('subfontInput')?.click(); true;`,
            });
            const fontItems = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const dd = document.getElementById('subfontDropdown');
                        if (!dd) return null;
                        const count = dd.querySelectorAll('[role="option"], .enhanced-font-item').length;
                        return count > 0 ? count : null;
                    })()`,
                });
                return r.result;
            }, "Subtitle font dropdown options", 5000);
            await api("POST", "/keys", { keyCode: "Escape" });

            // Test Settings Search: type "Aspect Ratio" into Stremio's native settings search input
            const searchResult = await api("POST", "/eval", {
                code: `(() => {
                    const inputs = Array.from(document.querySelectorAll('input[type="search"], input[placeholder*="Search" i]'))
                        .filter(el => !el.closest('#enhanced'));
                    const input = inputs[0];
                    if (!input) return { foundInput: false };
                    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                    setter.call(input, 'Aspect Ratio');
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    return { foundInput: true };
                })()`,
            });

            let searchDetail = "native search input not found";
            if (searchResult.result?.foundInput) {
                const hitCount = await waitFor(async () => {
                    const r = await api("POST", "/eval", {
                        code: `document.querySelectorAll('[data-enhanced-search-result="true"]').length`,
                    });
                    return r.result > 0 ? r.result : null;
                }, "Enhanced settings search results", 5000);

                await api("POST", "/eval", {
                    code: `document.querySelector('[data-enhanced-search-result="true"]')?.click(); true;`,
                });
                await waitFor(async () => {
                    const r = await api("POST", "/eval", {
                        code: `Boolean(document.querySelector('.enhanced-search-hit'))`,
                    });
                    return r.result === true;
                }, "search hit highlight after clicking result", 5000);
                searchDetail = `search("Aspect Ratio") -> ${hitCount} hits, jump+highlight ok`;
            }

            return `arOptions=${selectInfo.arOptions}, subFontItems=${fontItems}, ${searchDetail}`;
        });

        await runStep("7. TV Series Discord RPC (Exploring -> Watching S1 E1 -> Paused in S1 E1) & chapters check", async () => {
            await api("POST", "/clear-logs");
            await api("POST", "/preload-action", { action: "startDiscordTracker" });
            // Breaking Bad S1E1 (tt0903747:1:1)
            await api("POST", "/navigate", { hash: "#/detail/series/tt0903747/tt0903747%3A1%3A1" });

            await waitFor(async () => {
                const s = await api("GET", "/state");
                return s.discordActivities.find(
                    (e) => e.activity?.state === "Exploring" && /Breaking Bad/i.test(String(e.activity?.details || ""))
                );
            }, "Exploring Breaking Bad activity", 15000);

            // Pick a direct stream for Breaking Bad S1E1
            await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(async () => {
                        const core = window.__permanentCore;
                        if (!core || typeof core.getState !== 'function') return null;
                        const md = await core.getState('meta_details');
                        const groups = Array.isArray(md?.streams) ? md.streams : [];
                        const streams = [];
                        for (const g of groups) {
                            const list = g?.content?.type === 'Ready' && Array.isArray(g.content.content) ? g.content.content : [];
                            for (const s of list) {
                                if (s?.deepLinks?.player) {
                                    streams.push({
                                        title: String(s.title || s.description || s.name || ''),
                                        hasDirectUrl: typeof s.url === 'string' && /^https?:\\/\\//i.test(s.url),
                                        playerHref: s.deepLinks.player,
                                    });
                                }
                            }
                        }
                        if (streams.length === 0) return null;
                        streams.sort((a, b) => (b.hasDirectUrl ? 100 : 0) - (a.hasDirectUrl ? 100 : 0));
                        window.location.hash = streams[0].playerHref;
                        return streams.length;
                    })()`,
                });
                return r.result;
            }, "Breaking Bad S1E1 streams", 25000, 500);

            // Wait for MPV playback
            await waitFor(async () => {
                const r = await api("POST", "/preload-action", { action: "getMpvState" });
                return r.result && r.result.path && r.result.duration > 30 && r.result.timePos > 0.2 ? r.result : null;
            }, "Breaking Bad S1E1 playback in MPV", 45000, 400);

            const watching = await waitFor(async () => {
                const s = await api("GET", "/state");
                return s.discordActivities.find(
                    (e) => /Watching S1 E1/i.test(String(e.activity?.state || "")) && /Breaking Bad/i.test(String(e.activity?.details || ""))
                );
            }, "Discord Watching S1 E1 activity", 10000);

            // Pause and check "Paused at HH:MM:SS in S1 E1"
            await api("POST", "/clear-logs");
            await api("POST", "/eval", {
                code: `window.ipc.postMessage(JSON.stringify({ type: 6, args: ['mpv-set-prop', ['pause', true]] })); true;`,
            });
            const paused = await waitFor(async () => {
                const s = await api("GET", "/state");
                return s.discordActivities.find((e) => /Paused at \d{2}:\d{2}.*in S1 E1/i.test(String(e.activity?.state || "")));
            }, "Discord Paused in S1 E1 activity", 6000);

            const chapters = (await api("POST", "/preload-action", { action: "getChapters" })).result || [];
            let chapNote = `chapters=${chapters.length}`;
            if (chapters.length > 0) {
                await api("POST", "/mouse", { type: "mouseMove", x: 500, y: 400 });
                await sleep(300);
                const ticks = await api("POST", "/eval", {
                    code: `document.querySelectorAll('#stremio-enhanced-chapter-overlay .stremio-enhanced-chapter-tick').length`,
                });
                assert.ok(ticks.result > 0, "Expected chapter ticks rendered");
                await api("POST", "/keys", { keyCode: "Right", modifiers: ["alt"] });
                await waitFor(async () => {
                    const r = await api("POST", "/eval", {
                        code: `Boolean(document.querySelector('[class*="toasts-container-"]')?.textContent?.includes('Chapter'))`,
                    });
                    return r.result === true;
                }, "Chapter jump toast", 5000);
                chapNote = `chapters=${chapters.length} (${ticks.result} ticks + Alt+Right toast ok)`;
            }

            const finalState = await api("GET", "/state");
            assert.equal(finalState.consoleErrors.length, 0, `Unexpected console errors: ${JSON.stringify(finalState.consoleErrors)}`);

            return `watching="${watching.activity.state}", paused="${paused.activity.state}", ${chapNote}, consoleErrors=0`;
        });

        console.log("\n[E2E] ALL UI & SERIES COVERAGE TESTS PASSED!");
    } finally {
        await session.close();
    }
}

main().catch((err) => {
    console.error("\n[E2E] FAILED:", err);
    process.exit(1);
});
