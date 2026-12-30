const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const distDir = path.resolve(__dirname, "../../dist");
const RELOADED = ["utils/TrustedPaths.js", "controllers/mpvPlayerController.js"].map((p) => path.join(distDir, p));
const ALLOW = 0;
const REFUSE = 1;

/** `start()` loads the app's player again with the same settings, like restarting the app. */
function createApp(t) {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "mpv-config-test-"));
    const app = { userData, prompts: [], answer: REFUSE, picked: null };
    const win = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        webContents: Object.assign(new EventEmitter(), { send: () => {}, isDestroyed: () => false }),
    });
    const handlers = new Map();
    const electronMock = {
        app: { getPath: () => userData, getAppPath: () => userData, isPackaged: false, isHardwareAccelerationEnabled: () => true, getGPUInfo: async () => ({}) },
        BrowserWindow: Object.assign(function () {}, { getAllWindows: () => [] }),
        dialog: {
            showMessageBox: async (_win, options) => { app.prompts.push(options); return { response: await app.answer }; },
            showOpenDialog: async () => ({ canceled: !app.picked, filePaths: app.picked ? [app.picked] : [] }),
        },
        ipcMain: { on: () => {}, handle: (channel, fn) => handlers.set(channel, fn) },
        powerSaveBlocker: {},
        screen: new EventEmitter(),
        sharedTexture: {},
        shell: {},
    };
    // Refuses to start, so only the config it was given matters
    class MockMpv {
        constructor({ configPath }) {
            // Either the config itself, or one that includes it
            app.config = configPath ? `${configPath}\n${fs.readFileSync(configPath, "utf8")}` : "";
        }
        initialize() { return { ok: false, error: "test" }; }
        destroy() {}
    }
    const origLoad = Module._load;
    Module._load = function (request, ...rest) {
        if (request === "electron") return electronMock;
        if (request === "../main") return { mainWindow: win };
        if (request === "electron-libmpv") return MockMpv;
        return origLoad.call(this, request, ...rest);
    };
    const origResources = process.resourcesPath;
    process.resourcesPath = userData; // Only set in Electron
    t.after(() => {
        process.resourcesPath = origResources;
        Module._load = origLoad;
        for (const p of RELOADED) delete require.cache[p];
        fs.rmSync(userData, { recursive: true, force: true });
    });

    const settingsFile = path.join(userData, "player-settings.json");
    app.saved = () => JSON.parse(fs.readFileSync(settingsFile, "utf8")).mpvConfigLocation;
    app.start = async (settings) => {
        if (settings) fs.writeFileSync(settingsFile, JSON.stringify(settings));
        for (const p of RELOADED) delete require.cache[p];
        app.controller = require(RELOADED[1]).mpvPlayerController;
        app.config = "";
        await app.controller.init(userData);
        app.controller.initIPC();
    };
    app.set = (location) => handlers.get("mpv-set-config-location")({}, location);
    app.browse = () => handlers.get("mpv-browse-config-file")({});
    app.uses = (file) => app.config.includes(file);
    app.file = (name) => {
        const file = path.join(userData, name);
        fs.writeFileSync(file, "volume=50\n");
        return file;
    };
    return app;
}

test("a typed mpv config is only saved and used once the user confirms it", async (t) => {
    const app = createApp(t);
    const file = app.file("custom.conf");
    await app.start();

    assert.deepEqual(await app.set(file), { status: "declined", location: "" });
    await app.start();
    assert.equal(app.uses(file), false);

    app.answer = ALLOW;
    assert.deepEqual(await app.set(` ${file} `), { status: "saved", location: file });
    assert.equal(app.prompts.length, 2);
    assert.ok(app.prompts[1].detail.startsWith(file), "the prompt shows the whole path");
    assert.equal(app.prompts[1].buttons[app.prompts[1].cancelId], "Don't Allow");

    app.answer = REFUSE;
    await app.start();
    await app.set(file);
    assert.equal(app.uses(file), true);
    assert.equal(app.prompts.length, 2, "it's not asked about again");

    const other = app.file("other.conf");
    assert.deepEqual(await app.set(other), { status: "declined", location: file });
    assert.equal(app.saved(), file);

    assert.deepEqual(await app.set(""), { status: "saved", location: "" });
    await app.start();
    assert.equal(app.uses(file), false);
});

