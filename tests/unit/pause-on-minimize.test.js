const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { EventEmitter } = require("node:events");

const distDir = path.resolve(__dirname, "../../dist");
const WINDOW_HIDDEN_CHANGED = "window-hidden-changed";
const SHELL_IPC_TO_MAIN = "stremio-shell-ipc";
const SHELL_IPC_TO_RENDERER = "stremio-shell-ipc-response";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Loads the preload module for one player, with a fake page and a fake main process. */
function setup(player, { enabled = true, hash = "#/player/abc", mpvLagMs = 0 } = {}) {
    const modulePaths = ["preload/ui/pauseOnMinimize.js", "preload/ui/mpvPlaybackState.js", "preload/ui/mpvShellBridge.js"]
        .map((p) => path.join(distDir, p));
    const ipc = new EventEmitter();
    const sent = [];
    const pageListeners = {};
    const video = {
        paused: false,
        autoplay: true,
        played: { length: 1 },
        pause() { this.paused = true; },
        play() {
            this.paused = false;
            pageListeners.play?.({ target: this });
            return Promise.resolve();
        },
    };
    const globals = {
        document: {
            querySelector: () => video,
            addEventListener: (name, fn) => { pageListeners[name] = fn; },
            getElementById: () => null,
        },
        location: { hash, href: `https://web.stremio.com/${hash}` },
        localStorage: { getItem: () => JSON.stringify({ settings: { pauseOnMinimize: enabled } }) },
        window: { location: { hash }, addEventListener: () => {} },
    };
    const previous = Object.fromEntries(
        Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
    );
    for (const [key, value] of Object.entries(globals)) {
        Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }

    const shell = (name, data) => ipc.emit(SHELL_IPC_TO_RENDERER, {}, JSON.stringify({ type: 1, args: [name, data] }));
    const electronMock = {
        ipcRenderer: Object.assign(ipc, {
            sendSync: () => true,
            send: (channel, message) => {
                if (channel !== SHELL_IPC_TO_MAIN) return;
                const { args } = JSON.parse(message);
                sent.push(args);
                if (args[0] !== "mpv-set-prop") return;
                const confirm = () => shell("mpv-prop-change", { name: args[1][0], data: args[1][1] });
                if (mpvLagMs) setTimeout(confirm, mpvLagMs);
                else confirm();
            },
        }),
        contextBridge: { exposeInMainWorld: () => {} },
        webFrame: { executeJavaScript: () => Promise.resolve() },
    };

    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") return electronMock;
        return origLoad.call(this, request, parent, isMain);
    };
    try {
        for (const p of modulePaths) delete require.cache[require.resolve(p)];
        const { setupPauseOnMinimize } = require(modulePaths[0]);
        if (player === "mpv") require(modulePaths[2]).setupMpvShellBridge();
        setupPauseOnMinimize(player === "mpv");
    } finally {
        Module._load = origLoad;
    }

    const setMpvPaused = (paused) => shell("mpv-prop-change", { name: "pause", data: paused });
    let mpvPaused = false;
    ipc.on(SHELL_IPC_TO_RENDERER, (_event, message) => {
        const { args } = JSON.parse(message);
        if (args[1]?.name === "pause") mpvPaused = args[1].data;
    });

    return {
        video,
        sent,
        isPaused: () => (player === "mpv" ? mpvPaused : video.paused),
        userPause: () => (player === "mpv" ? setMpvPaused(true) : video.pause()),
        userPlay: () => (player === "mpv" ? setMpvPaused(false) : void video.play()),
        hide: () => {
            ipc.emit(WINDOW_HIDDEN_CHANGED, {}, true);
            // Stremio Web does this part itself for MPV.
            if (player === "mpv" && enabled) setMpvPaused(true);
        },
        show: async () => {
            ipc.emit(WINDOW_HIDDEN_CHANGED, {}, false);
            await wait(80);
        },
        navigate: (href) => { globals.location.href = href; },
        cleanup: () => {
            for (const p of modulePaths) delete require.cache[require.resolve(p)];
            for (const [key, descriptor] of Object.entries(previous)) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else delete globalThis[key];
            }
        },
    };
}

for (const player of ["mpv", "html5"]) {
    const scenario = (name, options, fn) => test(`Pause on minimize (${player}): ${name}`, async () => {
        const page = setup(player, options);
        try {
            await fn(page);
        } finally {
            page.cleanup();
        }
    });

    scenario("pauses when hidden and resumes when shown, every time", {}, async (page) => {
        for (let i = 0; i < 2; i++) {
            page.hide();
            assert.equal(page.isPaused(), true);
            await page.show();
            assert.equal(page.isPaused(), false);
        }
    });

    scenario("a video the user paused stays paused", {}, async (page) => {
        page.userPause();
        page.hide();
        await page.show();
        assert.equal(page.isPaused(), true);
    });

    scenario("a video resumed then paused while hidden stays paused", {}, async (page) => {
        page.hide();
        page.userPlay();
        page.userPause();
        await page.show();
        assert.equal(page.isPaused(), true);
    });

    scenario("hiding again right after showing keeps it paused until it's shown", {}, async (page) => {
        page.hide();
        const shown = page.show();
        page.hide();
        await shown;
        assert.equal(page.isPaused(), true);
        await page.show();
        assert.equal(page.isPaused(), false);
    });

    scenario("does not resume a different video", {}, async (page) => {
        page.hide();
        page.navigate("https://web.stremio.com/#/player/other");
        await page.show();
        assert.equal(page.isPaused(), true);
    });

    scenario("does nothing when the setting is off", { enabled: false }, async (page) => {
        page.hide();
        assert.equal(page.isPaused(), false);
        page.userPause();
        await page.show();
        assert.equal(page.isPaused(), true);
        assert.deepEqual(page.sent, []);
    });

    scenario("does nothing outside the player", { hash: "#/" }, async (page) => {
        page.hide();
        await page.show();
        assert.deepEqual(page.sent, []);
        assert.equal(page.video.paused, false);
    });
}

