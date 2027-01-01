import { join } from "path";
import { mkdirSync, existsSync, writeFileSync } from "fs";
import Updater from "./core/Updater";
import Properties from "./core/Properties";
import logger from "./utils/logger";
import { IPC_CHANNELS, URLS, SERVER_JS_URL } from "./constants";

// Fix GTK 2/3 and GTK 4 conflict on Linux
import { app } from 'electron';
if (process.platform === 'linux') app.commandLine.appendSwitch('gtk-version', '3');

import { BrowserWindow, ipcMain, Menu, MenuItemConstructorOptions, session, shell } from "electron";
import StreamingServer from "./utils/StreamingServer";
import Helpers from "./utils/Helpers";
import StremioService from "./utils/StremioService";
import { WindowStateManager } from "./utils/WindowState";
import { interfaceZoom } from "./utils/InterfaceZoom";
import { hideWindow } from "./utils/WindowHide";
import { keepWindowOnStremio } from "./utils/navigationGuard";
import { installWebRequestHook } from "./utils/webRequestHook";
import { configureWindowFullscreen, isWindowFullscreen, setWindowFullscreen } from "./utils/WindowFullscreen";
import { setupPluginSettingsAPI } from "./controllers/api/SettingsApiController";
import { setupPluginAlertAPI } from "./controllers/api/AlertApiController";
import { attachWindowControls, initWindowControlsIPC } from "./controllers/windowController";
import { setupWindowTransparency } from "./controllers/transparencyController";
import { gpuController } from "./controllers/gpuController";
import { updateController } from "./controllers/updateController";
import { externalPlayerController, openExternalUrlOrPlaylist } from "./controllers/externalPlayerController";
import { mpvPlayerController } from "./controllers/mpvPlayerController";
import { pipController } from "./controllers/pipController";
import { setupServiceController, isAutokillServiceEnabled, terminateStremioServiceIfEnabled } from "./controllers/serviceController";
import { downloadController } from "./controllers/downloadController";
import { closedTorrentController } from "./controllers/closedTorrentController";
import { preloadController } from "./controllers/preloadController";
import DownloadLibrary from "./utils/DownloadLibrary";
import { trayController, resolveAppIconPath } from "./controllers/trayController";
import { gamepadController } from "./controllers/gamepadController";
import { subtitleProxyController } from "./controllers/subtitleProxyController";
import { testBridgeController } from "./controllers/testBridgeController";

// Logs are written to stdout/stderr. When the app was started from a terminal or tool that has
// since gone away, those writes fail with EPIPE; that must not crash the app.
for (const stream of [process.stdout, process.stderr]) {
    stream?.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code !== "EPIPE") throw err;
    });
}

app.setName("stremio-enhanced");
// Must match the appId in package.json, which the installer gives to the Start Menu shortcut. Windows uses
// it to find the app's name and icon, e.g. for the media controls (otherwise shown as "Unknown app").
if (process.platform === "win32") app.setAppUserModelId("com.revenge977.stremio-enhanced");
if (!app.commandLine.hasSwitch("user-data-dir")) {
    const targetUserDataPath = join(app.getPath("appData"), "stremio-enhanced");
    if (!existsSync(targetUserDataPath)) {
        mkdirSync(targetUserDataPath, { recursive: true });
    }
    app.setPath("userData", targetUserDataPath);
}
const userDataPath = app.getPath('userData');

export let mainWindow: BrowserWindow | null;
// A stremio:// link that arrived before the page could open it.
let pendingStremioUrl: string | null = null;
let isPageLoadStarted = false;
const gotLock = app.requestSingleInstanceLock();
const transparencyFlagPath = join(app.getPath("userData"), "transparency");
const useStremioServiceFlagPath = join(app.getPath("userData"), "use_stremio_service_for_streaming");
const useServerJSFlagPath = join(app.getPath("userData"), "use_server_js_for_streaming");
const transparencyEnabled = existsSync(transparencyFlagPath);
let escExitFullscreenEnabled = true;

