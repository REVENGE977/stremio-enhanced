const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const distDir = path.resolve(__dirname, "../../dist");
const {
    computePartialPreloadBytes,
    parseAutoPreloadPrefs,
    PRELOAD_AMOUNT_OPTIONS,
} = require(path.join(distDir, "utils/NextEpisodeMatcher.js"));
const { findTailStart, parseByteRange } = require(path.join(distDir, "utils/PartialMedia.js"));

const MB = 1024 * 1024;

function box(type, size) {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(size, 0);
    header.write(type, 4, "latin1");
    return header;
}

/** Random data that looks like an MP4 with its index after the video data. */
function createMp4(size, indexSize) {
    const data = crypto.randomBytes(size);
    box("ftyp", 32).copy(data, 0);
    box("mdat", size - 32 - indexSize).copy(data, 32);
    box("moov", indexSize).copy(data, size - indexSize);
    return data;
}

/** Serves `data`, and lets a test change how. */
async function startSource(t, data) {
    const source = { requests: [], bytesSent: 0, handler: null, bytesPerTick: 0 };
    const server = http.createServer((req, res) => {
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
        const request = { url: req.url, start: range ? Number(range[1]) : 0, end: range?.[2] ? Number(range[2]) : data.length - 1 };
        source.requests.push(request);
        if (source.handler?.(req, res, request)) return;
        res.writeHead(range ? 206 : 200, {
            "Content-Type": "video/mp4",
            "Content-Length": request.end - request.start + 1,
            ...(range ? { "Content-Range": `bytes ${request.start}-${request.end}/${data.length}` } : {}),
        });
        let position = request.start;
        const send = () => {
            while (position <= request.end && !res.destroyed) {
                const chunk = data.subarray(position, Math.min(position + (source.bytesPerTick || 256 * 1024), request.end + 1));
                position += chunk.length;
                source.bytesSent += chunk.length;
                const hasRoom = res.write(chunk);
                if (source.bytesPerTick) return void setTimeout(send, 5);
                if (!hasRoom) return void res.once("drain", send);
            }
            res.end();
        };
        send();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    source.url = `http://127.0.0.1:${server.address().port}`;
    return source;
}

function loadControllers(t, userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "partial-preload-test-"))) {
    let pickedFolder = null;
    const electronMock = {
        app: { getPath: () => userDataDir },
        ipcMain: { handle: () => {}, on: () => {} },
        BrowserWindow: { getAllWindows: () => [] },
        dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [pickedFolder] }) },
        shell: {},
    };
    const originalLoad = Module._load;
    Module._load = function (request, ...args) {
        return request === "electron" ? electronMock : originalLoad.call(this, request, ...args);
    };
    const modules = ["utils/DownloadLibrary.js", "controllers/downloadController.js", "controllers/preloadController.js", ...["Paths", "QueueFile", "Source", "Transfer", "Import"].map((m) => `controllers/downloads/download${m}.js`)]
        .map((file) => path.join(distDir, file));
    modules.forEach((file) => delete require.cache[file]);
    const [library, download, preload] = modules.map((file) => require(file));
    Module._load = originalLoad;

    const env = {
        userDataDir,
        library: library.default,
        downloads: download.downloadController,
        preload: preload.preloadController,
        chooseLocation: (folder) => {
            pickedFolder = folder;
            return preload.preloadController.chooseLocation(null);
        },
    };
    env.preload.init(userDataDir);
    env.stop = () => {
        env.preload.destroy();
        env.library.stop();
    };
    t.after(() => {
        env.stop();
        fs.rmSync(userDataDir, { recursive: true, force: true });
    });
    return env;
}

