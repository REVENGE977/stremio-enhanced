/** The main process of `security.js`: real settings and request filtering, and fakes for everything else. */
const { app, BrowserWindow, ipcMain, session } = require("electron");
const http = require("node:http");
const path = require("node:path");

const dist = path.resolve(__dirname, "../../../dist");
const { ENHANCED_API, IPC_CHANNELS } = require(path.join(dist, "constants"));
const { externalPlayerController } = require(path.join(dist, "controllers/externalPlayerController"));
const { installWebRequestHook } = require(path.join(dist, "utils/webRequestHook"));
const { setupPluginSettingsAPI } = require(path.join(dist, "controllers/api/SettingsApiController"));

app.setPath("userData", path.join(process.env.SECURITY_TEST_DATA, "profile"));
// Only this computer can be reached
const LOCAL = ["127.0.0.1", "localhost", "localhost.", "*.localhost", "*.localhost.", "[::ffff:7f00:1]", "::ffff:7f00:1"];
app.commandLine.appendSwitch("host-resolver-rules", ["MAP * ~NOTFOUND", ...LOCAL.map((host) => `EXCLUDE ${host}`)].join(", "));
app.on("window-all-closed", () => {});

const calls = [];
const PAD = { id: "pad", name: "Test pad", glyphStyle: "xbox", isStandardMapped: true };
const answers = {
    [IPC_CHANNELS.CONTROLLER_SET_ENABLED]: { ok: true },
    [IPC_CHANNELS.CONTROLLER_GET_CONNECTED]: [PAD],
    // The user has VLC selected in an older version, and doesn't allow it when asked
    [IPC_CHANNELS.GET_EXTERNAL_PLAYER]: null,
    [IPC_CHANNELS.SET_EXTERNAL_PLAYER]: { status: "declined", player: "disabled" },
    [ENHANCED_API.MPV.SET_SHADER_PRESET]: { success: true, preset: "sharp" },
};

function fakeIpc() {
    const real = ["get-setting", "get-settings", "save-setting"];
    const channels = [...Object.values(IPC_CHANNELS), ...Object.values(ENHANCED_API.MPV), ENHANCED_API.SHOW_ALERT];
    for (const channel of new Set(channels)) {
        if (typeof channel !== "string" || real.includes(channel)) continue;
        ipcMain.on(channel, (event, ...args) => {
            calls.push([channel, ...args]);
            event.returnValue = true;
        });
        ipcMain.handle(channel, (_event, ...args) => {
            calls.push([channel, ...args]);
            return answers[channel] ?? null;
        });
    }
}

app.whenReady().then(async () => {
    const server = http.createServer((req, res) => {
        calls.push(["http", req.url]);
        res.setHeader("Content-Type", "text/html");
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.end("<!doctype html><title>Test</title><body><div id='app'></div><div id='enhanced'></div></body>");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();

    setupPluginSettingsAPI();
    fakeIpc();
    installWebRequestHook(session.defaultSession);

    const window = new BrowserWindow({
        show: false,
        focusable: false,
        width: 1200,
        height: 900,
        webPreferences: {
            preload: path.join(__dirname, "preload.js"),
            contextIsolation: true,
            nodeIntegration: true,
            webSecurity: false,
            backgroundThrottling: false,
            // The controller works once per frame, and hidden windows only get about one per second
            offscreen: true,
        },
    });

    ipcMain.handle("test:input", (_event, events) => events.forEach((event) => window.webContents.sendInputEvent(event)));
    ipcMain.handle("test:calls", (_event, channel) => calls.filter(([name]) => name === channel).map(([, ...args]) => args));
    ipcMain.handle("test:vlc-port", (_event, used) => {
        externalPlayerController.getActiveVlcHttpPort = () => (used ? port : null);
        return port;
    });
    ipcMain.on("test:log", (_event, text) => console.log(text));
    if (process.env.VERBOSE) window.webContents.on("console-message", (event) => console.log(`  [page] ${event.message}`));

    const finish = (code) => {
        window.destroy();
        app.exit(code);
    };
    ipcMain.on("test:done", (_event, failed) => finish(failed ? 1 : 0));
    window.webContents.on("render-process-gone", () => finish(1));
    setTimeout(() => {
        console.error("Timed out");
        finish(1);
    }, 90000);
    await window.loadURL(`http://127.0.0.1:${port}/`);
});
