const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const distDir = path.resolve(__dirname, "../../dist");
const controllerPath = path.join(distDir, "controllers/mpvPlayerController.js");
const pluginApiPath = path.join(distDir, "preload/api/pluginPlayerApi.js");

const STREMIO_PROPS = ["path", "time-pos", "duration", "pause", "track-list", "volume"];

/** Connects the real controller and the real plugin API through asynchronous queues, like Electron IPC. */
function createHarness() {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-issue-158-"));
    const observers = new Set();
    const properties = { path: null, volume: "80", pause: "no", duration: "1305.5", "track-list": [] };
    const toStremio = [];
    let pluginListener = () => {};
    let toMainCount = 0;
    let unobserveCount = 0;
    let getRawPropertyCount = 0;

    const win = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        isVisible: () => true,
        isMinimized: () => false,
        isFullScreen: () => false,
        isMaximized: () => false,
        isFocused: () => true,
        getBounds: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
        getContentBounds: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
        webContents: Object.assign(new EventEmitter(), {
            send: (channel, payload) => {
                if (channel !== "stremio-shell-ipc-response") return;
                const msg = JSON.parse(payload);
                // Mirror mpvShellBridge: mpv-plugin-prop-sync stays in preload (pluginPlayerApi only).
                if (msg.args?.[0] !== "mpv-plugin-prop-sync") {
                    toStremio.push(msg.args);
                }
                setImmediate(() => pluginListener(payload, msg));
            },
        }),
    });

    const mockScreen = Object.assign(new EventEmitter(), {
        getDisplayMatching: () => ({ id: 1, scaleFactor: 1, displayFrequency: 60 }),
        getPrimaryDisplay: () => ({ id: 1, scaleFactor: 1, displayFrequency: 60 }),
    });

    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") {
            return {
                app: { getPath: () => tempDir, isHardwareAccelerationEnabled: () => true },
                BrowserWindow: function () {},
                dialog: {},
                ipcMain: { on: () => {}, handle: () => {} },
                powerSaveBlocker: { start: () => 1, stop: () => {}, isStarted: () => false },
                screen: mockScreen,
                sharedTexture: {},
            };
        }
        if (request === "../main") return { mainWindow: win };
        if (request === "electron-libmpv") return class MockMpv {};
        if (parent?.filename === pluginApiPath) {
            if (request === "../ui/mpvShellBridge") {
                return {
                    addShellMessageListener: (cb) => { pluginListener = cb; },
                    sendShellMessageToMain: (message) => sendToMain(message),
                };
            }
            if (request.startsWith("../ui/player/")) return {};
        }
        return origLoad.call(this, request, parent, isMain);
    };

    for (const p of [controllerPath, pluginApiPath]) delete require.cache[require.resolve(p)];
    const { mpvPlayerController: controller } = require(controllerPath);
    const { setupPluginPlayerApi, pluginPlayerAPI } = require(pluginApiPath);

    let observeEpoch = 0;
    controller.available = true;
    controller.mpv = {
        observeProperty: (name) => {
            observers.add(name);
            const epoch = observeEpoch;
            // Real libmpv queues an initial property-change event on each observe_property call.
            setImmediate(() => {
                if (epoch !== observeEpoch || !observers.has(name)) return;
                controller.handleMpvEvent({
                    type: "property-change",
                    name,
                    value: Object.prototype.hasOwnProperty.call(properties, name) ? properties[name] : null,
                });
            });
            return 0;
        },
        unobserveAll: () => {
            unobserveCount += 1;
            observeEpoch += 1;
            observers.clear();
            return 0;
        },
        getRawProperty: (name) => {
            getRawPropertyCount += 1;
            return properties[name] ?? null;
        },
        property: () => 0,
        command: () => 0,
        resize: () => {},
    };

    function sendToMain(message) {
        toMainCount += 1;
        // Stop a runaway loop from hanging the test run.
        if (toMainCount > 500) return;
        setImmediate(() => controller.handleShellIpcMessage(message));
    }

    controller.attachWindow(win);
    setupPluginPlayerApi();

    return {
        controller,
        win,
        plugin: pluginPlayerAPI,
        observers,
        properties,
        toStremio,
        mountStremioPlayer: () => {
            for (const prop of STREMIO_PROPS) {
                sendToMain(JSON.stringify({ type: 6, args: ["mpv-observe-prop", prop] }));
            }
        },
        settle: async () => {
            for (let i = 0; i < 50; i += 1) await new Promise((r) => setImmediate(r));
        },
        counts: () => ({ toMain: toMainCount, unobserve: unobserveCount, getRawProperty: getRawPropertyCount }),
        resetGetRawPropertyCount: () => { getRawPropertyCount = 0; },
        cleanup: () => {
            observeEpoch += 1;
            Module._load = origLoad;
            for (const p of [controllerPath, pluginApiPath]) delete require.cache[require.resolve(p)];
            fs.rmSync(tempDir, { recursive: true, force: true });
        },
    };
}