async function waitFor(check, label, timeoutMs = 10_000) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
        const value = check();
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for ${label}`);
}

async function preloadEpisode(env, url, prefs = {}, stream = { url }, streamingServerUrl = null) {
    env.preload.setPrefs({ enabled: true, mode: "preload", amount: "seconds:30", ...prefs });
    env.preload.updateActiveContext({ metaId: "tt1", type: "series", videoId: "tt1:1:1", seriesName: "Show" });
    const result = await env.preload.triggerPreloadNext({
        metaId: "tt1",
        type: "series",
        seriesName: "Show",
        currentVideoId: "tt1:1:1",
        currentSeason: 1,
        currentEpisode: 1,
        currentDurationSec: 1800,
        nextVideo: { id: "tt1:1:2", season: 1, episode: 2 },
        nextStreams: [{ ...stream, name: "Test" }],
        streamingServerUrl,
    });
    assert.equal(result.status, "started");
}

const isReady = (env) => () => {
    const status = env.preload.getStatus();
    assert.notEqual(status.state, "error", status.reason);
    return status.state === "ready";
};

async function fetchBytes(url, range) {
    const res = await fetch(url, range ? { headers: { Range: `bytes=${range}` } } : {});
    return { status: res.status, contentRange: res.headers.get("content-range"), body: Buffer.from(await res.arrayBuffer()) };
}

const cacheFiles = (env, dir = path.join(env.userDataDir, "preload-cache")) => {
    return fs.existsSync(dir) ? fs.readdirSync(dir).map((file) => file.replace(/^.*\./, "")).sort() : [];
};

test("Preload amount: users who already preload keep getting the full episode", () => {
    assert.equal(parseAutoPreloadPrefs({ enabled: true, mode: "preload", trigger: "percent:50" }).amount, "full");
    assert.equal(parseAutoPreloadPrefs({ enabled: false }).amount, "seconds:120");
    assert.equal(parseAutoPreloadPrefs(null).amount, "seconds:120");
    assert.equal(parseAutoPreloadPrefs({ enabled: true, amount: "seconds:7" }).amount, "full");
    for (const { id } of PRELOAD_AMOUNT_OPTIONS) {
        assert.equal(parseAutoPreloadPrefs({ enabled: true, amount: id }).amount, id);
    }
});

test("Preload amount: the size follows the episode's bitrate and length", () => {
    const hour = 3600;
    const fullSize = 9000 * MB; // 2.5 MB/s
    assert.equal(computePartialPreloadBytes(fullSize, 120, hour), 450 * MB); // 300 MB, plus margin
    assert.ok(computePartialPreloadBytes(fullSize, 30, hour) < computePartialPreloadBytes(fullSize, 300, hour));
    assert.ok(computePartialPreloadBytes(fullSize, 120, null) > 0, "works without a known length");
    assert.equal(computePartialPreloadBytes(200 * MB, 30, hour), 16 * MB, "never less than the minimum");
    assert.equal(computePartialPreloadBytes(18 * MB, 30, hour), null, "small files are downloaded in full");
});

test("Partial media: ranges and the end of the file", (t) => {
    assert.deepEqual(parseByteRange(undefined, 100), { start: 0, end: 99, isRequested: false });
    assert.deepEqual(parseByteRange("bytes=10-", 100), { start: 10, end: 99, isRequested: true });
    assert.deepEqual(parseByteRange("bytes=-10", 100), { start: 90, end: 99, isRequested: true });
    assert.deepEqual(parseByteRange("bytes=10-500", 100), { start: 10, end: 99, isRequested: true });
    assert.equal(parseByteRange("bytes=100-", 100), null);
    assert.equal(parseByteRange("bytes=-", 100), null);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tail-test-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "head");
    const tailOf = (head, fullSize) => {
        fs.writeFileSync(file, head);
        return findTailStart(file, head.length, fullSize);
    };
    assert.equal(tailOf(createMp4(8 * MB, 3 * MB).subarray(0, MB), 8 * MB), 5 * MB, "MP4 with its index at the end");
    const fastStart = Buffer.concat([box("ftyp", 8), box("moov", 8), Buffer.alloc(100)]);
    assert.equal(tailOf(fastStart, 50 * MB), null, "MP4 with its index at the start");
    assert.equal(tailOf(Buffer.alloc(MB, 0x1a), 50 * MB), 48 * MB, "other formats");
});

test("Partial preload: downloads only the start and the index, and plays as the complete file", async (t) => {
    const data = createMp4(60 * MB, 3 * MB);
    const source = await startSource(t, data);
    const env = loadControllers(t);
    await preloadEpisode(env, `${source.url}/episode.mp4`);
    await waitFor(isReady(env), "the preload");

    assert.equal(env.preload.getStatus().isPartial, true);
    assert.deepEqual(cacheFiles(env), ["head", "tail"]);
    assert.equal(env.preload.getCacheInfo().totalBytes, 19 * MB);

    source.requests.length = 0;
    env.preload.setLoadHintVideoId("tt1:1:2");
    const match = env.preload.resolveLocalPlaybackForLoadfile(`${source.url}/episode.mp4`);
    assert.equal(match.isPartial, true);
    env.preload.onLocalPlaybackStarted(match);

    // What a player reads before it can start doesn't need the network.
    assert.ok((await fetchBytes(match.localUrl, `0-${MB}`)).body.equals(data.subarray(0, MB + 1)));
    const index = await fetchBytes(match.localUrl, `${57 * MB}-`);
    assert.equal(index.status, 206);
    assert.equal(index.contentRange, `bytes ${57 * MB}-${60 * MB - 1}/${60 * MB}`);
    assert.ok(index.body.equals(data.subarray(57 * MB)));
    assert.equal(source.requests.length, 0);

    // The rest is filled in from the source, without fetching anything twice.
    assert.ok((await fetchBytes(match.localUrl)).body.equals(data));
    assert.deepEqual(source.requests.map(({ start, end }) => [start, end]), [[16 * MB, 57 * MB - 1]]);
    assert.ok((await fetchBytes(match.localUrl, `${30 * MB}-${31 * MB}`)).body.equals(data.subarray(30 * MB, 31 * MB + 1)));

    // Watching it removes both files.
    env.preload.markVideoWatched("tt1:1:2");
    env.preload.onPlaybackEof();
    await waitFor(() => cacheFiles(env).length === 0, "the cleanup");
});

test("Partial preload: both parts go to the chosen folder, and are kept and cleared together", async (t) => {
    const data = createMp4(60 * MB, 3 * MB);
    const source = await startSource(t, data);
    const env = loadControllers(t);
    const chosen = path.join(env.userDataDir, "My Videos");
    const chosenCache = path.join(chosen, "stremio-enhanced-preload-cache");
    fs.mkdirSync(chosen);
    fs.writeFileSync(path.join(chosen, "holiday.mp4.tail"), "mine");
    await env.chooseLocation(chosen);

    await preloadEpisode(env, `${source.url}/episode.mp4`);
    await waitFor(isReady(env), "the preload");
    assert.deepEqual(cacheFiles(env), []);
    assert.deepEqual(cacheFiles(env, chosenCache), ["head", "tail"]);

    // Same folder in another casing on Windows, then a different one
    if (process.platform === "win32") await env.chooseLocation(chosen.toUpperCase());
    env.preload.onDownloadsRestored();
    assert.deepEqual(cacheFiles(env, chosenCache), ["head", "tail"]);
    env.preload.setPrefs({ location: "" });
    assert.deepEqual(cacheFiles(env, chosenCache), ["head", "tail"]);

    const match = env.preload.resolveLocalPlaybackForLoadfile(`${source.url}/episode.mp4`);
    assert.equal(match?.isPartial, true);
    const played = await fetchBytes(match.localUrl);
    assert.ok(played.body.equals(data), "plays as the complete file");

    const cleared = env.preload.clearPreloadCache();
    assert.deepEqual(cleared, { removedCount: 1, freedBytes: 19 * MB });
    assert.deepEqual(cacheFiles(env, chosenCache), []);
    assert.equal(fs.readFileSync(path.join(chosen, "holiday.mp4.tail"), "utf8"), "mine");
});

test("Partial preload: the rest never comes from another video of the same episode", async (t) => {
    const data = createMp4(40 * MB, MB);
    const source = await startSource(t, data);
    const env = loadControllers(t);
    await preloadEpisode(env, `${source.url}/a.mp4`);
    await waitFor(isReady(env), "the preload");
    source.requests.length = 0;

    env.preload.setLoadHintVideoId("tt1:1:2");
    const match = env.preload.resolveLocalPlaybackForLoadfile(`${source.url}/another-video.mp4`);
    assert.ok((await fetchBytes(match.localUrl)).body.equals(data));
    assert.deepEqual([...new Set(source.requests.map((request) => request.url))], ["/a.mp4"]);
});

test("Partial preload: the rest of a torrent comes from the link Stremio asked for, which has its trackers", async (t) => {
    const data = createMp4(40 * MB, MB);
    const source = await startSource(t, data);
    const infoHash = "a".repeat(40);
    source.handler = (req, res) => {
        if (req.method !== "POST") return false;
        res.end(JSON.stringify({ files: [{ name: "Show.S01E02.mp4", length: data.length }] }));
        return true;
    };
    const env = loadControllers(t);
    await preloadEpisode(env, null, {}, { infoHash, fileIdx: 0 }, source.url);
    await waitFor(isReady(env), "the preload");
    source.requests.length = 0;

    const requestedUrl = `${source.url}/${infoHash}/0?tr=tracker`;
    const match = env.preload.resolveLocalPlaybackForLoadfile(requestedUrl);
    assert.ok((await fetchBytes(match.localUrl)).body.equals(data));
    assert.deepEqual([...new Set(source.requests.map((request) => request.url))], [`/${infoHash}/0?tr=tracker`]);
});

test("Partial preload: starting the episode early plays what's there so far", async (t) => {
    const data = createMp4(60 * MB, MB);
    const source = await startSource(t, data);
    source.bytesPerTick = 256 * 1024;
    const env = loadControllers(t);
    for (const amount of ["full", "seconds:300"]) {
        env.preload.setLoadHintVideoId(null);
        await preloadEpisode(env, `${source.url}/${amount}.mp4`, { amount });
        await waitFor(() => env.downloads.getActivePreloadJobs()[0]?.received > 6 * MB, "some progress");

        source.bytesPerTick = 0;
        env.preload.setLoadHintVideoId("tt1:1:2");
        const match = env.preload.resolveLocalPlaybackForLoadfile(`${source.url}/${amount}.mp4`);
        assert.equal(match?.isPartial, true);
        env.preload.onLocalPlaybackStarted(match);
        await waitFor(() => env.downloads.getActivePreloadJobs().length === 0, "the download to stop");

        source.requests.length = 0;
        assert.ok((await fetchBytes(match.localUrl)).body.equals(data));
        assert.ok(source.requests[0].start >= 4 * MB, "the downloaded part isn't fetched again");
        source.bytesPerTick = 256 * 1024;
        env.preload.markVideoWatched("tt1:1:2");
        env.preload.onPlaybackStopped();
        await waitFor(() => cacheFiles(env).length === 0, "the cleanup");
    }
});

test("Partial preload: with too little downloaded, the episode is streamed as usual", async (t) => {
    const source = await startSource(t, createMp4(60 * MB, MB));
    source.bytesPerTick = 1024;
    const env = loadControllers(t);
    await preloadEpisode(env, `${source.url}/slow.mp4`);
    await waitFor(() => env.downloads.getActivePreloadJobs()[0]?.received > 0, "some progress");
    env.preload.setLoadHintVideoId("tt1:1:2");
    assert.equal(env.preload.resolveLocalPlaybackForLoadfile(`${source.url}/slow.mp4`), null);
    env.preload.onPlaybackSwitchedToRemote(`${source.url}/slow.mp4`);
    await waitFor(() => env.downloads.getActivePreloadJobs().length === 0 && cacheFiles(env).length === 0, "the cancellation");
});

test("Partial preload: continues where it left off when the source drops the connection", async (t) => {
    const data = createMp4(40 * MB, MB);
    const source = await startSource(t, data);
    const env = loadControllers(t);
    await preloadEpisode(env, `${source.url}/a.mp4`);
    await waitFor(isReady(env), "the preload");
    const match = env.preload.resolveLocalPlaybackForLoadfile(`${source.url}/a.mp4`);

    let failures = 0;
    source.handler = (_req, res, { start, end }) => {
        failures += 1;
        if (failures === 2) return void res.writeHead(503).end() ?? true;
        if (failures > 3) return false;
        res.writeHead(206, { "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${data.length}` });
        res.write(data.subarray(start, start + 5 * MB), () => res.destroy());
        return true;
    };
    assert.ok((await fetchBytes(match.localUrl)).body.equals(data));
    assert.ok(failures > 3);
});

