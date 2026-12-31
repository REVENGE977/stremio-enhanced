const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const distDir = path.resolve(__dirname, "../../dist");
const SUBFOLDER = "stremio-enhanced-preload-cache";

async function setup(t, prepare = () => {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "preload-location-test-"));
    const userData = path.join(root, "userData");
    fs.mkdirSync(userData);
    const handlers = new Map();
    const picker = { result: { canceled: true, filePaths: [] } };
    const electronMock = {
        app: { getPath: () => userData },
        ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: () => {} },
        BrowserWindow: { getAllWindows: () => [] },
        dialog: { showOpenDialog: async () => picker.result },
        shell: {},
    };
    const origLoad = Module._load;
    Module._load = function (request, ...rest) {
        return request === "electron" ? electronMock : origLoad.call(this, request, ...rest);
    };
    const mods = ["utils/TrustedPaths.js", "utils/DownloadLibrary.js", "controllers/downloadController.js", "controllers/preloadController.js", ...["Paths", "QueueFile", "Source", "Transfer", "Import"].map((m) => `controllers/downloads/download${m}.js`)]
        .map((m) => path.join(distDir, m));
    for (const m of mods) delete require.cache[m];
    const DownloadLibrary = require(mods[1]).default;
    const { downloadController } = require(mods[2]);
    const { preloadController } = require(mods[3]);

    const server = http.createServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": 1000 });
        res.end(Buffer.alloc(1000, 1));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${server.address().port}`;

    t.after(() => {
        server.close();
        preloadController.destroy();
        DownloadLibrary.stop();
        Module._load = origLoad;
        for (const m of mods) delete require.cache[m];
        fs.rmSync(root, { recursive: true, force: true });
    });

    prepare({ root, userData });
    preloadController.init(userData);
    await DownloadLibrary.serverUrl();
    preloadController.setPrefs({ enabled: true, mode: "preload", amount: "full" });

    const pick = (folder) => {
        picker.result = folder ? { canceled: false, filePaths: [folder] } : { canceled: true, filePaths: [] };
        return preloadController.chooseLocation(null);
    };
    const preload = async (episode) => {
        const id = `tt1:1:${episode}`;
        const current = `tt1:1:${episode - 1}`;
        preloadController.updateActiveContext({ metaId: "tt1", type: "series", videoId: current, seriesName: "Show" });
        const res = await preloadController.triggerPreloadNext({
            metaId: "tt1",
            type: "series",
            seriesName: "Show",
            currentVideoId: current,
            currentSeason: 1,
            currentEpisode: episode - 1,
            nextVideo: { id, season: 1, episode },
            nextStreams: [{ url: `${url}/${episode}.mp4`, name: "S" }],
        });
        for (let i = 0; res.started && i < 200; i++) {
            const { state, videoId } = preloadController.getStatus();
            if (videoId === id && (state === "ready" || state === "error")) break;
            await new Promise((r) => setTimeout(r, 25));
        }
        return res;
    };
    const videos = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".mp4")).length : 0);
    const invoke = (channel, ...args) => handlers.get(channel)({ sender: {} }, ...args);
    return { root, userData, url, pick, preload, videos, invoke, preloadController, downloadController };
}

test("preloads go to the chosen folder, and earlier ones still play and get cleared", async (t) => {
    const { root, userData, url, pick, preload, videos, preloadController } = await setup(t);
    const oldDir = path.join(userData, "preload-cache");
    const chosen = path.join(root, "My Videos");
    const newDir = path.join(chosen, SUBFOLDER);
    fs.mkdirSync(chosen);
    fs.writeFileSync(path.join(chosen, "holiday.mp4"), "mine");

    assert.equal((await preload(2)).started, true);
    assert.equal(videos(oldDir), 1);
    fs.writeFileSync(path.join(oldDir, "failed.mp4.part"), "x");

    assert.equal(await pick(null), null);
    assert.equal(preloadController.getCacheInfo().folder, oldDir);

    assert.equal((await pick(chosen)).location, chosen);
    assert.equal(fs.existsSync(path.join(oldDir, "failed.mp4.part")), false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(userData, "preload-settings.json"), "utf8")).location, chosen);

    assert.equal((await preload(3)).started, true);
    assert.equal(videos(oldDir), 1);
    assert.equal(videos(newDir), 1);
    assert.ok(preloadController.resolveLocalPlaybackForLoadfile(`${url}/2.mp4`), "the earlier preload still plays");

    if (process.platform === "win32") {
        await pick(chosen.toUpperCase());
        preloadController.onDownloadsRestored();
        assert.equal(videos(newDir), 1, "a different casing must not make files look unused");
    }

    assert.equal(preloadController.clearPreloadCache().removedCount, 2);
    assert.equal(videos(oldDir) + videos(newDir), 0);
    assert.equal(fs.readFileSync(path.join(chosen, "holiday.mp4"), "utf8"), "mine");

    preloadController.setPrefs({ location: "" });
    assert.equal(preloadController.getCacheInfo().folder, oldDir);
});

test("a missing location skips preloading instead of using another folder", async (t) => {
    const { root, userData, pick, preload, preloadController, downloadController } = await setup(t);
    const chosen = path.join(root, "usb");
    fs.mkdirSync(chosen);
    await pick(chosen);
    fs.rmSync(chosen, { recursive: true });

    assert.equal(preloadController.getCacheInfo().available, false);
    assert.deepEqual(await preload(2), { started: false, status: "location-unavailable" });
    assert.equal(fs.existsSync(chosen), false);
    assert.equal(fs.existsSync(path.join(userData, "preload-cache")), false);
    assert.equal(downloadController.getActivePreloadJobs().length, 0);
});

test("a folder that can't be used is refused, and backups don't bring in a missing folder", async (t) => {
    const { root, pick, preloadController } = await setup(t);
    const file = path.join(root, "file");
    fs.writeFileSync(file, "x");
    await assert.rejects(pick(file), /can't save files/);
    assert.equal(preloadController.getPrefs().location, "");

    const chosen = path.join(root, "chosen");
    fs.mkdirSync(chosen);
    await pick(chosen);
    preloadController.applyPrefsFromBackup({ enabled: true, location: path.join(root, "other-pc") });
    assert.equal(preloadController.getPrefs().location, chosen);
    preloadController.applyPrefsFromBackup({ enabled: true });
    assert.equal(preloadController.getPrefs().location, chosen);
    preloadController.applyPrefsFromBackup({ enabled: true, location: "" });
    assert.equal(preloadController.getPrefs().location, "");
});

test("only a folder the user picked in the dialog can be used", async (t) => {
    const { root, pick, preloadController, downloadController } = await setup(t);
    const picked = path.join(root, "picked");
    const other = path.join(root, "other");
    const network = "\\\\127.0.0.1\\share";
    fs.mkdirSync(picked);
    fs.mkdirSync(path.join(other, SUBFOLDER), { recursive: true });
    await pick(picked);

    for (const location of [other, network, picked + "/../other", "relative"]) {
        preloadController.setPrefs({ location });
        assert.equal(preloadController.getPrefs().location, picked, `changing the settings can't choose ${location}`);
        preloadController.applyPrefsFromBackup({ enabled: true, location });
        assert.equal(preloadController.getPrefs().location, picked, `a backup can't choose ${location}`);
    }
    const [direct] = downloadController.enqueueRequests([
        { id: "x", name: "x", relativePath: "x", folder: path.join(other, SUBFOLDER), source: { url: "http://127.0.0.1:9/x.mp4" } },
    ]);
    assert.equal(direct.success, false);
});

