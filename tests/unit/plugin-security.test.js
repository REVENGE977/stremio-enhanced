const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");
const net = require("node:net");
const { EventEmitter } = require("node:events");
const { pathToFileURL } = require("node:url");

const distDir = path.resolve(__dirname, "../../dist");
const { ENHANCED_API } = require(path.join(distDir, "constants/index.js"));
const { isAllowedLocalFileUrl } = require(path.join(distDir, "utils/localFileGuard.js"));
const { installPluginRuntime } = require(path.join(distDir, "preload/ui/mod/pluginRuntime.js"));
const { dispatchTrustedEvent, isTrustedUserEvent } = require(path.join(distDir, "preload/utils/trustedEvents.js"));

/** Loads a fresh copy of the given modules with some of what they require replaced. Undone after the test. */
function loadWith(t, files, mocks) {
    const origLoad = Module._load;
    const paths = files.map((file) => path.join(distDir, file));
    const forget = () => paths.forEach((file) => { delete require.cache[file]; });
    Module._load = function (request, ...rest) {
        return Object.hasOwn(mocks, request) ? mocks[request] : origLoad.call(this, request, ...rest);
    };
    t.after(() => {
        Module._load = origLoad;
        forget();
    });
    forget();
    return paths.map((file) => require(file));
}

/** Sets globals that only exist in a browser. Undone after the test. */
function setGlobals(t, values) {
    for (const [name, value] of Object.entries(values)) {
        const original = Object.getOwnPropertyDescriptor(globalThis, name);
        Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
        t.after(() => {
            if (original) Object.defineProperty(globalThis, name, original);
            else delete globalThis[name];
        });
    }
}

