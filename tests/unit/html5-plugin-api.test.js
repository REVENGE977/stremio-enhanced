const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");

const distDir = path.resolve(__dirname, "../../dist");
const modulePaths = ["preload/api/pluginPlayerApi.js", "preload/ui/html5MpvAdapter.js", "preload/ui/html5Video.js"]
    .map((p) => path.join(distDir, p));

const tick = () => new Promise((r) => setTimeout(r, 5));

/** Loads the real plugin API on top of the real HTML5 adapter, with a fake page and <video>. */
function setup() {
    const listeners = {};
    const dispatched = []; // What the plugin API would have sent to embedded MPV or the main process
    const video = {
        currentSrc: "", networkState: 0, NETWORK_IDLE: 1, NETWORK_LOADING: 2, readyState: 4, HAVE_FUTURE_DATA: 3,
        ended: false, error: null, paused: true, autoplay: true, played: { length: 0 }, seeking: false,
        currentTime: 0, duration: NaN, playbackRate: 1, volume: 1, muted: false, videoWidth: 0, videoHeight: 0,
        textTracks: Object.assign([], { addEventListener: () => {} }), style: {},
        buffered: { length: 0 }, clientWidth: 1280, clientHeight: 720,
        querySelectorAll: () => [],
        pause() { this.paused = true; fire("pause"); },
        play() { this.paused = false; this.played.length = 1; fire("play"); return Promise.resolve(); },
    };
    const fire = (event) => listeners[event]?.({ target: video });
    const globals = {
        document: {
            querySelector: () => video,
            querySelectorAll: () => [],
            addEventListener: (name, fn) => { listeners[name] = fn; },
        },
        location: { hash: "#/player/abc" },
        window: { addEventListener: (name, fn) => { listeners[`window:${name}`] = fn; }, devicePixelRatio: 1 },
    };
    const previous = Object.fromEntries(
        Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
    );
    for (const [key, value] of Object.entries(globals)) {
        Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }

    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") return { ipcRenderer: {}, webFrame: {}, contextBridge: {} };
        if (modulePaths.includes(parent?.filename)) {
            if (request === "../ui/mpvShellBridge") {
                return { addShellMessageListener: () => {}, sendShellMessageToMain: (m) => dispatched.push(m) };
            }
            if (request.startsWith("../ui/player/")) {
                return new Proxy({}, { get: (_t, name) => () => { dispatched.push(name); return "off"; } });
            }
            if (request === "../api/mpvPlayer") return { mpvPlayerAPI: {} };
        }
        return origLoad.call(this, request, parent, isMain);
    };
    let api;
    try {
        for (const p of modulePaths) delete require.cache[require.resolve(p)];
        const { setupPluginPlayerApi, pluginPlayerAPI } = require(modulePaths[0]);
        setupPluginPlayerApi(require(modulePaths[1]).createHtml5MpvAdapter);
        api = pluginPlayerAPI;
    } finally {
        Module._load = origLoad;
    }

    const events = [];
    for (const event of ["play", "pause", "seeked", "ended"]) {
        api.player.on(event, (payload) => events.push(payload.reason ? `${event}:${payload.reason}` : event));
    }
    return {
        api, video, events, dispatched, fire,
        load: (src) => {
            Object.assign(video, {
                currentSrc: src, networkState: 2, ended: false, paused: true, currentTime: 0, duration: 100,
            });
            video.played.length = 0;
            fire("loadstart");
            video.play();
        },
        leavePlayer: () => {
            globals.location.hash = "#/";
            listeners["window:hashchange"]();
        },
        cleanup: () => {
            for (const p of modulePaths) delete require.cache[require.resolve(p)];
            for (const [key, descriptor] of Object.entries(previous)) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else delete globalThis[key];
            }
        },
    };
}

function html5Test(name, fn) {
    test(`Plugin API (HTML5): ${name}`, async () => {
        const page = setup();
        try {
            await tick(); // Initial values, from before playback
            page.events.length = 0;
            await fn(page);
        } finally {
            page.cleanup();
        }
    });
}