test("Partial preload: reports when the rest is gone, or replaced by another file", async (t) => {
    const source = await startSource(t, createMp4(40 * MB, MB));
    const env = loadControllers(t);
    await preloadEpisode(env, `${source.url}/a.mp4`);
    await waitFor(isReady(env), "the preload");
    const match = env.preload.resolveLocalPlaybackForLoadfile(`${source.url}/a.mp4`);
    const failed = [];
    env.preload.setPartialFailureListener((videoId) => failed.push(videoId));

    source.handler = (_req, res) => { res.writeHead(404).end(); return true; };
    await assert.rejects(fetchBytes(match.localUrl));
    source.handler = (_req, res, { start }) => {
        res.writeHead(206, { "Content-Range": `bytes ${start}-${start + 9}/12345678` }).end(Buffer.alloc(10));
        return true;
    };
    await assert.rejects(fetchBytes(match.localUrl));
    assert.deepEqual(failed, ["tt1:1:2", "tt1:1:2"]);
});

test("Partial preload: survives a restart, and older versions of the app ignore it", async (t) => {
    const data = createMp4(40 * MB, MB);
    const source = await startSource(t, data);
    const env = loadControllers(t);
    await preloadEpisode(env, `${source.url}/a.mp4`);
    await waitFor(isReady(env), "the preload");

    const [saved] = JSON.parse(fs.readFileSync(path.join(env.userDataDir, "preload-index.json"), "utf8"));
    assert.equal(saved.path, undefined, "older versions only use entries with a path");

    env.stop();
    const restarted = loadControllers(t, env.userDataDir);
    await restarted.library.serverUrl();
    restarted.preload.onDownloadsRestored();
    restarted.preload.setLoadHintVideoId("tt1:1:2");
    const match = restarted.preload.resolveLocalPlaybackForLoadfile(`${source.url}/a.mp4`);
    assert.equal(match?.isPartial, true);
    assert.ok((await fetchBytes(match.localUrl)).body.equals(data));
});

test("Partial preload: a source that can't send parts of a file isn't downloaded in full instead", async (t) => {
    const data = createMp4(40 * MB, MB);
    const source = await startSource(t, data);
    source.handler = (_req, res) => {
        res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": data.length });
        res.write(data.subarray(0, MB));
        return true;
    };
    const env = loadControllers(t);
    await preloadEpisode(env, `${source.url}/a.mp4`);
    await waitFor(() => env.preload.getStatus().state === "error", "the preload to be refused");
    assert.match(env.preload.getStatus().reason, /only be preloaded in full/);
});

test("Partial preload: \"Keep downloaded\" always gets the full episode", async (t) => {
    const data = createMp4(40 * MB, MB);
    const source = await startSource(t, data);
    const env = loadControllers(t);
    await preloadEpisode(env, `${source.url}/a.mp4`, { mode: "keep", amount: "seconds:30" });
    await waitFor(isReady(env), "the download");
    assert.equal((await env.library.getByVideoId("tt1:1:2")).size, data.length);
});