const disabledFeatures = ['BlockInsecurePrivateNetworkRequests', 'PrivateNetworkAccessSendPreflights', 'UseChromeOSDirectVideoDecoder'];
// The Windows volume mixer lists every process that plays sound. MPV plays in this process, so Chromium's sound
// (including the silent audio behind the media controls) has to as well, or the app is listed twice.
if (process.platform === 'win32') disabledFeatures.push('AudioServiceOutOfProcess');
app.commandLine.appendSwitch('disable-features', disabledFeatures.join(','));
app.commandLine.appendSwitch('ignore-connections-limit', 'localhost,127.0.0.1');
app.commandLine.appendSwitch('proxy-bypass-list', '127.0.0.1,localhost,::1');
app.commandLine.appendSwitch('enable-quic');
app.commandLine.appendSwitch('enable-async-dns');

gpuController.setup(userDataPath);

if (!gotLock) {
    app.quit();
} else {
    app.on('second-instance', (_, argv) => {
        // Windows/Linux: protocol URL comes as a command line argument
        const url = argv.find(arg => arg.startsWith('stremio://'));
        if (url) handleStremioURL(url);

        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
        }
    });
}

// macOS sends the link the app was opened with before 'ready', so this can't wait for the startup below.
app.on('open-url', (event, url) => {
    event.preventDefault();
    handleStremioURL(url);
});

function handleInterfaceZoomAction(
    target: BrowserWindow | null | undefined,
    action: "increase" | "decrease" | "reset"
): void {
    if (!target || target.isDestroyed()) return;
    interfaceZoom.stepZoom(target, action);
}