html5Test("mpv calls control the <video>, and never reach embedded MPV", async ({ api, video, events, dispatched, load }) => {
    load("http://127.0.0.1/a.mp4");
    assert.deepEqual(events.splice(0), ["play"]);
    assert.equal(api.player.getState().path, "http://127.0.0.1/a.mp4");

    api.mpv.set("pause", true);
    assert.equal(video.paused, true);
    assert.equal(api.player.getState().paused, true);
    api.mpv.set("pause", "no");
    assert.equal(video.paused, false);
    assert.deepEqual(events.splice(0), ["pause", "play"]);

    api.mpv.command("seek", 30, "absolute");
    assert.equal(video.currentTime, 30);
    api.mpv.command("seek", -10);
    assert.equal(video.currentTime, 20);
    api.mpv.command("seek", 500);
    assert.equal(video.currentTime, 100, "Must stop at the end");
    api.mpv.command("seek", 25, "absolute-percent");
    assert.equal(video.currentTime, 25);

    api.mpv.set("volume", 150);
    assert.equal(video.volume, 1, "<video> can't go above 100%");
    api.mpv.set("speed", 100);
    assert.equal(video.playbackRate, 16, "Above this, Chromium throws");
    assert.deepEqual(dispatched, []);
});

html5Test("observe() reports the current value later, then only changes", async ({ api, video, fire, load }) => {
    load("http://127.0.0.1/a.mp4");
    const values = [];
    const stop = api.mpv.observe("volume", (value) => values.push(value));
    assert.deepEqual(values, [], "Must not call back before observe() returns");
    await tick();
    fire("timeupdate");
    video.volume = 0.5;
    fire("volumechange");
    assert.deepEqual(values, [100, 50]);
    stop();
    video.volume = 0.2;
    fire("volumechange");
    assert.deepEqual(values, [100, 50]);
});

html5Test("the end of a stream is 'ended', not 'pause', and it can be played again", async ({ api, video, events, fire, load }) => {
    load("http://127.0.0.1/a.mp4");
    events.length = 0;
    Object.assign(video, { ended: true, paused: true }); // Browsers pause a video as it ends
    fire("pause");
    fire("ended");
    assert.deepEqual(events.splice(0), ["ended:eof"]);
    assert.equal(api.player.getState().ended, true);

    video.ended = false;
    video.play();
    assert.deepEqual(events, ["play"]);
    assert.equal(api.player.getState().ended, false);
});

html5Test("switching to the next video is not an end, but leaving the player is", async ({ api, video, events, fire, load, leavePlayer }) => {
    load("http://127.0.0.1/a.mp4");
    events.length = 0;
    video.networkState = 0; // Stremio Web empties the element first
    fire("timeupdate");
    load("http://127.0.0.1/b.mp4");
    assert.deepEqual(events.splice(0), ["play"]);
    assert.equal(api.player.getState().path, "http://127.0.0.1/b.mp4");
    leavePlayer();
    assert.deepEqual(events, ["ended:stop"]);
});

html5Test("a playback error is reported as one", async ({ video, events, fire, load }) => {
    load("http://127.0.0.1/a.mp4");
    events.length = 0;
    video.error = { message: "decode failed" };
    fire("error");
    assert.deepEqual(events, ["ended:error"]);
});

html5Test("unsupported and invalid calls change nothing", async ({ api, video, dispatched, load }) => {
    load("http://127.0.0.1/a.mp4");
    assert.equal(await api.shell.setShaderPreset("anime4k-a-fast"), false);
    assert.equal(await api.shell.setAudioMode("night"), null);
    assert.equal(await api.shell.requestThumbnail(5), null);
    api.mpv.set("audio-delay", 1);
    api.mpv.set("speed", "fast");
    api.mpv.command("loadfile", "file:///C:/secret.mp4");
    assert.equal(video.playbackRate, 1);
    assert.equal(video.currentSrc, "http://127.0.0.1/a.mp4");
    assert.equal(video.src, undefined);
    assert.deepEqual(dispatched, []);
});

test("Plugin API (HTML5): mpv color formats are converted for CSS", () => {
    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") return { ipcRenderer: {} };
        return origLoad.call(this, request, parent, isMain);
    };
    try {
        const { mpvColorToCss } = require(modulePaths[1]);
        assert.equal(mpvColorToCss("#FFCC00"), "#FFCC00");
        assert.equal(mpvColorToCss("#80FF0000"), "#FF000080");
        assert.equal(mpvColorToCss("1/0.5/0/0.25"), "rgba(255, 128, 0, 0.25)");
        assert.equal(mpvColorToCss("white"), "white");
    } finally {
        Module._load = origLoad;
        delete require.cache[require.resolve(modulePaths[1])];
    }
});
