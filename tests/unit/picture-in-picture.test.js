const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const controllersDir = path.resolve(__dirname, "../../dist/controllers");
const mpvPath = path.join(controllersDir, "mpvPlayerController.js");
const pipPath = path.join(controllersDir, "pipController.js");
const WORK_AREA = { x: 0, y: 0, width: 1920, height: 1040 };

/** Loads the real mpv and PiP controllers around a mocked window. */
function loadControllers() {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-pip-"));
    process.resourcesPath ??= userData;
    const shellMessages = [];
    const state = { bounds: { x: 100, y: 100, width: 1280, height: 720 }, onTop: false };
    const win = Object.assign(new EventEmitter(), {
        webContents: Object.assign(new EventEmitter(), {
            isDestroyed: () => false,
            send: (channel, payload) => {
                if (channel === "stremio-shell-ipc-response") shellMessages.push(JSON.parse(payload));
            },
        }),
        isDestroyed: () => false,
        isMaximized: () => false,
        isFullScreen: () => false,
        isSimpleFullScreen: () => false,
        isResizable: () => true,
        isMaximizable: () => true,
        isMinimizable: () => true,
        isFullScreenable: () => true,
        isVisibleOnAllWorkspaces: () => false,
        isAlwaysOnTop: () => state.onTop,
        setAlwaysOnTop: (onTop) => { state.onTop = onTop; },
        getMinimumSize: () => [0, 0],
        getBounds: () => state.bounds,
        setBounds: (bounds) => { state.bounds = bounds; },
        show: () => {},
    });
    for (const name of ["setMinimumSize", "setResizable", "setMaximizable", "setMinimizable", "setFullScreenable", "setVisibleOnAllWorkspaces"]) {
        win[name] = () => {};
    }

    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") {
            return {
                app: { getPath: () => userData, getAppPath: () => userData, isPackaged: false },
                BrowserWindow: function () {},
                dialog: {},
                ipcMain: { on: () => {}, handle: () => {} },
                powerSaveBlocker: {},
                screen: { getDisplayMatching: () => ({ workArea: WORK_AREA }), on: () => {} },
                sharedTexture: {},
            };
        }
        if (request === "../main") return { mainWindow: win };
        if (request === "electron-libmpv") return class MockMpv {};
        return origLoad.call(this, request, parent, isMain);
    };
    try {
        delete require.cache[mpvPath];
        delete require.cache[pipPath];
        const { mpvPlayerController } = require(mpvPath);
        const { pipController } = require(pipPath);
        return {
            win,
            state,
            pipController,
            send: (message) => mpvPlayerController.handleShellIpcMessage(message),
            shellMessages,
            pipEvents: () => shellMessages.filter((m) => m.args?.[0] === "win-pip-changed").map((m) => m.args[1].enabled),
            cleanup: () => fs.rmSync(userData, { recursive: true, force: true }),
        };
    } finally {
        Module._load = origLoad;
    }
}

test("Picture-in-picture: Stremio Web's button is turned on and switches the window", () => {
    const h = loadControllers();
    try {
        h.send({ type: 3, id: 0 });
        const props = h.shellMessages[0].data.transport.properties;
        assert.ok(props.some((p) => p[1] === "pictureInPicture" && p[3] === "true"));

        const before = h.state.bounds;
        h.send({ type: 6, args: ["win-set-pip", { enabled: true }] });
        assert.equal(h.pipController.isPipActive(), true);
        assert.equal(h.state.onTop, true);
        assert.ok(h.state.bounds.width < before.width);

        h.send({ type: 6, args: ["win-set-pip", { enabled: false }] });
        assert.equal(h.pipController.isPipActive(), false);
        assert.equal(h.state.onTop, false);
        assert.deepEqual(h.state.bounds, before);
        assert.deepEqual(h.pipEvents(), [true, false]);
    } finally {
        h.cleanup();
    }
});

test("Picture-in-picture: the button follows changes made by plugins, and bad requests are ignored", () => {
    const h = loadControllers();
    try {
        h.send({ type: 6, args: ["win-set-pip"] });
        h.send({ type: 6, args: ["win-set-pip", { enabled: "yes" }] });
        assert.deepEqual(h.pipEvents(), []);

        h.pipController.setPip(h.win, true);
        h.pipController.setPip(h.win, false);
        assert.deepEqual(h.pipEvents(), [true, false]);
    } finally {
        h.cleanup();
    }
});
