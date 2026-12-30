/** Download manager (issue #166). */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const distDir = path.resolve(__dirname, "../../dist");
const {
    createDownloadRequest, isDownloadable, isPlaylistUrl,
} = require(path.join(distDir, "utils/StreamDownload.js"));
const { streamKey } = require(path.join(distDir, "utils/StreamKey.js"));
const { formatBytes, formatRemaining } = require(path.join(distDir, "utils/DownloadFormat.js"));

const HASH = "a".repeat(40);
const SERVER = "http://127.0.0.1:11470/";
const SIZE = 400_000;

const episode = {
    url: "https://cdn.example/v.mkv",
    downloadLink: "https://cdn.example/v.mkv",
    serverUrls: [SERVER],
    videoId: "tt1:1:2", metaId: "tt1", type: "series", name: "Show: Part/Two", season: 1, episode: 2, episodeTitle: "Pilot",
};

test("Requests: names, folders and IDs", () => {
    const request = createDownloadRequest(episode, "D:\\Videos");
    assert.equal(request.relativePath, "Show - Part - Two/Season 1/Show - Part - Two - S01E02");
    assert.equal(request.name, "Show: Part/Two · S01E02 · Pilot");
    assert.equal(request.id, "enhanced:tt1:1:2:https://cdn.example/v.mkv");
    assert.equal(request.folder, "D:\\Videos");
    assert.equal(request.keepExisting, true);

    const movie = createDownloadRequest({ url: "https://cdn.example/a.mp4", videoId: "tt2", metaId: "tt2", name: "S.H.I.E.L.D." }, null);
    assert.equal(movie.relativePath, "S.H.I.E.L.D/S.H.I.E.L.D");

    const untitled = createDownloadRequest({ url: "https://cdn.example/a.mp4", filename: "Some.Movie.2020.mkv" }, null);
    assert.equal(untitled.name, "Some.Movie.2020");
    assert.equal(untitled.meta.videoId, "file:https://cdn.example/a.mp4");
    assert.equal(createDownloadRequest({ url: "https://cdn.example/a.mp4", name: "../.." }, null).relativePath, "Video/Video");
});

test("Requests: torrents, proxied streams, and streams without a file", () => {
    const torrent = createDownloadRequest({ infoHash: HASH, fileIdx: 3, downloadLink: `${SERVER}${HASH}/3?`, serverUrls: [SERVER] }, null);
    assert.deepEqual([torrent.source.infoHash, torrent.source.fileIdx, torrent.serverUrl], [HASH, 3, SERVER]);

    const fromLink = createDownloadRequest({ downloadLink: `${SERVER}${HASH}/-1?tr=x`, serverUrls: [SERVER] }, null);
    assert.deepEqual([fromLink.source.infoHash, fromLink.source.fileIdx], [HASH, null]);
    // Other sites can use the same kind of address
    const site = `https://cdn.example/${HASH}/1`;
    assert.equal(createDownloadRequest({ downloadLink: site, serverUrls: [SERVER] }, null).source.url, site);

    const proxied = { ...episode, needsProxy: true, streamingLink: `${SERVER}proxy/abc/v.mkv` };
    assert.equal(createDownloadRequest(proxied, null).source.url, `${SERVER}proxy/abc/v.mkv`);

    assert.equal(isDownloadable({ downloadLink: "https://www.youtube.com/watch?v=1", url: null }), false);
    assert.equal(isDownloadable({ url: "file:///etc/passwd" }), false);
    assert.equal(isDownloadable({}), false);
    assert.equal(isPlaylistUrl("https://a.b/live.m3u8?token=1"), true);
    assert.equal(isPlaylistUrl("https://a.b/v.mkv?x=.m3u8"), false);
});

test("Sizes and remaining time", () => {
    assert.deepEqual([0, 1023, 1536, 5.5 * 1024 ** 3].map(formatBytes), ["0 B", "1023 B", "2 KB", "5.50 GB"]);
    assert.deepEqual([5, 61, 3700].map(formatRemaining), ["5 s left", "2 min left", "1 h 2 min left"]);
});

