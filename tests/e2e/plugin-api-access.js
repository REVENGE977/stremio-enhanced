/**
 * Checks the settings and download functions that plugins get on their own StremioEnhancedAPI.
 *
 * Uses temporary app data folders and a local server, so your plugins and Downloads folder are never touched.
 *
 * Usage:
 *   npm run dist && npm run test:e2e:plugin-api-access
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { launchApp, waitForStremioReady, waitFor, runStep, sleep, useTemporaryAppData } = require("./harness");

const { plugins, remove } = useTemporaryAppData();

/** Gives the test the API that a plugin sees. */
const plugin = (name) => `/**\n * @name ${name}\n * @description Test\n * @version 1.0.0\n * @author Test\n */\n`
    + `(window.testApis ??= {}).${name} = StremioEnhancedAPI;`;

const SIZE = 4 * 1024 * 1024;
const CHUNK = 32 * 1024;

/** Sends a file slowly enough to pause it halfway. */
function startSlowServer() {
    const server = http.createServer((req, res) => {
        const start = Number(/^bytes=(\d+)-/.exec(req.headers.range ?? "")?.[1] ?? 0);
        res.writeHead(req.headers.range ? 206 : 200, {
            "Content-Type": "video/mp4",
            "Content-Length": SIZE - start,
            "Accept-Ranges": "bytes",
            ...(req.headers.range && { "Content-Range": `bytes ${start}-${SIZE - 1}/${SIZE}` }),
        });
        let sent = start;
        const timer = setInterval(() => {
            const length = Math.min(CHUNK, SIZE - sent);
            res.write(Buffer.alloc(length, 1));
            sent += length;
            if (sent >= SIZE) {
                clearInterval(timer);
                res.end();
            }
        }, 25);
        res.on("close", () => clearInterval(timer));
    });
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function main() {
    fs.writeFileSync(path.join(plugins, "one.plugin.js"), plugin("one"));
    fs.writeFileSync(path.join(plugins, "two.plugin.js"), plugin("two"));

    const server = await startSlowServer();
    const { api, close, userDataDir } = await launchApp();
    const evaluate = async (code) => (await api("POST", "/eval", { code })).result;
    // Downloads are allowed in here without asking the user.
    const folder = path.join(userDataDir, "preload-cache", "test");

    try {
        await waitForStremioReady(api);
        await api("POST", "/navigate", { hash: "#/settings/enhanced/plugins" });
        await waitFor(() => evaluate(`document.querySelectorAll('.plugin').length === 2`), "the plugins to be listed");
        await evaluate(`document.querySelectorAll('.plugin').forEach((toggle) => toggle.click()); true`);

        await runStep("1. getSettings returns the plugin's own settings only", async () => {
            assert.deepEqual(await evaluate(`window.testApis.one.getSettings()`), {});
            await evaluate(`(async () => {
                await window.testApis.one.saveSetting('a', 1);
                await window.testApis.one.saveSetting('b', true);
                await window.testApis.two.saveSetting('secret', 'x');
            })()`);
            assert.deepEqual(await evaluate(`window.testApis.one.getSettings()`), { a: 1, b: true });
            // It always uses the plugin's own name, whatever it's given.
            assert.deepEqual(await evaluate(`window.testApis.one.getSettings('two')`), { a: 1, b: true });
        });

        const download = () => evaluate(`window.testApis.one.getDownloads().then((all) => all.find(({ id }) => id === 'test') ?? null)`);
        const call = (name, id = "test") => evaluate(`window.testApis.one.${name}('${id}')`);

        await runStep("2. pauseDownload stops a download and keeps what it has", async () => {
            fs.mkdirSync(folder, { recursive: true });
            const results = await evaluate(`window.testApis.one.enqueueDownloads([{
                id: 'test', name: 'Test', relativePath: 'video', folder: ${JSON.stringify(folder)},
                source: { url: 'http://127.0.0.1:${server.address().port}/video.mp4' },
            }])`);
            assert.equal(results[0].success, true, results[0].error);
            await waitFor(async () => (await download())?.received > 0, "the download to make progress");
            assert.equal(await call("resumeDownload"), false, "it isn't paused yet");
            assert.equal(await call("pauseDownload"), true);
            await waitFor(async () => (await download())?.state === "paused", "the download to pause");
            const { received } = await download();
            assert.ok(received > 0 && received < SIZE, `received ${received}`);
            await sleep(700);
            assert.equal((await download()).received, received);
            assert.equal(await call("pauseDownload"), false, "it's already paused");
        });

        await runStep("3. resumeDownload finishes it", async () => {
            assert.equal(await call("resumeDownload"), true);
            const file = path.join(folder, "video.mp4");
            await waitFor(() => fs.existsSync(file), "the download to finish", 20000);
            assert.ok(fs.readFileSync(file).equals(Buffer.alloc(SIZE, 1)));
        });

        await runStep("4. Unknown downloads are left alone", async () => {
            assert.equal(await call("pauseDownload", "nope"), false);
            assert.equal(await call("resumeDownload", "nope"), false);
        });
    } finally {
        await close();
        server.closeAllConnections();
        server.close();
        remove();
    }
}

main().then(() => process.exit(0), (err) => {
    console.error("\n[E2E] FAILED:", err);
    process.exit(1);
});