function assertStremioObserversIntact(h) {
    for (const prop of STREMIO_PROPS) {
        assert.ok(h.observers.has(prop), `Stremio's '${prop}' observer must survive`);
    }
}

test("Issue #158: a plugin observing 'path' before the player opens does not loop or wipe Stremio's observers", async () => {
    const h = createHarness();
    try {
        h.plugin.mpv.observe("path", () => {});
        await h.settle();
        h.mountStremioPlayer();
        await h.settle();

        assert.deepEqual(
            { toMain: h.counts().toMain, unobserve: h.counts().unobserve },
            { toMain: 1 + STREMIO_PROPS.length, unobserve: 0 }
        );
        assertStremioObserversIntact(h);
    } finally {
        h.cleanup();
    }
});

test("Issue #158: a plugin observing 'path' mid-playback receives it without broadcasting mpv-prop-change to Stremio", async () => {
    const h = createHarness();
    try {
        h.properties.path = "http://127.0.0.1:11470/stream/movie.mkv";
        h.mountStremioPlayer();
        await h.settle();
        h.toStremio.length = 0;

        const observedPaths = [];
        h.plugin.mpv.observe("path", (val) => observedPaths.push(val));
        await h.settle();

        assert.equal(h.counts().unobserve, 0);
        assertStremioObserversIntact(h);
        assert.deepEqual(observedPaths, ["http://127.0.0.1:11470/stream/movie.mkv"]);
        assert.deepEqual(
            h.toStremio.filter(([name]) => name === "mpv-prop-change"),
            [],
            "late plugin observe must not emit spurious mpv-prop-change to Stremio or playback trackers"
        );
    } finally {
        h.cleanup();
    }
});

test("Issue #158: reopening the player resets once, keeps plugin observers, and avoids duplicate initial syncs", async () => {
    const h = createHarness();
    try {
        h.plugin.mpv.observe("path", () => {});
        h.plugin.mpv.observe("chapter-list", () => {});
        h.mountStremioPlayer();
        await h.settle();
        h.toStremio.length = 0;
        h.resetGetRawPropertyCount();

        h.mountStremioPlayer();
        await h.settle();

        assert.equal(h.counts().unobserve, 1);
        assert.equal(h.counts().getRawProperty, 0, "reopen should rely on mpv's in-flight initial events instead of sync reads");
        assertStremioObserversIntact(h);
        assert.ok(h.observers.has("chapter-list"), "plugin observers must be restored after the reset");

        const pathEvents = h.toStremio.filter(
            ([name, payload]) => name === "mpv-prop-change" && payload?.name === "path"
        );
        assert.equal(pathEvents.length, 1, "overlapping 'path' property should be emitted once, not duplicated");
    } finally {
        h.cleanup();
    }
});

test("Issue #158: Stremio still gets current values for properties a plugin observed first", async () => {
    const h = createHarness();
    try {
        h.plugin.mpv.observe("volume", () => {});
        h.plugin.mpv.observe("duration", () => {});
        h.plugin.mpv.observe("time-pos", () => {});
        await h.settle();
        h.toStremio.length = 0;
        h.mountStremioPlayer();
        await h.settle();

        const sent = h.toStremio.filter(([name]) => name === "mpv-prop-change").map(([, data]) => data);
        assert.deepEqual(sent, [
            { name: "duration", data: 1305.5 },
            { name: "volume", data: 80 },
            { name: "path", data: null },
            { name: "pause", data: false },
            { name: "track-list", data: [] },
        ]);
    } finally {
        h.cleanup();
    }
});

