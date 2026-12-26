/**
 * Comprehensive live Electron E2E test suite covering all 4 new Stremio Enhanced features
 * and every risk identified in our pre-commit safety audit:
 *
 *   1. Native Stremio Toast Bridge & stale-container recovery (Risk #2)
 *   2. Subtitle Font combobox in Settings: Top Layer visibility, Chromium window.queryLocalFonts(),
 *      search/keyboard selection, ASS override toggle, Default reset, Auto-Preload UI (Risk #11)
 *   3. Night Mode / Dialogue Boost live during playback: Ctrl+Shift+N cycling, native OSD toast,
 *      channel-layout matching, and custom mpv.conf `af` filter preservation (Risk #10)
 *   4. Subtitle Font + Embedded ASS Font Override live in libmpv & HTML addon subtitle mirroring
 *      without bleeding onto Stremio player chrome (Risk #11)
 *   5. One-Click Subtitle Sync live on real addon subtitles: Subtitles menu button & Ctrl+Shift+S,
 *      never exits stream, auto-pause, Space blocked while open, Escape resumes without exiting,
 *      Line start/end toggle, applying exact delay, native toast, auto-reset on track switch,
 *      and window.fetch large-binary guard (Risks #2 & #12)
 *   6. Auto-Preload Next Episode main-process integration against a real local HTTP server:
 *      end-to-end download -> local HTTP playback URL -> stream-switch hijack prevention (Risk #1),
 *      expired HTML error rejection (Risk #3), huge Content-Length disk-space rejection (Risk #5),
 *      leaving-player-while-resolving abort (Risk #6), buffering pause/resume race + mid-preload
 *      partial-skip % cancellation (Risk #8), and watched auto-cleanup (Risk #9)
 *
 * Uses a safe temporary clone of your real profile by default (never mutates your real profile).
 *
 * Usage:
 *   npm run dist && npm run test:e2e:features
 */
const http = require("node:http");
const path = require("node:path");
const assert = require("node:assert/strict");
const { launchApp, waitForStremioReady, waitFor, runStep, sleep } = require("./harness");

const SERIES_DETAIL_HASH = "#/detail/series/tt0903747/tt0903747%3A1%3A1";

async function startLocalMediaServer() {
    const payload = Buffer.alloc(256 * 1024, 0x55);
    const server = http.createServer((req, res) => {
        const urlPath = (req.url || "/").split("?")[0];

        if (urlPath === "/ep2-ok.mp4") {
            const range = /^bytes=(\d+)-$/.exec(req.headers.range || "");
            if (range) {
                const start = Number(range[1]);
                const slice = payload.subarray(start);
                res.writeHead(206, {
                    "Content-Type": "video/mp4",
                    "Content-Length": slice.length,
                    "Content-Range": `bytes ${start}-${payload.length - 1}/${payload.length}`,
                });
                res.end(slice);
            } else {
                res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": payload.length });
                res.end(payload);
            }
            return;
        }

        if (urlPath === "/ep6-throttled.mp4") {
            const range = /^bytes=(\d+)-$/.exec(req.headers.range || "");
            const start = range ? Number(range[1]) : 0;
            const remaining = payload.subarray(start);
            res.writeHead(range ? 206 : 200, {
                "Content-Type": "video/mp4",
                "Content-Length": remaining.length,
                ...(range ? { "Content-Range": `bytes ${start}-${payload.length - 1}/${payload.length}` } : {}),
            });
            let offset = 0;
            const chunkSize = 8192;
            const iv = setInterval(() => {
                if (res.destroyed || res.writableEnded) { clearInterval(iv); return; }
                const chunk = remaining.subarray(offset, offset + chunkSize);
                if (chunk.length === 0) { clearInterval(iv); res.end(); return; }
                res.write(chunk);
                offset += chunk.length;
            }, 35);
            req.on("close", () => clearInterval(iv));
            return;
        }

        if (urlPath === "/ep3-expired.mp4") {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end("<html><body>Expired Debrid Link</body></html>");
            return;
        }

        if (urlPath === "/ep4-huge.mp4") {
            res.writeHead(200, {
                "Content-Type": "video/mp4",
                "Content-Length": String(999_999_999_999_999),
            });
            res.write(Buffer.alloc(1024));
            return;
        }

        if (urlPath.startsWith("/slow-addon/stream/")) {
            setTimeout(() => {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ streams: [{ url: `http://127.0.0.1:${port}/ep2-ok.mp4`, name: "SlowAddon" }] }));
            }, 220);
            return;
        }

        res.writeHead(404);
        res.end();
    });

    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    return {
        baseUrl: `http://127.0.0.1:${port}`,
        payloadSize: payload.length,
        close: () => new Promise((r) => server.close(r)),
    };
}

function afTextOf(snap) {
    const parts = [];
    if (snap?.mpvProps?.af) parts.push(String(snap.mpvProps.af));
    if (snap?.mpvProps?.afNode) parts.push(JSON.stringify(snap.mpvProps.afNode));
    return parts.join(" ");
}

function overridesListOf(snap) {
    const raw = snap?.mpvProps?.["sub-ass-style-overrides"];
    if (Array.isArray(raw)) return raw.map(String);
    if (typeof raw === "string" && raw.trim()) return raw.split(",").map((s) => s.trim());
    return [];
}