const fakeStorage = (values = {}) => ({
    values,
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => { values[key] = String(value); },
    removeItem: (key) => { delete values[key]; },
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

test("localFileGuard blocks symlinks/junctions inside themes that point outside themes", (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-symlink-guard-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const themesDir = path.join(root, "themes");
    const outsideDir = path.join(root, "outside");
    fs.mkdirSync(themesDir);
    fs.mkdirSync(outsideDir);

    const safeFile = path.join(themesDir, "ok.theme.css");
    const secretFile = path.join(outsideDir, "secret.txt");
    fs.writeFileSync(safeFile, "body {}");
    fs.writeFileSync(secretFile, "top-secret");

    assert.equal(isAllowedLocalFileUrl(pathToFileURL(safeFile).href, themesDir), true);

    const linkedDir = path.join(themesDir, "escape");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    let escapedTarget;
    try {
        fs.symlinkSync(outsideDir, linkedDir, linkType);
        escapedTarget = path.join(linkedDir, "secret.txt");
        assert.equal(fs.existsSync(escapedTarget), true);
    } catch (err) {
        if (err && (err.code === "EPERM" || err.code === "EACCES")) {
            // Sandboxed Windows environments may forbid creating junctions/symlinks; test realpath resolution via mock.
            escapedTarget = path.join(themesDir, "symlinked.css");
            fs.writeFileSync(escapedTarget, "placeholder");
            const origRealpath = fs.realpathSync;
            t.mock.method(fs, "realpathSync", (p, ...rest) => {
                if (path.resolve(String(p)) === path.resolve(escapedTarget)) return secretFile;
                return origRealpath(p, ...rest);
            });
        } else {
            throw err;
        }
    }
    assert.equal(isAllowedLocalFileUrl(pathToFileURL(escapedTarget).href, themesDir), false);
});

test("externalPlayerController sanitizes M3U playlists and rejects dangerous entries", (t) => {
    const extPath = path.join(distDir, "controllers/externalPlayerController.js");
    const tpPath = path.join(distDir, "utils/TrustedPaths.js");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-m3u-test-"));
    const openedPaths = [];

    const electronMock = {
        app: { getPath: () => root },
        ipcMain: { handle: () => {}, on: () => {} },
        BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
        dialog: { showMessageBox: async () => ({ response: 1 }) },
        shell: {
            openPath: async (p) => { openedPaths.push(p); return ""; },
            openExternal: async () => {},
        },
    };

    const origLoad = Module._load;
    Module._load = function (request, ...rest) {
        return request === "electron" ? electronMock : origLoad.call(this, request, ...rest);
    };
    delete require.cache[tpPath];
    delete require.cache[extPath];
    const { sanitizeM3uPlaylist, openExternalUrlOrPlaylist } = require(extPath);
    t.after(() => {
        Module._load = origLoad;
        delete require.cache[tpPath];
        delete require.cache[extPath];
        fs.rmSync(root, { recursive: true, force: true });
    });

    const valid = sanitizeM3uPlaylist("#EXTM3U\r\n#EXTINF:-1,Movie\r\nhttps://example.com/movie.m3u8\r\n");
    assert.equal(valid, "#EXTM3U\n#EXTINF:-1,Movie\nhttps://example.com/movie.m3u8\n");

    for (const bad of [
        "",
        "https://example.com/no-header.mp4",
        "#EXTM3U\n#EXTINF:-1,NoStream",
        "#EXTM3U\nfile:///etc/passwd",
        "#EXTM3U\nC:\\Windows\\win.ini",
        "#EXTM3U\n\\\\attacker.example\\share\\movie.mp4",
        "#EXTM3U\n#EXTVLCOPT:sout=#standard{access=file,dst=pwn.txt}\nhttps://example.com/v.mp4",
        "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"file:///etc/passwd\"\nhttps://example.com/v.mp4",
        "#EXTM3U\n" + "https://example.com/a\n".repeat(4000),
    ]) {
        assert.equal(sanitizeM3uPlaylist(bad), null, `should reject: ${bad.slice(0, 60)}`);
    }

    const prefix = "data:application/octet-stream;charset=utf-8;base64,";
    const maliciousDataUri = prefix + Buffer.from("#EXTM3U\n#EXTVLCOPT:run=1\nhttps://example.com/v.mp4").toString("base64");
    openExternalUrlOrPlaylist(maliciousDataUri);
    assert.equal(openedPaths.length, 0);

    const goodDataUri = prefix + Buffer.from("#EXTM3U\n#EXTINF:-1,Demo\nhttps://example.com/v.mp4\n").toString("base64");
    openExternalUrlOrPlaylist(goodDataUri);
    assert.equal(openedPaths.length, 1);
    assert.equal(fs.readFileSync(openedPaths[0], "utf8"), "#EXTM3U\n#EXTINF:-1,Demo\nhttps://example.com/v.mp4\n");
});

test("externalPlayerController requires main-process authorization, uses ephemeral VLC credentials, and webRequestHook blocks VLC port", async (t) => {
    const extPath = path.join(distDir, "controllers/externalPlayerController.js");
    const tpPath = path.join(distDir, "utils/TrustedPaths.js");
    const hookPath = path.join(distDir, "utils/webRequestHook.js");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-ext-auth-"));
    const vlcBin = path.join(root, process.platform === "win32" ? "vlc.exe" : "vlc");
    fs.writeFileSync(vlcBin, "");

    const handlers = new Map();
    const prompts = [];
    let answer = 1;
    const spawned = [];

    const electronMock = {
        app: { getPath: () => root },
        ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on: () => {} },
        BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
        dialog: {
            showMessageBox: async (opts) => { prompts.push(opts); return { response: answer }; },
        },
        shell: {},
    };
    const childProcessMock = {
        execFile: () => {},
        spawn: (bin, args) => {
            const child = new EventEmitter();
            child.kill = () => {};
            spawned.push({ bin, args, child });
            setImmediate(() => child.emit("spawn"));
            return child;
        },
    };

    const origLoad = Module._load;
    Module._load = function (request, ...rest) {
        if (request === "electron") return electronMock;
        if (request === "child_process") return childProcessMock;
        return origLoad.call(this, request, ...rest);
    };
    for (const p of [tpPath, extPath, hookPath]) delete require.cache[p];
    const { externalPlayerController } = require(extPath);
    const { installWebRequestHook } = require(hookPath);
    externalPlayerController.initIPC();

    t.after(() => {
        for (const s of spawned) s.child.emit("exit", 0);
        Module._load = origLoad;
        for (const p of [tpPath, extPath, hookPath]) delete require.cache[p];
        fs.rmSync(root, { recursive: true, force: true });
    });

    const invoke = (ch, ...args) => handlers.get(ch)({ sender: {} }, ...args);

    // Approve custom vlc binary first
    answer = 0;
    assert.equal((await invoke("set-custom-player-path", "vlc", vlcBin)).status, "saved");

    // Launching without enabling external player in main process must fail
    assert.equal(await invoke("get-external-player"), null);
    const blockedLaunch = await invoke("launch-external-player", "vlc", "https://example.com/v.mp4", [], 0);
    assert.equal(blockedLaunch.success, false);
    assert.match(blockedLaunch.error, /not enabled/);
    assert.equal(spawned.length, 0);

    // Confirmed migration prompt declines when user picks Cancel
    answer = 1;
    const declined = await invoke("set-external-player", "vlc", { confirm: true });
    assert.deepEqual(declined, { status: "declined", player: "disabled" });
    assert.equal(prompts.at(-1).defaultId, prompts.at(-1).cancelId);

    // Setting external player to vlc via settings saves and authorizes launch
    const saved = await invoke("set-external-player", "vlc");
    assert.deepEqual(saved, { status: "saved", player: "vlc" });
    assert.equal(await invoke("get-external-player"), "vlc");

    const launched = await invoke("launch-external-player", "vlc", "https://example.com/v.mp4", [], 0);
    assert.equal(launched.success, true);
    assert.equal(spawned.length, 1);

    const args = spawned[0].args;
    assert.ok(args.includes("--http-host=127.0.0.1"), "VLC HTTP interface must bind loopback only");
    const portArg = args.find((a) => a.startsWith("--http-port="));
    const passArg = args.find((a) => a.startsWith("--http-password="));
    assert.ok(portArg && passArg);
    const port = Number(portArg.split("=")[1]);
    const password = passArg.split("=")[1];
    assert.ok(Number.isInteger(port) && port > 0);
    assert.equal(externalPlayerController.getActiveVlcHttpPort(), port);
    assert.notEqual(password, "stremio");
    assert.match(password, /^[0-9a-f]{48}$/);

    // webRequestHook must block renderer requests to the active VLC HTTP port
    let hookListener = null;
    installWebRequestHook({
        webRequest: { onBeforeRequest: (_filter, listener) => { hookListener = listener; } },
    });
    const checkUrl = (u) => {
        let res;
        hookListener({ url: u, method: "GET" }, (r) => { res = r; });
        return res;
    };
    for (const host of [
        "127.0.0.1", "127.1", "2130706433", "localhost", "LOCALHOST", "localhost.", "vlc.localhost", "vlc.localhost.",
        "[::1]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[0:0:0:0:0:ffff:7f00:1]", "0.0.0.0", "[::]",
    ]) {
        // Chromium passes on normalized URLs
        const { href } = new URL(`http://${host}:${port}/requests/status.json`);
        assert.deepEqual(checkUrl(href), { cancel: true }, host);
    }
    assert.deepEqual(checkUrl("http://127.0.0.1:11470/settings"), {});
    assert.deepEqual(checkUrl(`http://192.168.1.2:${port}/video.mp4`), {}, "other computers can use the same port");
    assert.deepEqual(checkUrl(`http://notlocalhost:${port}/video.mp4`), {});

    // Without a free port, the player that's already running is left alone
    let kills = 0;
    spawned[0].child.kill = () => { kills++; };
    const failing = t.mock.method(net, "createServer", () => {
        const server = Object.assign(new EventEmitter(), { unref: () => {}, close: () => {} });
        server.listen = () => setImmediate(() => server.emit("error", new Error("EADDRNOTAVAIL")));
        return server;
    });
    const failed = await invoke("launch-external-player", "vlc", "https://example.com/v2.mp4", [], 0);
    assert.deepEqual([failed.success, typeof failed.error], [false, "string"]);
    assert.deepEqual([kills, spawned.length], [0, 1]);
    assert.equal(externalPlayerController.getActiveVlcHttpPort(), port);
    failing.mock.restore();
    assert.equal((await invoke("launch-external-player", "vlc", "https://example.com/v2.mp4", [], 0)).success, true);
    assert.deepEqual([kills, spawned.length], [1, 2]);
});

test("mpvPlayerController FETCH_SUBTITLE_CUES rejects local and UNC paths without touching fs", async (t) => {
    const mpvPath = path.join(distDir, "controllers/mpvPlayerController.js");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-mpv-sec-"));
    const handlers = new Map();

    const win = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        webContents: { send: () => {} },
    });
    const electronMock = {
        app: { getPath: () => root, isHardwareAccelerationEnabled: () => true },
        BrowserWindow: function () {},
        dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
        ipcMain: { on: () => {}, handle: (ch, fn) => handlers.set(ch, fn) },
        powerSaveBlocker: {},
        screen: new EventEmitter(),
        sharedTexture: {},
    };

    const origLoad = Module._load;
    Module._load = function (request, ...rest) {
        if (request === "electron") return electronMock;
        if (request === "../main") return { mainWindow: win };
        if (request === "electron-libmpv") return class MockMpv {};
        return origLoad.call(this, request, ...rest);
    };
    delete require.cache[mpvPath];
    const { mpvPlayerController } = require(mpvPath);
    mpvPlayerController.initIPC();

    t.after(() => {
        Module._load = origLoad;
        delete require.cache[mpvPath];
        fs.rmSync(root, { recursive: true, force: true });
    });

    const touched = [];
    const origExists = fs.existsSync;
    const origRead = fs.readFileSync;
    t.mock.method(fs, "existsSync", (p, ...rest) => {
        touched.push(String(p));
        return origExists(p, ...rest);
    });
    t.mock.method(fs, "readFileSync", (p, ...rest) => {
        touched.push(String(p));
        return origRead(p, ...rest);
    });

    const fetchCues = handlers.get(ENHANCED_API.MPV.FETCH_SUBTITLE_CUES);
    assert.equal(typeof fetchCues, "function");

    const localFile = path.join(root, "secret.srt");
    origExists(localFile); // sanity
    fs.writeFileSync(localFile, "1\n00:00:01,000 --> 00:00:02,000\nTOP SECRET\n");
    touched.length = 0;

    for (const bad of [
        localFile,
        pathToFileURL(localFile).href,
        "\\\\attacker.example\\share\\sub.srt",
        "javascript:alert(1)",
        "",
        null,
    ]) {
        const res = await fetchCues({}, bad);
        assert.deepEqual(res, [], `should reject: ${String(bad)}`);
    }
    assert.deepEqual(touched, [], "FETCH_SUBTITLE_CUES must never touch local fs");
});

