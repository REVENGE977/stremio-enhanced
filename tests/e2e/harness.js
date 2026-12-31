/**
 * Shared E2E test harness for Stremio Enhanced's dev-only `--test-bridge`.
 *
 * Profile modes (CLI flags):
 *   (default)        Clones your real Stremio Enhanced profile into a temporary `--user-data-dir`
 *                    so tests run with your login, addons, enabled plugins, theme, and player-prefs
 *                    without ever mutating your real profile.
 *   --clean          Uses a fresh empty guest profile.
 *   --live-profile   Uses your real user-data-dir directly (close any running instance first).
 *   --with-server    Allows Stremio streaming server startup (omits `--no-stremio-server`).
 */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "../..");
const screenshotsDir = path.join(__dirname, "screenshots");

const SKIP_DIRS = new Set([
    "Cache",
    "Code Cache",
    "GPUCache",
    "DawnCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "GraphiteDawnCache",
    "GrShaderCache",
    "ShaderCache",
    "Crashpad",
    "Service Worker",
    "blob_storage",
    "themes",
    "plugins",
    "stremio-server",
    "downloads",
    "preloads",
]);

const SKIP_FILES = new Set(["LOCK", "SingletonLock", "SingletonCookie", "SingletonSocket"]);

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

function getDefaultUserDataDir() {
    if (process.platform === "win32") {
        return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "stremio-enhanced");
    }
    if (process.platform === "darwin") {
        return path.join(os.homedir(), "Library", "Application Support", "stremio-enhanced");
    }
    return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "stremio-enhanced");
}

function copyDirSafe(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    let entries = [];
    try {
        entries = fs.readdirSync(src, { withFileTypes: true });
    } catch {
        return;
    }

    for (const entry of entries) {
        if (entry.isDirectory()) {
            if (SKIP_DIRS.has(entry.name)) continue;
            copyDirSafe(path.join(src, entry.name), path.join(dest, entry.name));
        } else if (entry.isFile()) {
            if (SKIP_FILES.has(entry.name) || entry.name.endsWith(".lock")) continue;
            try {
                fs.copyFileSync(path.join(src, entry.name), path.join(dest, entry.name));
            } catch {
                // Skip files currently locked by another running Chromium instance
            }
        }
    }
}

