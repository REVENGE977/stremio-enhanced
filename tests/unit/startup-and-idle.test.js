const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const Module = require("node:module");

const repoRoot = path.resolve(__dirname, "../..");
const distDir = path.join(repoRoot, "dist");

function requireWithElectronMock(file, electronMock) {
    const originalLoad = Module._load;
    Module._load = function (request, ...args) {
        return request === "electron" ? electronMock : originalLoad.call(this, request, ...args);
    };
    try {
        const resolved = path.join(distDir, file);
        delete require.cache[resolved];
        return require(resolved);
    } finally {
        Module._load = originalLoad;
    }
}

test("Hiding the window lets the page idle, except while the player is open", () => {
    const { hideWindow, markWindowShown } = requireWithElectronMock("utils/WindowHide.js", { app: {} });
    const calls = [];
    let url = "https://web.stremio.com/#/";
    const win = {
        isDestroyed: () => false,
        emit: () => {},
        hide: () => calls.push("hide"),
        webContents: { getURL: () => url, setBackgroundThrottling: (allowed) => calls.push(allowed) },
    };

    hideWindow(win);
    markWindowShown(win);
    assert.deepEqual(calls, [true, "hide", false], "it only takes effect when set before hiding");

    calls.length = 0;
    url = "https://web.stremio.com/#/player/abc";
    hideWindow(win);
    assert.deepEqual(calls, [false, "hide"]);
});

test("Torrent limits: recognises Stremio's slow default and the faster settings", async (t) => {
    const { default: StreamingServer, buildOptimizedServerPatch } =
        requireWithElectronMock("utils/StreamingServer.js", { app: { getPath: () => "" }, shell: {} });
    let values = { btDownloadSpeedHardLimit: 3670016, btMaxConnections: 55 };
    const server = http.createServer((_req, res) => res.end(JSON.stringify({ values })));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const endpoint = `http://127.0.0.1:${server.address().port}/settings`;

    assert.deepEqual(await StreamingServer.getTorrentLimits(endpoint), {
        downloadLimit: 3670016, maxConnections: 55, isLimited: true,
    });
    values = buildOptimizedServerPatch(values);
    assert.equal((await StreamingServer.getTorrentLimits(endpoint)).isLimited, false);
    values = {};
    assert.equal(await StreamingServer.getTorrentLimits(endpoint), null);
});

test("Discord's libraries aren't loaded until Discord RPC connects", () => {
    const isDiscordLoaded = () => Object.keys(require.cache).some((file) => file.includes("discord-rpc"));
    const { default: DiscordPresence } = requireWithElectronMock("core/DiscordPresence.js", {});
    const activities = [];
    DiscordPresence.onActivity((activity) => activities.push(activity));
    DiscordPresence.setPlaying("Show", "S1 E1", 1, 2, undefined);
    DiscordPresence.setMainMenu("Home");
    assert.equal(isDiscordLoaded(), false);

    // The values are written out in the code, so make sure they still match the libraries'.
    const { ActivityType } = require("discord-api-types/v10");
    const { StatusDisplayType } = require("@xhayper/discord-rpc");
    assert.equal(activities[0].type, ActivityType.Watching);
    assert.equal(activities[0].statusDisplayType, StatusDisplayType.DETAILS);
    assert.equal(activities[1].type, ActivityType.Playing);
});

test("Windows libraries are pinned to exact files", () => {
    const lock = JSON.parse(fs.readFileSync(path.join(repoRoot, "scripts/windows-libs-lock.json"), "utf8"));
    for (const library of ["libmpv", "angle"]) {
        assert.ok(lock[library].tag);
        for (const arch of ["x64", "arm64"]) {
            assert.match(lock[library].assets[arch].sha256, /^[0-9a-f]{64}$/);
        }
    }
});

test("The packaged app has what it reads at runtime, and not libmpv twice", () => {
    const { build } = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    for (const needed of ["dist/**/*", "images/icon.*", "version"]) {
        assert.ok(build.files.includes(needed), needed);
    }
    assert.ok(!build.files.some((pattern) => pattern.startsWith("**") || pattern.startsWith("resources")));
});

test("Setup alerts are attached to the main window, unless it can't be seen", async () => {
    const calls = [];
    const win = { visible: true, minimized: false, isVisible: () => win.visible, isMinimized: () => win.minimized };
    const Helpers = requireWithElectronMock("utils/Helpers.js", {
        BrowserWindow: { getAllWindows: () => [win] },
        dialog: { showMessageBox: async (...args) => { calls.push(args); return { response: 2 }; } },
    }).default;
    const parentOfLastCall = () => (calls.at(-1).length === 2 ? calls.at(-1)[0] : null);

    assert.equal(await Helpers.showSetupAlert("info", "Setup", "Text", ["Open Folder", "Download", "Close"], 2), 2);
    assert.equal(parentOfLastCall(), win);
    assert.equal(calls.at(-1)[1].cancelId, 2, "the X must not count as Download");

    win.minimized = true;
    await Helpers.showSetupAlert("info", "Setup", "Text", ["Yes", "No"]);
    assert.equal(parentOfLastCall(), null);
    assert.equal(calls.at(-1)[0].cancelId, 1);

    win.minimized = false;
    win.visible = false;
    await Helpers.showSetupAlert("info", "Setup", "Text", ["OK"]);
    assert.equal(parentOfLastCall(), null);
    assert.equal(calls.at(-1)[0].cancelId, 0);

    win.visible = true;
    await Helpers.showAlert("info", "From a plugin", "Text", ["Yes", "No"]);
    assert.equal(parentOfLastCall(), null, "other alerts must not lock the window");
});
