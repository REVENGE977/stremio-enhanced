const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const { EventEmitter } = require("node:events");

const distDir = path.resolve(__dirname, "../../dist");
const SHELL_IPC_TO_MAIN = "stremio-shell-ipc";
const SHELL_IPC_TO_RENDERER = "stremio-shell-ipc-response";

/** Loads the preload module with a fake page and a fake main process. */
function setup() {
    const modulePaths = ["preload/ui/mediaSession.js", "preload/ui/mpvPlaybackState.js", "preload/ui/mpvShellBridge.js"]
        .map((p) => path.join(distDir, p));
    const ipc = new EventEmitter();
    const sent = [];
    const audios = [];
    const session = {
        handlers: {},
        positions: [],
        setActionHandler(name, fn) { this.handlers[name] = fn; },
        setPositionState(state) { this.positions.push(state); },
    };
    class FakeAudio {
        constructor(src) {
            this.src = src;
            this.paused = true;
            audios.push(this);
        }
        play() { this.paused = false; return Promise.resolve(); }
        pause() { this.paused = true; }
        removeAttribute(name) { if (name === "src") this.src = ""; }
        load() { this.paused = true; }
    }
    const globals = {
        Audio: FakeAudio,
        navigator: { mediaSession: session },
        document: { addEventListener: () => {}, getElementById: () => null },
        localStorage: { getItem: () => null },
        window: { location: { hash: "#/player/abc" }, addEventListener: () => {} },
    };
    const previous = Object.fromEntries(
        Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
    );
    for (const [key, value] of Object.entries(globals)) {
        Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }

    const electronMock = {
        ipcRenderer: Object.assign(ipc, {
            sendSync: () => true,
            send: (channel, message) => {
                if (channel === SHELL_IPC_TO_MAIN) sent.push(JSON.parse(message).args);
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
        require(modulePaths[2]).setupMpvShellBridge();
        require(modulePaths[0]).setupMediaSession();
    } finally {
        Module._load = origLoad;
    }

    const shell = (...args) => ipc.emit(SHELL_IPC_TO_RENDERER, {}, JSON.stringify({ type: 1, args }));
    return {
        sent,
        audios,
        session,
        lastPosition: () => session.positions.at(-1),
        setProp: (name, data) => shell("mpv-prop-change", { name, data }),
        end: () => shell("mpv-event-ended", {}),
        cleanup: () => {
            for (const p of modulePaths) delete require.cache[require.resolve(p)];
            for (const [key, descriptor] of Object.entries(previous)) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else delete globalThis[key];
            }
        },
    };
}

const scenario = (name, fn) => test(`Media session: ${name}`, () => {
    const page = setup();
    try {
        fn(page);
    } finally {
        page.cleanup();
    }
});

scenario("the silent audio follows MPV", (page) => {
    assert.equal(page.audios.length, 0, "Must not take over media keys before anything plays");
    page.setProp("path", "http://127.0.0.1/a.mkv");
    assert.equal(page.audios.length, 1);
    const [audio] = page.audios;
    assert.equal(audio.loop, true);
    assert.equal(audio.paused, false);
    page.setProp("pause", true);
    assert.equal(audio.paused, true);
    page.setProp("pause", false);
    assert.equal(audio.paused, false);
});

scenario("the session is removed when playback ends, and comes back for the next video", (page) => {
    page.setProp("path", "http://127.0.0.1/a.mkv");
    page.end();
    assert.equal(page.audios[0].src, "");
    assert.equal(page.session.handlers.seekto, null);
    assert.equal(page.lastPosition(), undefined);
    page.setProp("path", "http://127.0.0.1/b.mkv");
    assert.equal(page.audios.length, 2);
    assert.equal(page.audios[1].paused, false);
});

scenario("reports MPV's position and speed, only when needed", (page) => {
    page.setProp("path", "http://127.0.0.1/a.mkv");
    assert.equal(page.lastPosition().duration, Infinity, "Unknown durations must not show the silent audio's length");
    page.setProp("duration", 100);
    assert.deepEqual(page.lastPosition(), { duration: 100, position: 0, playbackRate: 1 });
    page.setProp("speed", 1.5);
    assert.equal(page.lastPosition().playbackRate, 1.5);
    const count = page.session.positions.length;
    page.setProp("time-pos", 0.5);
    assert.equal(page.session.positions.length, count);
    page.setProp("time-pos", 40);
    assert.deepEqual(page.lastPosition(), { duration: 100, position: 40, playbackRate: 1.5 });
});

scenario("seeking from the system's controls seeks MPV", (page) => {
    page.setProp("path", "http://127.0.0.1/a.mkv");
    page.session.handlers.seekto({ action: "seekto", seekTime: 42 });
    assert.deepEqual(page.sent.at(-1), ["mpv-command", ["seek", "42", "absolute"]]);
});

test("createSilentWav makes a valid silent WAV file", () => {
    const { createSilentWav } = require(path.join(distDir, "utils/SilentAudio.js"));
    const wav = Buffer.from(createSilentWav(10));
    assert.equal(wav.toString("latin1", 0, 4), "RIFF");
    assert.equal(wav.readUInt32LE(4), wav.length - 8);
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    assert.equal(wav.readUInt32LE(40) / wav.readUInt32LE(28), 10);
    assert.ok(wav.subarray(44).every((sample) => sample === 0x80));
});