test("missing files and unusable paths are refused without asking", async (t) => {
    const app = createApp(t);
    app.answer = ALLOW;
    await app.start();
    const file = app.file("custom.conf");
    for (const location of [path.join(app.userData, "missing.conf"), "custom.conf", app.userData, `${file}\u202e`, null, 5]) {
        const { status } = await app.set(location);
        assert.equal(status, typeof location === "string" ? "invalid" : "saved", String(location));
    }
    assert.equal(app.prompts.length, 0);
});

test("a config from an older version is asked about once, before it's used", async (t) => {
    for (const answer of [ALLOW, REFUSE]) {
        const app = createApp(t);
        const file = app.file("custom.conf");
        const fallback = app.file("mpv.conf");
        app.answer = answer;
        await app.start({ mpvConfigLocation: file });
        assert.equal(app.prompts.length, 1);
        assert.equal(app.uses(file), answer === ALLOW);
        assert.equal(app.uses(fallback), answer === REFUSE, "without it, the default config is used");
        assert.equal(app.saved(), answer === ALLOW ? file : "");

        await app.start();
        assert.equal(app.prompts.length, 1);
        assert.equal(app.uses(file), answer === ALLOW);
    }
});

test("a config on a drive that isn't connected keeps its setting, and isn't used without asking later", async (t) => {
    const app = createApp(t);
    const file = path.join(app.userData, "usb.conf");
    await app.start({ mpvConfigLocation: file });
    assert.equal(app.prompts.length, 0);
    assert.equal(app.controller.getPlayerPrefs().mpvConfigLocation, file);

    app.file("usb.conf");
    app.answer = ALLOW;
    await app.start();
    assert.equal(app.prompts.length, 1);
    assert.equal(app.uses(file), true);
});

test("the default mpv.conf and one picked with Browse need no confirmation", async (t) => {
    const app = createApp(t);
    const fallback = app.file("mpv.conf");
    await app.start();
    assert.equal(app.uses(fallback), true);

    app.picked = app.file("picked.conf");
    assert.equal(await app.browse(), app.picked);
    await app.start();
    assert.equal(app.uses(app.picked), true);
    assert.equal(app.prompts.length, 0);
});

test("an imported backup can't bring in a config without confirmation", async (t) => {
    const app = createApp(t);
    const file = app.file("custom.conf");
    await app.start();
    await app.controller.applyPlayerPrefsFromBackup({ mpvConfigLocation: file, aspectRatio: "4:3" });
    assert.equal(app.prompts.length, 1);
    assert.equal(app.controller.getPlayerPrefs().mpvConfigLocation, "");
    assert.equal(app.controller.getPlayerPrefs().aspectRatio, "4:3", "the rest is still imported");

    app.answer = ALLOW;
    await app.controller.applyPlayerPrefsFromBackup({ mpvConfigLocation: file });
    assert.equal(app.controller.getPlayerPrefs().mpvConfigLocation, file);
});

test("a page can't stack up confirmations", async (t) => {
    const app = createApp(t);
    const file = app.file("custom.conf");
    await app.start();
    let answer;
    app.answer = new Promise((resolve) => { answer = resolve; });
    const first = app.set(file);
    assert.equal((await app.set(app.file("other.conf"))).status, "declined");
    answer(ALLOW);
    assert.equal((await first).status, "saved");
    assert.equal(app.prompts.length, 1);
});

test("a network path is only looked up after it's confirmed", { skip: process.platform !== "win32" }, async (t) => {
    const app = createApp(t);
    const touched = [];
    for (const name of ["existsSync", "statSync"]) {
        const original = fs[name];
        t.mock.method(fs, name, (p, ...rest) => {
            if (/^[\\/]{2}/.test(String(p))) { touched.push(p); return name === "existsSync"; }
            return original(p, ...rest);
        });
    }
    const share = "\\\\server\\share\\mpv.conf";
    await app.start({ mpvConfigLocation: share });
    assert.equal(app.prompts.length, 1);
    for (const location of [share, "//server/share/mpv.conf", "\\/server/share/mpv.conf"]) {
        assert.equal((await app.set(location)).status, "declined");
    }
    await app.browse();
    assert.deepEqual(touched, []);
});