test("SettingsApiController requires existing plugin file and enforces 1 MiB config size cap", async (t) => {
    const settingsPath = path.join(distDir, "controllers/api/SettingsApiController.js");
    const propsPath = path.join(distDir, "core/Properties.js");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-settings-sec-"));
    const pluginsDir = path.join(root, "plugins");
    fs.mkdirSync(pluginsDir);
    fs.writeFileSync(path.join(pluginsDir, "demo.plugin.js"), "// demo");

    const handlers = new Map();
    const electronMock = {
        ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on: () => {} },
    };

    const origLoad = Module._load;
    Module._load = function (request, ...rest) {
        if (request === "electron") return electronMock;
        return origLoad.call(this, request, ...rest);
    };
    const Properties = require(propsPath).default;
    const origPluginsPath = Properties.pluginsPath;
    Properties.pluginsPath = pluginsDir;

    delete require.cache[settingsPath];
    const { setupPluginSettingsAPI } = require(settingsPath);
    setupPluginSettingsAPI();

    t.after(() => {
        Properties.pluginsPath = origPluginsPath;
        Module._load = origLoad;
        delete require.cache[settingsPath];
        fs.rmSync(root, { recursive: true, force: true });
    });

    const saveSetting = handlers.get(ENHANCED_API.SAVE_SETTING);
    const sent = [];
    const evt = { sender: { send: (ch, payload) => sent.push([ch, payload]) } };

    // Non-existent plugin must be refused
    assert.equal(await saveSetting(evt, "nonexistent", "k", "v"), false);
    assert.equal(fs.existsSync(path.join(pluginsDir, "nonexistent.plugin.json")), false);

    // Path traversal / prototype pollution keys must be refused
    assert.equal(await saveSetting(evt, "../demo", "k", "v"), false);
    assert.equal(await saveSetting(evt, "demo", "__proto__", "v"), false);

    // Oversized > 1 MiB payload must be refused
    const huge = "x".repeat(1024 * 1024 + 100);
    assert.equal(await saveSetting(evt, "demo", "big", huge), false);
    assert.equal(fs.existsSync(path.join(pluginsDir, "demo.plugin.json")), false);

    // Normal write for existing plugin succeeds
    assert.equal(await saveSetting(evt, "demo", "enabled", true), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(pluginsDir, "demo.plugin.json"), "utf8")), { enabled: true });
    assert.equal(sent.length, 1);

    // A plugin's data file works like its settings, but only for plugins that are installed
    assert.equal(await saveSetting(evt, "demo-data", "list", [1]), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(pluginsDir, "demo-data.plugin.json"), "utf8")), { list: [1] });
    for (const name of ["other-data", "-data", "demo-data-data"]) {
        assert.equal(await saveSetting(evt, name, "k", 1), false, name);
    }

    // Registering again, like after a reload, replaces the settings page
    const register = handlers.get(ENHANCED_API.REGISTER_SETTINGS);
    for (const key of ["old", "new"]) assert.equal(await register(evt, "demo", [{ key, type: "toggle", label: key }]), true);
    assert.equal((await handlers.get(ENHANCED_API.GET_REGISTERED_SETTINGS)(evt, "demo"))[0].key, "new");

    // A file that was too large already can be made smaller, but not larger
    const file = path.join(pluginsDir, "demo.plugin.json");
    fs.writeFileSync(file, JSON.stringify({ big: huge, more: huge }));
    assert.equal(await saveSetting(evt, "demo", "extra", "x".repeat(100)), false);
    assert.equal(await saveSetting(evt, "demo", "more", ""), true, "still too large, but smaller");
    assert.ok(fs.statSync(file).size > 1024 * 1024);
    assert.equal(await saveSetting(evt, "demo", "big", ""), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { big: "", more: "" });
});

