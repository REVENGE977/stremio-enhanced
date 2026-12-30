const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const distDir = path.resolve(__dirname, "../../dist");

test("Issue #157: buildOptimizedServerSettings respects 0, null, and >10GB cache sizes and boosts defaults", () => {
    const { buildOptimizedServerSettings, buildOptimizedServerPatch } = require(
        path.join(distDir, "utils/StreamingServer.js")
    );

    const TEN_GB = 10737418240;
    const TWO_GB = 2147483648;
    const TWENTY_GB = 21474836480;

    // Default / smaller cache gets boosted to 10 GB
    const fromEmpty = buildOptimizedServerSettings({});
    assert.equal(fromEmpty.cacheSize, TEN_GB);
    assert.equal(fromEmpty.btMaxConnections, 200);
    assert.equal(fromEmpty.btDownloadSpeedSoftLimit, 104857600);
    assert.equal(fromEmpty.btDownloadSpeedHardLimit, 209715200);
    assert.equal(fromEmpty.transcodeHardwareAccel, true);
    assert.equal(fromEmpty.transcodeMaxWidth, 3840);

    const fromTwoGb = buildOptimizedServerSettings({ cacheSize: TWO_GB, customKey: "keep-me" });
    assert.equal(fromTwoGb.cacheSize, TEN_GB);
    assert.equal(fromTwoGb.customKey, "keep-me");

    // Disabled (0), infinite (null), and larger (>10 GB) cache sizes are preserved
    assert.equal(buildOptimizedServerSettings({ cacheSize: 0 }).cacheSize, 0);
    assert.equal(buildOptimizedServerSettings({ cacheSize: null }).cacheSize, null);
    assert.equal(buildOptimizedServerSettings({ cacheSize: TWENTY_GB }).cacheSize, TWENTY_GB);

    // Patch only contains optimization keys (no read-only metadata keys)
    const patch = buildOptimizedServerPatch({ cacheSize: TWO_GB, appPath: "/tmp/keep-out" });
    assert.equal("appPath" in patch, false);
    assert.equal(patch.cacheSize, TEN_GB);
});

