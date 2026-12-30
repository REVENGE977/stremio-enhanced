const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

const distDir = path.resolve(__dirname, "../../dist");
const { isNewerVersion, isPreviewVersion, shouldIncludePreviewUpdates } = require(path.join(distDir, "utils/version.js"));
const install = require(path.join(distDir, "utils/updateInstall.js"));
const { downloadVerified, parseSha256Digest, fileMatches } = require(path.join(distDir, "utils/updateDownload.js"));
const { UpdateManager } = require(path.join(distDir, "core/UpdateManager.js"));
const Updater = require(path.join(distDir, "core/Updater.js")).default;

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const RELEASE_BASE = "https://github.com/REVENGE977/stremio-enhanced/releases/download/v9.0.0/";

function tempDir(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-updater-test-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

// File names as published in v1.3.2
const RELEASE_FILES = [
    "linux-arm64-unpacked.zip",
    "linux-unpacked.zip",
    "mac-arm64.zip",
    "mac-unpacked.zip",
    "stremio-enhanced-1.3.2-aarch64.flatpak",
    "stremio-enhanced-1.3.2-arm64.tar.gz",
    "stremio-enhanced-1.3.2-x86_64.flatpak",
    "stremio-enhanced-1.3.2.tar.gz",
    "Stremio.Enhanced-1.3.2-arm64.AppImage",
    "Stremio.Enhanced-1.3.2-arm64.dmg",
    "Stremio.Enhanced-1.3.2.AppImage",
    "Stremio.Enhanced-1.3.2.dmg",
    "Stremio.Enhanced.1.3.2-x64.exe",
    "Stremio.Enhanced.arm64.1.3.2.exe",
    "Stremio.Enhanced.Setup.1.3.2-x64.exe",
    "Stremio.Enhanced.Setup.arm64.1.3.2.exe",
    "win-unpacked-arm64.zip",
    "win-unpacked-x64.zip",
];

test("isNewerVersion follows semver order, including previews", () => {
    const newer = [
        ["1.3.3", "1.3.2"],
        ["v1.10.0", "1.9.9"],
        ["1.3.3", "1.3.3-preview.2"],
        ["1.3.3-preview.10", "1.3.3-preview.2"],
        ["1.3.3-preview.1", "1.3.3-preview"],
        ["1.3.3-preview.1", "1.3.2"],
        ["1.3.2.1", "1.3.2"],
    ];
    for (const [a, b] of newer) {
        assert.equal(isNewerVersion(a, b), true, `${a} > ${b}`);
        assert.equal(isNewerVersion(b, a), false, `${b} < ${a}`);
    }
    assert.equal(isNewerVersion("v1.3.2", "1.3.2"), false);
    assert.equal(isNewerVersion("1.3", "1.3.0"), false);
});

test("isPreviewVersion only matches versions with a suffix", () => {
    assert.equal(isPreviewVersion("1.3.3-preview.3"), true);
    assert.equal(isPreviewVersion("v1.3.2-preview"), true);
    assert.equal(isPreviewVersion("1.3.3"), false);
});

test("shouldIncludePreviewUpdates defaults to true on unset preview builds and respects explicit choices", () => {
    assert.equal(shouldIncludePreviewUpdates(null, "1.3.2"), false);
    assert.equal(shouldIncludePreviewUpdates(null, "1.3.3-preview.3"), true);
    assert.equal(shouldIncludePreviewUpdates("true", "1.3.2"), true);
    assert.equal(shouldIncludePreviewUpdates("true", "1.3.3"), true);
    assert.equal(shouldIncludePreviewUpdates("false", "1.3.3-preview.3"), false);
    assert.equal(shouldIncludePreviewUpdates("false", "1.3.2"), false);
});

test("detectInstallType tells every package apart", () => {
    const detect = (ctx) => install.detectInstallType({ isPackaged: true, env: {}, exists: () => false, ...ctx });
    const winExe = "C:\\Users\\me\\AppData\\Local\\Programs\\Stremio Enhanced\\Stremio Enhanced.exe";
    const uninstaller = "C:\\Users\\me\\AppData\\Local\\Programs\\Stremio Enhanced\\Uninstall Stremio Enhanced.exe";

    assert.equal(detect({ platform: "win32", execPath: winExe, exists: (p) => p === uninstaller }), "win-setup");
    assert.equal(detect({ platform: "win32", execPath: winExe }), "manual");
    assert.equal(detect({ platform: "win32", execPath: winExe, env: { PORTABLE_EXECUTABLE_FILE: "D:\\app.exe" } }), "win-portable");
    assert.equal(detect({ platform: "darwin", execPath: "/Applications/Stremio Enhanced.app/Contents/MacOS/Stremio Enhanced" }), "mac");
    assert.equal(detect({ platform: "linux", execPath: "/opt/stremio/stremio-enhanced" }), "manual");
    const appImageEnv = { APPIMAGE: "/home/me/app.AppImage", APPDIR: "/tmp/.mount_abc" };
    assert.equal(detect({ platform: "linux", execPath: "/tmp/.mount_abc/stremio-enhanced", env: appImageEnv }), "linux-appimage");
    // A tar.gz copy started from a different AppImage inherits its variables
    assert.equal(detect({ platform: "linux", execPath: "/opt/stremio/stremio-enhanced", env: appImageEnv }), "manual");
    // Without APPDIR there is no telling whose APPIMAGE it is
    assert.equal(detect({ platform: "linux", execPath: "/opt/stremio/stremio-enhanced", env: { APPIMAGE: "/home/me/app.AppImage" } }), "manual");
    assert.equal(detect({ platform: "linux", execPath: "/app/x", env: { ...appImageEnv, FLATPAK_ID: "io.x" } }), "flatpak");
    assert.equal(detect({ platform: "win32", execPath: winExe, isPackaged: false, exists: () => true }), "manual");
});

test("selectUpdateAsset picks the matching package for each install type and CPU", () => {
    const assets = RELEASE_FILES.map((name) => ({ name, browser_download_url: `https://x/${name}` }));
    const pick = (type, arch, list = assets) => install.selectUpdateAsset(list, type, arch)?.name ?? null;

    assert.equal(pick("mac", "arm64"), "Stremio.Enhanced-1.3.2-arm64.dmg");
    assert.equal(pick("mac", "x64"), "Stremio.Enhanced-1.3.2.dmg");
    assert.equal(pick("linux-appimage", "arm64"), "Stremio.Enhanced-1.3.2-arm64.AppImage");
    assert.equal(pick("linux-appimage", "x64"), "Stremio.Enhanced-1.3.2.AppImage");
    assert.equal(pick("win-setup", "x64"), "Stremio.Enhanced.Setup.1.3.2-x64.exe");
    assert.equal(pick("win-setup", "arm64"), "Stremio.Enhanced.Setup.arm64.1.3.2.exe");
    assert.equal(pick("win-portable", "x64"), "Stremio.Enhanced.1.3.2-x64.exe");
    assert.equal(pick("win-portable", "arm64"), "Stremio.Enhanced.arm64.1.3.2.exe");
    assert.equal(pick("manual", "x64"), null);
    assert.equal(pick("flatpak", "x64"), null);

    const noArm = assets.filter((a) => !/arm64/.test(a.name));
    assert.equal(pick("win-setup", "arm64", noArm), "Stremio.Enhanced.Setup.1.3.2-x64.exe");
    assert.equal(pick("mac", "arm64", noArm), null);
    const noSetup = assets.filter((a) => !/Setup/.test(a.name));
    assert.equal(pick("win-setup", "x64", noSetup), null, "never hand a portable build to an installed copy");
});

test("downloadVerified only produces a file when size and SHA-256 match", async (t) => {
    const dir = tempDir(t);
    const body = Buffer.alloc(300_000, "stremio");
    const server = http.createServer((req, res) => {
        if (req.url === "/ok") return res.end(body);
        if (req.url === "/missing") { res.statusCode = 404; return res.end("not found"); }
        if (req.url === "/short") return res.end(body.subarray(0, 1000));
        res.write(body.subarray(0, 1000)); // /stall never finishes
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const attempt = (route, name, overrides = {}) =>
        downloadVerified({
            url: base + route,
            dest: path.join(dir, name),
            size: body.length,
            sha256: sha256(body),
            fetchImpl: fetch,
            ...overrides,
        });

    let progress = 0;
    await attempt("/ok", "nested/ok.bin", { onProgress: (n) => { progress = n; } });
    assert.equal(progress, body.length);
    assert.equal(await fileMatches(path.join(dir, "nested/ok.bin"), { size: body.length, sha256: sha256(body) }), true);

    const failures = [
        ["/missing", {}, /HTTP 404/],
        ["/short", {}, /before it was complete/],
        ["/stall", { stallTimeoutMs: 200 }, /stalled/],
        ["/ok", { sha256: "0".repeat(64) }, /checksum/],
        ["/ok", { size: 10 }, /larger than expected/],
    ];
    for (const [route, overrides, pattern] of failures) {
        await assert.rejects(attempt(route, "failed.bin", overrides), pattern);
        assert.deepEqual(fs.readdirSync(dir), ["nested"], "nothing is left behind");
    }

    assert.equal(parseSha256Digest(`sha256:${"A".repeat(64)}`), "a".repeat(64));
    assert.equal(parseSha256Digest("md5:abc"), null);
    assert.equal(parseSha256Digest(undefined), null);
});

test("swapInPlace restores the original when the new version can't be moved in", async (t) => {
    const dir = tempDir(t);
    const [target, staged, backup] = ["app", "staged", "backup"].map((n) => path.join(dir, n));
    fs.writeFileSync(target, "old");
    fs.writeFileSync(staged, "new");

    let calls = 0;
    await assert.rejects(install.swapInPlace(target, staged, backup, async (from, to) => {
        if (++calls === 2) throw new Error("denied");
        fs.renameSync(from, to);
    }), /denied/);
    assert.equal(fs.readFileSync(target, "utf8"), "old");
    assert.equal(fs.existsSync(backup), false);

    await install.swapInPlace(target, staged, backup);
    assert.equal(fs.readFileSync(target, "utf8"), "new");
    assert.equal(fs.readFileSync(backup, "utf8"), "old");
});

/** Stands in for hdiutil, plutil, ditto and xattr using plain folders. */
function fakeMacTools({ bundleId = "com.test.app", failDitto = false } = {}) {
    const calls = [];
    const run = async (file, args) => {
        const tool = path.basename(file);
        calls.push([tool, ...args]);
        if (tool === "hdiutil" && args[0] === "attach") {
            const app = path.join(args[args.indexOf("-mountpoint") + 1], "Test.app");
            fs.mkdirSync(app);
            fs.writeFileSync(path.join(app, "version"), "new");
        } else if (tool === "hdiutil" && args[0] === "detach") {
            fs.rmSync(path.join(args[1], "Test.app"), { recursive: true });
        } else if (tool === "plutil") {
            return `${bundleId}\n`;
        } else if (tool === "ditto") {
            fs.cpSync(args[0], args[1], { recursive: true });
            if (failDitto) throw new Error("No space left on device");
        }
        return "";
    };
    return { run, calls };
}

test("installMacUpdate swaps the bundle, and leaves the old app alone on any failure", async (t) => {
    const setup = () => {
        const dir = tempDir(t);
        const apps = path.join(dir, "Applications");
        const workDir = path.join(dir, "updates");
        const bundlePath = path.join(apps, "Test.app");
        fs.mkdirSync(bundlePath, { recursive: true });
        fs.mkdirSync(workDir);
        fs.writeFileSync(path.join(bundlePath, "version"), "old");
        return { apps, workDir, bundlePath, options: { dmgPath: "/x.dmg", bundlePath, workDir, bundleId: "com.test.app" } };
    };
    const versionOf = (bundle) => fs.readFileSync(path.join(bundle, "version"), "utf8");

    const good = setup();
    const tools = fakeMacTools();
    const backup = await install.installMacUpdate({ ...good.options, run: tools.run });
    assert.equal(versionOf(good.bundlePath), "new");
    assert.equal(versionOf(backup), "old");
    assert.ok(tools.calls.some((c) => c[0] === "hdiutil" && c[1] === "detach"));
    assert.deepEqual(fs.readdirSync(good.workDir), [], "mount point is removed");
    await install.cleanMacLeftovers(good.bundlePath);
    assert.deepEqual(fs.readdirSync(good.apps), ["Test.app"], "leftovers are cleaned, the app is kept");

    for (const [toolOptions, pattern] of [
        [{ bundleId: "com.other.app" }, /different app/],
        [{ failDitto: true }, /No space left/],
    ]) {
        const bad = setup();
        await assert.rejects(install.installMacUpdate({ ...bad.options, run: fakeMacTools(toolOptions).run }), pattern);
        assert.equal(versionOf(bad.bundlePath), "old");
        assert.deepEqual(fs.readdirSync(bad.apps), ["Test.app"]);
        assert.deepEqual(fs.readdirSync(bad.workDir), []);
    }

    await assert.rejects(
        install.installMacUpdate({ ...good.options, bundlePath: "/private/var/folders/x/AppTranslocation/1/d/Test.app", run: tools.run }),
        /Applications folder/
    );
});

test("installAppImage replaces the file in place and makes it executable", async (t) => {
    const dir = tempDir(t);
    const current = path.join(dir, "Stremio.AppImage");
    const next = path.join(dir, "download");
    fs.writeFileSync(current, "old");
    fs.writeFileSync(next, "new");
    const target = await install.installAppImage(next, current);
    assert.equal(fs.readFileSync(target, "utf8"), "new");
    if (process.platform !== "win32") assert.equal(fs.statSync(target).mode & 0o777, 0o755);

    await assert.rejects(install.installAppImage(path.join(dir, "missing"), current));
    assert.equal(fs.readFileSync(current, "utf8"), "new");
    assert.deepEqual(fs.readdirSync(dir).sort(), ["Stremio.AppImage", "download"]);
});

test("relaunch script waits for the app to exit, deletes the backup and opens the new version", {
    skip: process.platform === "win32" ? "needs POSIX process ids" : spawnSync("/bin/sh", ["-c", "exit 0"]).status !== 0,
}, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, "it's a $(test) app");
    const marker = path.join(dir, "opened");
    const backup = path.join(dir, "old version");
    fs.writeFileSync(target, `#!/bin/sh\n[ -e "${backup}" ] || printf '%s\\n' "$@" > "${marker}"\n`, { mode: 0o755 });
    fs.mkdirSync(backup);
    const launchArgs = ["--no-stremio-server", "--name=it's a $(test)"];
    const running = spawn("sleep", ["1"]);
    const helper = spawn("/bin/sh", ["-c", install.RELAUNCH_SCRIPT, "x", String(running.pid), target, backup, "linux", ...launchArgs]);
    const done = new Promise((r) => helper.once("exit", r));
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(fs.existsSync(backup), true, "nothing happens while the app is running");
    await done;
    assert.deepEqual(fs.readFileSync(marker, "utf8").trim().split("\n"), launchArgs, "launch options are passed on");
    assert.deepEqual(install.getRelaunchArgs(["/app", "--devtools", "stremio://x"]), ["--devtools"]);
});

test("relaunch script closes files inherited from the old version", {
    skip: process.platform !== "linux" || spawnSync("bash", ["-c", "exit 0"]).status !== 0 ? "needs /proc and bash" : false,
}, async (t) => {
    const dir = tempDir(t);
    const target = path.join(dir, "app");
    const marker = path.join(dir, "result");
    fs.writeFileSync(target, `#!/bin/sh\n{ [ -e /proc/$$/fd/12 ] && echo leaked || echo closed; echo "$#"; } > "${marker}"\n`, { mode: 0o755 });
    const inherited = fs.openSync(target, "r");
    t.after(() => fs.closeSync(inherited));
    // 12 because dash can only close descriptors up to 9
    const stdio = Array(12).fill("ignore").concat(inherited);
    const relaunch = (script) => {
        assert.equal(spawnSync("/bin/sh", ["-c", script, "x", "999999999", target, "", "linux"], { stdio }).status, 0);
        return fs.readFileSync(marker, "utf8").trim().split("\n");
    };
    assert.deepEqual(relaunch('exec "$2"'), ["leaked", "0"], "the descriptor is inherited without the script");
    assert.deepEqual(relaunch(install.RELAUNCH_SCRIPT), ["closed", "0"]);
});

test("an AppImage mounted through a symlinked temp folder is still recognized", {
    skip: process.platform === "win32" ? "needs POSIX paths" : false,
}, (t) => {
    const dir = fs.realpathSync(tempDir(t));
    fs.mkdirSync(path.join(dir, "real", ".mount_a"), { recursive: true });
    fs.symlinkSync(path.join(dir, "real"), path.join(dir, "link"));
    const detect = (execPath, APPDIR) =>
        install.detectInstallType({ platform: "linux", isPackaged: true, execPath, env: { APPIMAGE: "/x.AppImage", APPDIR } });
    const execPath = path.join(dir, "real", ".mount_a", "stremio-enhanced");
    assert.equal(detect(execPath, path.join(dir, "link", ".mount_a")), "linux-appimage");
    assert.equal(detect(execPath, path.join(dir, "real", ".mount_a") + "/"), "linux-appimage");
    assert.equal(detect("/opt/stremio/stremio-enhanced", path.join(dir, "link", ".mount_a")), "manual");
});

function createHarness(t, { installType = "win-setup", currentVersion = "8.0.0", body = Buffer.from("installer"), release = {}, assetPatch = {}, ...deps } = {}) {
    const dir = deps.dir ?? tempDir(t);
    const names = {
        "win-setup": "Stremio.Enhanced.Setup.9.0.0-x64.exe",
        "win-portable": "Stremio.Enhanced.9.0.0-x64.exe",
        "linux-appimage": "Stremio.Enhanced-9.0.0.AppImage",
    };
    const name = names[installType] ?? "Stremio.Enhanced-9.0.0.dmg";
    const asset = { name, browser_download_url: RELEASE_BASE + name, size: body.length, digest: `sha256:${sha256(body)}`, ...assetPatch };
    const events = [];
    const downloadsDir = path.join(dir, "Downloads");
    fs.mkdirSync(downloadsDir, { recursive: true });
    const manager = new UpdateManager({
        updatesDir: path.join(dir, "updates"),
        downloadsDir,
        currentVersion,
        installType,
        arch: "x64",
        execPath: "/unused",
        launchArgs: [],
        bundleId: "com.test.app",
        env: {},
        fetchImpl: async (url) => {
            events.push(["fetch", url]);
            if (url.startsWith("https://api.github.com/")) {
                return Response.json({ name: "v9.0.0", tag_name: "v9.0.0", html_url: "https://x", assets: [asset], ...release });
            }
            return new Response(body);
        },
        run: async () => "",
        spawnDetached: async (file, args) => { events.push(["spawn", file, args]); },
        openPath: async (p) => { events.push(["open", p]); return ""; },
        showItemInFolder: (p) => events.push(["show", p]),
        quit: () => events.push(["quit"]),
        onState: () => {},
        log: () => {},
        ...deps,
    });
    return { manager, events, dir, asset, downloadsDir, of: (kind) => events.filter((e) => e[0] === kind) };
}

test("Windows Setup: downloads, installs silently and quits; an unfinished install is reported next launch", async (t) => {
    const h = createHarness(t);
    await h.manager.init();
    const check = await h.manager.check();
    assert.equal(check.hasUpdate, true);
    assert.equal(check.hasAsset, true);

    const [first, second] = await Promise.all([h.manager.download(), h.manager.download()]);
    assert.equal(first.status, "ready");
    assert.deepEqual(first, second);
    assert.equal(h.of("fetch").filter((e) => e[1] === h.asset.browser_download_url).length, 1, "concurrent calls share a download");

    await h.manager.install();
    const file = path.join(h.dir, "updates", "9.0.0", h.asset.name);
    assert.deepEqual(h.of("spawn"), [["spawn", file, ["--updated", "/S", "--force-run"]]]);
    assert.equal(h.of("quit").length, 1);

    // Still on the old version after a restart
    const failed = createHarness(t, { dir: h.dir });
    await failed.manager.init();
    assert.equal(failed.manager.getState().status, "error");
    assert.match(failed.manager.getState().error, /didn't finish/);
    assert.equal(failed.manager.getState().hasFile, true);
    await failed.manager.openDownloaded();
    assert.deepEqual(failed.of("open"), [["open", file]]);
    // Retrying reuses the verified file
    assert.equal((await failed.manager.download()).status, "ready");
    assert.equal(failed.of("fetch").some((e) => e[1] === h.asset.browser_download_url), false);
    // Only reported once
    const later = createHarness(t, { dir: h.dir });
    await later.manager.init();
    assert.equal(later.manager.getState().status, "idle");

    // On the new version, the old download is deleted
    const updated = createHarness(t, { dir: h.dir, currentVersion: "9.0.0" });
    await updated.manager.init();
    assert.equal(updated.manager.getState().status, "idle");
    assert.deepEqual(fs.readdirSync(path.join(h.dir, "updates")), []);
});

test("install failures keep the app open and hand the file to the user", async (t) => {
    const h = createHarness(t, { spawnDetached: async () => { throw new Error("blocked by policy"); } });
    await h.manager.check();
    await h.manager.download();
    const state = await h.manager.install();
    assert.equal(state.status, "error");
    assert.match(state.error, /blocked by policy/);
    assert.equal(h.of("quit").length, 0);
    assert.equal(h.of("open").length, 1);
    assert.equal(fs.existsSync(path.join(h.dir, "updates", "pending-install.json")), false);
});

test("a download changed on disk is never installed", async (t) => {
    const h = createHarness(t);
    await h.manager.check();
    await h.manager.download();
    const file = path.join(h.dir, "updates", "9.0.0", h.asset.name);
    fs.writeFileSync(file, "tampered!");
    const state = await h.manager.install();
    assert.equal(state.status, "error");
    assert.equal(state.hasFile, false);
    assert.equal(h.of("spawn").length + h.of("quit").length + h.of("open").length, 0);
    assert.equal(fs.existsSync(file), false);
});

test("downloads are refused without a checksum or from another address", async (t) => {
    for (const [assetPatch, pattern] of [
        [{ digest: null }, /checksum/],
        [{ digest: `sha256:${"0".repeat(64)}` }, /doesn't match/],
        [{ browser_download_url: "https://github.com/someone-else/app/releases/download/v9/x.exe" }, /unexpected download address/],
        [{ name: "../Setup.exe" }, /invalid file name/],
    ]) {
        const h = createHarness(t, { assetPatch });
        await h.manager.check();
        const state = await h.manager.download();
        assert.equal(state.status, "error");
        assert.match(state.error, pattern);
    }
});

test("Windows portable: saves the portable .exe next to the current one without quitting", async (t) => {
    const dir = tempDir(t);
    const portableDir = path.join(dir, "usb");
    fs.mkdirSync(portableDir);
    const h = createHarness(t, { dir, installType: "win-portable", env: { PORTABLE_EXECUTABLE_FILE: path.join(portableDir, "old.exe") } });
    await h.manager.check();
    await h.manager.download();
    assert.equal((await h.manager.install()).status, "ready");
    assert.deepEqual(h.of("show"), [["show", path.join(portableDir, h.asset.name)]]);
    assert.equal(h.of("quit").length + h.of("spawn").length, 0);

    const readOnly = createHarness(t, { installType: "win-portable", env: { PORTABLE_EXECUTABLE_FILE: path.join(dir, "gone", "old.exe") } });
    await readOnly.manager.check();
    await readOnly.manager.download();
    await readOnly.manager.install();
    assert.deepEqual(readOnly.of("show"), [["show", path.join(readOnly.downloadsDir, h.asset.name)]]);
});

test("Linux AppImage: replaced before quitting, then reopened with a clean environment", async (t) => {
    const dir = tempDir(t);
    const appImage = path.join(dir, "Stremio.AppImage");
    fs.writeFileSync(appImage, "old");
    let spawned;
    const h = createHarness(t, {
        dir,
        installType: "linux-appimage",
        env: {
            APPIMAGE: appImage,
            APPDIR: "/tmp/.mount_x",
            ARGV0: appImage,
            OWD: "/home/me",
            HOME: "/home/me",
            // As set by AppRun, in front of what the user already had
            PATH: "/tmp/.mount_x:/tmp/.mount_x/usr/sbin:/usr/bin:/tmp/.mount_xyz/bin",
            LD_LIBRARY_PATH: "/tmp/.mount_x/usr/lib",
            XDG_DATA_DIRS: "/tmp/.mount_x/usr/share/:/usr/local/share/:/usr/share/",
            GSETTINGS_SCHEMA_DIR: "/tmp/.mount_x/usr/share/glib-2.0/schemas:/opt/schemas",
        },
        launchArgs: ["--devtools"],
        spawnDetached: async (file, args, env) => { spawned = { file, args, env }; },
    });
    await h.manager.check();
    await h.manager.download();
    await h.manager.install();
    assert.equal(fs.readFileSync(appImage, "utf8"), "installer");
    assert.equal(spawned.file, "/bin/sh");
    assert.deepEqual(spawned.args.slice(3), [String(process.pid), fs.realpathSync(appImage), "", "linux", "--devtools"]);
    assert.deepEqual(spawned.env, {
        HOME: "/home/me",
        PATH: "/usr/bin:/tmp/.mount_xyz/bin",
        XDG_DATA_DIRS: "/usr/local/share/:/usr/share/",
        GSETTINGS_SCHEMA_DIR: "/opt/schemas",
    }, "nothing points at the old mount");
    assert.equal(h.of("quit").length, 1);
});

test("Linux AppImage: when it can't be replaced, the user gets a file that can be started", {
    skip: process.platform === "win32" ? "needs POSIX permissions" : false,
}, async (t) => {
    const dir = tempDir(t);
    const env = { APPIMAGE: path.join(dir, "missing", "Stremio.AppImage"), APPDIR: "/tmp/.mount_x" };
    const h = createHarness(t, { dir, installType: "linux-appimage", env });
    const file = path.join(dir, "updates", "9.0.0", h.asset.name);
    await h.manager.check();
    await h.manager.download();
    assert.equal(fs.statSync(file).mode & 0o777, 0o755);

    assert.equal((await h.manager.install()).status, "error");
    assert.deepEqual(h.of("show"), [["show", file]]);
    assert.equal(h.of("spawn").length + h.of("quit").length, 0);

    // Also when Retry reuses a file that isn't executable
    fs.chmodSync(file, 0o644);
    assert.equal((await h.manager.download()).status, "ready");
    assert.equal(fs.statSync(file).mode & 0o777, 0o755);
});

test("a version bumped before its release is published is not offered", async () => {
    const api = (version) => async (url) =>
        url.startsWith("https://api.github.com/")
            ? Response.json({ name: `v${version}`, assets: [] })
            : new Response("9.9.9");
    assert.equal((await Updater.fetchLatestClientRelease(api("9.0.0"))).version, "9.0.0");
});

test("release check falls back to the version file, and explains rate limits", async (t) => {
    const limited = (versionFile) => async (url) =>
        url.startsWith("https://api.github.com/")
            ? new Response("", { status: 403, headers: { "x-ratelimit-remaining": "0" } })
            : versionFile();
    const fallback = await Updater.fetchLatestClientRelease(limited(() => new Response("9.0.0\n")));
    assert.equal(fallback.version, "9.0.0");
    assert.equal(fallback.assets, undefined);
    await assert.rejects(
        Updater.fetchLatestClientRelease(limited(() => new Response("", { status: 500 }))),
        /limiting requests/
    );

    // Version file is ahead, the API is back but only has the installed version
    let apiUp = false;
    const h = createHarness(t, {
        fetchImpl: async (url) => {
            if (!url.startsWith("https://api.github.com/")) return new Response("9.0.0");
            return apiUp ? Response.json({ name: "v8.0.0", assets: [] }) : new Response("", { status: 500 });
        },
    });
    assert.equal((await h.manager.check()).hasUpdate, true);
    apiUp = true;
    assert.match((await h.manager.download()).error, /isn't published yet/);
});

test("a release without a file for this system is reported as such", async (t) => {
    const h = createHarness(t, { release: { assets: [] } });
    const check = await h.manager.check();
    assert.equal(check.hasUpdate, true);
    assert.equal(check.hasAsset, false);
    assert.match((await h.manager.download()).error, /no download for your system yet/);
});

test("includePreviews fetches the releases list, skips drafts, prefers prerelease tags, and picks the highest semver", async () => {
    const seenUrls = [];
    const releases = [
        { name: "v9.9.9-draft.1", tag_name: "v9.9.9-draft.1", draft: true, prerelease: true, assets: [] },
        { name: "Unversioned", tag_name: "nightly", draft: false, prerelease: true, assets: [] },
        { name: "v1.3.3 Preview 3", tag_name: "v1.3.3-preview.3", draft: false, prerelease: true, html_url: "https://x/p3", assets: [] },
        { name: "v1.3.3 Preview 4", tag_name: "v1.3.3-preview.4", draft: false, prerelease: true, html_url: "https://x/p4", assets: [] },
        { name: "v1.3.2", tag_name: "v20261225181539", draft: false, prerelease: false, html_url: "https://x/132", assets: [] },
    ];
    const fetchImpl = async (url) => {
        seenUrls.push(url);
        if (url.includes("/releases?")) return Response.json(releases);
        if (url.endsWith("/releases/latest")) return Response.json(releases[4]);
        return new Response("1.3.2");
    };

    const preview = await Updater.fetchLatestClientRelease(fetchImpl, { includePreviews: true });
    assert.equal(preview.version, "1.3.3-preview.4");
    assert.equal(preview.isPrerelease, true);
    assert.equal(preview.releaseUrl, "https://x/p4");
    assert.ok(seenUrls[0].includes("/releases?per_page="));

    const stable = await Updater.fetchLatestClientRelease(fetchImpl, { includePreviews: false });
    assert.equal(stable.version, "1.3.2");
    assert.equal(stable.isPrerelease, false);
    assert.ok(seenUrls[1].endsWith("/releases/latest"));

    // Once stable 1.3.3 ships, it beats 1.3.3-preview.4 even with previews enabled
    releases.push({ name: "v1.3.3", tag_name: "v1.3.3", draft: false, prerelease: false, html_url: "https://x/133", assets: [] });
    const graduated = await Updater.fetchLatestClientRelease(fetchImpl, { includePreviews: true });
    assert.equal(graduated.version, "1.3.3");
    assert.equal(graduated.isPrerelease, false);
});

test("UpdateManager handles preview opt-in, channel switches, fallback downloads, and preview cleanup", async (t) => {
    const body = Buffer.from("preview-installer");
    const previewAsset = {
        name: "Stremio.Enhanced.Setup.1.3.3-preview.4-x64.exe",
        browser_download_url: "https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.3.3-preview.4/Stremio.Enhanced.Setup.1.3.3-preview.4-x64.exe",
        size: body.length,
        digest: `sha256:${sha256(body)}`,
    };
    const stableRelease = { name: "v1.3.2", tag_name: "v20261225181539", prerelease: false, html_url: "https://x/132", assets: [] };
    const previewRelease = {
        name: "v1.3.3 Preview 4",
        tag_name: "v1.3.3-preview.4",
        prerelease: true,
        html_url: "https://x/p4",
        assets: [previewAsset],
    };

    const fetchImpl = async (url) => {
        if (url.includes("/releases?")) return Response.json([previewRelease, stableRelease]);
        if (url.endsWith("/releases/latest")) return Response.json(stableRelease);
        return new Response(body);
    };

    // Stable user opts in, downloads preview, then switches back to stable before installing
    const h = createHarness(t, { currentVersion: "1.3.2", fetchImpl });
    assert.equal((await h.manager.check({ includePreviews: false })).hasUpdate, false);

    const previewCheck = await h.manager.check({ includePreviews: true });
    assert.equal(previewCheck.hasUpdate, true);
    assert.equal(previewCheck.hasAsset, true);
    assert.equal(previewCheck.release.version, "1.3.3-preview.4");

    assert.equal((await h.manager.download()).status, "ready");
    assert.equal(h.manager.getState().version, "1.3.3-preview.4");

    // Switching back to stable clears the staged preview update
    const stableCheck = await h.manager.check({ includePreviews: false });
    assert.equal(stableCheck.hasUpdate, false);
    assert.equal(h.manager.getState().status, "idle");
    assert.equal(h.manager.getState().version, null);
    assert.equal(h.manager.getState().hasFile, false);

    // Preview user on preview.3 updates to preview.4; graduating to 1.3.3 cleans up preview.4 folder
    const previewUser = createHarness(t, { dir: h.dir, currentVersion: "1.3.3-preview.3", fetchImpl });
    assert.equal((await previewUser.manager.check({ includePreviews: true })).hasUpdate, true);
    assert.equal((await previewUser.manager.download()).status, "ready");
    await previewUser.manager.install();
    assert.equal(previewUser.of("quit").length, 1);

    const graduated = createHarness(t, { dir: h.dir, currentVersion: "1.3.3", fetchImpl });
    await graduated.manager.init();
    assert.equal(graduated.manager.getState().status, "idle");
    assert.deepEqual(fs.readdirSync(path.join(h.dir, "updates")), []);

    // Fallback check followed by download() still respects includePreviews: true
    let apiUp = false;
    const fallbackHarness = createHarness(t, {
        currentVersion: "1.3.2",
        fetchImpl: async (url) => {
            if (url.includes("/raw/main/version")) return new Response("1.3.2");
            if (!apiUp) return new Response("", { status: 500 });
            if (url.includes("/releases?")) return Response.json([previewRelease, stableRelease]);
            if (url.endsWith("/releases/latest")) return Response.json(stableRelease);
            return new Response(body);
        },
    });
    assert.equal((await fallbackHarness.manager.check({ includePreviews: true })).release.version, "1.3.2");
    apiUp = true;
    const dl = await fallbackHarness.manager.download();
    assert.equal(dl.status, "ready");
    assert.equal(dl.version, "1.3.3-preview.4");
});

test("UpdateManager ignores stale out-of-order check results when toggling channels", async (t) => {
    const body = Buffer.from("installer");
    const previewAsset = {
        name: "Stremio.Enhanced.Setup.1.3.3-preview.4-x64.exe",
        browser_download_url: "https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.3.3-preview.4/Stremio.Enhanced.Setup.1.3.3-preview.4-x64.exe",
        size: body.length,
        digest: `sha256:${sha256(body)}`,
    };
    let releaseSlowPreview;
    const slowPreview = new Promise((r) => { releaseSlowPreview = r; });
    const h = createHarness(t, {
        currentVersion: "1.3.2",
        fetchImpl: async (url) => {
            if (url.includes("/releases?")) {
                await slowPreview;
                return Response.json([{ name: "v1.3.3-preview.4", tag_name: "v1.3.3-preview.4", prerelease: true, assets: [previewAsset] }]);
            }
            if (url.endsWith("/releases/latest")) {
                return Response.json({ name: "v1.3.2", tag_name: "v1.3.2", prerelease: false, assets: [] });
            }
            return new Response(body);
        },
    });

    const first = h.manager.check({ includePreviews: true });
    const second = h.manager.check({ includePreviews: false });
    assert.equal((await second).release.version, "1.3.2");
    releaseSlowPreview();
    await first;

    // The cached release must still be the newer stable check (1.3.2), not the stale preview
    const dl = await h.manager.download();
    assert.equal(dl.status, "error");
    assert.match(dl.error, /isn't published yet/);
});

test("a server.js of unknown version prompts once per server version, not on every launch", async (t) => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-server-prompt-"));
    t.after(() => fs.rmSync(configDir, { recursive: true, force: true }));
    const serverDir = path.join(configDir, "streamingserver");
    fs.mkdirSync(serverDir);
    fs.writeFileSync(path.join(serverDir, "server.js"), "// placed by the user");

    const prompts = [];
    const electron = {
        app: { getPath: () => configDir },
        shell: {},
        BrowserWindow: { getAllWindows: () => [] },
        dialog: { showMessageBox: async (options) => { prompts.push(options.message); return { response: 1 }; } },
    };
    const originalLoad = Module._load;
    Module._load = function (request, ...rest) {
        return request === "electron" ? electron : originalLoad.call(this, request, ...rest);
    };
    t.after(() => { Module._load = originalLoad; });
    for (const key of Object.keys(require.cache)) if (key.startsWith(distDir)) delete require.cache[key];

    const Properties = require(path.join(distDir, "core/Properties.js")).default;
    Properties.enhancedPath = configDir;
    const StreamingServer = require(path.join(distDir, "utils/StreamingServer.js")).default;
    assert.equal(StreamingServer.getStreamingServerDir(), serverDir);

    let latest = "4.20.17";
    StreamingServer.fetchText = async () => `[package.metadata.server]\nversion = "${latest}"\n`;

    assert.equal(await StreamingServer.checkServerJsUpdate(), false);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /yourself/);
    assert.doesNotMatch(prompts[0], /download and install it now/);

    await StreamingServer.checkServerJsUpdate();
    assert.equal(prompts.length, 1, "a declined version is remembered");

    latest = "4.20.18";
    await StreamingServer.checkServerJsUpdate();
    assert.equal(prompts.length, 2, "a newer server version asks again");
    assert.equal(fs.readFileSync(path.join(serverDir, "server.js"), "utf8"), "// placed by the user");
});