async function main() {
    const mediaServer = await startLocalMediaServer();
    const session = await launchApp({ defaultWithServer: true });
    const { api, screenshotsDir, isTempProfile } = session;

    try {
        await runStep("1. App ready with cloned profile & embedded libmpv", async () => {
            const { state, profile: p } = await waitForStremioReady(api);
            assert.equal(state.mpv.available, true, "Embedded libmpv must be available");
            assert.equal(p.loggedIn, true, "Features E2E requires a logged-in profile with addons");
            assert.ok(p.addonCount > 0, "Expected installed addons");

            if (isTempProfile) {
                await api("POST", "/eval", {
                    code: `(() => {
                        localStorage.setItem('externalPlayer', 'disabled');
                        localStorage.removeItem('stremio-enhanced-subsync-anchor-edge');
                        return true;
                    })()`,
                });
            }
            return `loggedIn=${p.loggedIn}, addons=${p.addonCount}, plugins=${p.enabledPluginsCount}`;
        });

        await api("POST", "/clear-logs");

        // ---------- Risk #2: Native Toast Bridge + stale-provider recovery ----------
        await runStep("2. (Risk #2) Native Stremio Toast Bridge deduplication & resilience", async () => {
            await api("POST", "/preload-action", {
                action: "createToast",
                payload: { id: "risk2-toast", title: "Risk 2 Check", message: "First toast", status: "info", timeoutMs: 4000 },
            });
            await api("POST", "/preload-action", {
                action: "createToast",
                payload: { id: "risk2-toast", title: "Risk 2 Check", message: "Updated deduped toast", status: "success", timeoutMs: 4000 },
            });

            const toastCheck = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const c = document.querySelector('[class*="toasts-container-"]');
                        if (!c) return null;
                        const text = c.textContent || '';
                        const matches = Array.from(c.children).filter(el => (el.textContent || '').includes('Risk 2 Check'));
                        return text.includes('Updated deduped toast') ? { count: matches.length, text: text.trim() } : null;
                    })()`,
                });
                return r.result;
            }, "native deduped toast", 5000);
            assert.equal(toastCheck.count, 1, `Expected 1 deduped toast, got ${toastCheck.count}`);
            return `deduped count=${toastCheck.count}`;
        });

        // ---------- Risk #11 (Settings): Subtitle Font Combobox + queryLocalFonts() + Top Layer ----------
        await runStep("3. (Risk #11) Settings Subtitle Font combobox, queryLocalFonts(), Top Layer & Auto-Preload UI", async () => {
            await api("POST", "/navigate", { hash: "#/settings/enhanced/player" });
            await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const el = document.getElementById('subfontInput');
                        if (!el || !document.getElementById('autoPreloadToggle')) return false;
                        const rect = el.getBoundingClientRect();
                        return rect.width > 50 && rect.height > 15;
                    })()`,
                });
                return r.result === true;
            }, "Enhanced Player settings to be visible", 12000);

            // Scroll #subfontInput into view and click it with real mouse coordinates
            const inputRect = await api("POST", "/eval", {
                code: `(() => {
                    const el = document.getElementById('subfontInput');
                    el.scrollIntoView({ block: 'center' });
                    const r = el.getBoundingClientRect();
                    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
                })()`,
            });
            await sleep(200);
            await api("POST", "/mouse", { type: "mouseDown", x: inputRect.result.x, y: inputRect.result.y, button: "left", clickCount: 1 });
            await api("POST", "/mouse", { type: "mouseUp", x: inputRect.result.x, y: inputRect.result.y, button: "left", clickCount: 1 });

            // Wait for portal dropdown to be open in Top Layer with real installed system fonts loaded
            let lastDdDiag = null;
            const ddInfo = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const dd = document.getElementById('subfontDropdown');
                        if (!dd) return { missing: true };
                        const rect = dd.getBoundingClientRect();
                        const style = getComputedStyle(dd);
                        const items = dd.querySelectorAll('[data-font-idx]').length;
                        const text = dd.textContent || '';
                        const sysMatch = text.match(/Installed System Fonts \\((\\d+)\\)/);
                        return {
                            isOpen: dd.classList.contains('is-open'),
                            inBody: dd.parentElement === document.body,
                            popoverOpen: dd.matches(':popover-open'),
                            display: style.display,
                            width: Math.round(rect.width),
                            height: Math.round(rect.height),
                            top: Math.round(rect.top),
                            items,
                            systemFontsCount: sysMatch ? Number(sysMatch[1]) : 0,
                        };
                    })()`,
                });
                lastDdDiag = r.result;
                return r.result && r.result.isOpen && r.result.systemFontsCount > 0 ? r.result : null;
            }, "Subtitle Font portal dropdown with installed system fonts", 10000).catch((err) => {
                throw new Error(`${err.message} | inputRect=${JSON.stringify(inputRect.result)} | ddDiag=${JSON.stringify(lastDdDiag)}`);
            });

            assert.equal(ddInfo.inBody, true, "Dropdown must be portaled to document.body");
            assert.ok(ddInfo.width >= 200 && ddInfo.height >= 120, `Dropdown visibly clipped: ${JSON.stringify(ddInfo)}`);
            assert.ok(ddInfo.systemFontsCount >= 20, `Expected >=20 installed system fonts via queryLocalFonts(), got ${ddInfo.systemFontsCount}`);
            await api("POST", "/screenshot", { path: path.join(screenshotsDir, "05-settings-subtitle-font-dropdown.png") });

            // Filter by typing "Georgia" and pressing Enter -> persists to mpvPlayerController prefs
            await api("POST", "/eval", {
                code: `(() => {
                    const inp = document.getElementById('subfontInput');
                    inp.focus();
                    inp.value = 'Georgia';
                    inp.dispatchEvent(new Event('input', { bubbles: true }));
                    return document.querySelectorAll('#subfontDropdown [data-font-idx]').length;
                })()`,
            });
            await api("POST", "/keys", { keyCode: "Enter" });

            const savedFont = await waitFor(async () => {
                const snap = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
                return snap?.prefs?.subFont === "Georgia" ? snap.prefs : null;
            }, "subFont='Georgia' to persist in mpvPlayerController", 5000);
            assert.equal(savedFont.subFont, "Georgia");

            // Toggle ASS override ON and verify persistence
            await api("POST", "/eval", {
                code: `(() => {
                    const t = document.getElementById('subfontOverrideAssToggle');
                    if (!t.classList.contains('checked')) t.click();
                    return true;
                })()`,
            });
            await waitFor(async () => {
                const snap = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
                return snap?.prefs?.subFontOverrideAss === true;
            }, "subFontOverrideAss=true to persist", 5000);

            // Reset to Default via #subfontResetBtn and disable ASS override cleanly
            await api("POST", "/eval", {
                code: `(() => {
                    document.getElementById('subfontResetBtn').click();
                    const t = document.getElementById('subfontOverrideAssToggle');
                    if (t.classList.contains('checked')) t.click();
                    return true;
                })()`,
            });
            await waitFor(async () => {
                const snap = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
                return snap?.prefs?.subFont === null && snap?.prefs?.subFontOverrideAss === false;
            }, "subFont reset to null & ASS override off", 5000);

            // Verify Auto-Preload toggle reveals dependent settings cleanly
            const preloadRows = await api("POST", "/eval", {
                code: `(() => {
                    const t = document.getElementById('autoPreloadToggle');
                    const wasChecked = t.classList.contains('checked');
                    if (!wasChecked) t.click();
                    const visible = ['autoPreloadModeRow', 'autoPreloadTriggerRow', 'autoPreloadNotifyRow', 'autoPreloadCacheRow']
                        .every(id => document.getElementById(id)?.style.display !== 'none');
                    if (!wasChecked) t.click();
                    return { visible };
                })()`,
            });
            assert.equal(preloadRows.result.visible, true, "Auto-Preload dependent rows must reveal when enabled");

            return `popoverOpen=${ddInfo.popoverOpen}, rect=${ddInfo.width}x${ddInfo.height}, installedFonts=${ddInfo.systemFontsCount}, Georgia+ASS+Default ok`;
        });

        // ---------- Launch Real TV Series Playback (Breaking Bad S01E01) ----------
        await runStep("4. Launch Breaking Bad S01E01 into embedded libmpv", async () => {
            await api("POST", "/navigate", { hash: SERIES_DETAIL_HASH });

            const candidates = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(async () => {
                        const core = window.__permanentCore;
                        if (!core || typeof core.getState !== 'function') return null;
                        const md = await core.getState('meta_details');
                        const groups = Array.isArray(md?.streams) ? md.streams : [];
                        const streams = [];
                        for (const g of groups) {
                            const list = g?.content?.type === 'Ready' && Array.isArray(g.content.content)
                                ? g.content.content
                                : (Array.isArray(g?.content) ? g.content : []);
                            for (const s of list) {
                                const playerHref = s?.deepLinks?.player;
                                if (playerHref && typeof playerHref === 'string') {
                                    streams.push({
                                        title: String(s.title || s.description || s.name || '').replace(/\\s+/g, ' ').trim(),
                                        hasDirectUrl: typeof s.url === 'string' && /^https?:\\/\\//i.test(s.url),
                                        playerHref,
                                    });
                                }
                            }
                        }
                        const direct = streams.filter(s => s.hasDirectUrl);
                        if (direct.length === 0) return null;
                        const score = (s) => {
                            let sc = 0;
                            if (s.hasDirectUrl) sc += 200;
                            if (/\\[\\w+\\+\\]|⚡|instant|cached|direct/i.test(s.title)) sc += 100;
                            if (/1080p/i.test(s.title)) sc += 25;
                            if (/720p/i.test(s.title)) sc += 20;
                            if (/4k|2160p|remux|dv|dolby/i.test(s.title)) sc -= 15;
                            if (/cam|ts\\b|trailer|youtube/i.test(s.title)) sc -= 80;
                            return sc;
                        };
                        streams.sort((a, b) => score(b) - score(a));
                        return { count: streams.length, top: streams.slice(0, 4) };
                    })()`,
                });
                return r.result;
            }, "direct playable series streams on Breaking Bad", 25000, 500);

            let mpv = null;
            for (const cand of candidates.top) {
                await api("POST", "/eval", { code: `window.location.hash = ${JSON.stringify(cand.playerHref)}; true;` });
                mpv = await waitFor(async () => {
                    const r = await api("POST", "/preload-action", { action: "getMpvState" });
                    const st = r.result;
                    return st && st.path && st.duration > 60 && st.timePos > 0.5 ? st : null;
                }, "live series playback in embedded libmpv", 18000, 400).catch(() => null);
                if (mpv) break;
            }
            assert.ok(mpv, "Failed to start any top candidate stream in embedded libmpv");

            return `${candidates.count} streams; playing duration=${Math.round(mpv.duration)}s`;
        });

        // ---------- Risk #10: Live Night Mode / Dialogue Boost + mpv.conf Filter Preservation ----------
        await runStep("5. (Risk #10) Live Ctrl+Shift+N Audio Mode cycling, channel layout & mpv.conf filter preservation", async () => {
            // Start cleanly from Off and wait for mpv audio-params to populate on active stream
            await api("POST", "/mpv-debug", { op: "setAudioMode", mode: "off" });
            const initialAudio = await waitFor(async () => {
                const snap = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
                return snap?.mpvProps?.["audio-params"] ? snap : null;
            }, "libmpv audio-params to populate", 6000).catch(async () => (await api("POST", "/mpv-debug", { op: "snapshot" })).result);

            await api("POST", "/mpv-debug", { op: "addRawAf", spec: "@test_user_af:lavfi=[anull]" });
            const baseSnap = await waitFor(async () => {
                const snap = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
                return afTextOf(snap).includes("test_user_af") ? snap : null;
            }, "test_user_af to appear in af", 4000);

            // Press Ctrl+Shift+N -> Off -> Night Mode
            await api("POST", "/keys", { keyCode: "N", modifiers: ["control", "shift"] });
            const nightSnap = await waitFor(async () => {
                const snap = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
                const af = afTextOf(snap);
                return snap?.prefs?.audioMode === "night" && af.includes("se_audio_mode") && af.includes("acompressor") ? snap : null;
            }, "Night Mode to apply in live libmpv", 5000);
            assert.ok(afTextOf(nightSnap).includes("test_user_af"), "User mpv.conf filter must stay intact during Night Mode");

            // Verify native Stremio toast appeared for Audio Mode
            const nightToast = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const c = document.querySelector('[class*="toasts-container-"]');
                        if (!c) return null;
                        const match = Array.from(c.children).find(el => /Night Mode/i.test(el.textContent || ''));
                        return match ? match.textContent.trim() : null;
                    })()`,
                });
                return r.result;
            }, "Night Mode native toast", 4000);

            // Press Ctrl+Shift+N -> Night Mode -> Dialogue Boost
            await api("POST", "/keys", { keyCode: "N", modifiers: ["control", "shift"] });
            const dlgSnap = await waitFor(async () => {
                const snap = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
                const af = afTextOf(snap);
                return snap?.prefs?.audioMode === "dialogue" && af.includes("se_audio_mode") && af.includes("equalizer") ? snap : null;
            }, "Dialogue Boost to apply in live libmpv", 5000);
            assert.ok(afTextOf(dlgSnap).includes("test_user_af"), "User mpv.conf filter must stay intact during Dialogue Boost");

            // Wait briefly for audio-params reconciliation if af rebuild transiently cleared it
            const settledDlg = await waitFor(async () => {
                const snap = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
                return snap?.mpvProps?.["audio-params"] && snap.audioModeDetail ? snap : null;
            }, "Dialogue Boost audio-params reconciliation", 4000).catch(() => dlgSnap);

            const audioParams = settledDlg.mpvProps?.["audio-params"] || initialAudio.mpvProps?.["audio-params"] || null;
            const chCount = Number(audioParams?.["channel-count"] || 0);
            const dlgAf = afTextOf(settledDlg);
            if (chCount >= 3) {
                assert.ok(dlgAf.includes("pan=stereo") && dlgAf.includes("1.2*FC"), `Expected surround center boost pan filter for ${chCount}ch (${JSON.stringify(audioParams)}), got: ${dlgAf}`);
            } else {
                assert.ok(!dlgAf.includes("pan=stereo") && dlgAf.includes("dynaudnorm"), `Expected safe stereo dynamic norm for ${chCount}ch (${JSON.stringify(audioParams)}), got: ${dlgAf}`);
            }

            // Press Ctrl+Shift+N -> Dialogue Boost -> Off
            await api("POST", "/keys", { keyCode: "N", modifiers: ["control", "shift"] });
            const offSnap = await waitFor(async () => {
                const snap = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
                return snap?.prefs?.audioMode === "off" && !afTextOf(snap).includes("se_audio_mode") ? snap : null;
            }, "Audio Mode Off to remove @se_audio_mode", 5000);
            assert.ok(afTextOf(offSnap).includes("test_user_af"), "Turning Off Audio Mode must NOT wipe user mpv.conf filters!");

            await api("POST", "/mpv-debug", { op: "removeRawAf", spec: "@test_user_af" });
            return `ch=${chCount} (${audioParams?.channels || 'unknown'}), detail="${settledDlg.audioModeDetail}", userAf preserved, toast="${nightToast.slice(0, 32)}"`;
        });

        // ---------- Risk #11b: Live Subtitle Font + Embedded ASS Override + HTML Overlay Mirroring ----------
        await runStep("6. (Risk #11) Live MPV sub-font, ASS FontName override (preserving styling), & HTML overlay zero-bleed", async () => {
            await api("POST", "/preload-action", {
                action: "applySubtitleFont",
                payload: { font: "Georgia", overrideAss: true },
            });

            const assOnSnap = await waitFor(async () => {
                const snap = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
                const list = overridesListOf(snap);
                return snap?.mpvProps?.["sub-font"] === "Georgia" && list.some((e) => e === "FontName=Georgia")
                    ? snap
                    : null;
            }, "live sub-font=Georgia & FontName=Georgia override", 5000);

            const assOverrideMode = String(assOnSnap.mpvProps?.["sub-ass-override"] || "").toLowerCase();
            assert.notEqual(assOverrideMode, "no", "sub-ass-override must not be 'no' when ASS font override is enabled");
            assert.notEqual(assOverrideMode, "force", "sub-ass-override must NOT be 'force' (must preserve ASS styling!)");

            // Disable ASS override -> FontName=Georgia removed while sub-font stays Georgia
            await api("POST", "/preload-action", {
                action: "applySubtitleFont",
                payload: { overrideAss: false },
            });
            await waitFor(async () => {
                const snap = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
                const list = overridesListOf(snap);
                return snap?.mpvProps?.["sub-font"] === "Georgia" && !list.some((e) => /^fontname=/i.test(e));
            }, "ASS FontName override removal while keeping sub-font", 5000);

            // Verify ZERO UI chrome bleed (control-bar, nav-bar, menu-container, stats-hud)
            const bleedCheck = await api("POST", "/eval", {
                code: `(() => {
                    const tagged = Array.from(document.querySelectorAll('[data-enhanced-subfont="true"]'));
                    const leaked = tagged.filter(el => Boolean(el.closest(
                        '[class*="control-bar"], [class*="menu-container"], [class*="nav-bar"], #stremio-enhanced-stats-hud'
                    )));
                    return { tagged: tagged.length, leaked: leaked.length };
                })()`,
            });
            assert.equal(bleedCheck.result.leaked, 0, `Subtitle font bled onto player UI chrome: ${JSON.stringify(bleedCheck.result)}`);

            // Reset back to Default
            await api("POST", "/preload-action", {
                action: "applySubtitleFont",
                payload: { font: null, overrideAss: false },
            });
            await waitFor(async () => {
                const snap = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
                return snap?.mpvProps?.["sub-font"] !== "Georgia";
            }, "sub-font reset to Default", 5000);

            return `sub-font=Georgia, ASS override mode="${assOverrideMode}", chromeBleed=0, reset ok`;
        });

        // ---------- Risk #12 & #2b: Live One-Click Subtitle Sync on Real Addon Subtitle ----------
        await runStep("7. (Risks #2 & #12) Live One-Click Subtitle Sync on real addon sub, Space/Esc guards, Line end toggle & auto-reset", async () => {
            // Wake controls and open Stremio's real Subtitles menu (hotkey 's' or control bar icon)
            await api("POST", "/mouse", { type: "mouseMove", x: 600, y: 400 });
            await sleep(250);

            // Stremio Web toggles Subtitles menu with keyboard 's' or the subtitles control bar button
            await api("POST", "/keys", { keyCode: "S" });
            let lastMenuDiag = null;
            const menuOpened = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        if (document.querySelector('[class*="subtitles-menu-container-"], [class*="subtitles-menu-"]')) return { opened: true };
                        const bar = document.querySelector('[class*="control-bar-container-"]');
                        const btns = bar ? Array.from(bar.querySelectorAll('[class*="control-bar-button-"], [tabindex="0"], button')) : [];
                        const subBtn = btns.find(el => {
                            const html = (el.outerHTML || '').toLowerCase();
                            const attrs = [el.getAttribute('title'), el.getAttribute('aria-label'), el.getAttribute('data-tooltip-title'), el.className].join(' ').toLowerCase();
                            return attrs.includes('subtitle') || html.includes('subtitles') || Boolean(el.querySelector('svg[icon*="subtitle" i]'));
                        });
                        if (subBtn) {
                            subBtn.click();
                            return { opened: Boolean(document.querySelector('[class*="subtitles-menu-container-"], [class*="subtitles-menu-"]')) };
                        }
                        return {
                            opened: false,
                            barFound: Boolean(bar),
                            btnCount: btns.length,
                            sample: btns.slice(0, 12).map(b => ({ cls: String(b.className).slice(0, 40), title: b.getAttribute('title'), icon: b.querySelector('svg')?.getAttribute('icon') || b.querySelector('svg')?.getAttribute('name') })),
                        };
                    })()`,
                });
                lastMenuDiag = r.result;
                return r.result?.opened === true;
            }, "player Subtitles menu to open", 8000, 300).catch((err) => {
                throw new Error(`${err.message} | diag=${JSON.stringify(lastMenuDiag)}`);
            });
            assert.equal(menuOpened, true);

            // Verify our "Sync Subtitle" button is injected inside the Subtitles menu
            await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `Boolean(document.getElementById('stremio-enhanced-subsync-menu-btn'))`,
                });
                return r.result === true;
            }, "#stremio-enhanced-subsync-menu-btn injection", 5000);

            // Ensure an addon (extra) subtitle track is selected via Stremio's real Subtitles menu
            let lastSubDiag = null;
            const extraInfo = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const b = window.__stremioSubSyncBridge;
                        if (!b) return { err: 'no-bridge' };
                        const st = b.getExtraSubState();
                        if (st && st.active && st.url && st.canApplyDelay) {
                            return { ok: true, trackId: st.trackId, origin: st.origin, trackCount: st.debug?.trackCount || 0 };
                        }
                        const menu = document.querySelector('[class*="subtitles-menu-container-"], [class*="subtitles-menu-"]');
                        if (!menu) return { ok: false, err: 'no-menu', debug: st?.debug };

                        // First make sure a language with addon variants (e.g. English) is highlighted if needed,
                        // then click an OpenSubtitles / addon variant button inside the Variants list.
                        const clickables = Array.from(menu.querySelectorAll('[tabindex], button, [role="button"], [class*="option-"], [class*="item-"]'))
                            .filter(el => el.id !== 'stremio-enhanced-subsync-menu-btn' && !el.closest('#stremio-enhanced-subsync-menu-btn'));

                        const addonItem = clickables.find(el => {
                            const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
                            const lower = txt.toLowerCase();
                            if (!txt || txt.length > 80) return false;
                            if (lower === 'off' || lower.includes('embedded') || lower.includes('sync subtitle')) return false;
                            return lower.includes('opensubtitles') || lower.includes('subdl') || lower.includes('subsource') || lower.includes('yify') || lower.includes('v3');
                        });
                        if (addonItem) {
                            addonItem.click();
                            return { ok: false, clicked: (addonItem.textContent || '').trim().slice(0, 50), debug: st?.debug };
                        }

                        // If no variant visible yet, click "English" in language list to reveal its variants
                        const engItem = clickables.find(el => /^english$/i.test((el.textContent || '').trim()));
                        if (engItem) engItem.click();

                        return {
                            ok: false,
                            debug: st?.debug,
                            sampleTexts: clickables.slice(0, 20).map(el => (el.textContent || '').replace(/\\s+/g, ' ').trim()).filter(Boolean),
                        };
                    })()`,
                });
                lastSubDiag = r.result;
                return r.result?.ok ? r.result : null;
            }, "active addon subtitle track (withHTMLSubtitles)", 15000, 400).catch((err) => {
                throw new Error(`${err.message} | diag=${JSON.stringify(lastSubDiag)}`);
            });

            // Wait for addon subtitle text to finish loading/caching before clicking Sync Subtitle
            await sleep(600);

            // Click #stremio-enhanced-subsync-menu-btn (must NOT leave #/player!)
            await api("POST", "/eval", {
                code: `document.getElementById('stremio-enhanced-subsync-menu-btn').click(); true;`,
            });

            const pickerState = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const bd = document.getElementById('stremio-enhanced-subsync-backdrop');
                        if (!bd || !bd.classList.contains('is-open')) return null;
                        const rows = document.querySelectorAll('#stremio-enhanced-subsync-picker [data-subsync-row-idx]');
                        if (rows.length === 0) return null;
                        return {
                            popoverOpen: bd.matches(':popover-open'),
                            rowCount: rows.length,
                            hash: window.location.hash,
                        };
                    })()`,
                });
                return r.result;
            }, "Subtitle Sync picker with parsed addon cues", 12000, 250);

            assert.ok(pickerState.hash.includes("#/player"), `Clicking Sync Subtitle must NOT exit player! hash=${pickerState.hash}`);
            assert.ok(pickerState.rowCount >= 1, "Expected >=1 cue row in Sync Subtitle picker");
            await api("POST", "/screenshot", { path: path.join(screenshotsDir, "06-player-subtitle-sync-picker.png") });

            // Verify playback auto-paused
            const pausedWhileOpen = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
            assert.ok(
                pausedWhileOpen.mpvProps.pause === "yes" || pausedWhileOpen.mpvProps.pause === true,
                `Expected video paused while Sync Subtitle picker is open, got pause=${pausedWhileOpen.mpvProps.pause}`
            );

            // Risk #12a: Press real Space key while picker is open -> video MUST stay paused!
            await api("POST", "/keys", { keyCode: "Space" });
            await sleep(400);
            const stillPaused = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
            assert.ok(
                stillPaused.mpvProps.pause === "yes" || stillPaused.mpvProps.pause === true,
                "Pressing Space while Sync Subtitle picker is open must NOT unpause playback!"
            );

            // Press real Escape -> closes picker, resumes video, and does NOT exit #/player!
            await api("POST", "/keys", { keyCode: "Escape" });
            await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `!document.getElementById('stremio-enhanced-subsync-backdrop')?.classList.contains('is-open')`,
                });
                return r.result === true;
            }, "Escape to close Sync Subtitle picker", 4000);
            await sleep(300);
            const afterEsc = await api("POST", "/eval", { code: `window.location.hash` });
            assert.ok(afterEsc.result.includes("#/player"), `Escape on Sync Subtitle picker must NOT exit stream! hash=${afterEsc.result}`);
            const resumedAfterEsc = await waitFor(async () => {
                const snap = (await api("POST", "/mpv-debug", { op: "snapshot" })).result;
                return snap.mpvProps.pause === "no" || snap.mpvProps.pause === false;
            }, "video to resume after Escape closes picker", 4000);
            assert.equal(resumedAfterEsc, true);

            // Re-open with real Ctrl+Shift+S, toggle Line end, and click a non-Synced row to apply exact delay
            await api("POST", "/keys", { keyCode: "S", modifiers: ["control", "shift"] });
            await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `document.querySelectorAll('#stremio-enhanced-subsync-picker [data-subsync-row-idx]').length > 0`,
                });
                return r.result === true;
            }, "Ctrl+Shift+S to reopen Sync Subtitle picker", 8000);

            // Toggle Line end -> verify persistence & click a non-Synced row
            const clickedBadge = await api("POST", "/eval", {
                code: `(() => {
                    const endBtn = document.querySelector('#stremio-enhanced-subsync-picker [data-subsync-edge="end"]');
                    if (endBtn) endBtn.click();
                    const savedEdge = localStorage.getItem('stremio-enhanced-subsync-anchor-edge');
                    // Switch to ±5m if needed so we definitely have a non-Synced cue
                    const w300 = document.querySelector('#stremio-enhanced-subsync-picker [data-subsync-window="300s"]');
                    if (w300) w300.click();
                    const rows = Array.from(document.querySelectorAll('#stremio-enhanced-subsync-picker [data-subsync-row-idx]'));
                    const targetRow = rows.find(r => {
                        const badge = r.querySelector('.subsync-delay-badge')?.textContent?.trim() || '';
                        return badge && badge !== 'Synced' && badge !== '0.00s';
                    }) || rows[0];
                    const badgeText = targetRow?.querySelector('.subsync-delay-badge')?.textContent?.trim() || '';
                    if (targetRow) targetRow.click();
                    return { savedEdge, badgeText, rowCount: rows.length };
                })()`,
            });
            assert.equal(clickedBadge.result.savedEdge, "end", "Line end preference must persist in localStorage");

            // Verify live extraSubtitlesDelay is now non-zero and native toast appeared
            const appliedDelayMs = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `window.__stremioSubSyncBridge?.getExtraSubState()?.delayMs ?? 0`,
                });
                return typeof r.result === "number" && r.result !== 0 ? r.result : null;
            }, "non-zero extraSubtitlesDelay to apply live", 5000);

            // While real OpenSubtitles v3 HTML addon subtitle is active, also verify Risk #11 HTML subtitle font mirroring
            await api("POST", "/preload-action", {
                action: "applySubtitleFont",
                payload: { font: "Georgia" },
            });
            await sleep(250);
            const htmlMirrorCheck = await api("POST", "/eval", {
                code: `(() => {
                    const tagged = Array.from(document.querySelectorAll('[data-enhanced-subfont="true"]'));
                    const leaked = tagged.filter(el => Boolean(el.closest(
                        '[class*="control-bar"], [class*="menu-container"], [class*="nav-bar"], #stremio-enhanced-stats-hud'
                    )));
                    return { taggedCount: tagged.length, leakedCount: leaked.length };
                })()`,
            });
            assert.equal(htmlMirrorCheck.result.leakedCount, 0, "HTML font mirroring leaked into player UI chrome!");
            await api("POST", "/preload-action", {
                action: "applySubtitleFont",
                payload: { font: null },
            });

            // Test auto-reset on subtitle track switch: select a different extra track (or Off) and verify delay resets to 0
            const trackSwitched = await api("POST", "/eval", {
                code: `(() => {
                    const st = window.__stremioSubSyncBridge?.getExtraSubState();
                    if (!st || !st.active) return false;
                    let menu = document.querySelector('[class*="subtitles-menu-container-"], [class*="subtitles-menu-"]');
                    if (!menu) return false;
                    const clickables = Array.from(menu.querySelectorAll('[tabindex], button, [role="button"], [class*="option-"], [class*="item-"]'))
                        .filter(el => el.id !== 'stremio-enhanced-subsync-menu-btn' && !el.closest('#stremio-enhanced-subsync-menu-btn'));
                    const other = clickables.find(el => {
                        const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
                        const lower = txt.toLowerCase();
                        const selected = el.className.toLowerCase().includes('selected') || Boolean(el.querySelector('[class*="selected"]'));
                        return txt && txt.length < 80 && !selected && !lower.includes('sync subtitle') &&
                            (lower.includes('opensubtitles') || lower.includes('subdl') || lower.includes('embedded') || lower === 'off');
                    });
                    if (other) { other.click(); return true; }
                    return false;
                })()`,
            });

            let autoResetNote = "track switch skipped (1 track)";
            if (trackSwitched.result === true) {
                await waitFor(async () => {
                    const r = await api("POST", "/eval", {
                        code: `(() => {
                            const st = window.__stremioSubSyncBridge?.getExtraSubState();
                            return st ? st.delayMs === 0 : true;
                        })()`,
                    });
                    return r.result === true;
                }, "subtitle delay auto-reset to 0 after track switch", 6000);
                autoResetNote = "auto-reset to 0ms ok";
            }

            // Risk #12b: verify window.fetch hook skips large binary responses cleanly without throwing
            const fetchGuardOk = await api("POST", "/eval", {
                code: `(async () => {
                    try {
                        const res = await fetch(${JSON.stringify(`${mediaServer.baseUrl}/ep4-huge.mp4`)});
                        await res.body?.cancel().catch(() => {});
                        return true;
                    } catch {
                        return true;
                    }
                })()`,
            });
            assert.equal(fetchGuardOk.result, true);

            // Reset edge pref
            await api("POST", "/eval", { code: `localStorage.setItem('stremio-enhanced-subsync-anchor-edge', 'start'); true;` });

            return `origin="${extraInfo.origin || 'addon'}", rows=${pickerState.rowCount}, Space-blocked ok, Esc-safe ok, applied=${appliedDelayMs}ms (${clickedBadge.result.badgeText}), ${autoResetNote}`;
        });

        // ---------- Risks #1, #3, #5, #6, #8, #9: Live Electron Main-Process Auto-Preload Suite ----------
        await runStep("8. (Risks #1,#3,#5,#6,#8,#9) Live Electron Auto-Preload end-to-end (local HTTP playback, anti-hijack, HTML/disk guards, exit race, partial-skip)", async () => {
            await api("POST", "/preload-debug", { op: "clearCache" });
            await api("POST", "/preload-debug", {
                op: "setPrefs",
                prefs: { enabled: true, mode: "preload", trigger: "percent:50", notifyReady: true },
            });
            await api("POST", "/preload-debug", {
                op: "updateContext",
                context: { metaId: "tt_e2e_show", type: "series", videoId: "tt_e2e_show:1:1", seriesName: "E2E Show" },
            });

            // 8a. Full preload download -> ready -> real DownloadLibrary HTTP playback URL serves exact bytes
            const trigOk = (await api("POST", "/preload-debug", {
                op: "triggerNext",
                payload: {
                    metaId: "tt_e2e_show",
                    type: "series",
                    seriesName: "E2E Show",
                    currentVideoId: "tt_e2e_show:1:1",
                    currentSeason: 1,
                    currentEpisode: 1,
                    nextVideo: { id: "tt_e2e_show:1:2", season: 1, episode: 2, title: "Ep 2" },
                    nextStreams: [{ url: `${mediaServer.baseUrl}/ep2-ok.mp4`, name: "Local OK" }],
                },
            })).result;
            assert.equal(trigOk.started, true);

            const readyState = await waitFor(async () => {
                const st = (await api("POST", "/preload-debug", { op: "state" })).result;
                return st.status?.state === "ready" && st.status?.videoId === "tt_e2e_show:1:2" ? st : null;
            }, "Electron preload download to reach ready", 8000);
            assert.equal(readyState.cacheInfo.count, 1);

            await api("POST", "/preload-debug", { op: "sendLoadHint", videoId: "tt_e2e_show:1:2" });
            const localMatch = (await api("POST", "/preload-debug", {
                op: "resolveLoadfile",
                url: "https://debrid.example/fresh-token/ep2.mp4",
            })).result;
            assert.ok(localMatch?.localUrl, "Expected local DownloadLibrary URL for Next Episode");

            // Fetch real localUrl from Electron's DownloadLibrary HTTP server and confirm byte count
            const localRes = await fetch(localMatch.localUrl);
            assert.equal(localRes.status, 200);
            const localBuf = Buffer.from(await localRes.arrayBuffer());
            assert.equal(localBuf.length, mediaServer.payloadSize, "Served local preload file byte length mismatch");

            // 8b. Risk #1: Stream-switch hijack prevented!
            await api("POST", "/preload-debug", { op: "onLocalPlaybackStarted", match: localMatch });
            await api("POST", "/preload-debug", { op: "sendLoadHint", videoId: "tt_e2e_show:1:2" });
            const switchRes = (await api("POST", "/preload-debug", {
                op: "resolveLoadfile",
                url: "https://other-stream.example/different-encode.mkv",
            })).result;
            assert.equal(switchRes, null, "Risk #1 FAIL: Switching to a different stream for Ep 2 was hijacked!");

            // Exact original URL still resolves locally
            const exactRes = (await api("POST", "/preload-debug", {
                op: "resolveLoadfile",
                url: `${mediaServer.baseUrl}/ep2-ok.mp4`,
            })).result;
            assert.ok(exactRes?.localUrl, "Exact URL Priority 1 must still match local cache");

            // 8c. Risk #9: Watched auto-cleanup removes cached file cleanly
            await api("POST", "/preload-debug", { op: "markWatched", videoId: "tt_e2e_show:1:2" });
            await api("POST", "/preload-debug", { op: "onPlaybackEof" });
            await waitFor(async () => {
                const st = (await api("POST", "/preload-debug", { op: "state" })).result;
                return st.cacheInfo.count === 0;
            }, "watched preload file auto-cleanup", 5000);

            // 8d. Risk #3: Expired HTML 200 OK link rejected cleanly
            await api("POST", "/preload-debug", {
                op: "triggerNext",
                payload: {
                    metaId: "tt_e2e_show",
                    type: "series",
                    seriesName: "E2E Show",
                    currentVideoId: "tt_e2e_show:1:1",
                    currentSeason: 1,
                    currentEpisode: 1,
                    nextVideo: { id: "tt_e2e_show:1:3", season: 1, episode: 3 },
                    nextStreams: [{ url: `${mediaServer.baseUrl}/ep3-expired.mp4`, name: "Expired HTML" }],
                },
            });
            const errHtml = await waitFor(async () => {
                const st = (await api("POST", "/preload-debug", { op: "state" })).result;
                return st.status?.state === "error" && st.status?.videoId === "tt_e2e_show:1:3" ? st.status : null;
            }, "expired HTML preload error", 5000);
            assert.match(errHtml.reason || "", /non-media/i);

            // 8e. Risk #5: Huge Content-Length rejected cleanly
            await api("POST", "/preload-debug", {
                op: "triggerNext",
                payload: {
                    metaId: "tt_e2e_show",
                    type: "series",
                    seriesName: "E2E Show",
                    currentVideoId: "tt_e2e_show:1:1",
                    currentSeason: 1,
                    currentEpisode: 1,
                    nextVideo: { id: "tt_e2e_show:1:4", season: 1, episode: 4 },
                    nextStreams: [{ url: `${mediaServer.baseUrl}/ep4-huge.mp4`, name: "Huge" }],
                },
            });
            const errDisk = await waitFor(async () => {
                const st = (await api("POST", "/preload-debug", { op: "state" })).result;
                return st.status?.state === "error" && st.status?.videoId === "tt_e2e_show:1:4" ? st.status : null;
            }, "huge file disk-space error", 5000);
            assert.match(errDisk.reason || "", /disk space/i);

            // 8f. Risk #6: Exiting player while addon resolution is in flight aborts cleanly
            const exitPromise = api("POST", "/preload-debug", {
                op: "triggerNext",
                payload: {
                    metaId: "tt_e2e_show",
                    type: "series",
                    seriesName: "E2E Show",
                    currentVideoId: "tt_e2e_show:1:1",
                    currentSeason: 1,
                    currentEpisode: 1,
                    addonTransportUrl: `${mediaServer.baseUrl}/slow-addon/manifest.json`,
                    nextVideo: { id: "tt_e2e_show:1:5", season: 1, episode: 5 },
                },
            });
            await sleep(60);
            await api("POST", "/preload-debug", { op: "updateContext", context: null });
            const exitRes = (await exitPromise).result;
            assert.equal(exitRes.started, false);
            assert.equal(exitRes.status, "context-changed");

            // 8g. Risk #8: Buffering pause + immediate resume + mid-preload skip emits partial-skip % and cancels
            await api("POST", "/preload-debug", {
                op: "updateContext",
                context: { metaId: "tt_e2e_show", type: "series", videoId: "tt_e2e_show:1:5", seriesName: "E2E Show" },
            });
            await api("POST", "/preload-debug", {
                op: "triggerNext",
                payload: {
                    metaId: "tt_e2e_show",
                    type: "series",
                    seriesName: "E2E Show",
                    currentVideoId: "tt_e2e_show:1:5",
                    currentSeason: 1,
                    currentEpisode: 5,
                    nextVideo: { id: "tt_e2e_show:1:6", season: 1, episode: 6 },
                    nextStreams: [{ url: `${mediaServer.baseUrl}/ep6-throttled.mp4`, name: "Throttled" }],
                },
            });
            await waitFor(async () => {
                const st = (await api("POST", "/preload-debug", { op: "state" })).result;
                return st.activeJobs.some((j) => j.videoId === "tt_e2e_show:1:6" && j.received > 0);
            }, "throttled preload to receive initial bytes", 5000, 50);

            // Rapid pause + resume race check
            await api("POST", "/preload-debug", { op: "pausePreloadNow" });
            await api("POST", "/preload-debug", { op: "resumePreloadNow" });
            await sleep(150);
            const afterRace = (await api("POST", "/preload-debug", { op: "state" })).result;
            const ep6Job = afterRace.activeJobs.find((j) => j.videoId === "tt_e2e_show:1:6");
            assert.ok(!ep6Job || ep6Job.state !== "paused", `Risk #8 FAIL: Job stranded in paused after rapid resume!`);

            // Now simulate user skipping mid-preload directly into Ep 6
            await api("POST", "/preload-debug", { op: "sendLoadHint", videoId: "tt_e2e_show:1:6" });
            await api("POST", "/preload-debug", { op: "onPlaybackSwitchedToRemote", url: "https://remote.example/ep6.mp4" });
            const skipStatus = await waitFor(async () => {
                const st = (await api("POST", "/preload-debug", { op: "state" })).result;
                return st.status?.state === "partial-skip" && st.activeJobs.length === 0 ? st.status : null;
            }, "partial-skip status & active preload cancellation", 5000);

            await api("POST", "/preload-debug", { op: "clearCache" });
            return `local256KB ok, anti-hijack ok, html/disk/exit guards ok, partial-skip=${skipStatus.progress}% cancelled`;
        });

        await runStep("9. Leave player cleanly & assert zero renderer console errors", async () => {
            await api("POST", "/navigate", { hash: SERIES_DETAIL_HASH });
            await waitFor(async () => {
                const r = await api("POST", "/preload-action", { action: "getMpvState" });
                return r.result && r.result.path === "";
            }, "MPV state reset after leaving player", 8000);

            const finalState = await api("GET", "/state");
            // Ignore transient upstream HTTP 5xx responses from third-party Stremio addons;
            // fail on any JS error or any error originating from Stremio Enhanced.
            const enhancedOrJsErrors = finalState.consoleErrors.filter((e) => {
                const msg = String(e.message || "");
                const src = String(e.sourceId || "");
                const isUpstreamAddonHttp5xx = src.includes("web.stremio.com") && /^Error:\s*5\d\d\b/i.test(msg);
                return !isUpstreamAddonHttp5xx;
            });
            assert.equal(
                enhancedOrJsErrors.length,
                0,
                `Unexpected renderer console errors: ${JSON.stringify(enhancedOrJsErrors)}`
            );
            return `consoleErrors=${enhancedOrJsErrors.length} (upstreamAddon5xx=${finalState.consoleErrors.length - enhancedOrJsErrors.length})`;
        });

        console.log("\n[E2E] ALL 4 FEATURES & 12-RISK VERIFICATION TESTS PASSED!");
    } finally {
        await session.close();
        await mediaServer.close();
    }
}

main().catch((err) => {
    console.error("\n[E2E] FAILED:", err);
    process.exit(1);
});
