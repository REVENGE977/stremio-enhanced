/**
 * Live Electron E2E playback test for Stremio Enhanced's embedded libmpv integrations:
 *   - #2: Discord RPC Watching / Paused / Seeked via shared mpvPlaybackState
 *   - #6: VolumePersistency restore-on-load + live volume/mute persistence via mpvPlaybackState
 *   - #7: Single core.getState("player") with selected + libraryItem & immediate route bail-out
 *   - #8: Thumbnail preview + chapter markers reading live mpvPlaybackState
 *
 * Uses a safe temporary clone of your real profile (with your addons/plugins/theme) by default.
 *
 * Usage:
 *   npm run dist && npm run test:e2e:playback
 */
const path = require("node:path");
const assert = require("node:assert/strict");
const { launchApp, waitForStremioReady, waitFor, runStep, sleep } = require("./harness");

const TARGET_DETAIL_HASH = "#/detail/movie/tt0133093";

async function main() {
    const session = await launchApp({ defaultWithServer: true });
    const { api, screenshotsDir, isTempProfile } = session;

    try {
        await runStep("1. App ready with cloned profile & embedded libmpv", async () => {
            const { state, profile: p } = await waitForStremioReady(api);
            assert.equal(state.mpv.available, true, "Embedded libmpv must be available");
            assert.equal(p.loggedIn, true, "Playback test requires a logged-in profile with stream addons");
            assert.ok(p.addonCount > 0, "Expected at least 1 addon installed");

            // On the temp clone, seed a known saved volume (42%, unmuted) and ensure embedded MPV is active
            if (isTempProfile) {
                await api("POST", "/eval", {
                    code: `(() => {
                        localStorage.setItem('stremio_enhanced_volume_state', JSON.stringify({ volume: 0.42, muted: false }));
                        localStorage.setItem('externalPlayer', 'disabled');
                        return true;
                    })()`,
                });
            }

            return `loggedIn=${p.loggedIn}, addons=${p.addonCount}, plugins=${p.enabledPluginsCount}, theme=${p.currentTheme}`;
        });

        await api("POST", "/clear-logs");
        await api("POST", "/preload-action", { action: "startDiscordTracker" });

        await runStep("2. Open The Matrix details & launch a stream into embedded libmpv", async () => {
            await api("POST", "/navigate", { hash: TARGET_DETAIL_HASH });

            // Wait for Exploring Discord RPC
            await waitFor(async () => {
                const s = await api("GET", "/state");
                return s.discordActivities.find(
                    (e) => e.activity?.state === "Exploring" && /Matrix/i.test(String(e.activity?.details || ""))
                );
            }, "Exploring activity on #/detail", 15000);

            // Wait for addon streams from Stremio Core (works regardless of themes/plugins)
            const picked = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(async () => {
                        let streams = [];
                        try {
                            const core = window.__permanentCore;
                            if (core && typeof core.getState === 'function') {
                                const md = await core.getState('meta_details');
                                const groups = Array.isArray(md?.streams) ? md.streams : [];
                                for (const g of groups) {
                                    const list = g?.content?.type === 'Ready' && Array.isArray(g.content.content)
                                        ? g.content.content
                                        : (Array.isArray(g?.content) ? g.content : []);
                                    for (const s of list) {
                                        const playerHref = s?.deepLinks?.player;
                                        if (playerHref && typeof playerHref === 'string') {
                                            streams.push({
                                                addon: g?.addon?.manifest?.name || '',
                                                title: String(s.title || s.description || s.name || '').replace(/\\s+/g, ' ').trim(),
                                                hasDirectUrl: typeof s.url === 'string' && /^https?:\\/\\//i.test(s.url),
                                                hasInfoHash: Boolean(s.infoHash),
                                                playerHref,
                                            });
                                        }
                                    }
                                }
                            }
                        } catch {}

                        if (streams.length === 0) {
                            // Fallback to DOM links pointing to #/player
                            const links = Array.from(document.querySelectorAll('a[href*="#/player"]'));
                            for (const a of links) {
                                const href = a.getAttribute('href') || '';
                                if (href.includes('#/player')) {
                                    streams.push({
                                        addon: 'dom',
                                        title: (a.textContent || '').replace(/\\s+/g, ' ').trim(),
                                        hasDirectUrl: /\\[\\w+\\+\\]|⚡|instant|cached|direct|http/i.test(a.textContent || ''),
                                        hasInfoHash: false,
                                        playerHref: href.slice(href.indexOf('#/player')),
                                    });
                                }
                            }
                        }

                        if (streams.length === 0) return null;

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
                        const chosen = streams[0];
                        window.location.hash = chosen.playerHref;
                        return {
                            count: streams.length,
                            directCount: streams.filter(s => s.hasDirectUrl).length,
                            addon: chosen.addon,
                            label: chosen.title.slice(0, 80),
                        };
                    })()`,
                });
                return r.result;
            }, "playable addon streams on #/detail", 25000, 500);

            // Wait for #/player route and real embedded libmpv playback (path + duration + advancing timePos)
            const mpv = await waitFor(async () => {
                const r = await api("POST", "/preload-action", { action: "getMpvState" });
                const st = r.result;
                if (st && st.path && st.duration > 30 && st.timePos > 0.2) {
                    return st;
                }
                return null;
            }, "embedded libmpv stream playback (duration > 30s & timePos > 0.2s)", 45000, 400);

            const canvasOk = await api("POST", "/eval", {
                code: `(() => {
                    const c = document.getElementById('stremio-mpv-canvas');
                    return c ? { display: c.style.display, w: c.width, h: c.height } : null;
                })()`,
            });
            assert.equal(canvasOk.result?.display, "block", `Expected MPV canvas visible, got: ${JSON.stringify(canvasOk.result)}`);
            assert.ok(canvasOk.result.w > 0 && canvasOk.result.h > 0, `Expected decoded video frame on canvas, got: ${JSON.stringify(canvasOk.result)}`);

            return `${picked.count} streams found; playing duration=${Math.round(mpv.duration)}s, canvas=${canvasOk.result.w}x${canvasOk.result.h}`;
        });

        await runStep("3. (#6) VolumePersistency restores saved 42% & persists live volume/mute changes", async () => {
            // Wait for VolumePersistency's restore to reach real libmpv
            let lastDiag = null;
            const restored = await waitFor(async () => {
                const r = await api("POST", "/preload-action", { action: "getMpvState" });
                const ls = await api("POST", "/eval", {
                    code: `localStorage.getItem('stremio_enhanced_volume_state')`,
                });
                const st = r.result;
                lastDiag = { volume: st?.volume, muted: st?.muted, saved: ls.result };
                return st && Math.round(st.volume) === 42 && st.muted !== true ? st : null;
            }, "VolumePersistency to restore saved 42% volume in MPV", 5000, 200).catch((err) => {
                throw new Error(`${err.message} | diag=${JSON.stringify(lastDiag)}`);
            });
            assert.equal(Math.round(restored.volume), 42);
            assert.notEqual(restored.muted, true);

            // Change volume via real MPV IPC (same message Stremio Web sends) -> verify localStorage persists 0.68
            await api("POST", "/eval", {
                code: `window.ipc.postMessage(JSON.stringify({ type: 6, args: ['mpv-set-prop', ['volume', 68]] })); true;`,
            });
            const savedVol = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `JSON.parse(localStorage.getItem('stremio_enhanced_volume_state') || 'null')`,
                });
                return r.result && Math.abs(r.result.volume - 0.68) < 0.02 ? r.result : null;
            }, "localStorage volume to persist 0.68", 5000, 150);
            assert.equal(savedVol.muted, false);

            // Toggle mute ON -> verify localStorage saves muted: true, then restore muted: false
            await api("POST", "/eval", {
                code: `window.ipc.postMessage(JSON.stringify({ type: 6, args: ['mpv-set-prop', ['mute', 'yes']] })); true;`,
            });
            await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `JSON.parse(localStorage.getItem('stremio_enhanced_volume_state') || 'null')?.muted === true`,
                });
                return r.result === true;
            }, "localStorage muted=true", 4000, 150);

            await api("POST", "/eval", {
                code: `window.ipc.postMessage(JSON.stringify({ type: 6, args: ['mpv-set-prop', ['mute', 'no']] })); true;`,
            });
            await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `JSON.parse(localStorage.getItem('stremio_enhanced_volume_state') || 'null')?.muted === false`,
                });
                return r.result === true;
            }, "localStorage muted=false", 4000, 150);

            return "restored 42% -> persisted 68% -> mute on/off persisted";
        });

        await runStep("4. (#2) Discord RPC Watching, Paused, Resume & Seeked via mpvPlaybackState", async () => {
            // Confirm Watching activity with valid endTimestamp was pushed
            const watching = await waitFor(async () => {
                const s = await api("GET", "/state");
                return s.discordActivities.find(
                    (e) =>
                        e.activity?.state === "Watching" &&
                        /Matrix/i.test(String(e.activity?.details || "")) &&
                        typeof e.activity?.endTimestamp === "number" &&
                        e.activity.endTimestamp > e.activity.startTimestamp
                );
            }, "Discord Watching activity with endTimestamp", 10000);

            const initialEndTs = watching.activity.endTimestamp;

            // Pause via MPV prop -> verify mpvPlaybackState.paused && Discord "Paused at HH:MM:SS"
            await api("POST", "/clear-logs");
            await api("POST", "/eval", {
                code: `window.ipc.postMessage(JSON.stringify({ type: 6, args: ['mpv-set-prop', ['pause', true]] })); true;`,
            });
            const pausedAct = await waitFor(async () => {
                const s = await api("GET", "/state");
                return s.discordActivities.find((e) => /^Paused at \d{2}:\d{2}/.test(String(e.activity?.state || "")));
            }, "Discord Paused at HH:MM:SS activity", 6000);

            const mpvPaused = (await api("POST", "/preload-action", { action: "getMpvState" })).result;
            assert.equal(mpvPaused.paused, true);

            // Resume -> verify Discord "Watching" resumes
            await api("POST", "/clear-logs");
            await api("POST", "/eval", {
                code: `window.ipc.postMessage(JSON.stringify({ type: 6, args: ['mpv-set-prop', ['pause', false]] })); true;`,
            });
            await waitFor(async () => {
                const s = await api("GET", "/state");
                return s.discordActivities.find((e) => e.activity?.state === "Watching");
            }, "Discord Watching activity after resume", 6000);

            // Seek forward by +60s -> verify mpvPlaybackState timePos jumps & Discord emits updated Watching timestamp
            const beforeSeekPos = (await api("POST", "/preload-action", { action: "getMpvState" })).result.timePos;
            await api("POST", "/clear-logs");
            await api("POST", "/eval", {
                code: `window.ipc.postMessage(JSON.stringify({ type: 6, args: ['mpv-command', ['seek', '60', 'relative']] })); true;`,
            });

            const afterSeekMpv = await waitFor(async () => {
                const r = await api("POST", "/preload-action", { action: "getMpvState" });
                return r.result && r.result.timePos > beforeSeekPos + 30 ? r.result : null;
            }, "MPV timePos to jump forward after seek", 10000, 200);

            const seekedAct = await waitFor(async () => {
                const s = await api("GET", "/state");
                return s.discordActivities.find(
                    (e) =>
                        e.activity?.state === "Watching" &&
                        typeof e.activity?.endTimestamp === "number" &&
                        e.activity.endTimestamp < initialEndTs - 20
                );
            }, "Discord Watching activity with updated post-seek timestamp", 8000);

            return `paused="${pausedAct.activity.state}", seek=${Math.round(beforeSeekPos)}s->${Math.round(afterSeekMpv.timePos)}s, endTs shifted ${initialEndTs - seekedAct.activity.endTimestamp}s`;
        });

        await runStep("5. (#8) Thumbnail Preview & Chapter Markers via mpvPlaybackState", async () => {
            // Wake Stremio player controls via real mouse move so the seek bar is visible
            await api("POST", "/mouse", { type: "mouseMove", x: 500, y: 400 });
            await sleep(250);

            const sliderRect = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const s = document.querySelector('[class*="seek-bar-container-"] [class*="slider-container-"]');
                        if (!s) return null;
                        const rect = s.getBoundingClientRect();
                        return rect.width > 50 ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null;
                    })()`,
                });
                return r.result;
            }, "player seek bar slider", 8000);

            const hoverX = Math.round(sliderRect.left + sliderRect.width * 0.35);
            const hoverY = Math.round(sliderRect.top + sliderRect.height / 2);
            await api("POST", "/mouse", { type: "mouseMove", x: hoverX, y: hoverY });

            const thumbInfo = await waitFor(async () => {
                const r = await api("POST", "/eval", {
                    code: `(() => {
                        const el = document.getElementById('stremio-enhanced-thumb-preview');
                        if (!el || el.style.display === 'none') return null;
                        const img = el.querySelector('img');
                        const src = img ? (img.getAttribute('src') || '') : '';
                        const opacity = img ? img.style.opacity : '0';
                        const timeText = el.textContent ? el.textContent.trim() : '';
                        return src.startsWith('data:image/') && opacity === '1'
                            ? { timeText, hasImage: true, srcLen: src.length }
                            : null;
                    })()`,
                });
                return r.result;
            }, "thumbnail preview image to render on seek bar hover", 15000, 250);

            assert.equal(thumbInfo.hasImage, true);
            await api("POST", "/screenshot", { path: path.join(screenshotsDir, "04-player-thumb-preview.png") });

            // Check chapters on this stream
            const chapters = (await api("POST", "/preload-action", { action: "getChapters" })).result || [];
            let chapterDetail = "0 chapters in stream";
            if (chapters.length > 0) {
                const ticks = await api("POST", "/eval", {
                    code: `document.querySelectorAll('#stremio-enhanced-chapter-overlay .stremio-enhanced-chapter-tick').length`,
                });
                assert.ok(ticks.result > 0, `Expected chapter ticks rendered for ${chapters.length} chapters`);

                // Test Alt+ArrowRight chapter jump -> verify native Chapter toast appears
                await api("POST", "/keys", { keyCode: "Right", modifiers: ["alt"] });
                const chapToast = await waitFor(async () => {
                    const r = await api("POST", "/eval", {
                        code: `(() => {
                            const c = document.querySelector('[class*="toasts-container-"]');
                            return c && c.textContent && c.textContent.includes('Chapter') ? c.textContent.trim() : null;
                        })()`,
                    });
                    return r.result;
                }, "Chapter jump native toast", 5000);
                chapterDetail = `${chapters.length} chapters (${ticks.result} ticks), Alt+Right toast ok (${chapToast.slice(0, 40)})`;
            }

            return `thumb="${thumbInfo.timeText}" (${Math.round(thumbInfo.srcLen / 1024)}KB), ${chapterDetail}`;
        });

        await runStep("6. (#7) Single getPlayerState() with selected/libraryItem + early route bail-out", async () => {
            const onPlayer = (await api("POST", "/preload-action", { action: "getPlayerState" })).result;
            assert.ok(onPlayer.state, "Expected non-null getPlayerState() on #/player");
            assert.match(String(onPlayer.state.metaDetails?.name || ""), /Matrix/i);
            assert.ok(onPlayer.state.stream?.content?.url, "Expected stream.content.url in getPlayerState()");
            assert.ok(onPlayer.state.selected, "Expected selected object in getPlayerState()");

            // Leave #/player and verify immediate bail-out (no 15s retry loop)
            await api("POST", "/navigate", { hash: TARGET_DETAIL_HASH });
            await sleep(300);

            const offPlayer = (await api("POST", "/preload-action", { action: "getPlayerState" })).result;
            assert.equal(offPlayer.state, null, "Expected null getPlayerState() after leaving #/player");
            assert.ok(offPlayer.elapsedMs < 500, `Expected immediate route bail-out (<500ms), took ${offPlayer.elapsedMs}ms`);

            // Verify MPV state cleaned up on leaving player
            await waitFor(async () => {
                const r = await api("POST", "/preload-action", { action: "getMpvState" });
                return r.result && r.result.path === "";
            }, "mpvPlaybackState to reset path on leaving #/player", 8000);

            const finalState = await api("GET", "/state");
            return `onPlayer(${onPlayer.elapsedMs}ms, selected=ok), offPlayer bail-out=${offPlayer.elapsedMs}ms, consoleErrors=${finalState.consoleErrors.length}`;
        });

        console.log("\n[E2E] ALL LIVE PLAYBACK TESTS PASSED!");
    } finally {
        await session.close();
    }
}

main().catch((err) => {
    console.error("\n[E2E] FAILED:", err);
    process.exit(1);
});