test("Issue #158: getRawProperty failures during initial sync are ignored cleanly", async () => {
    const h = createHarness();
    try {
        h.plugin.mpv.observe("volume", () => {});
        await h.settle();
        h.controller.mpv.getRawProperty = () => {
            throw new Error("helper exited");
        };
        assert.doesNotThrow(() => {
            h.controller.handleShellIpcMessage(JSON.stringify({ type: 6, args: ["mpv-observe-prop", "volume"] }));
        });
    } finally {
        h.cleanup();
    }
});

test("Issue #158: mpvShellBridge isolates mpv-plugin-prop-sync and blocks direct page-world mpv-observe-plugin-prop", () => {
    const shellBridgePath = path.join(distDir, "preload/ui/mpvShellBridge.js");
    const ipcListeners = new Map();
    const sentToMain = [];
    const exposed = {};
    const mainWorldMessages = [];
    const preloadMessages = [];

    const origLoad = Module._load;
    const origWindow = global.window;
    const origDocument = global.document;
    global.window = {
        location: { hash: "#/player/test" },
        addEventListener: () => {},
        matchMedia: () => ({ matches: false, addEventListener: () => {} }),
        innerWidth: 1280,
        innerHeight: 720,
        devicePixelRatio: 1,
    };
    global.document = {
        readyState: "complete",
        body: { firstChild: null, insertBefore: () => {} },
        contains: () => false,
        getElementById: () => null,
        createElement: () => ({ id: "", style: {} }),
        addEventListener: () => {},
    };
    Module._load = function (request, parent, isMain) {
        if (request === "electron") {
            return {
                contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
                ipcRenderer: {
                    sendSync: () => true,
                    send: (channel, payload) => sentToMain.push([channel, payload]),
                    on: (channel, cb) => ipcListeners.set(channel, cb),
                },
                sharedTexture: {},
                webFrame: { executeJavaScript: () => Promise.resolve() },
            };
        }
        return origLoad.call(this, request, parent, isMain);
    };

    try {
        delete require.cache[require.resolve(shellBridgePath)];
        const bridge = require(shellBridgePath);
        assert.equal(bridge.setupMpvShellBridge(), true);

        exposed.__stremioShellBridge.onMessage((msg) => mainWorldMessages.push(msg));
        bridge.addShellMessageListener((msg) => preloadMessages.push(msg));

        sentToMain.length = 0;
        exposed.__stremioShellBridge.send(JSON.stringify({ type: 6, args: ["mpv-observe-plugin-prop", "path"] }));
        assert.deepEqual(sentToMain, [], "page-world bridge must block direct mpv-observe-plugin-prop");

        const onShellResp = ipcListeners.get("stremio-shell-ipc-response");
        const syncMsg = JSON.stringify({ id: 1, type: 1, object: "transport", args: ["mpv-plugin-prop-sync", { name: "path", data: "http://example/video.mkv" }] });
        const changeMsg = JSON.stringify({ id: 1, type: 1, object: "transport", args: ["mpv-prop-change", { name: "volume", data: 80 }] });
        onShellResp({}, syncMsg);
        onShellResp({}, changeMsg);

        assert.deepEqual(mainWorldMessages, [changeMsg], "main world must not receive mpv-plugin-prop-sync");
        assert.deepEqual(preloadMessages, [syncMsg, changeMsg], "preload listeners must receive both messages");
    } finally {
        Module._load = origLoad;
        global.window = origWindow;
        global.document = origDocument;
        delete require.cache[require.resolve(shellBridgePath)];
    }
});

test("Issue #158: a cancelled navigation does not drop plugin observers", async () => {
    const h = createHarness();
    try {
        const chapterUpdates = [];
        h.plugin.mpv.observe("chapter-list", (val) => chapterUpdates.push(val));
        await h.settle();
        assert.ok(h.observers.has("chapter-list"));

        // Electron fires did-start-navigation even for downloads, 204s, or cancelled navigations
        // that never replace the page (did-navigate never fires).
        h.win.webContents.emit("did-start-navigation", {}, "https://example.com/download.bin", false, true);
        await h.settle();
        assert.ok(h.observers.has("chapter-list"), "plugin observers must survive a cancelled navigation");

        chapterUpdates.length = 0;
        h.controller.handleMpvEvent({
            type: "property-change",
            name: "chapter-list",
            value: [{ title: "Intro", time: 0 }],
        });
        await h.settle();
        assert.deepEqual(chapterUpdates, [[{ title: "Intro", time: 0 }]]);
    } finally {
        h.cleanup();
    }
});