test("a folder saved by a version without this check has to be picked again", async (t) => {
    let other;
    const { pick, preload, preloadController } = await setup(t, ({ root, userData }) => {
        other = path.join(root, "other");
        fs.mkdirSync(path.join(other, SUBFOLDER), { recursive: true });
        fs.writeFileSync(path.join(other, SUBFOLDER, "file.mp4"), "mine");
        fs.writeFileSync(path.join(userData, "preload-settings.json"), JSON.stringify({ enabled: true, location: other }));
    });
    assert.equal(preloadController.getPrefs().location, other);
    preloadController.onDownloadsRestored();
    assert.equal(preloadController.getCacheInfo().available, false);
    assert.deepEqual(await preload(2), { started: false, status: "location-unavailable" });
    assert.deepEqual(fs.readdirSync(path.join(other, SUBFOLDER)), ["file.mp4"], "nothing is added or cleaned up there");

    await pick(other);
    assert.equal(preloadController.getCacheInfo().available, true);
});

/** Runs two preloads of the same video, where the first claims that its file is `victim`. */
async function replacePreload(downloadController, url, victim, enqueue) {
    const job = (id, extra) => ({
        id, name: id, relativePath: id, folder: null, source: { url: `${url}/${id}.mp4` },
        isPreload: true, preloadMode: "preload",
        meta: { videoId: "poc", metaId: "poc", type: "movie", name: "poc" },
        ...extra,
    });
    const jobs = [];
    for (const request of [
        job("first", { parts: { fullSize: 4, headBytes: 4, headPath: victim, tailPath: victim, tailStart: 0 } }),
        job("second"),
    ]) {
        const [result] = await enqueue([request]);
        assert.equal(result.success, true, result.error);
        for (let i = 0; i < 200 && downloadController.getJobById(request.id).state !== "completed"; i++) {
            await new Promise((r) => setTimeout(r, 25));
        }
        jobs.push(downloadController.getJobById(request.id));
        assert.equal(jobs.at(-1).state, "completed");
    }
    return jobs;
}