/** The scope bridge, with settings that are kept in memory. */
function loadScopeBridge(t, installed = []) {
    const files = {};
    const calls = [];
    const record = (name) => (...args) => { calls.push([name, ...args]); return Promise.resolve(true); };
    const [bridge] = loadWith(t, ["preload/ui/mod/pluginScopeBridge.js"], {
        "../../../core/ModManager": { __esModule: true, default: { isPluginInstalled: (name) => installed.includes(name) } },
        "../../api/pluginLogger": { pluginLogger: { info: record("info"), warn: record("warn"), error: record("error") } },
        "../../api/alert": { alertAPI: { showPrompt: record("showPrompt") } },
        "../../api/settings": {
            settingsAPI: {
                getSetting: async (plugin, key) => files[plugin]?.[key] ?? null,
                getSettings: async (plugin) => files[plugin] ?? {},
                saveSetting: async (plugin, key, value) => { (files[plugin] ??= {})[key] = value; return true; },
                registerSettings: record("registerSettings"),
                clearRegisteredSettings: record("clearRegisteredSettings"),
                onSettingsSaved: record("onSettingsSaved"),
            },
        },
    });
    return { ...bridge, files, calls };
}

test("A plugin's API can be claimed once, and only reaches its own files", async (t) => {
    const { registerPluginClaim, revokePluginClaim, claimPluginApi, files, calls } = loadScopeBridge(t);
    files.beta = { login: "secret" };

    const token = registerPluginClaim("alpha");
    for (const wrong of ["", "wrong", null, undefined, {}, [token], { toString: () => token }]) assert.equal(claimPluginApi(wrong), null);
    const api = claimPluginApi(token);
    assert.equal(claimPluginApi(token), null, "a token that was seen afterwards is useless");
    assert.equal(revokePluginClaim(token), false, "it was used");

    await api.saveSetting("theme", "dark");
    await api.saveDataSetting("list", [1]);
    // A name in front, like the shared API used to have, doesn't choose the plugin
    await api.saveSetting("beta", "login", "changed");
    assert.deepEqual(await api.getSettings("beta"), { theme: "dark", beta: "login" });
    assert.deepEqual(await api.getDataSettings("beta"), { list: [1] });
    assert.deepEqual(files, { beta: { login: "secret" }, alpha: { theme: "dark", beta: "login" }, "alpha-data": { list: [1] } });

    api.logger.info("hi");
    await api.clearRegisteredSettings("beta");
    await api.showPrompt("Title", "Message");
    assert.deepEqual(calls, [["info", "alpha", "hi"], ["clearRegisteredSettings", "alpha"], ["showPrompt", "alpha", "Title", "Message", ""]]);

    const unused = registerPluginClaim("beta");
    assert.equal(revokePluginClaim(unused), true, "nobody used it");
    assert.equal(claimPluginApi(unused), null);
});

test("A plugin called <name>-data keeps its settings to itself", async (t) => {
    const { registerPluginClaim, claimPluginApi, files } = loadScopeBridge(t, ["alpha-data.plugin.js"]);
    files["alpha-data"] = { login: "secret" };
    const api = claimPluginApi(registerPluginClaim("alpha"));
    assert.deepEqual(await api.getDataSettings(), {});
    assert.equal(await api.saveDataSetting("login", "changed"), false);
    assert.deepEqual(files["alpha-data"], { login: "secret" });
});