async function waitFor(fn, label, timeoutMs = 15000, intervalMs = 200) {
    const start = Date.now();
    let lastErr = null;
    while (Date.now() - start < timeoutMs) {
        try {
            const val = await fn();
            if (val) return val;
        } catch (err) {
            lastErr = err;
        }
        await sleep(intervalMs);
    }
    throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ""}`);
}

async function runStep(name, fn) {
    process.stdout.write(`[E2E] ${name}... `);
    const detail = await fn();
    console.log(detail ? `PASS (${detail})` : "PASS");
    return detail;
}

/** Keeps your real themes, plugins, and profile out of a test. Call this before launchApp(). */
function useTemporaryAppData() {
    const appData = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-enhanced-mods-"));
    for (const name of ["APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"]) process.env[name] = appData;
    if (process.platform !== "win32") process.env.HOME = appData;
    if (!process.argv.includes("--clean")) process.argv.push("--clean");

    const base = process.platform === "darwin" ? path.join(appData, "Library", "Application Support") : appData;
    const plugins = path.join(base, "stremio-enhanced", "plugins");
    const themes = path.join(base, "stremio-enhanced", "themes");
    fs.mkdirSync(plugins, { recursive: true });
    fs.mkdirSync(themes, { recursive: true });
    const remove = () => {
        try { fs.rmSync(appData, { recursive: true, force: true }); } catch { /* still locked */ }
    };
    return { appData, plugins, themes, remove };
}

async function launchApp({ defaultWithServer = false, playerSettings = null } = {}) {
    const args = new Set(process.argv.slice(2));
    const useClean = args.has("--clean");
    const useLiveProfile = args.has("--live-profile");
    const withServer = args.has("--with-server") || (defaultWithServer && !args.has("--no-server"));

    const realUserDataDir = getDefaultUserDataDir();
    let tempUserData = null;
    const electronArgs = [".", "--test-bridge"];
    if (!withServer) {
        electronArgs.push("--no-stremio-server");
    }

    if (useLiveProfile) {
        console.log(`[E2E] Launching Electron with LIVE user profile: ${realUserDataDir}`);
    } else {
        tempUserData = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-enhanced-e2e-"));
        if (!useClean && fs.existsSync(realUserDataDir)) {
            console.log(`[E2E] Cloning profile from ${realUserDataDir} -> ${tempUserData}`);
            copyDirSafe(realUserDataDir, tempUserData);
        } else {
            console.log(`[E2E] Launching Electron with clean guest profile: ${tempUserData}`);
        }
        if (playerSettings) {
            fs.writeFileSync(path.join(tempUserData, "player-settings.json"), JSON.stringify(playerSettings));
        }
        electronArgs.push(`--user-data-dir=${tempUserData}`);
    }

    fs.mkdirSync(screenshotsDir, { recursive: true });

    const childEnv = { ...process.env, STREMIO_TEST_BRIDGE: "1" };
    delete childEnv.ELECTRON_RUN_AS_NODE;

    const child = spawn(require("electron"), electronArgs, {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "pipe"],
        env: childEnv,
    });

    let bridgeInfo = null;
    const readyPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for TEST_BRIDGE_READY")), 30000);
        let stdoutBuf = "";

        child.stdout.on("data", (chunk) => {
            stdoutBuf += chunk.toString("utf8");
            for (const line of stdoutBuf.split(/\r?\n/)) {
                const idx = line.indexOf("TEST_BRIDGE_READY ");
                if (idx !== -1) {
                    try {
                        bridgeInfo = JSON.parse(line.slice(idx + "TEST_BRIDGE_READY ".length).trim());
                        clearTimeout(timer);
                        resolve(bridgeInfo);
                    } catch {
                        // ignore partial line
                    }
                }
            }
        });

        child.stderr.on("data", (chunk) => {
            const msg = chunk.toString("utf8").trim();
            if (msg && !msg.includes("DeprecationWarning")) {
                process.stderr.write(`[electron stderr] ${msg}\n`);
            }
        });

        child.on("exit", (code) => {
            if (!bridgeInfo) {
                clearTimeout(timer);
                reject(new Error(`Electron exited early with code ${code}`));
            }
        });
    });

    await readyPromise;
    console.log(`[E2E] Bridge ready on 127.0.0.1:${bridgeInfo.port}`);

    const api = async (method, endpoint, body) => {
        const res = await fetch(`http://127.0.0.1:${bridgeInfo.port}${endpoint}`, {
            method,
            headers: {
                "Content-Type": "application/json",
                "X-Test-Token": bridgeInfo.token,
            },
            body: body ? JSON.stringify(body) : undefined,
        });
        const data = await res.json();
        if (!res.ok) {
            throw new Error(`Bridge ${method} ${endpoint} failed (${res.status}): ${JSON.stringify(data)}`);
        }
        return data;
    };

    const close = async () => {
        if (bridgeInfo) {
            await api("POST", "/quit").catch(() => {});
            await sleep(500);
        }
        try { child.kill(); } catch { /* ignore */ }
        if (tempUserData) {
            try { fs.rmSync(tempUserData, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    };

    return { api, bridgeInfo, screenshotsDir, close, userDataDir: tempUserData ?? realUserDataDir, isTempProfile: Boolean(tempUserData) };
}

async function waitForStremioReady(api) {
    const state = await waitFor(async () => {
        const s = await api("GET", "/state");
        return !s.isLoading && s.url.includes("web.stremio.com") ? s : null;
    }, "Stremio Web to finish loading", 25000);

    await waitFor(async () => {
        const r = await api("POST", "/eval", {
            code: `Boolean(document.getElementById('app') && document.getElementById('app').children.length > 0)`,
        });
        return r.result === true;
    }, "#app to mount", 20000);

    const profileSummary = await api("POST", "/eval", {
        code: `(() => {
            let loggedIn = false, addonCount = 0;
            try {
                const p = JSON.parse(localStorage.getItem('profile') || '{}');
                loggedIn = Boolean(p && p.auth && p.auth.key);
                addonCount = Array.isArray(p && p.addons) ? p.addons.length : 0;
            } catch {}
            let enabledPlugins = [];
            try {
                const ep = JSON.parse(localStorage.getItem('enabledPlugins') || '[]');
                if (Array.isArray(ep)) enabledPlugins = ep;
            } catch {}
            const currentTheme = localStorage.getItem('currentTheme') || 'Default';
            return { loggedIn, addonCount, enabledPluginsCount: enabledPlugins.length, currentTheme };
        })()`,
    });

    return { state, profile: profileSummary.result };
}

module.exports = {
    useTemporaryAppData,
    launchApp,
    waitForStremioReady,
    waitFor,
    runStep,
    sleep,
    screenshotsDir,
};