async function setup(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "issue-166-test-"));
    const downloads = path.join(root, "downloads");
    fs.mkdirSync(downloads);
    const electronMock = {
        app: { getPath: (name) => (name === "downloads" ? downloads : root) },
        ipcMain: { handle: () => {}, on: () => {} },
        BrowserWindow: { getAllWindows: () => [] },
        dialog: {},
        shell: {},
    };
    const origLoad = Module._load;
    Module._load = function (request, ...rest) {
        return request === "electron" ? electronMock : origLoad.call(this, request, ...rest);
    };
    const mods = ["utils/TrustedPaths.js", "utils/DownloadLibrary.js", "controllers/downloadController.js", "controllers/preloadController.js",
        ...["Paths", "QueueFile", "Source", "Transfer", "Import"].map((m) => `controllers/downloads/download${m}.js`)].map((m) => path.join(distDir, m));
    // Like starting the app again
    const load = () => {
        for (const m of mods) delete require.cache[m];
        return { library: require(mods[1]).default, downloads: require(mods[2]).downloadController, preload: require(mods[3]).preloadController };
    };

    // Every byte tells its position and source, so a file put together wrongly is noticed
    const content = (source) => Buffer.from(Array.from({ length: SIZE }, (_, i) => (i * 7 + source) % 251));
    const gate = { open: true, waiting: [] };
    const release = () => { gate.open = true; gate.waiting.splice(0).forEach((next) => next()); };
    const ranges = [];
    const creates = [];
    const server = http.createServer(async (req, res) => {
        ranges.push(req.headers.range ?? null);
        if (req.url.startsWith("/live")) {
            res.writeHead(200, { "Content-Type": "application/vnd.apple.mpegurl" });
            return res.end("#EXTM3U");
        }
        if (req.url.startsWith("/broken")) {
            res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": SIZE });
            return res.write(content(9).subarray(0, 50_000), () => setTimeout(() => res.destroy(), 50));
        }
        if (req.url.endsWith("/create")) {
            let body = "";
            for await (const chunk of req) body += chunk;
            creates.push(JSON.parse(body));
            res.writeHead(200, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({
                files: [{ name: "E01.mkv", length: 9 }, { name: "E02.mkv", length: 5 }, { name: "E03.mkv", length: 7 }],
                ...(creates.at(-1).guessFileIdx ? { guessedFileIdx: 1 } : {}),
            }));
        }
        const start = Number(/bytes=(\d+)-/.exec(req.headers.range ?? "")?.[1] ?? 0);
        const body = content(Number(req.url.slice(1, 2)) || 0).subarray(start);
        res.writeHead(start ? 206 : 200, {
            "Content-Type": "video/mp4", "Content-Length": body.length, "Accept-Ranges": "bytes",
            ...(start ? { "Content-Range": `bytes ${start}-${SIZE - 1}/${SIZE}` } : {}),
        });
        res.write(body.subarray(0, 100_000));
        if (!gate.open) await new Promise((r) => gate.waiting.push(r));
        res.end(body.subarray(100_000));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${server.address().port}`;

    t.after(() => {
        release();
        server.closeAllConnections();
        server.close();
        Module._load = origLoad;
        for (const m of mods) delete require.cache[m];
        fs.rmSync(root, { recursive: true, force: true });
    });
    const request = (file, extra = {}) =>
        createDownloadRequest({ url: `${url}/${file}`, videoId: "tt1", metaId: "tt1", type: "movie", name: "Movie", ...extra }, null);
    return { root, url, creates, downloads, load, gate, release, ranges, content, request, folder: path.join(downloads, "Movie") };
}

async function until(fn, what) {
    for (let i = 0; i < 300; i++) {
        if (await fn()) return;
        await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`Timed out waiting for ${what}`);
}

test("Pause survives a restart, and resuming continues the same file", async (t) => {
    const env = await setup(t);
    let app = env.load();
    env.gate.open = false;
    const request = env.request("1.mp4");
    const state = () => app.downloads.getJobById(request.id)?.state;
    app.downloads.enqueueRequests([request]);
    const part = path.join(env.folder, "Movie.mp4.part");
    await until(() => fs.existsSync(part) && fs.statSync(part).size >= 100_000, "the first part");

    assert.equal(app.downloads.pauseJob(request.id), true);
    await until(() => state() === "paused", "the pause");
    assert.equal(app.downloads.pauseJob(request.id), false);
    app.downloads.resumePreloadDownloads();
    assert.equal(state(), "paused", "only the user resumes it");

    app = env.load();
    app.downloads.initIPC();
    assert.equal(state(), "paused");
    env.release();
    assert.equal(app.downloads.resumeJob(request.id), true);
    await until(() => state() === "completed", "the rest");
    assert.match(env.ranges.at(-1), /^bytes=[1-9]/);
    assert.deepEqual(fs.readFileSync(path.join(env.folder, "Movie.mp4")), env.content(1));
    assert.equal(app.library.has(path.join(env.folder, "Movie.mp4")), true);
});

test("Resuming while the pause is still taking effect", async (t) => {
    const env = await setup(t);
    const { downloads } = env.load();
    env.gate.open = false;
    const request = env.request("1.mp4");
    downloads.enqueueRequests([request]);
    await until(() => downloads.getJobById(request.id).state === "progressing", "the start");
    downloads.pauseJob(request.id);
    downloads.resumeJob(request.id);
    env.release();
    await until(() => downloads.getJobById(request.id).state === "completed", "the download");
    assert.deepEqual(fs.readFileSync(path.join(env.folder, "Movie.mp4")), env.content(1));
});

test("Existing files are kept, and partial files of other downloads aren't continued", async (t) => {
    const env = await setup(t);
    const { downloads } = env.load();
    fs.mkdirSync(env.folder);
    fs.writeFileSync(path.join(env.folder, "Movie.mp4"), "mine");
    fs.writeFileSync(path.join(env.folder, "Movie (2).mp4.part"), "other");
    const request = env.request("2.mp4");
    downloads.enqueueRequests([request]);
    await until(() => downloads.getJobById(request.id).state === "completed", "the download");
    assert.equal(fs.readFileSync(path.join(env.folder, "Movie.mp4"), "utf8"), "mine");
    assert.deepEqual(fs.readFileSync(path.join(env.folder, "Movie (3).mp4")), env.content(2));
});

test("Failed downloads stay after a restart, and can be removed", async (t) => {
    const env = await setup(t);
    let app = env.load();
    const request = env.request("broken.mp4");
    const state = () => app.downloads.getJobById(request.id)?.state;
    const part = path.join(env.folder, "Movie.mp4.part");
    app.downloads.enqueueRequests([request]);
    await until(() => state() === "failed", "the failure");

    app = env.load();
    app.downloads.initIPC();
    assert.equal(state(), "failed");
    assert.ok(app.downloads.getJobById(request.id).error);

    // Another version leaves the partial file of the failed one alone
    fs.writeFileSync(part, "from the broken source");
    const working = env.request("3.mp4");
    app.downloads.enqueueRequests([working]);
    await until(() => app.downloads.getJobById(working.id).state === "completed", "the other version");
    assert.equal(state(), "failed");
    assert.equal(fs.readFileSync(part, "utf8"), "from the broken source");
    assert.deepEqual(fs.readFileSync(path.join(env.folder, "Movie (2).mp4")), env.content(3));
    assert.equal(app.downloads.removeFailedJob(request.id), true);

    const other = env.request("broken.mp4", { videoId: "tt2", metaId: "tt2", name: "Other" });
    app.downloads.enqueueRequests([other]);
    await until(() => app.downloads.getJobById(other.id).state === "failed", "the second failure");
    assert.equal(app.downloads.removeFailedJob(other.id), true);
    assert.equal(app.downloads.getJobById(other.id), null);
    assert.equal(fs.existsSync(path.join(env.downloads, "Other", "Other.mp4.part")), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(env.root, "downloads-queue.json"), "utf8")), []);
});

test("Playlists aren't saved as videos", async (t) => {
    const env = await setup(t);
    const { downloads } = env.load();
    const request = env.request("live");
    downloads.enqueueRequests([request]);
    await until(() => downloads.getJobById(request.id).state === "failed", "the failure");
    assert.match(downloads.getJobById(request.id).error, /live or segmented/);
    assert.deepEqual(fs.readdirSync(env.folder), []);
});

test("A temporary preload of the same video doesn't block a download", async (t) => {
    const env = await setup(t);
    const { downloads } = env.load();
    env.gate.open = false;
    const request = env.request("1.mp4");
    const preload = { ...request, id: "preload:tt1", relativePath: "preload/x", isPreload: true, preloadMode: "preload", keepExisting: false, minFreeHeadroomBytes: 0 };
    downloads.enqueueRequests([preload]);
    await until(() => downloads.getJobById(preload.id).state === "progressing", "the preload");
    assert.equal(downloads.enqueueRequests([request])[0].success, true);
    assert.equal(downloads.enqueueRequests([request])[0].success, false);
    env.release();
    await until(() => downloads.getJobById(request.id).state === "completed", "the download");
    assert.equal(downloads.getJobById(preload.id).state, "cancelled");
});

test("Stream keys: the same file gives the same key, however it's loaded", () => {
    const direct = streamKey({ url: "https://cdn.example/a b.mkv?t=1" });
    const proxy = `${SERVER}proxy/${new URLSearchParams([["d", "https://cdn.example"], ["h", "Referer:https://x.example/"]])}/a%20b.mkv?t=1`;
    assert.equal(streamKey({ url: proxy }), direct);
    assert.notEqual(streamKey({ url: "https://cdn.example/a b.mkv?t=2" }), direct);
    assert.equal(streamKey({ url: `${SERVER}${HASH.toUpperCase()}/3?tr=x` }), streamKey({ infoHash: HASH, fileIdx: 3 }));
    assert.equal(streamKey({ infoHash: HASH }), null);

    // A debrid link that also names its torrent
    const debrid = createDownloadRequest({ ...episode, infoHash: HASH, fileIdx: 1 }, null);
    assert.equal(debrid.source.url, episode.url);
});

test("Only the downloaded stream plays from disk, whether auto-preload is on or off", async (t) => {
    const env = await setup(t);
    const { downloads, library, preload } = env.load();
    preload.init(env.root);
    t.after(() => { preload.destroy(); library.stop(); });
    await library.serverUrl();
    const request = env.request("1.mp4", { playerLink: "#/player/x" });
    downloads.enqueueRequests([request]);
    await until(() => downloads.getJobById(request.id).state === "completed", "the download");
    const [item] = await library.listAll();
    assert.equal(item.playerLink, "#/player/x");

    const play = (url) => {
        preload.setLoadHintVideoId("tt1");
        const match = preload.resolveLocalPlaybackForLoadfile(url);
        if (match) preload.onLocalPlaybackStarted(match);
        else preload.onPlaybackSwitchedToRemote(url);
        return match?.localUrl ?? null;
    };
    for (const enabled of [false, true]) {
        preload.setPrefs({ enabled });
        assert.equal(play(`${env.url}/1.mp4`), item.playUrl);
        assert.equal(play(`${env.url}/1.mp4`), item.playUrl, "again");
        assert.equal(play(`${env.url}/2.mp4`), null, "another stream");
        assert.equal(play(`${env.url}/1.mp4`), item.playUrl, "back to the first");
    }
    fs.unlinkSync(item.path);
    assert.equal(play(`${env.url}/1.mp4`), null, "deleted file");
});

test("Season packs: the server picks the episode if the stream doesn't say which file it is", async (t) => {
    const env = await setup(t);
    const { downloads, library } = env.load();
    t.after(() => library.stop());
    await library.serverUrl();
    const pack = { infoHash: HASH, url: null, serverUrls: [env.url], season: 1, episode: 2 };
    const request = env.request("", pack);
    downloads.enqueueRequests([request]);
    await until(() => downloads.getJobById(request.id).state === "completed", "the download");
    assert.deepEqual(env.creates[0].guessFileIdx, { season: 1, episode: 2 });
    assert.ok(library.getByStreamUrlSync(`http://127.0.0.1:11470/${HASH}/1?tr=x`));
    assert.equal(library.getByStreamUrlSync(`http://127.0.0.1:11470/${HASH}/0`), null);
});