function setupMacApplicationMenu(): void {
    if (process.platform !== "darwin") return;

    const template: MenuItemConstructorOptions[] = [
        {
            label: app.name,
            submenu: [
                { role: "about" },
                { type: "separator" },
                { role: "services" },
                { type: "separator" },
                { role: "hide" },
                { role: "hideOthers" },
                { role: "unhide" },
                { type: "separator" },
                {
                    label: `Quit ${app.name}`,
                    accelerator: "Command+Q",
                    click: () => {
                        trayController.markQuitting();
                        app.quit();
                    },
                },
            ],
        },
        {
            label: "Edit",
            submenu: [
                { role: "undo" },
                { role: "redo" },
                { type: "separator" },
                { role: "cut" },
                { role: "copy" },
                { role: "paste" },
                { role: "pasteAndMatchStyle" },
                { role: "delete" },
                { role: "selectAll" },
            ],
        },
        {
            label: "View",
            submenu: [
                { role: "reload" },
                { role: "forceReload" },
                { role: "toggleDevTools" },
                { type: "separator" },
                {
                    label: "Actual Size",
                    accelerator: "Command+0",
                    click: () => handleInterfaceZoomAction(BrowserWindow.getFocusedWindow() ?? mainWindow, "reset"),
                },
                {
                    label: "Zoom In",
                    accelerator: "Command+Plus",
                    click: () => handleInterfaceZoomAction(BrowserWindow.getFocusedWindow() ?? mainWindow, "increase"),
                },
                {
                    label: "Zoom Out",
                    accelerator: "Command+-",
                    click: () => handleInterfaceZoomAction(BrowserWindow.getFocusedWindow() ?? mainWindow, "decrease"),
                },
                { type: "separator" },
                {
                    label: "Toggle Full Screen",
                    accelerator: "Ctrl+Command+F",
                    click: () => {
                        const target = BrowserWindow.getFocusedWindow() ?? mainWindow;
                        if (target && !target.isDestroyed()) {
                            setWindowFullscreen(target, !isWindowFullscreen(target));
                        }
                    },
                },
            ],
        },
        {
            label: "Window",
            submenu: [
                { role: "minimize" },
                { role: "zoom" },
                { type: "separator" },
                { role: "front" },
                { type: "separator" },
                { role: "close" },
            ],
        },
    ];

    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * Creates the main window, runs `beforeLoad`, then loads the page. That way the window is already on screen while
 * the things the page depends on are still starting.
 */
async function createWindow(beforeLoad?: () => Promise<void>) {
    const windowState = new WindowStateManager(() => pipController.isPipActive());
    const bounds = windowState.getBounds();
    // On macOS, native Spaces fullscreen on frameless transparent windows can crash AppKit (#145).
    // Keep native fullscreen enabled for standard opaque framed windows so the macOS green button
    // and in-app fullscreen both work (#151), and only fall back to simpleFullscreen with transparency.
    const useMacSimpleFullscreen = process.platform === "darwin" && transparencyEnabled;

    mainWindow = new BrowserWindow({
        webPreferences: {
            preload: join(__dirname, "//preload/index.js"),
            // Security Note: These settings are required for the plugin/theme system
            // to work properly. The app loads web.stremio.com and needs to:
            // 1. Make cross-origin requests to local streaming server (webSecurity: false)
            // 2. Access Node.js APIs for file operations (nodeIntegration: true)
            webSecurity: false,
            nodeIntegration: true,
            contextIsolation: true,
            // Additional security hardening/performance settings
            allowRunningInsecureContent: false,
            experimentalFeatures: false,
            spellcheck: false,
            // Playback must continue while minimized. hideWindow() allows throttling while the window is in the tray.
            backgroundThrottling: false
        },
        x: bounds.x,
        y: bounds.y,
        width: bounds.width || 1500,
        height: bounds.height || 850,
        resizable: true,
        maximizable: true,
        fullscreenable: !useMacSimpleFullscreen,
        simpleFullscreen: useMacSimpleFullscreen,
        icon: resolveAppIconPath(),
        frame: !transparencyEnabled,
        transparent: transparencyEnabled,
        hasShadow: !transparencyEnabled,
        accentColor: false,
        backgroundColor: transparencyEnabled ? "#00000000" : "#0c0b11",
    });

    mainWindow.setMenu(null);
    configureWindowFullscreen(mainWindow, { useSimpleFullscreen: useMacSimpleFullscreen });
    windowState.manage(mainWindow);
    pipController.attachWindow(mainWindow);
    mpvPlayerController.attachWindow(mainWindow);
    installWebRequestHook(mainWindow.webContents.session);
    testBridgeController.attachWindow(mainWindow);
    keepWindowOnStremio(mainWindow, openExternalUrlOrPlaylist);
    mainWindow.webContents.on('did-finish-load', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            interfaceZoom.applySavedZoomOnLoad(mainWindow);
        }
    });

    if (transparencyEnabled) {
        attachWindowControls(mainWindow);

        mainWindow.webContents.on('did-finish-load', () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send(IPC_CHANNELS.FULLSCREEN_CHANGED, isWindowFullscreen(mainWindow));
            }
        });
    }

    // Opens links in external browser instead of opening them in the Electron app.
    mainWindow.webContents.setWindowOpenHandler((edata: any) => {
        if (typeof edata?.url === 'string' && edata.url.length > 0) {
            openExternalUrlOrPlaylist(edata.url);
        }
        return { action: "deny" };
    });

    // Devtools flag
    if (process.argv.includes("--devtools")) {
        logger.info("Developer tools flag detected. Opening DevTools in detached mode...");
        mainWindow.webContents.openDevTools({ mode: "detach" });
    }

    mainWindow.on('close', (event) => {
        if (!trayController.isAppQuitting() && trayController.isCloseToTrayEnabled()) {
            event.preventDefault();
            if (mainWindow && !mainWindow.isDestroyed()) {
                if (process.platform === 'darwin' && isWindowFullscreen(mainWindow)) {
                    const winToHide = mainWindow;
                    if (winToHide.isFullScreen()) {
                        let hidden = false;
                        const hideOnce = () => {
                            if (hidden) return;
                            hidden = true;
                            if (!winToHide.isDestroyed() && !trayController.isAppQuitting()) {
                                hideWindow(winToHide);
                            }
                        };
                        const timer = setTimeout(hideOnce, 1000);
                        winToHide.once('leave-full-screen', () => {
                            clearTimeout(timer);
                            hideOnce();
                        });
                        setWindowFullscreen(winToHide, false);
                    } else {
                        setWindowFullscreen(winToHide, false);
                        hideWindow(winToHide);
                    }
                } else {
                    hideWindow(mainWindow);
                }
            }
        }
    });

    mainWindow.on('closed', () => {
        mainWindow = null;
        if (process.platform !== 'darwin') {
            terminateStremioServiceIfEnabled();
        }
    });

    const window = mainWindow;
    try {
        await beforeLoad?.();
    } catch (err) {
        logger.error(`Startup error: ${err}`);
    }
    if (window.isDestroyed()) return;
    void window.loadURL(URLS.STREMIO_WEB);

    isPageLoadStarted = true;
    if (pendingStremioUrl) {
        const url = pendingStremioUrl;
        pendingStremioUrl = null;
        handleStremioURL(url);
    }
}

