const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { EventEmitter } = require("node:events");

const distDir = path.resolve(__dirname, "../../dist");
const { isStremioWebUrl } = require(path.join(distDir, "utils/stremioOrigin.js"));
const { keepWindowOnStremio } = require(path.join(distDir, "utils/navigationGuard.js"));

const RELOADED = ["utils/TrustedPaths.js", "utils/DownloadLibrary.js", "controllers/downloadController.js", "controllers/externalPlayerController.js", ...["Paths", "QueueFile", "Source", "Transfer", "Import"].map((m) => `controllers/downloads/download${m}.js`)]
    .map((p) => path.join(distDir, p));

function loadControllers(t, { queue } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "trusted-paths-test-"));
    const dirs = {};
    for (const name of ["userData", "downloads", "custom", "temp"]) {
        dirs[name] = path.join(root, name);
        fs.mkdirSync(dirs[name]);
    }
    if (queue) fs.writeFileSync(path.join(dirs.userData, "downloads-queue.json"), JSON.stringify(queue(dirs)));

    const handlers = new Map();
    const prompts = [];
    const state = { answer: 1, picked: null, prompts, dirs };
    const electronMock = {
        app: { getPath: (name) => dirs[name] ?? dirs.userData },
        ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: () => {} },
        BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
        dialog: {
            showMessageBox: async (options) => { prompts.push(options); return { response: state.answer }; },
            showOpenDialog: async () => ({ canceled: !state.picked, filePaths: state.picked ? [state.picked] : [] }),
        },
        shell: {},
    };
    const origLoad = Module._load;
    Module._load = function (request, ...rest) {
        return request === "electron" ? electronMock : origLoad.call(this, request, ...rest);
    };
    for (const p of RELOADED) delete require.cache[p];
    const { downloadController } = require(RELOADED[2]);
    const { externalPlayerController } = require(RELOADED[3]);
    downloadController.initIPC();
    externalPlayerController.initIPC();

    t.after(() => {
        Module._load = origLoad;
        for (const p of RELOADED) delete require.cache[p];
        fs.rmSync(root, { recursive: true, force: true });
    });
    state.invoke = (channel, ...args) => handlers.get(channel)({ sender: {} }, ...args);
    state.job = (id) => downloadController.getJobById(id);
    state.finished = async (id) => {
        for (let i = 0; i < 200; i++) {
            const job = downloadController.getJobById(id);
            if (job && ["completed", "failed"].includes(job.state)) return job;
            await new Promise((r) => setTimeout(r, 20));
        }
        throw new Error(`Download ${id} did not finish`);
    };
    return state;
}

async function startServer(t) {
    const server = http.createServer((req, res) => {
        if (req.url.endsWith("/create")) {
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ files: [{ name: "movie.exe", length: 4 }] }));
            return;
        }
        const headers = { "Content-Type": "application/octet-stream" };
        if (req.url.startsWith("/disposition")) headers["Content-Disposition"] = 'attachment; filename="mpv.exe"';
        res.writeHead(200, headers);
        res.end("test");
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => server.close());
    return `http://127.0.0.1:${server.address().port}`;
}

test("only pages from Stremio Web itself count as Stremio Web", () => {
    assert.equal(isStremioWebUrl("https://web.stremio.com/#/settings"), true);
    for (const url of [
        "http://web.stremio.com/", "https://web.stremio.com.example/", "https://web.stremio.com@example.com/",
        "https://web.stremio.com:8443/", "https://www.stremio.com/", "blob:https://web.stremio.com/x",
        "about:blank", "file:///C:/x.html", "", null,
    ]) {
        assert.equal(isStremioWebUrl(url), false, String(url));
    }
});

