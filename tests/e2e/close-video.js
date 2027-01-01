/**
 * Live Electron E2E test for "When Closing a Video", with both video players: closing a video stops its torrent,
 * and "Close and download in background" closes it but keeps it downloading.
 *
 * Always uses a clean guest profile and a stand-in streaming server, so it never touches an account,
 * a real torrent, or your Downloads folder.
 *
 * Usage:
 *   npm run dist && npm run test:e2e:close-video
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

for (const flag of ["--clean", "--no-server"]) {
    if (!process.argv.includes(flag)) process.argv.push(flag);
}
const { launchApp, waitForStremioReady, waitFor, runStep, sleep } = require("./harness");
const { serveMedia } = require("./media-server");

const BUTTON = "document.getElementById('enhanced-background-download')";
const BACK = `document.querySelector('[class*="player-nav-"] > [class*="player-button-"]:first-child')`;

async function testPlayer(player, { serverUrl, removedTorrents }) {
    const session = await launchApp({ playerSettings: { videoPlayer: player } });
    const { api, screenshotsDir } = session;
    const evaluate = async (code) => (await api("POST", "/eval", { code })).result;
    let nextHash = player === "mpv" ? 1 : 101;

    const open = async (infoHash) => {
        const stream = zlib.deflateSync(JSON.stringify({ infoHash, fileIdx: 0 })).toString("base64");
        await api("POST", "/navigate", { hash: `#/player/${encodeURIComponent(stream)}` });
        await waitFor(() => evaluate(`Boolean(${BACK})`), "the player");
    };
    const newTorrent = () => String(nextHash++).padStart(40, "0");
    const isClosed = () => evaluate("!location.hash.startsWith('#/player')");
    const choose = async (value) => {
        await api("POST", "/navigate", { hash: "#/settings/enhanced/player" });
        await waitFor(() => evaluate("Boolean(document.getElementById('closeVideoActionSelect')?.offsetParent)"), "the setting", 15000);
        await evaluate(`(() => {
            const select = document.getElementById('closeVideoActionSelect');
            select.value = '${value}';
            select.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        assert.equal(await evaluate("localStorage.getItem('enhanced_close_video_action')"), value);
    };

    try {
        await runStep(`[${player}] App ready`, async () => {
            const { state } = await waitForStremioReady(api);
            assert.equal(state.mpv.available, player === "mpv");
            const folder = path.join(session.userDataDir, "preload-cache"); // Allowed without asking the user
            fs.mkdirSync(folder, { recursive: true });
            await evaluate(`(async () => {
                localStorage.setItem('enhanced_download_folder', ${JSON.stringify(folder)});
                const core = window.core || window.services.core;
                const { profile } = await core.getState('ctx');
                await core.dispatch({ action: 'Ctx', args: { action: 'UpdateSettings', args: { ...profile.settings, streamingServerUrl: ${JSON.stringify(serverUrl)} } } });
            })()`);
            await waitFor(() => evaluate(`(async () => {
                const core = window.core || window.services.core;
                return (await core.getState('streaming_server'))?.settings?.type === 'Ready';
            })()`), "the stand-in streaming server to be online");
            await api("POST", "/navigate", { hash: "#/" });
        });

        await runStep(`[${player}] Closing a video stops its torrent`, async () => {
            const torrent = newTorrent();
            await open(torrent);
            await waitFor(() => evaluate(`Boolean(${BUTTON})`), "the background download button");
            await api("POST", "/screenshot", { path: path.join(screenshotsDir, `close-video-${player}.png`) });
            await sleep(2500);
            assert.ok(!removedTorrents.includes(torrent), "Must not stop while the video is open");
            await evaluate(`${BACK}.click()`);
            await waitFor(isClosed, "the player to close");
            await waitFor(() => removedTorrents.includes(torrent), "the torrent to be stopped", 5000);
        });

        await runStep(`[${player}] Opening the same video again right away keeps its torrent`, async () => {
            const torrent = newTorrent();
            await open(torrent);
            await waitFor(() => evaluate(`Boolean(${BUTTON})`), "the background download button");
            await evaluate(`(async () => {
                const { hash } = location;
                location.hash = '#/';
                await new Promise((resolve) => setTimeout(resolve, 1200));
                location.hash = hash;
            })()`);
            await sleep(4000);
            assert.ok(!removedTorrents.includes(torrent), "Must not stop a video that was opened again");
            await evaluate(`${BACK}.click()`);
            await waitFor(() => removedTorrents.includes(torrent), "the torrent to be stopped", 5000);
        });

        await runStep(`[${player}] The button closes the video and downloads it`, async () => {
            const torrent = newTorrent();
            await open(torrent);
            await waitFor(() => evaluate(`Boolean(${BUTTON})`), "the background download button");
            await evaluate(`${BUTTON}.click()`);
            await waitFor(isClosed, "the player to close");
            const download = await waitFor(() => evaluate(
                `window.StremioEnhancedAPI.getDownloads().then((all) => all.find((d) => d.infoHash === '${torrent}' && d.state === 'progressing'))`
            ), "the download to run");
            await sleep(3000);
            assert.ok(!removedTorrents.includes(torrent), "Must not stop a torrent that's being downloaded");
            assert.equal(await evaluate(`Boolean(${BUTTON})`), false);
            await evaluate(`window.StremioEnhancedAPI.cancelDownload(${JSON.stringify(download.id)})`);
        });

        await runStep(`[${player}] "Keep downloading" doesn't stop anything and has no button`, async () => {
            await choose("keep");
            const torrent = newTorrent();
            await open(torrent);
            await sleep(3000);
            assert.equal(await evaluate(`Boolean(${BUTTON})`), false);
            await evaluate(`${BACK}.click()`);
            await waitFor(isClosed, "the player to close");
            await sleep(3000);
            assert.ok(!removedTorrents.includes(torrent));
        });
    } finally {
        await session.close();
    }
}

async function main() {
    const media = await serveMedia();
    try {
        for (const player of ["mpv", "html5"]) await testPlayer(player, media);
        console.log("\n[E2E] All close video checks passed.");
    } finally {
        media.server.closeAllConnections();
        media.server.close();
    }
}

main().catch((err) => {
    console.error("\n[E2E FAIL]", err);
    process.exit(1);
});