// Use Stremio Service for streaming
async function useStremioService() {
    if (await StremioService.isServiceInstalled()) {
        logger.info("Found installation of Stremio Service.");
        await StremioService.start();
    } else {
        const result = await Helpers.showSetupAlert(
            "warning",
            "Stremio Service not found",
            `Stremio Service is required for streaming features. Do you want to download it now? ${process.platform == "linux" ? "This will install the service via Flatpak (if available)." : ""}`,
            ["YES", "NO"]
        );
        if (result === 0) {
            await StremioService.downloadAndInstallService();
        } else {
            logger.info("User declined to download Stremio Service.");
        }
    }
}

app.on("ready", async () => {
    if (!gotLock) return;
    logger.info("Enhanced version: v" + Updater.getCurrentVersion());
    logger.info("Running on NodeJS version: " + process.version);
    logger.info("Running on Electron version: v" + process.versions.electron);
    logger.info("Running on Chromium version: v" + process.versions.chrome);

    logger.info("User data path: " + app.getPath("userData"));
    logger.info("Themes path: " + Properties.themesPath);
    logger.info("Plugins path: " + Properties.pluginsPath);

    try {
        const basePath = Properties.enhancedPath;

        if (!existsSync(basePath)) {
            mkdirSync(basePath, { recursive: true });
        }
        if (!existsSync(Properties.themesPath)) {
            mkdirSync(Properties.themesPath, { recursive: true });
        }
        if (!existsSync(Properties.pluginsPath)) {
            mkdirSync(Properties.pluginsPath, { recursive: true });
        }
    } catch (err) {
        logger.error("Failed to create necessary directories: " + err);
    }

    // Open the connections early. The page needs them as soon as the rest is ready.
    session.defaultSession.preconnect({ url: URLS.STREMIO_WEB, numSockets: 2 });
    interfaceZoom.init(userDataPath);

    const serverStarted = startStreamingServer().catch((err) => {
        logger.error(`Failed to start the streaming server: ${err}`);
    });
    await createWindow(initControllers);
    void serverStarted.then(checkForServerJsUpdate);

    if (!process.env.FLATPAK_ID && !app.isDefaultProtocolClient('stremio')) {
        app.setAsDefaultProtocolClient('stremio');
    }

    // Handle any URL passed on first launch (Windows/Linux)
    const launchUrl = process.argv.find(arg => arg.startsWith('stremio://'));
    if (launchUrl) handleStremioURL(launchUrl);

    app.on("activate", () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.show();
            mainWindow.focus();
        } else if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});

/**
 * Sets up everything the page can ask for. It asks whether the embedded player is available as soon as it loads,
 * and only once, so this has to finish before the page is loaded.
 */
async function initControllers(): Promise<void> {
    await Promise.all([
        subtitleProxyController.start(),
        mpvPlayerController.init(userDataPath),
    ]);
    if (mainWindow && !mainWindow.isDestroyed()) mpvPlayerController.syncWindowBounds(mainWindow);
    mpvPlayerController.initIPC();
    preloadController.init(userDataPath);
    preloadController.initIPC();
    downloadController.initIPC();
    closedTorrentController.initIPC();
    preloadController.onDownloadsRestored();

    setupPluginSettingsAPI();
    setupPluginAlertAPI();
    setupServiceController(userDataPath);
    trayController.setup(userDataPath, () => mainWindow, () => createWindow());
    ipcMain.on(IPC_CHANNELS.SET_ESC_EXIT_FULLSCREEN, (_, enabled: boolean) => {
        escExitFullscreenEnabled = Boolean(enabled);
    });
    setupMacApplicationMenu();
    pipController.initIPC();
    testBridgeController.start(() => mainWindow, () => escExitFullscreenEnabled);
    if (transparencyEnabled) initWindowControlsIPC();
    setupWindowTransparency(transparencyFlagPath);
    gpuController.initIPC(userDataPath);
    updateController.initIPC(userDataPath);
    externalPlayerController.initIPC();
    gamepadController.initIPC(() => mainWindow);
}

