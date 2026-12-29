/**
 * Live Electron E2E test for "Pause playback when minimized" with both video players:
 * playback pauses when the window is minimized or hidden to the tray, and resumes when it's back,
 * unless the user paused it themselves or the setting is off.
 *
 * Always uses a clean guest profile and a locally served media file, so it never touches an account.
 * Plays a generated silent WAV by default. Set E2E_MEDIA_FILE to test with a real video file.
 *
 * Usage:
 *   npm run dist && npm run test:e2e:pause-on-minimize
 */
const assert = require("node:assert/strict");
const zlib = require("node:zlib");

for (const flag of ["--clean", "--no-server"]) {
    if (!process.argv.includes(flag)) process.argv.push(flag);
}
const { launchApp, waitForStremioReady, waitFor, runStep, sleep } = require("./harness");
const { serveMedia } = require("./media-server");

async function testPlayer(player, { serverUrl, mediaUrl }) {
    const session = await launchApp({ playerSettings: { videoPlayer: player } });
    const { api } = session;

    const evaluate = async (code) => (await api("POST", "/eval", { code })).result;
    const windowOp = async (op, extra = {}) => (await api("POST", "/window", { op, ...extra })).result;
    const getPlayback = async () => {
        if (player === "mpv") {
            const { result } = await api("POST", "/preload-action", { action: "getMpvState" });
            return { time: result.timePos, paused: result.paused };
        }
        return evaluate(`(() => {
            const v = document.querySelector('video');
            return v ? { time: v.currentTime, paused: v.paused } : { time: 0, paused: true };
        })()`);
    };
    const isAdvancing = async () => {
        const before = await getPlayback();
        await sleep(700);
        const after = await getPlayback();
        return !after.paused && after.time > before.time + 0.2;
    };
    const expectPlaying = (label) => waitFor(isAdvancing, `${player}: playing ${label}`, 6000, 50);
    const expectPaused = async (label) => {
        await waitFor(async () => (await getPlayback()).paused, `${player}: paused ${label}`, 5000, 50);
        await sleep(700); // Must also stay paused
        assert.equal((await getPlayback()).paused, true, `${player}: must stay paused ${label}`);
    };
    // Same as the user pressing Space: goes through Stremio Web, whichever player is active.
    const pressSpace = () => api("POST", "/keys", { keyCode: "Space" });
    // A minimized window gets no key presses, so stand in for media keys by controlling the player directly.
    const setPausedDirectly = (paused) => evaluate(
        player === "mpv"
            ? `window.ipc.postMessage({ type: 6, args: ['mpv-set-prop', ['pause', ${paused}]] })`
            : `void document.querySelector('video').${paused ? "pause" : "play"}()`
    );
    const getSetting = () => evaluate(
        `JSON.parse(localStorage.getItem('profile') || '{}')?.settings?.pauseOnMinimize === true`
    );

    try {
        await runStep(`[${player}] App ready with the right player`, async () => {
            const { state } = await waitForStremioReady(api);
            assert.equal(state.mpv.available, player === "mpv");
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

        const setSetting = async (enabled) => {
            const selector = player === "mpv"
                ? `document.querySelector('[aria-label="Pause playback when minimized"]')`
                : `document.getElementById('pauseonminimizeToggle')`;
            await api("POST", "/navigate", { hash: player === "mpv" ? "#/settings/device" : "#/settings/enhanced/player" });
            await waitFor(() => evaluate(`Boolean(${selector}?.offsetParent)`), "the pause on minimize toggle", 15000);
            if ((await getSetting()) !== enabled) await evaluate(`${selector}.click()`);
            await waitFor(async () => (await getSetting()) === enabled, `the setting to be saved as ${enabled}`);
        };
        const startPlayback = async () => {
            const stream = zlib.deflateSync(JSON.stringify({ url: mediaUrl })).toString("base64");
            await api("POST", "/navigate", { hash: `#/player/${encodeURIComponent(stream)}` });
            await waitFor(isAdvancing, `${player} playback to start`, 30000, 100);
        };

        await runStep(`[${player}] Setting is off: minimizing keeps playing`, async () => {
            await startPlayback();
            await windowOp("minimize");
            await sleep(500);
            await expectPlaying("while minimized with the setting off");
            await windowOp("restore");
            await expectPlaying("after restore with the setting off");
        });

        await runStep(`[${player}] Setting can be turned on from Settings`, async () => {
            await setSetting(true);
            await startPlayback();
        });

        const transitions = [
            { name: "minimize", hide: "minimize", show: "restore" },
            { name: "hide to tray", hide: "hide", show: "show" },
            { name: "minimize while maximized", hide: "minimize", show: "restore", before: ["maximize"], after: ["unmaximize"] },
            {
                name: "minimize while fullscreen", hide: "minimize", show: "restore",
                before: ["fullscreen", { enabled: true }], after: ["fullscreen", { enabled: false }],
            },
        ];
        for (const t of transitions) {
            await runStep(`[${player}] ${t.name}: pauses, then resumes`, async () => {
                if (t.before) {
                    await windowOp(...t.before);
                    await sleep(800);
                }
                await expectPlaying(`before ${t.name}`);
                const before = await windowOp("state");
                await windowOp(t.hide);
                await expectPaused(`after ${t.name}`);
                const pausedAt = (await getPlayback()).time;
                await windowOp(t.show);
                await expectPlaying(`after coming back from ${t.name}`);
                assert.ok((await getPlayback()).time >= pausedAt - 0.5, "Must continue from the same position");
                const after = await windowOp("state");
                assert.equal(after.maximized, before.maximized);
                assert.equal(after.fullscreen, before.fullscreen);
                if (t.after) {
                    await windowOp(...t.after);
                    await sleep(800);
                }
            });
        }

        await runStep(`[${player}] Paused by the user: stays paused after restore`, async () => {
            await pressSpace();
            await expectPaused("by the user");
            await windowOp("minimize");
            await sleep(500);
            await windowOp("restore");
            await expectPaused("after restore");
            await pressSpace();
            await expectPlaying("after the user resumes");
        });

        await runStep(`[${player}] Resumed and paused again while minimized: stays paused`, async () => {
            await windowOp("minimize");
            await expectPaused("after minimizing");
            await setPausedDirectly(false);
            await expectPlaying("while minimized, by the user's choice");
            await setPausedDirectly(true);
            await expectPaused("again by the user");
            await windowOp("restore");
            await expectPaused("after restore");
            await pressSpace();
            await expectPlaying("after the user resumes");
        });

        await runStep(`[${player}] Repeated and rapid minimize/restore ends up playing`, async () => {
            for (const delay of [400, 150, 60, 20, 0, 0]) {
                await windowOp("minimize");
                await sleep(delay);
                await windowOp("restore");
                await sleep(delay);
            }
            await expectPlaying("after rapid minimize/restore");
            await windowOp("minimize");
            await expectPaused("after a final minimize");
            await windowOp("restore");
            await expectPlaying("after a final restore");
        });

        await runStep(`[${player}] Setting can be turned off again`, async () => {
            await setSetting(false);
            await startPlayback();
            await windowOp("minimize");
            await sleep(500);
            await expectPlaying("while minimized with the setting off");
            await windowOp("restore");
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
        console.log("\n[E2E] Pause on minimize works with every tested player.");
    } finally {
        server.closeAllConnections();
        server.close();
    }
}

main().catch((err) => {
    console.error(`\n[E2E] FAILED: ${err.stack || err}`);
    process.exit(1);
});