test("Issue #158: a committed page reload and window close forget plugin observers", async () => {
    const h = createHarness();
    try {
        h.plugin.mpv.observe("chapter-list", () => {});
        await h.settle();
        assert.ok(h.observers.has("chapter-list"));

        h.win.webContents.emit("did-start-navigation", {}, "https://web.stremio.com/", false, true);
        h.win.webContents.emit("did-navigate", {}, "https://web.stremio.com/", 200, "OK");
        assert.equal(h.observers.has("chapter-list"), false, "did-navigate must clear previous page's plugin observers");

        // Also verify closing the window clears plugin observers (e.g., macOS close-and-reopen).
        h.controller.handleShellIpcMessage(JSON.stringify({ type: 6, args: ["mpv-observe-plugin-prop", "chapter-list"] }));
        assert.ok(h.observers.has("chapter-list"));
        h.win.emit("closed");
        assert.equal(h.observers.has("chapter-list"), false, "window close must clear plugin observers");
    } finally {
        h.cleanup();
    }
});

test("Pausing sends the last position when the time-pos throttle held it back", () => {
    const h = createHarness();
    try {
        const change = (name, value) => h.controller.handleMpvEvent({ type: "property-change", name, value });
        const sent = () => h.toStremio.splice(0).map(([, prop]) => [prop.name, prop.data]);

        change("path", "http://127.0.0.1/a.mkv");
        change("time-pos", "10");
        change("time-pos", "10.1"); // within 200 ms of the last one
        assert.deepEqual(sent().filter(([name]) => name === "time-pos"), [["time-pos", 10]]);

        change("pause", "yes");
        assert.deepEqual(sent(), [["time-pos", 10.1], ["pause", true]]);

        // Nothing new to send, and nothing on resume.
        change("pause", "no");
        change("pause", "yes");
        assert.deepEqual(sent(), [["pause", false], ["pause", true]]);

        // The position of the previous file isn't sent for the next one.
        change("time-pos", "10.2");
        change("time-pos", "10.3");
        change("path", "http://127.0.0.1/b.mkv");
        sent();
        change("pause", "yes");
        assert.deepEqual(sent(), [["pause", true]]);
    } finally {
        h.cleanup();
    }
});

test("Every seek is reported once, even if mpv finishes it before reporting that it started", async () => {
    const h = createHarness();
    try {
        const event = (type, name, value) => h.controller.handleMpvEvent({ type, name, value });
        const change = (name, value) => event("property-change", name, value);
        const seeks = [];
        h.plugin.player.on("seeked", ({ time }) => seeks.push(time));
        await h.settle();

        // Starting to play isn't a seek.
        h.properties["time-pos"] = "0";
        event("start-file");
        event("file-loaded");
        event("playback-restart");
        change("seeking", "no");
        change("time-pos", "0");
        await h.settle();
        assert.deepEqual(seeks, []);

        // A slow seek
        change("seeking", "yes");
        h.properties["time-pos"] = "10";
        event("playback-restart");
        change("time-pos", "10");
        change("seeking", "no");
        await h.settle();
        assert.deepEqual(seeks, [10]);

        // A fast one: mpv only sends the final value, or nothing at all.
        h.toStremio.length = 0;
        h.properties["time-pos"] = "25";
        event("playback-restart");
        change("seeking", "no");
        change("time-pos", "25");
        h.properties["time-pos"] = "40";
        event("playback-restart");
        await h.settle();
        assert.deepEqual(seeks, [10, 25, 40]);
        const seeking = h.toStremio.filter(([, prop]) => prop?.name === "seeking").map(([, prop]) => prop.data);
        assert.deepEqual(seeking, [true, false, true, false]);

        // The next file starting isn't a seek either.
        event("start-file");
        event("playback-restart");
        await h.settle();
        assert.equal(seeks.length, 3);
    } finally {
        h.cleanup();
    }
});