test("Pause on minimize (mpv): minimizing again before MPV confirms the resume still resumes later", async () => {
    const page = setup("mpv", { mpvLagMs: 60 });
    try {
        page.hide();
        await page.show(); // Resume requested after 50ms, confirmed after 110ms
        assert.equal(page.isPaused(), true);
        page.hide();
        await wait(80); // The late confirmation arrives while hidden, and Stremio Web's pause follows it
        page.userPause();
        await page.show();
        await wait(80);
        assert.equal(page.isPaused(), false);
    } finally {
        page.cleanup();
    }
});

test("Pause on minimize (html5): a video that is still loading is held until the window is back", async () => {
    const page = setup("html5");
    try {
        page.video.paused = true; // Autoplay hasn't started yet
        page.video.played.length = 0;
        page.hide();
        await page.show();
        assert.equal(page.isPaused(), false);
    } finally {
        page.cleanup();
    }
});

test("Pause on minimize: the main process reports hidden state for minimize, tray, and fullscreen restore", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-window-hidden-test-"));
    const hiddenStates = [];
    let minimized = false;
    let visible = true;
    const win = Object.assign(new EventEmitter(), {
        webContents: Object.assign(new EventEmitter(), {
            getURL: () => "https://web.stremio.com/#/",
            setBackgroundThrottling: () => {},
            send: (channel, value) => {
                if (channel === WINDOW_HIDDEN_CHANGED) hiddenStates.push(value);
            },
        }),
        isDestroyed: () => false,
        isVisible: () => visible,
        isMinimized: () => minimized,
        isMaximized: () => false,
        isFocused: () => false,
        isFullScreen: () => true,
        isFullScreenable: () => true,
        isSimpleFullScreen: () => false,
        getContentBounds: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
        getBounds: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
    });
    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") {
            return {
                app: { getPath: () => tempDir, isHardwareAccelerationEnabled: () => true },
                BrowserWindow: function () {},
                dialog: {},
                ipcMain: { on: () => {}, handle: () => {} },
                powerSaveBlocker: { isStarted: () => false },
                screen: Object.assign(new EventEmitter(), {
                    getDisplayMatching: () => ({ id: 1, scaleFactor: 1, displayFrequency: 60 }),
                    getPrimaryDisplay: () => ({ id: 1, scaleFactor: 1, displayFrequency: 60 }),
                }),
                sharedTexture: {},
            };
        }
        if (request === "../main") return { mainWindow: win };
        if (request === "electron-libmpv") return class MockMpv {};
        return origLoad.call(this, request, parent, isMain);
    };
    const modulePath = path.join(distDir, "controllers/mpvPlayerController.js");
    try {
        delete require.cache[require.resolve(modulePath)];
        const { mpvPlayerController } = require(modulePath);
        mpvPlayerController.attachWindow(win);
        const change = (event, state) => {
            ({ minimized = minimized, visible = visible } = state);
            win.emit(event);
            return hiddenStates.at(-1);
        };

        assert.equal(change("minimize", { minimized: true }), true);
        assert.equal(change("restore", { minimized: false }), false);
        assert.equal(change("hide", { visible: false }), true);
        assert.equal(change("show", { visible: true }), false);
        // Windows restores a fullscreen window with enter-full-screen, and may not focus it.
        assert.equal(change("minimize", { minimized: true }), true);
        assert.equal(change("enter-full-screen", { minimized: false }), false);

        win.emit("closed");
    } finally {
        Module._load = origLoad;
        delete require.cache[require.resolve(modulePath)];
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

/** Runs the real window handling on a simulated macOS, following Electron 45's native_window_mac.mm. */
function setupMac() {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-mac-window-test-"));
    const mac = { onScreen: true, minimized: false, appHidden: false, focused: true };
    const hiddenStates = [];
    const shellEvents = [];
    const win = Object.assign(new EventEmitter(), {
        webContents: Object.assign(new EventEmitter(), {
            getURL: () => "https://web.stremio.com/#/",
            setBackgroundThrottling: () => {},
            send: (channel, value) => {
                if (channel === WINDOW_HIDDEN_CHANGED) hiddenStates.push(value);
                if (channel === SHELL_IPC_TO_RENDERER) shellEvents.push(JSON.parse(value).args);
            },
        }),
        isDestroyed: () => false,
        isVisible: () => mac.onScreen && !mac.minimized, // Stays true while the window is only covered
        isMinimized: () => mac.minimized,
        isMaximized: () => false,
        isFocused: () => mac.focused,
        isFullScreen: () => false,
        isFullScreenable: () => true,
        isSimpleFullScreen: () => false,
        hide: () => { mac.onScreen = false; },
        getContentBounds: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
        getBounds: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
    });
    const electronMock = {
        app: { getPath: () => tempDir, isHardwareAccelerationEnabled: () => true, isHidden: () => mac.appHidden },
        BrowserWindow: function () {},
        dialog: {},
        ipcMain: { on: () => {}, handle: () => {} },
        powerSaveBlocker: { isStarted: () => false },
        screen: Object.assign(new EventEmitter(), {
            getDisplayMatching: () => ({ id: 1, scaleFactor: 1, displayFrequency: 60 }),
            getPrimaryDisplay: () => ({ id: 1, scaleFactor: 1, displayFrequency: 60 }),
        }),
        sharedTexture: {},
    };
    const modulePaths = ["utils/WindowHide.js", "controllers/mpvPlayerController.js"].map((p) => path.join(distDir, p));
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    const origLoad = Module._load;
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    Module._load = function (request, parent, isMain) {
        if (request === "electron") return electronMock;
        if (request === "../main") return { mainWindow: win };
        if (request === "electron-libmpv") return class MockMpv {};
        return origLoad.call(this, request, parent, isMain);
    };
    for (const p of modulePaths) delete require.cache[require.resolve(p)];
    const { hideWindow } = require(modulePaths[0]);
    require(modulePaths[1]).mpvPlayerController.attachWindow(win);
    return {
        mac,
        win,
        hideWindow: () => hideWindow(win),
        isHidden: () => hiddenStates.at(-1) ?? false,
        // What Stremio Web reacts to for MPV
        webThinksClosed: () => shellEvents.filter(([name]) => name === "win-visibility-changed").at(-1)?.[1].visible === false,
        cleanup: () => {
            win.emit("closed");
            Module._load = origLoad;
            Object.defineProperty(process, "platform", platform);
            for (const p of modulePaths) delete require.cache[require.resolve(p)];
            fs.rmSync(tempDir, { recursive: true, force: true });
        },
    };
}

function macTest(name, fn) {
    test(`Pause on minimize (macOS window events): ${name}`, () => {
        const page = setupMac();
        const expectHidden = (expected, label) => {
            assert.equal(page.isHidden(), expected, `${label} (HTML5)`);
            assert.equal(page.webThinksClosed(), expected, `${label} (MPV)`);
        };
        try {
            fn(page, expectHidden);
        } finally {
            page.cleanup();
        }
    });
}

macTest("a window that is only covered doesn't count as hidden", ({ mac, win }, expectHidden) => {
    mac.focused = false;
    win.emit("blur");
    win.emit("hide"); // Electron sends this for a covered window
    win.emit("blur");
    expectHidden(false, "covered");
    win.emit("show");
    expectHidden(false, "uncovered");
});

macTest("a covered window is still safe if macOS wrongly reports it as off screen", ({ mac, win }, expectHidden) => {
    mac.onScreen = false;
    win.emit("hide");
    expectHidden(false, "covered");
});

macTest("a covered window is still safe if an earlier hide was never cleared", ({ mac, win, hideWindow }, expectHidden) => {
    hideWindow();
    mac.onScreen = true; // Back on screen with no 'show' or 'focus' event
    win.emit("hide");
    win.emit("blur");
    assert.equal(win.isVisible(), true);
    win.emit("focus");
    win.emit("hide");
    expectHidden(false, "covered");
});

macTest("hiding to the tray counts, also when the window was already covered", ({ mac, win, hideWindow }, expectHidden) => {
    win.emit("hide");
    expectHidden(false, "covered");
    hideWindow(); // macOS sends no second 'hide' event here
    expectHidden(true, "hidden to tray");
    mac.onScreen = true;
    win.emit("show");
    expectHidden(false, "shown");
    win.emit("hide");
    expectHidden(false, "covered again");
});

macTest("Cmd+H counts", ({ mac, win }, expectHidden) => {
    mac.appHidden = true;
    win.emit("hide");
    expectHidden(true, "app hidden");
    mac.appHidden = false;
    win.emit("show");
    expectHidden(false, "app shown");
});

macTest("minimizing counts, with 'hide' sent before or after it", ({ mac, win, isHidden }) => {
    for (const events of [["hide", "minimize"], ["minimize", "hide"]]) {
        mac.minimized = true;
        for (const event of events) win.emit(event);
        assert.equal(isHidden(), true);
        mac.minimized = false;
        for (const event of ["show", "restore"]) win.emit(event);
        assert.equal(isHidden(), false);
    }
});

macTest("focus recovers a hidden window whose 'show' event never came", ({ mac, win, hideWindow }, expectHidden) => {
    hideWindow();
    expectHidden(true, "hidden");
    mac.onScreen = true;
    win.emit("focus");
    expectHidden(false, "focused");
});
