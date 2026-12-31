const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const distDir = path.resolve(__dirname, "../../dist");
const Properties = require(path.join(distDir, "core/Properties.js")).default;
const { isAllowedLocalFileUrl } = require(path.join(distDir, "utils/localFileGuard.js"));
const { subtitleProxyController } = require(path.join(distDir, "controllers/subtitleProxyController.js"));
const { installWebRequestHook } = require(path.join(distDir, "utils/webRequestHook.js"));

const url = (...parts) => pathToFileURL(path.join(...parts)).href;

function installOnFakeSession() {
    const listeners = [];
    installWebRequestHook({ webRequest: { onBeforeRequest: (filter, listener) => listeners.push({ filter, listener }) } });
    assert.equal(listeners.length, 1, "Electron only keeps the last listener");
    const request = (requestUrl, method = "GET") => {
        let response;
        listeners[0].listener({ url: requestUrl, method }, (r) => { response = r; });
        return response;
    };
    return { filter: listeners[0].filter, request };
}

test("the page can load files from the themes folder", () => {
    const themes = path.join(os.tmpdir(), "App Data #1 é", "themes");
    assert.equal(isAllowedLocalFileUrl(url(themes, "my theme é.theme.css"), themes), true);
    assert.equal(isAllowedLocalFileUrl(url(themes, "assets", "background.png"), themes), true);
});

test("the page can't load files from anywhere else", () => {
    const themes = path.join(os.tmpdir(), "enhanced", "themes");
    const base = pathToFileURL(themes).href;
    for (const blocked of [
        url(os.homedir(), ".ssh", "id_rsa"),
        url(themes, "..", "plugins", "other.plugin.json"),
        url(`${themes}-other`, "a.css"),
        `${base}/../settings.json`,
        `${base}/%2e%2e/settings.json`,
        `${base}/..%2fsettings.json`,
        `${base}/..%5csettings.json/..%2f..%2fx`,
        `${url(os.homedir(), "secret.txt")}?${base}`,
        "file:///",
        "file://",
        "not a url",
        "https://web.stremio.com/",
    ]) {
        assert.equal(isAllowedLocalFileUrl(blocked, themes), false, blocked);
    }
});

test("network files are blocked, unless the themes folder is on that share", { skip: process.platform !== "win32" }, () => {
    assert.equal(isAllowedLocalFileUrl("file://attacker.example/share/a.css", "C:\\enhanced\\themes"), false);
    const themes = "\\\\server\\profiles\\me\\themes";
    assert.equal(isAllowedLocalFileUrl("file://server/profiles/me/themes/a.theme.css", themes), true);
    assert.equal(isAllowedLocalFileUrl("file://server/profiles/other/secret.txt", themes), false);
    assert.equal(isAllowedLocalFileUrl("file://attacker.example/share/a.css", themes), false);
});

test("the request hook blocks local files and still redirects subtitles", (t) => {
    const { filter, request } = installOnFakeSession();
    const previousPort = subtitleProxyController.port;
    subtitleProxyController.port = 5555;
    t.after(() => { subtitleProxyController.port = previousPort; });

    assert.ok(filter.urls.includes("file://*"));
    assert.deepEqual(request(url(os.homedir(), "secret.txt")), { cancel: true });
    assert.deepEqual(request(url(Properties.themesPath, "a.theme.css")), { cancel: false });

    const subtitle = "http://127.0.0.1:11470/subtitles.vtt?from=" + encodeURIComponent("https://example.com/a.srt");
    const { redirectURL } = request(subtitle);
    assert.equal(new URL(redirectURL).port, "5555");
    assert.equal(new URL(redirectURL).searchParams.get("url"), subtitle);
    assert.deepEqual(request(subtitle, "POST"), {});
    assert.deepEqual(request("https://api.strem.io/api/datastoreGet"), {});
});
