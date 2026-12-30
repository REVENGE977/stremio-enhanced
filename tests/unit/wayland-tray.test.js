const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { EventEmitter } = require("node:events");

const distDir = path.resolve(__dirname, "../../dist");
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

/**
 * Runs the real tray controller on a simulated Wayland desktop, where the app isn't told when the
 * desktop minimizes its window, and restore() and show() can't bring that window back.
 */
function setupWayland() {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-wayland-tray-test-"));
    const desktop = { mapped: true, minimized: false, focused: true };
    let appMinimized = false; // Only known to the app when it minimized the window itself
    let pageReply = () => Promise.resolve(desktop.mapped && !desktop.minimized);
    let menuTemplate = null;
    const win = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        isVisible: () => desktop.mapped && !appMinimized,
        isMinimized: () => appMinimized,
        isFocused: () => desktop.focused,
        isFullScreen: () => false,
        hide: () => Object.assign(desktop, { mapped: false, minimized: false, focused: false }),
        show: () => {
            if (desktop.mapped) return;
            Object.assign(desktop, { mapped: true, minimized: appMinimized, focused: !appMinimized });
        },
        restore: () => { appMinimized = false; },
        focus: () => {},
        webContents: {
            executeJavaScript: () => pageReply(),
            getURL: () => "https://web.stremio.com/#/",
            setBackgroundThrottling: () => {},
        },
    });
    class MockTray extends EventEmitter {
        setToolTip() {}
        setContextMenu() {}
        destroy() {}
    }
    const electronMock = {
        app: { getAppPath: () => tempDir, quit: () => {}, commandLine: { getSwitchValue: () => "wayland" } },
        BrowserWindow: function () {},
        ipcMain: { handle: () => {}, on: () => {} },
        Menu: { buildFromTemplate: (template) => (menuTemplate = template) },
        nativeImage: { createFromPath: () => ({ isEmpty: () => false }) },
        Tray: MockTray,
    };
    const modulePaths = ["utils/WaylandWindow.js", "utils/WindowHide.js", "controllers/trayController.js"]
        .map((p) => path.join(distDir, p));
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    const origResourcesPath = process.resourcesPath;
    const origLoad = Module._load;
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    process.resourcesPath = tempDir;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") return electronMock;
        return origLoad.call(this, request, parent, isMain);
    };
    for (const p of modulePaths) delete require.cache[require.resolve(p)];
    const { trayController } = require(modulePaths[2]);
    trayController.setup(tempDir, () => win, () => {});

    return {
        trayController,
        state: () => (!desktop.mapped ? "hidden" : desktop.minimized ? "minimized" : "on screen"),
        // Opening the tray menu takes focus away from the window, even though it's still on screen.
        openTrayMenu: () => { desktop.focused = false; },
        clickMenuItem: () => menuTemplate[0].click(),
        clickTray: async () => {
            desktop.focused = false;
            menuTemplate[0].click();
            await settle();
        },
        desktopMinimize: () => Object.assign(desktop, { minimized: true, focused: false }),
        appMinimize: () => {
            appMinimized = true;
            Object.assign(desktop, { minimized: true, focused: false });
        },
        setPageReply: (reply) => { pageReply = reply; },
        cleanup: () => {
            trayController.destroy();
            Module._load = origLoad;
            process.resourcesPath = origResourcesPath;
            Object.defineProperty(process, "platform", platform);
            for (const p of modulePaths) delete require.cache[require.resolve(p)];
            fs.rmSync(tempDir, { recursive: true, force: true });
        },
    };
}

function waylandTest(name, fn) {
    test(`Tray toggle on Wayland: ${name}`, async () => {
        const page = setupWayland();
        try {
            await fn(page);
        } finally {
            page.cleanup();
        }
    });
}

waylandTest("the first click shows a window the desktop minimized, the next one hides it", async (page) => {
    page.desktopMinimize();
    for (const expected of ["on screen", "hidden", "on screen"]) {
        await page.clickTray();
        assert.equal(page.state(), expected);
    }
});

waylandTest("shows a window minimized from the app's own title bar", async (page) => {
    page.appMinimize();
    await page.clickTray();
    assert.equal(page.state(), "on screen");
});

waylandTest("never hides the window when close to tray is off", async (page) => {
    page.trayController.setCloseToTray(false);
    await page.clickTray();
    assert.equal(page.state(), "on screen");
    page.desktopMinimize();
    await page.clickTray();
    assert.equal(page.state(), "on screen");
});

waylandTest("shows the window if the page can't answer", async (page) => {
    page.setPageReply(() => Promise.reject(new Error("crashed")));
    page.desktopMinimize();
    await page.clickTray();
    assert.equal(page.state(), "on screen");
});

waylandTest("a second click while the first is still being handled is ignored", async (page) => {
    page.openTrayMenu();
    page.clickMenuItem();
    page.clickMenuItem();
    await settle();
    assert.equal(page.state(), "hidden");
});