test("a download request from the page can't set a job's internal fields", async (t) => {
    const { root, url, invoke, downloadController } = await setup(t);
    const victim = path.join(root, "victim.txt");
    fs.writeFileSync(victim, "mine");
    downloadController.initIPC();

    const jobs = await replacePreload(downloadController, url, victim, (requests) => invoke("enqueue-downloads", requests));
    for (const job of jobs) {
        assert.equal(job.parts, undefined);
        assert.equal(job.isPreload, false);
        assert.equal(job.preloadMode, undefined);
        assert.notEqual(job.path, victim);
    }
    assert.equal(fs.readFileSync(victim, "utf8"), "mine");
});

test("the preload cache never deletes files outside the preload folders", async (t) => {
    const { root, url, downloadController, preloadController } = await setup(t);
    const victim = path.join(root, "victim.txt");
    fs.writeFileSync(victim, "mine");

    await replacePreload(downloadController, url, victim, async (requests) => downloadController.enqueueRequests(requests));
    assert.equal(fs.readFileSync(victim, "utf8"), "mine");
    assert.equal(preloadController.getCacheInfo().count, 0);
});

test("saved cache entries outside the preload folders are dropped without deleting their files", async (t) => {
    let victim;
    let good;
    const { userData, preloadController } = await setup(t, ({ root, userData }) => {
        const folder = path.join(userData, "preload-cache");
        fs.mkdirSync(folder);
        victim = path.join(root, "victim.txt");
        good = path.join(folder, "good.mp4");
        fs.writeFileSync(victim, "mine");
        fs.writeFileSync(good, "video");
        const entry = (videoId, file) => ({ videoId, metaId: "m", type: "movie", name: videoId, token: videoId, completedAt: new Date().toISOString(), watched: false, ...file });
        const parts = { fullSize: 9, headBytes: 4, tailPath: victim, tailStart: 5 };
        fs.writeFileSync(path.join(userData, "preload-index.json"), JSON.stringify([
            entry("good", { path: good }),
            entry("outside", { path: victim }),
            entry("traversal", { path: `${folder}/../../victim.txt` }),
            entry("tail", { headPath: good, parts }),
        ]));
    });
    const saved = JSON.parse(fs.readFileSync(path.join(userData, "preload-index.json"), "utf8"));
    assert.deepEqual(saved.map((e) => e.videoId), ["good"]);
    preloadController.clearPreloadCache();
    assert.equal(fs.existsSync(good), false);
    assert.equal(fs.readFileSync(victim, "utf8"), "mine");
});
