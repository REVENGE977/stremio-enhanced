const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const modPath = path.resolve(__dirname, "../../dist/controllers/mpvPlayerController.js");
const SERVER_URL = "http://127.0.0.1:11470/";

function loadController(t, platform) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-cache-dir-test-"));
    const sent = [];
    const picker = { calls: [], show: async () => ({ canceled: true, filePaths: [] }) };
    const win = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        webContents: { send: (_channel, payload) => sent.push(JSON.parse(payload)) },
    });
    const electronMock = {
        app: { getPath: () => tempDir, isHardwareAccelerationEnabled: () => true },
        BrowserWindow: function () {},
        dialog: {
            showOpenDialog: (_win, options) => {
                picker.calls.push(options);
                return picker.show();
            },
        },
        ipcMain: { on: () => {}, handle: () => {} },
        powerSaveBlocker: {},
        screen: new EventEmitter(),
        sharedTexture: {},
    };

    const origLoad = Module._load;
    const origPlatform = Object.getOwnPropertyDescriptor(process, "platform");
    Module._load = function (request, ...rest) {
        if (request === "electron") return electronMock;
        if (request === "../main") return { mainWindow: win };
        if (request === "electron-libmpv") return class MockMpv {};
        return origLoad.call(this, request, ...rest);
    };
    t.after(() => {
        delete require.cache[modPath];
        fs.rmSync(tempDir, { recursive: true, force: true });
    });
    delete require.cache[modPath];
    let controller;
    try {
        Object.defineProperty(process, "platform", { ...origPlatform, value: platform });
        controller = require(modPath).mpvPlayerController;
    } finally {
        Object.defineProperty(process, "platform", origPlatform);
        Module._load = origLoad;
    }

    const pick = async (request) => {
        controller.handleShellIpcMessage({ type: 6, args: ["pick-cache-directory", request] });
        await new Promise((r) => setImmediate(r));
    };
    const handshake = () => {
        controller.handleShellIpcMessage({ type: 3, id: 0 });
        return Object.fromEntries(
            sent.pop().data.transport.properties.filter((p) => p[1]).map(([, name, , value]) => [name, value])
        );
    };
    return { tempDir, sent, picker, pick, handshake };
}

test("the cache folder picker is advertised on Windows and macOS only", (t) => {
    for (const platform of ["win32", "darwin"]) {
        const props = loadController(t, platform).handshake();
        assert.equal(props.cacheDirectoryPicker, "true");
        assert.equal(props.streamingServerUrl, SERVER_URL);
    }
    const linux = loadController(t, "linux").handshake();
    assert.equal(linux.cacheDirectoryPicker, undefined);
    assert.equal(linux.streamingServerUrl, undefined);
});

test("picking a cache folder replies with the folder, or null when cancelled", async (t) => {
    const { tempDir, sent, picker, pick } = loadController(t, "win32");

    picker.show = async () => ({ canceled: false, filePaths: ["D:\\Cache"] });
    await pick({ requestId: 1, serverUrl: SERVER_URL, directory: tempDir });
    assert.equal(picker.calls[0].defaultPath, tempDir);
    assert.ok(picker.calls[0].properties.includes("openDirectory"));
    assert.deepEqual(sent.pop().args, ["cache-directory-selected", { requestId: 1, path: "D:\\Cache", error: null }]);

    picker.show = async () => ({ canceled: true, filePaths: [] });
    await pick({ requestId: 2, serverUrl: SERVER_URL, directory: path.join(tempDir, "missing") });
    assert.equal(picker.calls[1].defaultPath, undefined);
    assert.deepEqual(sent.pop().args[1], { requestId: 2, path: null, error: null });
});

test("the cache folder picker refuses other servers and a second dialog, and recovers from errors", async (t) => {
    const { sent, picker, pick } = loadController(t, "win32");

    await pick({ requestId: 1, serverUrl: "http://192.168.1.5:11470/" });
    assert.match(sent.pop().args[1].error, /local streaming server/);
    assert.equal(picker.calls.length, 0);

    let fail;
    picker.show = () => new Promise((_resolve, reject) => { fail = reject; });
    await pick({ requestId: 2, serverUrl: SERVER_URL });
    await pick({ requestId: 3, serverUrl: SERVER_URL });
    assert.equal(picker.calls.length, 1);
    assert.match(sent.pop().args[1].error, /already open/);

    fail(new Error("boom"));
    await new Promise((r) => setImmediate(r));
    assert.equal(sent.pop().args[1].requestId, 2);

    picker.show = async () => ({ canceled: true, filePaths: [] });
    await pick({ requestId: 4, serverUrl: SERVER_URL });
    assert.equal(picker.calls.length, 2);
});

test("the streaming server can use a whole drive as the cache folder", { skip: process.platform !== "win32" }, () => {
    const { execFileSync } = require("node:child_process");
    const fix = path.resolve(__dirname, "../../dist/utils/serverDrivePathFix.js");
    // The same calls server.js makes on the cache folder
    const script = `
        const { promises: fs } = require("fs");
        const path = require("path");
        (async () => {
            const [root, folder] = JSON.parse(process.argv[1]);
            const ns = path.toNamespacedPath;
            const resolved = await fs.realpath(ns(root));
            const isDirectory = (await fs.stat(ns(resolved))).isDirectory();
            console.log(JSON.stringify([resolved, isDirectory, ns(folder), path.relative(ns(root), ns(root))]));
        })();
    `;
    const root = path.parse(process.cwd()).root;
    const folder = os.tmpdir();
    const args = ["--require", fix, "-e", script, JSON.stringify([root, folder])];
    const out = JSON.parse(execFileSync(process.execPath, args, { encoding: "utf8" }));
    assert.deepEqual(out, [root, true, path.toNamespacedPath(folder), ""]);
});