async function startStreamingServer() {
    if (process.argv.includes("--no-stremio-server")) {
        logger.info("Launching without Stremio streaming server.");
        return;
    }

    const [isPortOpen, isServiceRunning] = await Promise.all([
        StreamingServer.isPortOpen(),
        StremioService.isProcessRunning(),
    ]);
    if (isPortOpen || isServiceRunning) {
        logger.info("A streaming server is already running.");
        return;
    }

    // If the user is on Windows, give the option to either use Stremio Service or server.js
    if (process.platform === "win32") {
        if (existsSync(useStremioServiceFlagPath)) {
            await useStremioService();
        } else if (existsSync(useServerJSFlagPath)) {
            await useServerJS();
        } else {
            await chooseStreamingServer();
        }
        // For macOS and Linux, just give the instruction to use server.js
    } else if (process.platform === "darwin" || process.platform === "linux") {
        await useServerJS();
    }
}

// Handle the choice of streaming server on Windows. This is only used for Windows. macOS and Linux will always use server.js to avoid problems.
async function chooseStreamingServer() {
    const result = await Helpers.showSetupAlert(
        "info",
        "Stremio Streaming Server",
        "Stremio Enhanced requires a Stremio Streaming Server for playback to function properly. You can either use the Stremio Service or set up a local streaming server manually.\nThis is a one-time setup. The option you choose will be saved for future app launches.\n\n" +
        "Would you like to use the Stremio Service for streaming?\n\n" +
        "Click 'No' to attempt using server.js directly",
        ["Yes, use Stremio Service (recommended on Windows)", "No, use server.js directly (manual setup required)"]
    );

    if (result === 0) {
        logger.info("User chose to use Stremio Service for streaming. User's choice will be saved for future launches.");
        await useStremioService();
        writeFileSync(useStremioServiceFlagPath, "1");
    } else if (result === 1) {
        logger.info("User chose to use server.js for streaming. User's choice will be saved for future launches.");
        await useServerJS();
        writeFileSync(useServerJSFlagPath, "1");
    } else {
        logger.info("User closed the streaming server choice dialog. Closing app...");
        app.quit();
    }
}

/** Checks GitHub for a newer server.js, if the app runs one itself. Starting the installed one never waits for this. */
async function checkForServerJsUpdate() {
    if (!StreamingServer.isManagedProcessRunning()) return;
    if (!await StreamingServer.checkServerJsUpdate()) return;

    const serverDir = StreamingServer.getStreamingServerDir();
    const downloadUrl = StreamingServer.latestServerJsUrl || SERVER_JS_URL;
    while (true) {
        const result = await Helpers.showSetupAlert(
            "info",
            "Update Streaming Server",
            `To update the streaming server, download the new server.js and replace the existing file:\n\n` +
            `1. Download server.js from:\n${downloadUrl}\n\n` +
            `2. Right click the page, select "Save As", and save it as "server.js".\n\n` +
            `3. Replace the file in:\n${serverDir}\n\n` +
            `Click "Done" once replaced, or "Skip for now" to continue with your current server.js.`,
            ["Open Folder", "Download", "Done", "Skip for now"],
            3 // Closing it skips the update
        );
        if (result === 0) {
            StreamingServer.openStreamingServerDir();
        } else if (result === 1) {
            shell.openExternal(downloadUrl);
        } else if (result === 2) {
            // Restart it, so it runs the new file
            StreamingServer.start();
            mainWindow?.webContents.send(IPC_CHANNELS.SERVER_RESTARTED);
            return;
        } else {
            // User skipped replacing server.js; keep existing version.txt
            StreamingServer.prepareServerUpdate("");
            return;
        }
    }
}

