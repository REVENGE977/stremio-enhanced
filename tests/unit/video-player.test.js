const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const controllerPath = path.resolve(__dirname, "../../dist/controllers/mpvPlayerController.js");

/** Loads a fresh controller with Electron and electron-libmpv mocked, on the given player-settings.json. */
function loadController(settings) {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-video-player-"));
    process.resourcesPath ??= userData; // Only set by Electron; read when locating the bundled libmpv.
    const prefsPath = path.join(userData, "player-settings.json");
    if (settings) fs.writeFileSync(prefsPath, JSON.stringify(settings));

    const handlers = {};
    let mpvCreated = 0;
    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") {
            return {
                app: { getPath: () => userData, getAppPath: () => userData, isPackaged: false, isHardwareAccelerationEnabled: () => true },
                BrowserWindow: function () {},
                dialog: {},
                ipcMain: { on: () => {}, handle: (channel, fn) => { handlers[channel] = fn; } },
                powerSaveBlocker: {},
                screen: { getPrimaryDisplay: () => ({ displayFrequency: 60 }), on: () => {} },
                sharedTexture: {},
            };
        }
        if (request === "../main") return { mainWindow: null };
        if (request === "electron-libmpv") {
            return class MockMpv {
                constructor() { mpvCreated += 1; }
                initialize() { return { ok: false, error: "mock" }; }
                destroy() {}
            };
        }
        return origLoad.call(this, request, parent, isMain);
    };
    try {
        delete require.cache[require.resolve(controllerPath)];
        const { mpvPlayerController: controller } = require(controllerPath);
        return {
            controller,
            handlers,
            userData,
            mpvCreated: () => mpvCreated,
            savedPrefs: () => JSON.parse(fs.readFileSync(prefsPath, "utf8")),
            cleanup: () => fs.rmSync(userData, { recursive: true, force: true }),
        };
    } finally {
        Module._load = origLoad;
    }
}

test("Video Player: embedded mpv is the default, and is not created when HTML5 is selected", async () => {
    const byDefault = loadController(null);
    const html5 = loadController({ videoPlayer: "html5" });
    try {
        await byDefault.controller.init(byDefault.userData);
        assert.equal(byDefault.controller.getPlayerPrefs().videoPlayer, "mpv");
        assert.equal(byDefault.mpvCreated(), 1);

        assert.equal(await html5.controller.init(html5.userData), false);
        assert.equal(html5.controller.isAvailable(), false);
        assert.equal(html5.mpvCreated(), 0);
    } finally {
        byDefault.cleanup();
        html5.cleanup();
    }
});

test("Video Player: a new choice doesn't change which player this launch started with", async () => {
    for (const [atLaunch, next] of [["html5", "mpv"], ["mpv", "html5"]]) {
        const h = loadController({ videoPlayer: atLaunch });
        try {
            await h.controller.init(h.userData);
            h.controller.initIPC();
            h.handlers["mpv-set-video-player"]({}, next);
            const prefs = h.controller.getPlayerPrefs();
            assert.equal(prefs.videoPlayer, next);
            assert.equal(prefs.videoPlayerAtLaunch, atLaunch);
        } finally {
            h.cleanup();
        }
    }
});

test("Video Player: the choice is saved, backed up and restored, and invalid values are ignored", async () => {
    const h = loadController({ videoPlayer: "vlc" });
    try {
        await h.controller.init(h.userData);
        assert.equal(h.controller.getPlayerPrefs().videoPlayer, "mpv");

        h.controller.initIPC();
        const setVideoPlayer = h.handlers["mpv-set-video-player"];
        assert.equal(setVideoPlayer({}, "html5"), "html5");
        assert.equal(setVideoPlayer({}, "nope"), "html5");
        assert.equal(h.savedPrefs().videoPlayer, "html5");
        assert.equal(h.controller.getPlayerPrefsForBackup().videoPlayer, "html5");

        h.controller.applyPlayerPrefsFromBackup({ videoPlayer: "mpv" });
        assert.equal(h.savedPrefs().videoPlayer, "mpv");
        // Backups made before this setting existed must not change it.
        h.controller.applyPlayerPrefsFromBackup({ chapterMarkers: true });
        assert.equal(h.savedPrefs().videoPlayer, "mpv");
    } finally {
        h.cleanup();
    }
});