test("the main window stays on Stremio Web", () => {
    const webContents = new EventEmitter();
    const loaded = [];
    const opened = [];
    keepWindowOnStremio({ webContents, loadURL: async (url) => { loaded.push(url); } }, (url) => opened.push(url));
    const fire = (name, url, isMainFrame = true) => {
        let prevented = false;
        webContents.emit(name, { url, isMainFrame, preventDefault: () => { prevented = true; } }, url);
        return prevented;
    };

    assert.equal(fire("will-navigate", "https://web.stremio.com/#/board"), false);
    assert.equal(fire("will-navigate", "https://example.com/"), true);
    assert.deepEqual(opened, ["https://example.com/"]);
    assert.equal(fire("will-redirect", "https://example.com/"), true);
    assert.equal(fire("will-redirect", "https://example.com/", false), false, "embedded frames may redirect");
    assert.equal(opened.length, 1, "redirects are not opened externally");

    webContents.emit("did-navigate", {}, "https://web.stremio.com/");
    assert.deepEqual(loaded, []);
    webContents.emit("did-navigate", {}, "https://example.com/");
    assert.deepEqual(loaded, ["https://web.stremio.com/"]);
});

test("downloads are always saved with a media extension", async (t) => {
    const env = loadControllers(t);
    const base = await startServer(t);
    const longName = `${"a".repeat(176)}.bat`; // the name limit must not cut off the extension that is added
    const requests = [
        { id: "url", relativePath: "startup", source: { url: `${base}/a.bat` } },
        { id: "disposition", relativePath: "mpv", source: { url: `${base}/disposition` } },
        { id: "name", relativePath: "evil.bat", source: { url: `${base}/file` } },
        { id: "long", relativePath: longName, source: { url: `${base}/video.mp4` } },
        { id: "torrent", relativePath: "torrent", serverUrl: base, source: { infoHash: "a".repeat(40), fileIdx: 0 } },
        { id: "ok", relativePath: "Show/Season 1/Episode", source: { url: `${base}/video.mp4` } },
    ].map((r) => ({ name: r.id, ...r }));
    const results = await env.invoke("enqueue-downloads", requests);
    assert.ok(results.every((r) => r.success));

    for (const { id } of requests) {
        const job = await env.finished(id);
        assert.equal(job.state, "completed", `${id}: ${job.error}`);
        assert.match(job.path, /\.(mkv|mp4)$/, id);
        assert.ok(fs.existsSync(job.path));
    }
    assert.equal(env.job("ok").path, path.join(env.dirs.downloads, "Show", "Season 1", "Episode.mp4"));
    assert.equal(env.prompts.length, 0, "the default folder needs no approval");
});

test("custom download folders need the user's approval, once", async (t) => {
    const env = loadControllers(t);
    const base = await startServer(t);
    const request = (id, folder) => ({ id, name: id, relativePath: id, folder, source: { url: `${base}/video.mp4` } });

    const [refused] = await env.invoke("enqueue-downloads", [request("a", env.dirs.custom)]);
    assert.equal(refused.success, false);
    assert.match(refused.error, /not approved/);
    assert.equal(env.prompts.length, 1);
    assert.equal(env.prompts[0].defaultId, env.prompts[0].cancelId, "Enter must not approve");
    assert.ok(env.prompts[0].detail.includes(env.dirs.custom));

    env.answer = 0;
    await env.invoke("enqueue-downloads", [request("a", env.dirs.custom)]);
    assert.equal(env.prompts.length, 1, "a refused folder is not asked about again");
    assert.equal(await env.invoke("get-disk-space", env.dirs.custom), null);

    env.picked = env.dirs.custom;
    assert.equal(await env.invoke("choose-download-folder"), env.dirs.custom);
    const [allowed] = await env.invoke("enqueue-downloads", [request("a", env.dirs.custom)]);
    assert.equal(allowed.success, true);
    assert.equal((await env.finished("a")).path, path.join(env.dirs.custom, "a.mp4"));
    assert.equal(env.prompts.length, 1);
});

