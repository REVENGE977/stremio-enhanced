const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const distDir = path.resolve(__dirname, "../../dist");
const SUBFOLDER = "stremio-enhanced-preload-cache";

async function setup(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "preload-location-test-"));
    const userData = path.join(root, "userData");
    fs.mkdirSync(userData);
    const picker = { result: { canceled: true, filePaths: [] } };
    const electronMock = {
        app: { getPath: () => userData },
        ipcMain: { handle: () => {}, on: () => {} },
        BrowserWindow: { getAllWindows: () => [] },
        dialog: { showOpenDialog: async () => picker.result },
        shell: {},
    };
    const origLoad = Module._load;
    Module._load = function (request, ...rest) {
        return request === "electron" ? electronMock : origLoad.call(this, request, ...rest);
    };
    const mods = ["utils/DownloadLibrary.js", "controllers/downloadController.js", "controllers/preloadController.js"]
        .map((m) => path.join(distDir, m));
    for (const m of mods) delete require.cache[m];
    const DownloadLibrary = require(mods[0]).default;
    const { downloadController } = require(mods[1]);
    const { preloadController } = require(mods[2]);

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
    return { root, userData, url, pick, preload, videos, preloadController, downloadController };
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