test("Several versions of a video: downloaded, played, and deleted separately", async (t) => {
    const env = await setup(t);
    const { downloads, library, preload } = env.load();
    preload.init(env.root);
    t.after(() => { preload.destroy(); library.stop(); });
    await library.serverUrl();
    env.gate.open = false;
    const [first, second] = [env.request("1.mp4", { streamName: "Addon\n1080p", filename: "one.mp4" }), env.request("2.mp4")];
    assert.equal(first.meta.version, "Addon 1080p · one.mp4");
    assert.deepEqual(downloads.enqueueRequests([first, second, first]).map((r) => r.success), [true, true, false]);
    // Plugins only know one version per video
    assert.equal(downloads.enqueueRequests([{ ...env.request("3.mp4"), id: "plugin", keepExisting: false }])[0].success, false);
    env.release();
    await until(() => [first, second].every(({ id }) => downloads.getJobById(id).state === "completed"), "both downloads");

    const bySource = async () => new Map((await library.listAll()).map((item) => [item.source.url, item]));
    let items = await bySource();
    assert.equal(items.size, 2);
    for (const [url, item] of items) {
        assert.equal(preload.resolveLocalPlaybackForLoadfile(url).localUrl, item.playUrl);
        assert.deepEqual(fs.readFileSync(item.path), env.content(Number(url.at(-5))));
    }
    const { token, path: firstPath } = items.get(first.source.url);
    assert.equal(library.remove("tt1", token), true);
    assert.equal(fs.existsSync(firstPath), false);
    items = await bySource();
    assert.deepEqual([...items.keys()], [second.source.url]);
    assert.equal(library.remove("tt1", token), false, "already deleted");
    assert.equal(library.remove("tt1"), true, "plugins don't pass a token");
    assert.equal((await library.listAll()).length, 0);
});