test("simultaneous requests for one folder ask once", async (t) => {
    const env = loadControllers(t);
    const base = await startServer(t);
    env.answer = 0;
    const results = await Promise.all(["a", "b"].map((id) => env.invoke("enqueue-downloads", [
        { id, name: id, relativePath: id, folder: env.dirs.custom, source: { url: `${base}/video.mp4` } },
    ])));
    assert.ok(results.flat().every((r) => r.success));
    assert.equal(env.prompts.length, 1);
    await Promise.all(["a", "b"].map(env.finished));
});

test("unfinished downloads from older versions follow the same rules", async (t) => {
    const base = await startServer(t);
    const env = loadControllers(t, {
        queue: ({ downloads, custom }) => [
            { id: "bat", name: "bat", relativePath: "bat", source: { url: `${base}/a.bat` }, url: `${base}/a.bat`, target: path.join(downloads, "bat.bat") },
            { id: "folder", name: "folder", relativePath: "x", folder: custom, source: { url: `${base}/v.mp4` }, url: `${base}/v.mp4`, target: path.join(custom, "x.mp4") },
        ],
    });
    assert.equal((await env.finished("bat")).path, path.join(env.dirs.downloads, "bat.mkv"));
    assert.match((await env.finished("folder")).error, /not approved/);

    env.answer = 0;
    assert.equal(await env.invoke("retry-download", "folder"), true);
    assert.equal((await env.finished("folder")).state, "completed");
});

test("custom player paths need confirmation and are never taken from the page", async (t) => {
    const env = loadControllers(t);
    const player = path.join(env.dirs.custom, "mpv.exe");
    const other = path.join(env.dirs.custom, "cmd.exe");
    fs.writeFileSync(player, "");
    fs.writeFileSync(other, "");
    const saved = async () => (await env.invoke("get-custom-player-paths")).mpv;
    const set = (value) => env.invoke("set-custom-player-path", "mpv", value);

    for (const value of [other, "mpv.exe", path.join(env.dirs.custom, "missing", "mpv.exe")]) {
        assert.equal((await set(value)).status, "invalid", value);
    }
    assert.equal(env.prompts.length, 0);

    assert.equal((await set(player)).status, "declined");
    assert.equal(await saved(), null);

    env.answer = 0;
    assert.deepEqual(await set(`"${player}"`), { status: "saved", path: player });
    assert.equal(await saved(), player);
    assert.equal(env.prompts.length, 2);
    await set(player);
    assert.equal(env.prompts.length, 2, "an unchanged path is not asked about again");

    // The saved path is checked again at launch
    fs.rmSync(player);
    const launch = await env.invoke("launch-external-player", "mpv", "https://example.com/v.mp4", [], 0);
    assert.equal(launch.success, false);
    assert.match(launch.error, /custom player/);

    assert.deepEqual(await set(""), { status: "saved", path: null });
    assert.equal(await saved(), null);
});

test("Windows network and device paths are refused without touching the disk", { skip: process.platform !== "win32" }, async (t) => {
    const env = loadControllers(t);
    env.answer = 0;
    const fsCjs = require("fs");
    const touched = [];
    for (const name of ["existsSync", "statSync"]) {
        const original = fsCjs[name];
        t.mock.method(fsCjs, name, (p, ...rest) => {
            if (/^[\\/]{2}/.test(String(p))) { touched.push(p); return name === "existsSync"; }
            return original(p, ...rest);
        });
    }
    for (const value of ["\\\\server\\share\\mpv.exe", "//server/share/mpv.exe", "\\/server\\share\\mpv.exe", "\\\\?\\C:\\mpv.exe"]) {
        assert.equal((await env.invoke("set-custom-player-path", "mpv", value)).status, "invalid", value);
    }
    assert.equal(await env.invoke("get-disk-space", "\\\\server\\share"), null);
    assert.deepEqual(await env.invoke("scan-importable", ["\\\\server\\share"]), []);
    assert.deepEqual(touched, []);
    assert.equal(env.prompts.length, 0);
});
