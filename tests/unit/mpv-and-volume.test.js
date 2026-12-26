const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");

const distDir = path.resolve(__dirname, "../../dist");

test("mpvPlaybackState tracks transitions and resets cleanly on end", () => {
    let shellListener = null;
    const sentMessages = [];

    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") {
            return { ipcRenderer: {}, contextBridge: {}, webFrame: {}, sharedTexture: {} };
        }
        if (request.endsWith("mpvShellBridge")) {
            return {
                isEmbeddedMpvEnabled: () => true,
                addShellMessageListener: (fn) => { shellListener = fn; },
                sendShellMessageToMain: (msg) => { sentMessages.push(JSON.parse(msg)); },
            };
        }
        return origLoad.call(this, request, parent, isMain);
    };

    try {
        delete require.cache[require.resolve(path.join(distDir, "preload/ui/mpvPlaybackState.js"))];
        const mpvState = require(path.join(distDir, "preload/ui/mpvPlaybackState.js"));

        const events = [];
        const unsub = mpvState.subscribeMpvPlayback((ev, snap) => {
            events.push({ ev, snap });
        });

        const push = (args) => shellListener(JSON.stringify({ args }), { args });

        push(["mpv-prop-change", { name: "path", data: "http://127.0.0.1/test.mkv" }]);
        push(["mpv-prop-change", { name: "duration", data: 1200 }]);
        push(["mpv-prop-change", { name: "time-pos", data: 42.5 }]);
        push(["mpv-prop-change", { name: "pause", data: true }]);
        push(["mpv-prop-change", { name: "pause", data: false }]);
        push(["mpv-prop-change", { name: "seeking", data: true }]);
        push(["mpv-prop-change", { name: "seeking", data: false }]);
        push(["mpv-prop-change", { name: "volume", data: 55 }]);
        push(["mpv-prop-change", { name: "mute", data: "yes" }]);

        const live = mpvState.getMpvPlaybackState();
        assert.equal(live.path, "http://127.0.0.1/test.mkv");
        assert.equal(live.duration, 1200);
        assert.equal(live.timePos, 42.5);
        assert.equal(live.paused, false);
        assert.equal(live.volume, 55);
        assert.equal(live.muted, true);

        assert.deepEqual(
            events.map((e) => e.ev),
            ["load", "duration", "timeupdate", "pause", "play", "seeked", "volume", "volume"]
        );

        push(["mpv-event-ended", { reason: "eof" }]);
        const ended = mpvState.getMpvPlaybackState();
        assert.equal(ended.path, "");
        assert.equal(ended.duration, 0);
        assert.equal(ended.timePos, 0);
        assert.equal(ended.ended, true);

        unsub();
    } finally {
        Module._load = origLoad;
    }
});

test("VolumePersistency ignores pre-restore startup volume, restores saved volume, then persists changes", async () => {
    let shellListener = null;
    const sentMessages = [];
    const store = new Map([
        ["stremio_enhanced_volume_state", JSON.stringify({ volume: 0.4, muted: false })],
    ]);

    global.localStorage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
    };

    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") {
            return { dialog: {}, webFrame: {}, ipcRenderer: {} };
        }
        if (request.endsWith("mpvShellBridge")) {
            return {
                isEmbeddedMpvEnabled: () => true,
                addShellMessageListener: (fn) => { shellListener = fn; },
                sendShellMessageToMain: (msg) => { sentMessages.push(JSON.parse(msg)); },
            };
        }
        return origLoad.call(this, request, parent, isMain);
    };

    try {
        delete require.cache[require.resolve(path.join(distDir, "preload/ui/mpvPlaybackState.js"))];
        delete require.cache[require.resolve(path.join(distDir, "utils/VolumePersistency.js"))];
        const VolumePersistency = require(path.join(distDir, "utils/VolumePersistency.js")).default;

        VolumePersistency.initMpv();
        const push = (args) => shellListener(JSON.stringify({ args }), { args });

        // Startup default volume=100 BEFORE first stream load must NOT overwrite saved 0.4!
        push(["mpv-prop-change", { name: "volume", data: 100 }]);
        assert.equal(JSON.parse(store.get("stremio_enhanced_volume_state")).volume, 0.4);

        // First stream loads -> should restore 40 and mute=no after settle delay
        push(["mpv-prop-change", { name: "path", data: "http://127.0.0.1/movie.mkv" }]);
        await new Promise((r) => setTimeout(r, 320));

        assert.ok(sentMessages.some((m) => m.args[0] === "mpv-set-prop" && m.args[1][0] === "volume" && m.args[1][1] === 40));
        assert.ok(sentMessages.some((m) => m.args[0] === "mpv-set-prop" && m.args[1][0] === "mute" && m.args[1][1] === "no"));

        // Subsequent user volume adjustment MUST be persisted
        push(["mpv-prop-change", { name: "volume", data: 72 }]);
        assert.equal(JSON.parse(store.get("stremio_enhanced_volume_state")).volume, 0.72);
    } finally {
        Module._load = origLoad;
        delete global.localStorage;
    }
});
