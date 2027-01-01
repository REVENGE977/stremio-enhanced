const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const Module = require("node:module");
const { EventEmitter } = require("node:events");

const distDir = path.resolve(__dirname, "../../dist");
const { getPlayingTorrent } = require(path.join(distDir, "utils/StreamDownload.js"));

const A = "a".repeat(40);
const B = "b".repeat(40);

/** Loads the controller with a fake download queue, and a local server that records what's removed. */
async function setup(t) {
    const removed = [];
    const server = http.createServer((req, res) => {
        removed.push(req.url);
        res.end("{}");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const serverUrl = `http://127.0.0.1:${server.address().port}/`;

    const downloading = new Set();
    const controllerPath = path.join(distDir, "controllers/closedTorrentController.js");
    const load = Module._load;
    Module._load = function (request, parent, ...rest) {
        if (request === "electron") return { ipcMain: new EventEmitter() };
        if (request.endsWith("/downloadController")) {
            return { downloadController: { isDownloadingTorrent: (hash) => downloading.has(hash) } };
        }
        return load.call(this, request, parent, ...rest);
    };
    delete require.cache[controllerPath];
    const { closedTorrentController: controller } = require(controllerPath);
    Module._load = load;

    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.after(() => server.close());
    /** Skips the delay, then gives a request time to arrive. */
    const settle = async () => {
        t.mock.timers.tick(1500);
        await new Promise((resolve) => setImmediate(resolve));
        for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
        await fetch(`${serverUrl}ping`);
        return removed.filter((url) => url !== "/ping");
    };
    return { controller, downloading, serverUrl, settle, torrent: (infoHash) => ({ infoHash, serverUrl }) };
}

test("closing a video stops its torrent", async (t) => {
    const { controller, torrent, settle } = await setup(t);
    controller.setPlaying(torrent(A), true);
    controller.setPlaying(null, true);
    assert.deepEqual(await settle(), [`/${A}/remove`]);
});

test("nothing is stopped when the user wants to keep downloading", async (t) => {
    const { controller, torrent, settle } = await setup(t);
    controller.setPlaying(torrent(A), false);
    controller.setPlaying(null, false);
    assert.deepEqual(await settle(), []);
});

test("opening the same torrent again, or another episode in it, keeps it", async (t) => {
    const { controller, torrent, settle } = await setup(t);
    controller.setPlaying(torrent(A), true);
    controller.setPlaying(torrent(A), true);
    controller.setPlaying(null, true);
    controller.setPlaying(torrent(A.toUpperCase()), true);
    assert.deepEqual(await settle(), []);
});

test("nothing is stopped while it isn't known yet what the next video plays", async (t) => {
    const { controller, torrent, settle } = await setup(t);
    controller.setPlaying(torrent(A), true);
    controller.setPlaying(null, true);
    controller.setOpening();
    assert.deepEqual(await settle(), []);
    controller.setPlaying(torrent(A), true); // It was the same one again
    assert.deepEqual(await settle(), []);

    controller.setPlaying(null, true);
    controller.setOpening();
    assert.deepEqual(await settle(), []);
    controller.setPlaying(torrent(B), true);
    assert.deepEqual(await settle(), [`/${A}/remove`]);
});

test("switching to another torrent stops only the previous one", async (t) => {
    const { controller, torrent, settle } = await setup(t);
    controller.setPlaying(torrent(A), true);
    controller.setPlaying(torrent(B), true);
    assert.deepEqual(await settle(), [`/${A}/remove`]);
});

test("a torrent that's being downloaded or is open in an external player is kept", async (t) => {
    const { controller, downloading, torrent, serverUrl, settle } = await setup(t);
    downloading.add(A);
    controller.setPlaying(torrent(A), true);
    controller.setPlaying(null, true);
    await settle();
    controller.keepForExternalPlayer(`#EXTM3U\n#EXTINF:0\n${serverUrl}${B}/3`);
    controller.setPlaying(torrent(B), true);
    controller.setPlaying(null, true);
    assert.deepEqual(await settle(), []);
});

test("only valid torrents on this computer's server are stopped", async (t) => {
    const { controller, settle, serverUrl } = await setup(t);
    for (const bad of [
        { infoHash: "../settings", serverUrl },
        { infoHash: A, serverUrl: "http://192.168.1.20:11470/" },
        { infoHash: A, serverUrl: "file:///C:/" },
        { infoHash: A },
        "text",
    ]) {
        controller.setPlaying(bad, true);
        controller.setPlaying(null, true);
    }
    assert.deepEqual(await settle(), []);
});

test("finds the torrent behind a stream", () => {
    const serverUrls = ["http://192.168.1.5:11470/", "http://127.0.0.1:11470/", null];
    const local = { infoHash: A, serverUrl: "http://127.0.0.1:11470/" };
    assert.deepEqual(getPlayingTorrent({ infoHash: A.toUpperCase(), fileIdx: 1, serverUrls }), local);
    // The server's own address can be missing the port, so the one in the stream's link comes first
    assert.deepEqual(getPlayingTorrent({
        infoHash: A,
        streamingLink: `http://127.0.0.1:11470/${A}/0?`,
        serverUrls: ["http://127.0.0.1", "http://127.0.0.1:11470/"],
    }), local);
    // Debrid links can name the torrent too, but the server doesn't download it for them
    assert.equal(getPlayingTorrent({ infoHash: A, url: "https://debrid.example/file.mkv", serverUrls }), null);
    assert.equal(getPlayingTorrent({ url: "https://example.com/file.mkv", serverUrls }), null);
    assert.equal(getPlayingTorrent({ infoHash: A, serverUrls: ["http://192.168.1.5:11470/"] }), null);
});
