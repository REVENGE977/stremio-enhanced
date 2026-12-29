/**
 * Live Electron E2E test for the plugin player API (StremioEnhancedAPI.mpv / .player / .shell).
 * Makes the same calls with both video players and expects the same results, so plugins written for
 * embedded MPV keep working with the HTML5 player.
 *
 * Always uses a clean guest profile and a locally served media file, so it never touches an account.
 * Plays a generated silent WAV by default. Set E2E_MEDIA_FILE to a video of 45+ seconds to also test
 * video properties and subtitles.
 *
 * Usage:
 *   npm run dist && npm run test:e2e:plugin-api
 */
const assert = require("node:assert/strict");
const zlib = require("node:zlib");

for (const flag of ["--clean", "--no-server"]) {
    if (!process.argv.includes(flag)) process.argv.push(flag);
}
const { launchApp, waitForStremioReady, waitFor, runStep, sleep } = require("./harness");
const { serveMedia } = require("./media-server");

const hasVideo = Boolean(process.env.E2E_MEDIA_FILE);

async function testPlayer(player, { serverUrl, mediaUrl, subtitlesUrl }) {
    const session = await launchApp({ playerSettings: { videoPlayer: player } });
    const { api } = session;
    const isHtml5 = player === "html5";

    const evaluate = async (code) => (await api("POST", "/eval", { code })).result;
    const plugin = (code) => evaluate(`(async () => { const api = window.StremioEnhancedAPI; return ${code}; })()`);
    const getState = () => plugin("api.player.getState()");
    const getProp = (name) => evaluate(`window.__props[${JSON.stringify(name)}]`);
    const takeEvents = () => evaluate("window.__events.splice(0)");
    const waitForState = (check, label) => waitFor(async () => check(await getState()), `${player}: ${label}`, 8000, 50);
    const waitForProp = (name, check, label) =>
        waitFor(async () => check(await getProp(name)), `${player}: ${label ?? name}`, 8000, 50).catch(async (err) => {
            throw new Error(`${err.message} (last value: ${JSON.stringify(await getProp(name))})`);
        });
    const isClose = (a, b, tolerance = 1.5) => Math.abs(a - b) <= tolerance;
    const step = (name, fn) => runStep(`[${player}] ${name}`, fn);

    try {
        await step("App ready with the right player", async () => {
            const { state } = await waitForStremioReady(api);
            assert.equal(state.mpv.available, !isHtml5);
            await evaluate(`(async () => {
                const core = window.core || window.services.core;
                const { profile } = await core.getState('ctx');
                await core.dispatch({ action: 'Ctx', args: { action: 'UpdateSettings', args: { ...profile.settings, streamingServerUrl: ${JSON.stringify(serverUrl)} } } });
            })()`);
            await waitFor(() => evaluate(`(async () => {
                const core = window.core || window.services.core;
                return (await core.getState('streaming_server'))?.settings?.type === 'Ready';
            })()`), "the stand-in streaming server to be online");
        });

        await step("Listeners added before playback get events once it starts", async () => {
            await evaluate(`(() => {
                window.__events = [];
                window.__props = {};
                const api = window.StremioEnhancedAPI;
                for (const event of ['play', 'pause', 'seeked', 'ended']) {
                    api.player.on(event, (payload) => window.__events.push([event, payload]));
                }
                api.player.on('timeupdate', () => { window.__timeUpdates = (window.__timeUpdates || 0) + 1; });
                for (const prop of ['path', 'pause', 'time-pos', 'duration', 'percent-pos', 'speed', 'volume', 'mute', 'sid', 'track-list', 'sub-text', 'video-params', 'width']) {
                    api.mpv.observe(prop, (value) => { window.__props[prop] = value; });
                }
            })()`);
            const stream = zlib.deflateSync(JSON.stringify({ url: mediaUrl })).toString("base64");
            await api("POST", "/navigate", { hash: `#/player/${encodeURIComponent(stream)}` });
            await waitFor(async () => (await getState()).time > 0.5, `${player} playback to start`, 30000, 100);

            const state = await getState();
            assert.equal(state.path, mediaUrl);
            assert.equal(state.paused, false);
            assert.equal(state.ended, false);
            assert.ok(state.duration > 45, `duration: ${state.duration}`);
            assert.ok((await evaluate("window.__timeUpdates")) > 0);
            assert.equal(await getProp("path"), mediaUrl);
            assert.ok((await getProp("percent-pos")) > 0);
            const events = (await takeEvents()).map(([name]) => name);
            assert.ok(events.includes("play") && !events.includes("pause"), `events: ${events}`);
            // Stremio Web stops MPV as the player page opens, which plugins see as an extra "ended".
            if (isHtml5) assert.ok(!events.includes("ended"), `events: ${events}`);
        });

        await step("mpv.set('pause') pauses and resumes, with one event each", async () => {
            await plugin("api.mpv.set('pause', true)");
            await waitForState((s) => s.paused, "paused");
            const pausedAt = (await getState()).time;
            await sleep(600);
            assert.ok(isClose((await getState()).time, pausedAt, 0.3), "Must stay in place while paused");
            assert.equal(await getProp("pause"), true);
            // Stremio Web's own state, which its controls show
            assert.equal(await evaluate("navigator.mediaSession.playbackState"), "paused");
            await plugin("api.mpv.set('pause', 'no')");
            await waitForState((s) => !s.paused, "resumed");
            await waitFor(async () => (await evaluate("navigator.mediaSession.playbackState")) === "playing", "Stremio Web to resume");
            const events = await takeEvents();
            assert.deepEqual(events.map(([name]) => name), ["pause", "play"]);
            assert.equal(events[0][1].paused, true);
            assert.ok(events[0][1].duration > 45);
        });

        await step("mpv.command('seek') and mpv.set('time-pos') seek", async () => {
            await plugin("api.mpv.set('pause', true)");
            await waitForState((s) => s.paused, "paused");
            const { duration } = await getState();
            const seeks = [
                ["api.mpv.command('seek', 10, 'absolute')", 10],
                ["api.mpv.command('seek', '15')", 25],
                ["api.mpv.command('seek', -5, 'relative+exact')", 20],
                ["api.mpv.command('seek', 50, 'absolute-percent+exact')", duration / 2],
                ["api.mpv.set('time-pos', 12)", 12],
            ];
            await takeEvents();
            for (const [call, expected] of seeks) {
                await plugin(call);
                await waitForState((s) => isClose(s.time, expected) && !s.seeking, `${call} -> ${expected}`);
                await waitFor(async () => (await takeEvents()).some(([name]) => name === "seeked"), `seeked event for ${call}`, 5000, 50);
            }
            const before = (await getState()).time;
            await plugin("api.mpv.command('frame-step')");
            if (hasVideo) await waitForState((s) => s.time > before && s.time < before + 0.2, "one frame forward");
            await plugin("api.mpv.set('pause', false)");
            await waitForState((s) => !s.paused, "resumed");
        });

        await step("Speed, volume and mute", async () => {
            await plugin("api.mpv.set('speed', 1.5)");
            await waitForProp("speed", (v) => v === 1.5);
            await plugin("api.mpv.set('speed', 1)");
            await waitForProp("speed", (v) => v === 1);
            await plugin("api.mpv.set('volume', 40)");
            await waitForProp("volume", (v) => v === 40);
            await plugin("api.mpv.set('mute', true)");
            await waitForProp("mute", (v) => v === true);
            await plugin("api.mpv.set('mute', false)");
            await waitForProp("mute", (v) => v === false);
        });

        await step("shell.getPlaybackStats()", async () => {
            const stats = await plugin("await api.shell.getPlaybackStats()");
            assert.ok(stats.duration > 45 && stats.timePos > 0);
            assert.equal(stats.volume, 40);
            assert.equal(stats.speed, 1);
            if (hasVideo) assert.ok(stats.width > 0 && stats.height > 0);
        });

        if (hasVideo) {
            await step("Video properties and track list", async () => {
                await waitForProp("video-params", (v) => v?.w > 0 && v.h > 0 && v.aspect > 1);
                assert.equal(await getProp("width"), (await getProp("video-params")).w);
                const types = (await getState()).tracks.map((t) => t.type);
                assert.ok(types.includes("video") && types.includes("audio"), `tracks: ${types}`);
            });

            await step("sub-add, sid, sub-text, sub-delay and sub-remove", async () => {
                await plugin("api.mpv.command('seek', 5, 'absolute')");
                await plugin("api.mpv.set('pause', true)");
                await plugin(`api.mpv.command('sub-add', ${JSON.stringify(subtitlesUrl)}, 'select', 'Plugin subs', 'eng')`);
                await waitForProp("track-list", (list) => list?.some((t) => t.type === "sub" && t.title === "Plugin subs" && t.lang === "eng" && t.selected && t.external));
                const { id } = (await getProp("track-list")).find((t) => t.title === "Plugin subs");
                await waitForProp("sid", (v) => v === String(id));
                await waitForProp("sub-text", (v) => v === "First line");
                // 5s in, a subtitle that starts at 1s and is 10s late isn't up yet.
                await plugin("api.mpv.set('sub-delay', 10)");
                await waitForProp("sub-text", (v) => v === "", "no text with a delay");
                await plugin("api.mpv.set('sub-delay', 0)");
                await waitForProp("sub-text", (v) => v === "First line", "text without the delay");
                await plugin("api.mpv.set('sid', 'no')");
                await waitForProp("sid", (v) => v === "no");
                await plugin(`api.mpv.set('sid', ${id})`);
                await waitForProp("sid", (v) => v === String(id));
                await plugin(`api.mpv.command('sub-remove', ${id})`);
                await waitForProp("track-list", (list) => !list.some((t) => t.title === "Plugin subs"), "subtitles removed");
            });
        }

        if (isHtml5 && hasVideo) {
            const style = (property) => evaluate(`document.querySelector('[class*="player-container"] video').style.${property}`);
            await step("Picture settings are applied to the <video>", async () => {
                await plugin("api.mpv.set('brightness', 20)");
                assert.match(await style("filter"), /brightness\(1\.2\)/);
                await plugin("api.mpv.set('brightness', 0)");
                assert.equal(await style("filter"), "");
                await plugin("api.mpv.set('video-aspect-override', '4:3')");
                const box = await evaluate(`(() => { const r = document.querySelector('[class*="player-container"] video').getBoundingClientRect(); return r.width / r.height; })()`);
                assert.ok(isClose(box, 4 / 3, 0.01), `aspect: ${box}`);
                await plugin("api.mpv.set('video-aspect-override', 'no')");
                assert.equal(await style("transform"), "");
                assert.equal(await style("objectFit"), "contain");
                await plugin("api.mpv.set('panscan', 1)");
                assert.equal(await style("objectFit"), "cover");
                await plugin("api.mpv.set('panscan', 0)");
            });

            await step("Subtitle style uses Stremio's own rule, and the font survives it", async () => {
                const cueRules = () => evaluate(`Array.from(document.querySelectorAll('style')).map((s) => s.textContent).filter((t) => t.includes('::cue'))`);
                await plugin("api.mpv.set('sub-color', '#80FF0000')");
                await plugin("api.mpv.set('sub-scale', 1.32)");
                assert.ok((await cueRules()).some((r) => /font-size: 8vmin/.test(r) && /rgba\(255, 0, 0, 0\.5/.test(r)), JSON.stringify(await cueRules()));
                assert.equal(await plugin("await api.shell.setSubtitleFont('Arial')"), "Arial");
                assert.equal(await plugin("api.shell.getSubtitleFont()"), "Arial");
                assert.ok((await cueRules()).some((r) => r.includes('"Arial"')));
                assert.equal(await plugin("await api.shell.setSubtitleFont(null)"), null);
                assert.ok(!(await cueRules()).some((r) => r.includes('"Arial"')));
            });
        }

        if (isHtml5) {
            await step("Unsupported features say so instead of pretending to work", async () => {
                assert.equal(await plugin("await api.shell.setShaderPreset('anime4k-a-fast')"), false);
                assert.equal(await plugin("await api.shell.setAudioMode('night')"), null);
                assert.equal(await plugin("api.shell.getAudioMode()"), "off");
                assert.equal(await plugin("await api.shell.requestThumbnail(5)"), null);
                await plugin("api.mpv.set('audio-delay', 1)");
                await plugin("api.mpv.command('change-list', 'glsl-shaders', 'clr', '')");
                assert.equal((await getState()).path, mediaUrl, "Playback must go on");
                assert.equal(await evaluate("Boolean(window.ipc || window.chrome?.webview || window.qt)"), false, "Stremio Web must not think it has a desktop shell");
            });
        }

        await step("Switching straight to another video (next episode)", async () => {
            await takeEvents();
            const nextUrl = `${mediaUrl}?episode=2`;
            const stream = zlib.deflateSync(JSON.stringify({ url: nextUrl })).toString("base64");
            await api("POST", "/navigate", { hash: `#/player/${encodeURIComponent(stream)}` });
            await waitForState((s) => s.path === nextUrl && !s.paused && !s.ended && s.time > 0.3 && s.time < 10, "next video playing");
            const events = (await takeEvents()).map(([name]) => name);
            assert.ok(events.includes("play"), `events: ${events}`);
            if (isHtml5) assert.ok(!events.includes("ended"), `events: ${events}`);
        });

        await step("mpv.command('loadfile') with a start position", async () => {
            const url = `${mediaUrl}?loadfile`;
            await plugin(`api.mpv.command('loadfile', ${JSON.stringify(url)}, 'replace', 'start=+10')`);
            await waitForState((s) => s.path === url && !s.paused && s.time >= 10 && s.time < 25, "loaded file playing from 10s");
        });

        if (isHtml5) {
            await step("A subtitle font set by a plugin shows up in Settings, where it can be reset", async () => {
                await plugin("await api.shell.setSubtitleFont('Arial')");
                await api("POST", "/navigate", { hash: "#/settings/enhanced/player" });
                await waitFor(() => evaluate("document.getElementById('subfontInput')?.offsetParent && document.getElementById('subfontInput').value === 'Arial'"), "the font in Settings");
                await evaluate("document.getElementById('subfontResetBtn').click()");
                await waitFor(async () => (await plugin("api.shell.getSubtitleFont()")) === null, "the font to be reset");
                const stream = zlib.deflateSync(JSON.stringify({ url: mediaUrl })).toString("base64");
                await api("POST", "/navigate", { hash: `#/player/${encodeURIComponent(stream)}` });
                await waitForState((s) => !s.ended && !s.paused && s.time > 0.3 && s.duration > 45, "playing again");
            });
        }

        await step("The end of the stream is reported once, as eof", async () => {
            await takeEvents();
            const { duration } = await getState();
            await plugin(`api.mpv.command('seek', ${duration - 1.5}, 'absolute')`);
            await plugin("api.mpv.set('pause', false)");
            await waitForState((s) => s.ended, "ended");
            await sleep(500);
            const events = (await takeEvents()).filter(([name]) => name !== "seeked");
            assert.deepEqual(events.filter(([name]) => name === "ended").map(([, p]) => p.reason), ["eof"]);
            assert.ok(!events.some(([name]) => name === "pause"), "Ending is not a pause");
        });

        await step("Playing again after the end, then leaving the player reports stop", async () => {
            await api("POST", "/navigate", { hash: "#/" });
            await sleep(1000);
            const stream = zlib.deflateSync(JSON.stringify({ url: mediaUrl })).toString("base64");
            await api("POST", "/navigate", { hash: `#/player/${encodeURIComponent(stream)}` });
            await waitForState((s) => !s.ended && !s.paused && s.time > 0.3 && s.time < 40, "playing again");
            await takeEvents();
            await api("POST", "/navigate", { hash: "#/" });
            await waitFor(async () => (await getState()).ended, `${player}: ended after leaving`, 5000, 50);
            assert.deepEqual((await takeEvents()).map(([name, p]) => [name, p.reason]), [["ended", "stop"]]);
        });
    } finally {
        await session.close();
    }
}

async function main() {
    const { server, ...urls } = await serveMedia();
    const only = process.argv.find((arg) => arg.startsWith("--player="))?.split("=")[1];
    try {
        for (const player of only ? [only] : ["mpv", "html5"]) {
            await testPlayer(player, urls);
        }
        console.log("\n[E2E] The plugin player API works with every tested player.");
    } finally {
        server.closeAllConnections();
        server.close();
    }
}

main().catch((err) => {
    console.error(`\n[E2E] FAILED: ${err.stack || err}`);
    process.exit(1);
});