test("Auto-preload doesn't mistake another version of the next episode for the one that plays", async (t) => {
    const env = await setup(t);
    const { downloads, library, preload } = env.load();
    preload.init(env.root);
    t.after(() => { preload.destroy(); library.stop(); });
    await library.serverUrl();
    const mine = env.request("1.mp4", { videoId: "tt5:1:2", metaId: "tt5", type: "series", name: "Show", season: 1, episode: 2 });
    downloads.enqueueRequests([mine]);
    await until(() => downloads.getJobById(mine.id).state === "completed", "the download");
    const [item] = await library.listAll();

    const next = (file) => {
        preload.updateActiveContext({ metaId: "tt5", type: "series", videoId: "tt5:1:1", seriesName: "Show" });
        return preload.triggerPreloadNext({
            metaId: "tt5", type: "series", seriesName: "Show", currentVideoId: "tt5:1:1", currentSeason: 1, currentEpisode: 1,
            nextVideo: { id: "tt5:1:2", season: 1, episode: 2 }, nextStreams: [{ url: `${env.url}/${file}`, name: "S" }],
        });
    };
    preload.setPrefs({ enabled: true, mode: "keep", amount: "full" });
    assert.equal((await next("1.mp4")).status, "already-downloaded");
    assert.equal((await next("2.mp4")).started, true);
    await until(async () => (await library.listAll()).length === 2, "the kept episode");
    assert.deepEqual(fs.readFileSync(item.path), env.content(1), "the user's version isn't replaced");
});