test("Issue #157: optimizeServerSettings applies live via HTTP POST /settings when server is online and falls back to disk when offline", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-server-opt-test-"));
    let postedBody = null;

    const server = http.createServer((req, res) => {
        if (req.url === "/settings" && req.method === "GET") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
                values: {
                    cacheSize: 2147483648,
                    btMaxConnections: 55,
                    appPath: "/readonly",
                },
            }));
            return;
        }
        if (req.url === "/settings" && req.method === "POST") {
            let raw = "";
            req.on("data", (chunk) => { raw += chunk; });
            req.on("end", () => {
                postedBody = JSON.parse(raw);
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ success: true }));
            });
            return;
        }
        res.writeHead(404);
        res.end();
    });

    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;

    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") {
            return { shell: { openPath: () => {} }, dialog: {}, app: { getPath: () => tempDir } };
        }
        return origLoad.call(this, request, parent, isMain);
    };

    const serverModPath = path.join(distDir, "utils/StreamingServer.js");
    try {
        delete require.cache[require.resolve(serverModPath)];
        const StreamingServer = require(serverModPath).default;

        // Live server online -> POSTs optimized patch to /settings
        const liveRes = await StreamingServer.optimizeServerSettings(`http://127.0.0.1:${port}/settings`);
        assert.equal(liveRes.ok, true);
        assert.equal(liveRes.liveApplied, true);
        assert.ok(postedBody);
        assert.equal(postedBody.cacheSize, 10737418240);
        assert.equal(postedBody.btMaxConnections, 200);
        assert.equal("appPath" in postedBody, false);

        // Offline server -> falls back to writing server-settings.json in target dirs
        await new Promise((r) => server.close(r));
        const offlineDir = path.join(tempDir, "streamingserver");
        fs.mkdirSync(offlineDir, { recursive: true });
        const offlineSettingsPath = path.join(offlineDir, "server-settings.json");
        fs.writeFileSync(offlineSettingsPath, JSON.stringify({ cacheSize: 2147483648, customFlag: "keep" }), "utf8");
        const offlineRes = await StreamingServer.optimizeServerSettings(
            `http://127.0.0.1:${port}/settings`,
            [offlineDir]
        );
        assert.equal(offlineRes.ok, true);
        assert.equal(offlineRes.liveApplied, false);
        assert.deepEqual(offlineRes.updatedPaths, [offlineSettingsPath]);
        const written = JSON.parse(fs.readFileSync(offlineSettingsPath, "utf8"));
        assert.equal(written.cacheSize, 10737418240);
        assert.equal(written.btMaxConnections, 200);
        assert.equal(written.customFlag, "keep");

        // Verify real StreamingServer.start() across restarts does NOT overwrite 2 GB cacheSize to 10 GB
        const restartDir = path.join(tempDir, "restart-server");
        fs.mkdirSync(restartDir, { recursive: true });
        const restartSettingsPath = path.join(restartDir, "server-settings.json");
        const stubServerPath = path.join(restartDir, "server.js");
        const stubLogPath = path.join(tempDir, "stub-server.log");
        fs.writeFileSync(restartSettingsPath, JSON.stringify({ cacheSize: 2147483648, btMaxConnections: 55 }, null, 4), "utf8");
        fs.writeFileSync(stubServerPath, "setInterval(() => {}, 1000);\n", "utf8");

        const origDir = StreamingServer.streamingServerDir;
        const origScript = StreamingServer.serverScriptPath;
        const origLog = StreamingServer.logFilePath;
        StreamingServer.streamingServerDir = restartDir;
        StreamingServer.serverScriptPath = stubServerPath;
        StreamingServer.logFilePath = stubLogPath;
        try {
            // Simulate first launch + shutdown + restart
            assert.equal(StreamingServer.start(), true);
            await new Promise((r) => setTimeout(r, 100));
            StreamingServer.stop();
            assert.equal(StreamingServer.start(), true);
            await new Promise((r) => setTimeout(r, 100));
            StreamingServer.stop();

            const afterRestart = JSON.parse(fs.readFileSync(restartSettingsPath, "utf8"));
            assert.equal(afterRestart.cacheSize, 2147483648, "cacheSize must remain 2 GB after restarting server");
            assert.equal(afterRestart.btMaxConnections, 55, "btMaxConnections must not be overwritten on restart");
        } finally {
            StreamingServer.stop();
            StreamingServer.streamingServerDir = origDir;
            StreamingServer.serverScriptPath = origScript;
            StreamingServer.logFilePath = origLog;
        }

        // Verify automatic optimization is NOT invoked on startup in main.ts or StreamingServer.start()
        const mainSrc = fs.readFileSync(path.resolve(__dirname, "../../src/main.ts"), "utf8");
        assert.equal(mainSrc.includes("optimizeServerSettings"), false);
        const startFnSrc = StreamingServer.start.toString();
        assert.equal(startFnSrc.includes("optimizeServerSettings"), false);
    } finally {
        try { server.close(); } catch {}
        Module._load = origLoad;
        try { delete require.cache[require.resolve(serverModPath)]; } catch {}
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

test("Issue #157: mpvPlayerController advertises nativeInterfaceScale, handles win-set-interface-scale, and emits win-state-changed on minimize/restore", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-mpv-shell-test-"));
    const sentPayloads = [];
    const zoomCalls = [];

    let isMinimized = false;
    let isMaximized = false;
    let isVisible = true;
    let isFocused = true;

    const mockWebContents = Object.assign(new EventEmitter(), {
        send: (channel, payload) => {
            if (channel === "stremio-shell-ipc-response") {
                sentPayloads.push(JSON.parse(payload));
            }
        },
        setZoomFactor: (factor) => {
            zoomCalls.push(factor);
        },
        getURL: () => "https://web.stremio.com/#/",
        setBackgroundThrottling: () => {},
    });

    const mockWin = Object.assign(new EventEmitter(), {
        webContents: mockWebContents,
        isDestroyed: () => false,
        isVisible: () => isVisible,
        isMinimized: () => isMinimized,
        isMaximized: () => isMaximized,
        isFocused: () => isFocused,
        isFullScreen: () => false,
        getContentBounds: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
        getBounds: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
    });

    const electronMock = {
        app: {
            getPath: () => tempDir,
            isHardwareAccelerationEnabled: () => true,
        },
        BrowserWindow: function () {},
        dialog: {},
        ipcMain: { on: () => {}, handle: () => {} },
        powerSaveBlocker: { start: () => 1, stop: () => {}, isStarted: () => false },
        screen: Object.assign(new EventEmitter(), {
            getDisplayMatching: () => ({ id: 1, scaleFactor: 1, displayFrequency: 60 }),
            getPrimaryDisplay: () => ({ id: 1, scaleFactor: 1, displayFrequency: 60 }),
        }),
        sharedTexture: {},
    };

    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") return electronMock;
        if (request === "../main") return { mainWindow: mockWin };
        if (request === "electron-libmpv") return class MockMpv {};
        return origLoad.call(this, request, parent, isMain);
    };

    const mpvModPath = path.join(distDir, "controllers/mpvPlayerController.js");
    try {
        delete require.cache[require.resolve(mpvModPath)];
        const { mpvPlayerController } = require(mpvModPath);

        // 1. Handshake advertises nativeInterfaceScale = 'true'
        mpvPlayerController.handleShellIpcMessage({ type: 3, id: 7 });
        const handshake = sentPayloads.pop();
        assert.equal(handshake.type, 3);
        const props = handshake.data.transport.properties;
        assert.ok(
            props.some((p) => p[1] === "nativeInterfaceScale" && p[3] === "true"),
            "Handshake must advertise nativeInterfaceScale='true'"
        );

        // 2. win-set-interface-scale delegates to interfaceZoom & rejects out-of-range values
        const { interfaceZoom } = require(path.join(distDir, "utils/InterfaceZoom.js"));
        interfaceZoom.init(tempDir);
        mpvPlayerController.handleShellIpcMessage({
            type: 6,
            args: ["win-set-interface-scale", { scale: 125 }],
        });
        mpvPlayerController.handleShellIpcMessage({
            type: 6,
            args: ["win-set-interface-scale", { scale: 10 }],
        });
        mpvPlayerController.handleShellIpcMessage({
            type: 6,
            args: ["win-set-interface-scale", { scale: 999 }],
        });
        assert.deepEqual(zoomCalls, [1.25]);

        // 2b. Fine-grained zoom (10% keyboard steps + 5% slider steps) persists across restart
        //     and is NOT overwritten by Stremio Web's initial boot win-set-interface-scale: 100
        zoomCalls.length = 0;
        assert.equal(interfaceZoom.setZoomPercent(mockWin, 100), 100);
        assert.equal(interfaceZoom.stepZoom(mockWin, "increase"), 110);
        assert.equal(interfaceZoom.stepZoom(mockWin, "increase"), 120);
        assert.equal(interfaceZoom.stepZoom(mockWin, "decrease"), 110);
        assert.equal(interfaceZoom.setZoomPercent(mockWin, 115), 115);

        // Simulate app relaunch (re-init from disk) + Stremio Web sending initial scale=100
        zoomCalls.length = 0;
        interfaceZoom.init(tempDir);
        assert.equal(interfaceZoom.getZoomPercent(), 115);
        interfaceZoom.handleShellInterfaceScale(mockWin, 100);
        assert.equal(interfaceZoom.getZoomPercent(), 115, "Initial boot scale=100 must NOT overwrite saved 115%");
        assert.deepEqual(zoomCalls, [1.15]);

        // Actively changing Stremio Web's own slider (100 -> 125) still takes effect
        interfaceZoom.handleShellInterfaceScale(mockWin, 125);
        assert.equal(interfaceZoom.getZoomPercent(), 125);
        assert.deepEqual(zoomCalls, [1.15, 1.25]);

        // Reset restores 100%
        assert.equal(interfaceZoom.stepZoom(mockWin, "reset"), 100);
        assert.equal(interfaceZoom.getZoomPercent(), 100);

        // 3. Window lifecycle emits win-state-changed (Qt::WindowState bitflags)
        mpvPlayerController.attachWindow(mockWin);
        sentPayloads.length = 0;

        // Stremio Web's useShell checks `data.state === 9` (MINIMIZED | ACTIVE) for windowHidden/pauseOnMinimize.
        // Even if maximized on Linux X11 when minimizing, and even after blur fires, state must stay 9.
        isMaximized = true;
        isMinimized = true;
        mockWin.emit("minimize");
        const minEvt = sentPayloads.pop();
        assert.deepEqual(minEvt.args, ["win-state-changed", { state: 9 }]);

        isFocused = false;
        mockWin.emit("blur");
        const minBlurEvt = sentPayloads.pop();
        assert.deepEqual(minBlurEvt.args, ["win-state-changed", { state: 9 }]);

        // Restore clears MINIMIZED and reports MAXIMIZED | ACTIVE (0x02 | 0x08 = 0x0a)
        isMinimized = false;
        isFocused = true;
        mockWin.emit("restore");
        const restoreEvt = sentPayloads.pop();
        assert.deepEqual(restoreEvt.args, ["win-state-changed", { state: 0x02 | 0x08 }]);

        // Blur clears ACTIVE
        isFocused = false;
        mockWin.emit("blur");
        const blurEvt = sentPayloads.pop();
        assert.deepEqual(blurEvt.args, ["win-state-changed", { state: 0x02 }]);

        // app-ready sends both win-visibility-changed and win-state-changed
        sentPayloads.length = 0;
        isMaximized = false;
        isFocused = true;
        mpvPlayerController.handleShellIpcMessage({ type: 6, args: ["app-ready"] });
        assert.ok(sentPayloads.some((p) => p.args?.[0] === "win-visibility-changed"));
        assert.ok(sentPayloads.some((p) => p.args?.[0] === "win-state-changed" && p.args[1].state === 0x08));

        mockWin.emit("closed");
    } finally {
        Module._load = origLoad;
        try { delete require.cache[require.resolve(mpvModPath)]; } catch {}
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

test("Issue #157: clicking system tray icon toggles between hiding to tray and showing/restoring window", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-tray-toggle-test-"));
    let trayInstance = null;
    let menuTemplate = null;
    let createdCount = 0;

    let visible = true;
    let minimized = false;
    const actions = [];

    const mockWin = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        isVisible: () => visible,
        isMinimized: () => minimized,
        isFullScreen: () => false,
        hide: () => { visible = false; actions.push("hide"); },
        show: () => { visible = true; actions.push("show"); },
        restore: () => { minimized = false; actions.push("restore"); },
        focus: () => { actions.push("focus"); },
        webContents: { getURL: () => "https://web.stremio.com/#/", setBackgroundThrottling: () => {} },
    });

    class MockTray extends EventEmitter {
        constructor() {
            super();
            trayInstance = this;
        }
        setToolTip() {}
        setContextMenu() {}
        destroy() {}
    }

    const electronMock = {
        app: {
            getAppPath: () => tempDir,
            quit: () => {},
            commandLine: { getSwitchValue: () => "x11" },
        },
        BrowserWindow: function () {},
        ipcMain: { handle: () => {}, on: () => {} },
        Menu: {
            buildFromTemplate: (tpl) => {
                menuTemplate = tpl;
                return tpl;
            },
        },
        nativeImage: {
            createFromPath: () => ({ isEmpty: () => false, resize: () => ({ toPNG: () => Buffer.alloc(0) }) }),
            createFromBuffer: () => ({ isEmpty: () => false }),
            createEmpty: () => ({ addRepresentation: () => {}, isEmpty: () => false }),
        },
        Tray: MockTray,
    };

    let currentWin = mockWin;
    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") return electronMock;
        return origLoad.call(this, request, parent, isMain);
    };

    const trayModPath = path.join(distDir, "controllers/trayController.js");
    const origResourcesPath = process.resourcesPath;
    process.resourcesPath = tempDir;
    try {
        delete require.cache[require.resolve(trayModPath)];
        const { trayController } = require(trayModPath);
        trayController.setup(tempDir, () => currentWin, () => { createdCount += 1; });

        assert.ok(trayInstance);
        assert.ok(Array.isArray(menuTemplate));
        const toggleMenuItem = menuTemplate[0];
        assert.match(toggleMenuItem.label, /Show \/ Hide/i);

        // 1. Window open & visible -> clicking tray hides it to tray
        trayInstance.emit("click");
        assert.equal(visible, false);
        assert.deepEqual(actions, ["hide"]);

        // 2. Window hidden -> clicking tray shows & focuses it
        actions.length = 0;
        trayInstance.emit("click");
        assert.equal(visible, true);
        assert.deepEqual(actions, ["show", "focus"]);

        // 3. Window minimized -> clicking tray restores, shows & focuses it
        actions.length = 0;
        minimized = true;
        trayInstance.emit("click");
        assert.equal(minimized, false);
        assert.equal(visible, true);
        assert.deepEqual(actions, ["restore", "show", "focus"]);

        // 4. Context menu item also toggles visibility (for Linux AppIndicator / macOS)
        actions.length = 0;
        toggleMenuItem.click();
        assert.equal(visible, false);
        assert.deepEqual(actions, ["hide"]);

        // 5. When Close to system tray is disabled, clicking tray NEVER hides — it focuses/restores instead
        visible = true;
        minimized = false;
        trayController.setCloseToTray(false);
        assert.equal(menuTemplate[0].label, "Show Stremio Enhanced");

        actions.length = 0;
        trayInstance.emit("click");
        assert.equal(visible, true);
        assert.deepEqual(actions, ["show", "focus"]);

        actions.length = 0;
        minimized = true;
        trayInstance.emit("click");
        assert.equal(minimized, false);
        assert.equal(visible, true);
        assert.deepEqual(actions, ["restore", "show", "focus"]);

        // 6. No window -> calls onShowOrCreate
        currentWin = null;
        trayInstance.emit("click");
        assert.equal(createdCount, 1);

        trayController.destroy();
    } finally {
        process.resourcesPath = origResourcesPath;
        Module._load = origLoad;
        try { delete require.cache[require.resolve(trayModPath)]; } catch {}
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});