async function useServerJS() {
    // Finds the version to download. With server.js in place, updates are checked for after startup instead.
    if (!StreamingServer.serverJsExists()) await StreamingServer.checkServerJsUpdate();

    // First, try to ensure streaming server files are available
    logger.info("Checking for streaming server files...");
    const filesStatus = await StreamingServer.ensureStreamingServerFiles();

    if (filesStatus === "ready") {
        logger.info("Running server.js directly...");
        StreamingServer.start();
    } else if (filesStatus === "missing_server_js") {
        // server.js is missing - show instructions to the user in a loop
        logger.info("server.js not found. Showing download instructions to user...");
        const serverDir = StreamingServer.getStreamingServerDir();
        const downloadUrl = StreamingServer.latestServerJsUrl || SERVER_JS_URL;

        let serverJsFound = false;
        while (!serverJsFound) {
            const result = await Helpers.showSetupAlert(
                "info",
                "Streaming Server Setup Required",
                `To enable video playback, you need to download the Stremio streaming server file (server.js).\n\n` +
                `1. Download server.js from:\n${downloadUrl}\n\n` +
                `2. Right click the page and select "Save As" and save it as "server.js".\n\n` +
                `3. Place it in:\n${serverDir}\n\n` +
                `Click "Open Folder" to open the destination folder, or "Download" to open the download link in your browser. Click "Close" when you have placed the file in the correct location and FFmpeg will be downloaded automatically if needed.`,
                ["Open Folder", "Download", "Close"],
                2 // Closing it is the same as "Close"
            );

            if (result === 0) {
                StreamingServer.openStreamingServerDir();
            } else if (result === 1) {
                shell.openExternal(downloadUrl);
            } else {
                if (StreamingServer.serverJsExists()) {
                    serverJsFound = true;
                    logger.info("server.js found after user action. Proceeding with streaming server setup...");
                    const retryStatus = await StreamingServer.ensureStreamingServerFiles();
                    if (retryStatus === "ready") {
                        logger.info("Launching local streaming server.");
                        await Helpers.showSetupAlert("info", "Streaming Server Setup Complete", "The streaming server has been set up successfully and will now start. You may need to reload the streaming server from the settings.", ["OK"]);
                        StreamingServer.start();
                    } else {
                        logger.info("FFmpeg not available after server.js setup. Falling back to Stremio Service...");
                        await Helpers.showSetupAlert("error", "Failed to download FFmpeg", "Failed to automatically download FFmpeg. FFmpeg is required for the streaming server to function properly. The app will now use Stremio Service for streaming instead for this instance.", ["OK"]);
                        await useStremioService();
                    }
                } else {
                    const warnResult = await Helpers.showSetupAlert(
                        "warning",
                        "File Not Found",
                        `server.js was not found in:\n${serverDir}\n\nPlease download the file and place it in the correct location. Do you want to try again or fallback to Stremio Service?`,
                        ["Try Again", "Use Stremio Service"]
                    );

                    if (warnResult === 1) {
                        serverJsFound = true;
                        logger.info("User abandoned server.js setup. Falling back to Stremio Service...");
                        await useStremioService();
                    }
                }
            }
        }
    } else {
        logger.info("FFmpeg not available. Falling back to Stremio Service...");
        await useStremioService();
    }
}

let quitCleanupDone = false;

app.on("before-quit", (event) => {
    if (process.platform !== "darwin" && !trayController.isAppQuitting() && trayController.isCloseToTrayEnabled() && mainWindow && !mainWindow.isDestroyed()) {
        event.preventDefault();
        hideWindow(mainWindow);
        return;
    }
    trayController.markQuitting();
    trayController.destroy();
    mpvPlayerController.destroy();
    preloadController.destroy();
    gamepadController.destroy();
    subtitleProxyController.stop();
    testBridgeController.stop();
    StreamingServer.stop();
    DownloadLibrary.stop();

    if (!quitCleanupDone && isAutokillServiceEnabled()) {
        event.preventDefault();
        quitCleanupDone = true;
        Promise.resolve(terminateStremioServiceIfEnabled()).finally(() => {
            app.exit(0);
        });
    }
});