test("Auto-preload stops when the user leaves the episode or plays another one", async (t) => {
    const env = await setup(t);
    let { downloads, library, preload } = env.load();
    preload.init(env.root);
    t.after(() => { env.release(); preload.destroy(); library.stop(); });
    await library.serverUrl();
    env.gate.open = false;
    const id = (n) => `tt5:1:${n}`;
    const play = (n) => preload.updateActiveContext(n && { metaId: "tt5", type: "series", videoId: id(n), seriesName: "Show" });
    const state = (n) => downloads.getJobById(`preload:${id(n)}`)?.state;
    const watchHalf = async (n) => {
        play(n);
        const result = await preload.triggerPreloadNext({
            metaId: "tt5", type: "series", seriesName: "Show", currentVideoId: id(n), currentSeason: 1, currentEpisode: n,
            nextVideo: { id: id(n + 1), season: 1, episode: n + 1 }, nextStreams: [{ url: `${env.url}/${n + 1}.mp4`, name: "S" }],
        });
        assert.equal(result.started, true);
        await until(() => state(n + 1) === "progressing", `the preload of episode ${n + 1}`);
    };
    const cancelled = (n) => until(() => state(n) === "cancelled", `the preload of episode ${n} to stop`);
    // Something the user downloads isn't affected
    const own = env.request("9.mp4");
    downloads.enqueueRequests([own]);

    for (const mode of ["preload", "keep"]) {
        preload.setPrefs({ enabled: true, mode, amount: "full" });
        await watchHalf(4);
        play(4);
        assert.equal(state(5), "progressing", "still the same episode");
        play(null);
        await cancelled(5);

        await watchHalf(4);
        play(6);
        await cancelled(5);
        await watchHalf(6);
        play(7);
        await cancelled(7); // the user went on to it before it was ready, so Stremio loads it as usual
    }
    const parts = fs.readdirSync(env.root, { recursive: true }).filter((file) => file.endsWith(".part"));
    assert.deepEqual(parts.map((file) => path.basename(file)), ["Movie.mp4.part"]);

    // The app is closed during a preload
    await watchHalf(4);
    preload.destroy();
    library.stop();
    ({ downloads, library, preload } = env.load());
    preload.init(env.root);
    downloads.initIPC();
    preload.onDownloadsRestored();
    await cancelled(5);
    assert.notEqual(downloads.getJobById(own.id).state, "cancelled");
});