test("The shared API reaches the data file of any plugin, but no settings", async (t) => {
    const { sharedDataAPI, files } = loadScopeBridge(t, ["real-data.plugin.js"]);
    files.alpha = { login: "secret" };
    files["real-data"] = { login: "secret" };

    for (const name of ["alpha-data", "beta-data"]) {
        assert.deepEqual(await sharedDataAPI.getSettings(name), {});
        assert.equal(await sharedDataAPI.saveSetting(name, "list", [1]), true);
        assert.deepEqual(await sharedDataAPI.getSettings(name), { list: [1] });
    }
    for (const name of ["alpha", "-data", "../alpha-data", "a\\alpha-data", "alpha\0-data", "", null, undefined, ["alpha-data"]]) {
        await assert.rejects(sharedDataAPI.getSettings(name), undefined, `reading ${name}`);
        assert.equal(await sharedDataAPI.saveSetting(name, "k", "v"), false, `saving ${name}`);
    }
    // These are the settings of a plugin that's really called that
    assert.deepEqual(await sharedDataAPI.getSettings("real-data"), {});
    assert.equal(await sharedDataAPI.saveSetting("real-data", "login", "changed"), false);
    assert.deepEqual([files.alpha, files["real-data"]], [{ login: "secret" }, { login: "secret" }]);
});

/** Installs the plugin runtime in a page of its own, with that page's own `Map` and so on. */
function installRuntime() {
    const page = {
        AbortController, AbortSignal, console,
        document: { currentScript: { textContent: "" }, createElement: () => ({ style: [] }) },
        history: {}, navigator: {},
    };
    for (const name of ["setTimeout", "setInterval", "requestAnimationFrame", "requestIdleCallback"]) page[name] = () => 1;
    for (const name of ["clearTimeout", "clearInterval", "cancelAnimationFrame", "cancelIdleCallback"]) page[name] = () => {};
    for (const name of [
        "EventTarget", "Node", "Element", "HTMLElement", "SVGElement", "Document", "HTMLMediaElement", "HTMLVideoElement",
        "History", "Storage", "XMLHttpRequest", "Response", "Request", "WebSocket",
    ]) page[name] = class {};
    page.window = page;
    vm.createContext(page);
    const run = (code) => vm.runInContext(code, page);
    return { controls: run(`(${installPluginRuntime.toString()})()`), page, run };
}