app.on("window-all-closed", () => {
    logger.info("Closing app...");

    if (process.platform !== "darwin") {
        app.quit();
    }
});

app.on('browser-window-created', (_, window) => {
    window.webContents.on('before-input-event', (event: any, input: any) => {
        switch (true) {
            // Opens Devtools on Ctrl + Shift + I or F12
            case (input.control && input.shift && input.key.toLowerCase() === 'i' && input.type === 'keyDown') ||
                (input.key === 'F12' && !input.control && !input.shift && !input.alt && input.type === 'keyDown'):
                window.webContents.toggleDevTools();
                event.preventDefault();
                break;

            // Toggles fullscreen on F11
            case input.key === 'F11' && input.type === 'keyDown':
                setWindowFullscreen(window, !isWindowFullscreen(window));
                event.preventDefault();
                break;

            // macOS Cmd + Shift + F fullscreen toggle shortcut (Ctrl + Cmd + F is handled by the View menu item)
            case process.platform === 'darwin' && input.meta && input.shift && !input.control && !input.alt &&
                input.type === 'keyDown' && input.key.toLowerCase() === 'f':
                setWindowFullscreen(window, !isWindowFullscreen(window));
                event.preventDefault();
                break;

            case input.key === "Escape" && input.type === 'keyDown':
                if (isWindowFullscreen(window) && escExitFullscreenEnabled) {
                    setWindowFullscreen(window, false);
                    event.preventDefault();
                }
                break;

            // macOS Cmd + Q quits the app cleanly even from fullscreen
            case process.platform === 'darwin' && input.meta && !input.control && !input.alt && !input.shift &&
                input.key.toLowerCase() === 'q' && input.type === 'keyDown':
                trayController.markQuitting();
                app.quit();
                event.preventDefault();
                break;

            // Fine-grained persistent zoom shortcuts (Ctrl + =/+, Ctrl + -, Ctrl + 0)
            case input.control && !input.alt && !input.meta && input.type === 'keyDown' &&
                (input.key === '=' || input.key === '+' || input.code === 'Equal' || input.code === 'NumpadAdd'):
                handleInterfaceZoomAction(window, 'increase');
                event.preventDefault();
                break;
            case input.control && !input.alt && !input.meta && input.type === 'keyDown' &&
                (input.key === '-' || input.key === '_' || input.code === 'Minus' || input.code === 'NumpadSubtract'):
                handleInterfaceZoomAction(window, 'decrease');
                event.preventDefault();
                break;
            case input.control && !input.alt && !input.meta && input.type === 'keyDown' &&
                (input.key === '0' || input.code === 'Digit0' || input.code === 'Numpad0'):
                handleInterfaceZoomAction(window, 'reset');
                event.preventDefault();
                break;

            // Implements reload on Ctrl + R and cache-bypass reload on Ctrl + Shift + R
            case input.control && input.shift && input.key.toLowerCase() === 'r' && input.type === 'keyDown':
                mainWindow?.webContents.reloadIgnoringCache();
                event.preventDefault();
                break;
            case input.control && !input.shift && input.key.toLowerCase() === 'r' && input.type === 'keyDown':
                mainWindow?.reload();
                event.preventDefault();
                break;
        }
    });
});

function handleStremioURL(url: string) {
    try {
        console.log('Received stremio:// URL:', url);
        if (!isPageLoadStarted) {
            pendingStremioUrl = url;
            return;
        }

        if (mainWindow && url.endsWith("/manifest.json")) {
            mainWindow.loadURL(URLS.STREMIO_WEB_ADD_ADDON + encodeURIComponent(url));
        } else if (mpvPlayerController.isAvailable()) {
            mpvPlayerController.setPendingDeeplink(url);
        }
    } catch (err) {
        console.error('Invalid stremio:// URL', err);
    }
}