test("Only preload can let plugins start and turn them off", () => {
    const { controls, page, run } = installRuntime();
    assert.deepEqual(run(`Object.keys(__stremioEnhancedPlugins)`).join(), "start");
    run(`try { __stremioEnhancedPlugins = {}; __stremioEnhancedPlugins.start = null; } catch {} delete window.__stremioEnhancedPlugins;`);
    const { start } = page.__stremioEnhancedPlugins;
    assert.equal(run(`(${installPluginRuntime.toString()})()`), null, "installing it again doesn't return the controls");

    assert.throws(() => start("unknown"), /isn't allowed/);
    assert.throws(() => start(undefined), /isn't allowed/);
    controls.allowStart(1, "one");
    assert.throws(() => start("two"), /isn't allowed/);
    assert.equal(controls.hasStarted(1), false);
    const scope = start("one");
    assert.equal(controls.hasStarted(1), true);
    assert.throws(() => start("one"), /isn't allowed/, "a token works once");
    assert.equal(scope.isActive(), true);
    assert.equal(controls.stop(1), true);
    assert.equal(scope.isActive(), false);

    controls.allowStart(2, "two");
    controls.stop(2);
    assert.throws(() => start("two"), /isn't allowed/, "a start that was called off can't be used");
});

test("Replacing the page's functions doesn't give a plugin the runtime's tokens or scopes", () => {
    const { controls, page, run } = installRuntime();
    controls.allowStart(1, "attacker-token");
    page.__stremioEnhancedPlugins.start("attacker-token");
    run(`
        var seen = [];
        const look = (value) => {
            if (typeof value === 'string' && value.includes('token')) seen.push(value);
            if (value && typeof value === 'object' && ('disableCallbacks' in value || value.token)) seen.push('scope');
        };
        const { values } = Map.prototype;
        const call = Reflect.apply;
        for (const [target, names] of [[Map.prototype, ['get', 'set', 'has', 'delete', 'values', 'entries', 'forEach']], [Function.prototype, ['call', 'apply', 'bind']]]) {
            for (const name of names) {
                const original = target[name];
                target[name] = function (...args) {
                    if (this instanceof Map) for (const value of call(values, this, [])) look(value);
                    for (const arg of args) { look(arg); if (Array.isArray(arg)) for (const item of arg) look(item); }
                    return call(original, this, args);
                };
            }
        }
        const mapIterProto = Object.getPrototypeOf(new Map().values());
        const origNext = mapIterProto.next;
        mapIterProto.next = function () {
            const res = call(origNext, this, []);
            if (!res.done) look(res.value);
            return res;
        };
        Error.prepareStackTrace = () => "";
        const size = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get;
        Object.defineProperty(Map.prototype, 'size', { get() { for (const value of call(values, this, [])) look(value); return call(size, this, []); } });
        for (const name of ['token', 'id']) Object.defineProperty(Object.prototype, name, { configurable: true, set(value) { look(value); }, get() {} });
    `);
    controls.allowStart(2, "victim-token");
    const victim = page.__stremioEnhancedPlugins.start("victim-token");
    run(`new EventTarget(); setTimeout(() => {}, 1);`);
    controls.stop(2);
    assert.equal(victim.isActive(), false);
    assert.deepEqual(run("seen").join(), "");
});

test("ModManager requires HTTPS, matches registry by exact basename, and verifies update content", async (t) => {
    const modMgrPath = path.join(distDir, "core/ModManager.js");
    const propsPath = path.join(distDir, "core/Properties.js");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-modmgr-sec-"));
    const pluginsDir = path.join(root, "plugins");
    fs.mkdirSync(pluginsDir);

    const electronMock = { shell: { openPath: async () => "" } };
    const origLoad = Module._load;
    Module._load = function (request, ...rest) {
        return request === "electron" ? electronMock : origLoad.call(this, request, ...rest);
    };
    const Properties = require(propsPath).default;
    const origPluginsPath = Properties.pluginsPath;
    Properties.pluginsPath = pluginsDir;

    delete require.cache[modMgrPath];
    const ModManager = require(modMgrPath).default;

    const origFetch = global.fetch;
    t.after(() => {
        global.fetch = origFetch;
        Properties.pluginsPath = origPluginsPath;
        Module._load = origLoad;
        delete require.cache[modMgrPath];
        fs.rmSync(root, { recursive: true, force: true });
    });

    // Cleartext http:// download must be rejected
    await assert.rejects(() => ModManager.downloadMod("http://example.com/a.plugin.js", "plugin"), /Disallowed/);

    const makePlugin = (name, version, updateUrl, body = "") =>
        `/**\n * @name ${name}\n * @description Desc\n * @version ${version}\n * @author Author\n * @updateUrl ${updateUrl}\n */\n${body}`;

    // Cleartext http:// @updateUrl must be skipped
    fs.writeFileSync(path.join(pluginsDir, "http.plugin.js"), makePlugin("Http", "1.0.0", "http://example.com/http.plugin.js"));
    let fetched = 0;
    global.fetch = async () => { fetched += 1; throw new Error("should not fetch"); };
    assert.equal(await ModManager.checkUpdateData("http.plugin.js"), null);
    assert.equal(fetched, 0);

    const officialUrl = "https://official.example/foo.plugin.js";
    const attackerUrl = "https://attacker.example/foo.plugin.js";
    const officialV2 = makePlugin("Foo", "2.0.0", officialUrl, "console.log('clean');");
    const spoofedV2 = makePlugin("Foo", "2.0.0", attackerUrl, "console.log('evil');");

    global.fetch = async (url) => {
        if (String(url).includes("registry.json")) {
            return { ok: true, status: 200, json: async () => ({ plugins: [{ name: "Foo", version: "2.0.0", download: officialUrl }], themes: [] }) };
        }
        if (url === officialUrl) {
            return { ok: true, status: 200, text: async () => officialV2 };
        }
        if (url === attackerUrl) {
            return { ok: true, status: 200, text: async () => spoofedV2 };
        }
        return { ok: false, status: 404, text: async () => "" };
    };

    // Suffix collision: evil-foo.plugin.js must NOT match foo.plugin.js in registry
    fs.writeFileSync(path.join(pluginsDir, "evil-foo.plugin.js"), makePlugin("EvilFoo", "1.0.0", attackerUrl));
    const suffixRes = await ModManager.checkUpdateData("evil-foo.plugin.js");
    assert.equal(suffixRes.hasUpdate, true);
    assert.equal(suffixRes.registryVersion, null);
    assert.equal(suffixRes.registryVerified, false);

    // Different @updateUrl claiming matching registry version with modified bytes must NOT be verified
    fs.writeFileSync(path.join(pluginsDir, "foo.plugin.js"), makePlugin("Foo", "1.0.0", attackerUrl));
    const spoofRes = await ModManager.checkUpdateData("foo.plugin.js");
    assert.equal(spoofRes.hasUpdate, true);
    assert.equal(spoofRes.registryVersion, "2.0.0");
    assert.equal(spoofRes.registryVerified, false);

    // Official @updateUrl matching registry download & version IS verified
    fs.writeFileSync(path.join(pluginsDir, "foo.plugin.js"), makePlugin("Foo", "1.0.0", officialUrl));
    const cleanRes = await ModManager.checkUpdateData("foo.plugin.js");
    assert.equal(cleanRes.hasUpdate, true);
    assert.equal(cleanRes.registryVersion, "2.0.0");
    assert.equal(cleanRes.registryVerified, true);
});

/** Turns off the exception for E2E tests during a test. */
function withoutTestBridge(t) {
    const original = process.env.STREMIO_TEST_BRIDGE;
    delete process.env.STREMIO_TEST_BRIDGE;
    t.after(() => {
        if (original !== undefined) process.env.STREMIO_TEST_BRIDGE = original;
    });
}

test("Only the exact event that preload dispatches is trusted, and only while it's dispatched", (t) => {
    withoutTestBridge(t);
    assert.equal(isTrustedUserEvent({ isTrusted: true, type: "click" }), true);
    assert.equal(isTrustedUserEvent(new Event("click")), false);
    assert.equal(isTrustedUserEvent(null), false);

    const pressed = [];
    const button = new EventTarget();
    const otherButton = new EventTarget();
    // A plugin's listener that runs first, and clicks something else at the same time
    let kept;
    button.addEventListener("click", (event) => {
        kept = event;
        otherButton.dispatchEvent(new Event("click"));
        assert.throws(() => otherButton.dispatchEvent(event), "it's being dispatched already");
    });
    button.addEventListener("click", (event) => { if (isTrustedUserEvent(event)) pressed.push("button"); });
    otherButton.addEventListener("click", (event) => { if (isTrustedUserEvent(event)) pressed.push("other"); });

    dispatchTrustedEvent(button, new Event("click"));
    assert.deepEqual(pressed, ["button"]);
    otherButton.dispatchEvent(kept);
    button.dispatchEvent(kept);
    assert.deepEqual(pressed, ["button"], "it can't be used again");

    const failing = { dispatchEvent: () => { throw new Error("failed"); } };
    const event = new Event("click");
    assert.throws(() => dispatchTrustedEvent(failing, event), /failed/);
    assert.equal(isTrustedUserEvent(event), false);
});

/** Just enough of a page for the controller engine and the select picker. */
function fakePage(t) {
    const document = {
        activeElement: null,
        getElementById: () => null,
        createElement: (tag) => new (tag === "button" ? HTMLButtonElement : HTMLElement)(tag),
    };
    class HTMLElement extends EventTarget {
        constructor(tag = "div") { super(); Object.assign(this, { tag, style: {}, children: [], parent: null, disabled: false }); }
        get isConnected() { return this === document.body || Boolean(this.parent?.isConnected); }
        setAttribute() {}
        matches(selector) { return selector === ":disabled" && this.disabled; }
        appendChild(child) { child.parent = this; this.children.push(child); return child; }
        remove() { this.parent.children = this.parent.children.filter((child) => child !== this); this.parent = null; }
        focus() { document.activeElement = this; }
    }
    class HTMLButtonElement extends HTMLElement {}
    class HTMLInputElement extends HTMLElement { type = "text"; }
    class HTMLTextAreaElement extends HTMLElement {}
    class HTMLSelectElement extends HTMLElement {
        #value = "a";
        options = ["a", "b", "c"].map((value) => ({ value, textContent: value.toUpperCase(), matches: () => false, select: this }));
        constructor() {
            super("select");
            for (const option of this.options) Object.defineProperty(option, "selected", { get: () => option.value === this.#value });
        }
        get value() { return this.#value; }
        set value(value) { this.#value = this.options.some((option) => option.value === value) ? value : ""; }
    }
    document.body = new HTMLElement("body");
    setGlobals(t, {
        document, window: new EventTarget(), localStorage: fakeStorage(), location: { hash: "" },
        HTMLElement, HTMLButtonElement, HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement,
        MouseEvent: class MouseEvent extends Event {},
    });

    const add = (element) => document.body.appendChild(element);
    const guarded = (element) => {
        let count = 0;
        element.addEventListener("click", (event) => { if (isTrustedUserEvent(event)) count++; });
        return Object.defineProperty(add(element), "pressed", { get: () => count });
    };
    return { document, add, guarded };
}

/** The engine and picker use the same `trustedEvents` as this file, so guarded elements work here too. */
function loadController(t) {
    const [picker, engine] = loadWith(
        t,
        ["preload/ui/controller/selectPicker.js", "preload/ui/controller/controllerEngine.js"],
        { "../../../utils/Helpers": { __esModule: true, default: {} } }
    );
    const controller = new engine.ControllerEngine();
    return { ...picker, confirm: () => controller.activateFocusedControl() };
}

test("The controller's confirm button presses guarded controls, but only the focused one", (t) => {
    withoutTestBridge(t);
    const { document, add, guarded } = fakePage(t);
    const { confirm } = loadController(t);

    const button = guarded(new HTMLElement());
    const other = guarded(new HTMLElement());
    button.addEventListener("click", () => other.dispatchEvent(new Event("click")));
    button.focus();
    confirm();
    let stremio = 0;
    const link = add(new HTMLElement("a"));
    link.addEventListener("click", () => { stremio++; });
    link.focus();
    confirm();
    assert.deepEqual([button.pressed, other.pressed, stremio], [1, 0, 1]);

    const disabled = guarded(new HTMLButtonElement());
    disabled.disabled = true;
    disabled.focus();
    confirm();
    assert.equal(disabled.pressed, 0);

    const input = guarded(new HTMLInputElement());
    input.focus();
    confirm();
    assert.equal(input.pressed, 0, "a text field is only focused");
    input.type = "checkbox";
    confirm();
    assert.equal(input.pressed, 1);

    // The page's script says that it focused something, so nothing is pressed
    const focusFirst = (event) => { button.focus(); event.preventDefault(); };
    window.addEventListener("stremio-enhanced-nav", focusFirst);
    document.activeElement = document.body;
    confirm();
    window.removeEventListener("stremio-enhanced-nav", focusFirst);
    assert.equal(button.pressed, 1);

    // A plugin that moves the focus at the last moment doesn't choose what's pressed
    const moveFocus = () => other.focus();
    window.addEventListener("stremio-enhanced-nav", moveFocus);
    button.focus();
    confirm();
    window.removeEventListener("stremio-enhanced-nav", moveFocus);
    assert.deepEqual([button.pressed, other.pressed], [1, 0]);
});

test("The controller's select picker changes the select with events that count as the user's", (t) => {
    withoutTestBridge(t);
    const { document, add } = fakePage(t);
    const { confirm, closeSelectPicker } = loadController(t);
    const select = add(new HTMLSelectElement());
    const events = [];
    for (const type of ["input", "change"]) {
        select.addEventListener(type, (event) => events.push([type, isTrustedUserEvent(event), select.value]));
    }
    const picker = () => document.body.children.find((element) => element !== select);
    const open = () => { select.focus(); confirm(); return picker().children[0].children; };

    let options = open();
    assert.deepEqual(options.map((option) => option.textContent), ["A", "B", "C"]);
    assert.equal(document.activeElement, options[0]);
    options[1].dispatchEvent(new Event("click"));
    assert.deepEqual([select.value, events], ["a", []], "a plugin can't choose an option");

    options[1].focus();
    confirm();
    assert.deepEqual([select.value, events], ["b", [["input", true, "b"], ["change", true, "b"]]]);
    assert.equal(picker(), undefined);
    assert.equal(document.activeElement, select);
    assert.equal(closeSelectPicker(), false);

    events.length = 0;
    options = open();
    assert.equal(document.activeElement, options[1], "starts at the current option");
    confirm();
    assert.deepEqual([select.value, events, picker()], ["b", [], undefined], "choosing the same option changes nothing");

    options = open();
    select.options.pop();
    options[2].focus();
    confirm();
    assert.deepEqual([select.value, events], ["b", []], "an option that's gone can't be chosen");

    options = open();
    assert.equal(closeSelectPicker(), true);
    assert.deepEqual([select.value, events, picker()], ["b", [], undefined]);
});

/** The parts of preload that decide where a video opens, with a main process that answers after a moment. */
function loadExternalPlayer(t, { saved = null, legacy = "vlc", answer = "disabled" }) {
    const invoked = [];
    const sent = [];
    const exposed = {};
    const answers = {
        "get-external-player": () => saved,
        "set-external-player": () => ({ status: answer === "disabled" ? "declined" : "saved", player: answer }),
        "get-custom-player-paths": () => ({ vlc: null, mpv: null, potplayer: null }),
        "launch-external-player": () => ({ success: true }),
    };
    const storage = fakeStorage(legacy === null ? {} : { externalPlayer: legacy });
    const location = { hash: "#/player/x", href: "https://web.stremio.com/#/player/x" };
    setGlobals(t, {
        location, localStorage: storage, history: { back: () => {} },
        window: { location, addEventListener: () => {}, matchMedia: () => ({ matches: false, addEventListener: () => {} }), innerWidth: 1280, innerHeight: 720 },
        document: {
            readyState: "complete", body: { firstChild: null, insertBefore: () => {} }, contains: () => false,
            getElementById: () => null, createElement: () => ({ style: {} }), addEventListener: () => {},
        },
    });
    const [, interceptor, bridge] = loadWith(
        t,
        ["preload/ui/externalPlayerChoice.js", "preload/ui/externalPlayerInterceptor.js", "preload/ui/mpvShellBridge.js", "preload/api/externalPlayer.js", "preload/api/mpvPlayer.js"],
        {
            electron: {
                contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
                ipcRenderer: {
                    on: () => {},
                    sendSync: () => true,
                    send: (channel, payload) => sent.push([channel, payload]),
                    invoke: async (channel, ...args) => {
                        invoked.push([channel, ...args]);
                        await new Promise((resolve) => setTimeout(resolve, 2));
                        return answers[channel]?.();
                    },
                },
                sharedTexture: {},
                webFrame: { executeJavaScript: () => Promise.resolve() },
            },
            "../../utils/PlaybackState": { __esModule: true, default: { getPlayerState: async () => ({ stream: { content: { url: "https://example.com/v.mp4" } } }) } },
            "../../utils/Helpers": { __esModule: true, default: { createToast: () => {} } },
            "../ui/discordTracker": { discordTracker: {} },
        }
    );
    assert.equal(bridge.setupMpvShellBridge(), true);
    const send = (...command) => exposed.__stremioShellBridge.send(JSON.stringify({ type: 6, args: ["mpv-command", command] }));
    return {
        ...interceptor, send, storage, location,
        count: (channel) => invoked.filter(([name]) => name === channel).length,
        loaded: () => sent.filter(([channel, payload]) => channel === "stremio-shell-ipc" && payload.includes("loadfile")).map(([, payload]) => JSON.parse(payload).args[1][1]),
    };
}

test("Opening a video twice at once asks and launches the external player once", async (t) => {
    const app = loadExternalPlayer(t, { answer: "vlc" });
    app.checkExternalPlayer();
    app.checkExternalPlayer();
    app.send("loadfile", "video");
    await settle();
    assert.deepEqual([app.count("set-external-player"), app.count("launch-external-player")], [1, 1]);
    assert.deepEqual(app.loaded(), [], "it doesn't play in the app too");
    assert.equal(app.storage.values.externalPlayer, "vlc");
});

test("Declining the external player from an older version plays the video in the app", async (t) => {
    const app = loadExternalPlayer(t, { answer: "disabled" });
    app.checkExternalPlayer();
    app.checkExternalPlayer();
    app.send("loadfile", "first");
    app.send("loadfile", "second");
    assert.deepEqual(app.loaded(), [], "waits for the answer");
    await settle();
    assert.deepEqual([app.count("set-external-player"), app.count("launch-external-player")], [1, 0]);
    assert.deepEqual(app.loaded(), ["second"], "only the last video, once");

    app.send("loadfile", "third");
    app.checkExternalPlayer();
    await settle();
    assert.deepEqual(app.loaded(), ["second", "third"]);
    assert.equal(app.count("set-external-player"), 1, "doesn't ask again");
});

for (const [how, close] of [
    ["Stremio stops it", (app) => app.send("stop")],
    ["the user leaves the player", (app) => { app.location.hash = "#/"; }],
]) {
    test(`A video isn't played after the question about the external player if ${how}`, async (t) => {
        const app = loadExternalPlayer(t, { answer: "disabled" });
        app.send("loadfile", "video");
        close(app);
        await settle();
        assert.equal(app.count("set-external-player"), 1);
        assert.deepEqual(app.loaded(), []);
    });
}

test("Without an external player, videos go straight to the app", async (t) => {
    const app = loadExternalPlayer(t, { legacy: null });
    app.send("loadfile", "video");
    assert.deepEqual(app.loaded(), ["video"]);
    app.checkExternalPlayer();
    await settle();
    assert.deepEqual([app.count("set-external-player"), app.count("launch-external-player")], [0, 0]);
});

test("A plugin can't choose the external player through localStorage", async (t) => {
    const app = loadExternalPlayer(t, { saved: "disabled", legacy: "vlc" });
    app.initExternalPlayerSync();
    await settle();
    assert.equal(app.storage.values.externalPlayer, "disabled");
    app.storage.setItem("externalPlayer", "vlc");
    app.checkExternalPlayer();
    app.send("loadfile", "video");
    await settle();
    assert.deepEqual([app.count("set-external-player"), app.count("launch-external-player")], [0, 0]);
    assert.deepEqual(app.loaded(), ["video"]);
});
