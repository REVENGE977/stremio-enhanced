const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const distDir = path.resolve(__dirname, "../../dist");
const {
    inferSubtitleExtension,
    buildVlcSubtitleArgs,
    downloadSubtitlesForExternalPlayer,
    cleanupExternalSubtitlesDir,
} = require(path.join(distDir, "utils/ExternalSubtitleDownloader.js"));

test("inferSubtitleExtension detects VTT, ASS, and SRT cleanly", () => {
    assert.equal(inferSubtitleExtension("text/vtt", "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi", "https://ex/1"), ".vtt");
    assert.equal(inferSubtitleExtension("text/plain", "\uFEFF[Script Info]\nTitle: Test", "https://ex/2"), ".ass");
    assert.equal(inferSubtitleExtension("text/plain", "1\n00:00:01,000 --> 00:00:02,000\nHello", "https://ex/3"), ".srt");
});

test("buildVlcSubtitleArgs uses local --sub-file for first track and file:/// --input-slave for extras", () => {
    assert.deepEqual(buildVlcSubtitleArgs([]), []);

    const p1 = path.join(os.tmpdir(), "01-eng.srt");
    const p2 = path.join(os.tmpdir(), "02-spa.vtt");
    const p3 = path.join(os.tmpdir(), "03-fra.srt");

    assert.deepEqual(buildVlcSubtitleArgs([p1]), [`--sub-file=${p1}`]);

    const multi = buildVlcSubtitleArgs([p1, p2, p3]);
    assert.equal(multi.length, 2);
    assert.equal(multi[0], `--sub-file=${p1}`);
    assert.ok(multi[1].startsWith("--input-slave=file:///"));
    assert.ok(multi[1].includes("#file:///"));
    assert.ok(!multi[1].includes("https://"));
});

test("downloadSubtitlesForExternalPlayer downloads valid subs, skips 404s, deduplicates, and cleans up", async () => {
    const server = http.createServer((req, res) => {
        if (req.url === "/en") {
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("1\n00:00:01,000 --> 00:00:03,000\nHello world\n");
        } else if (req.url === "/es") {
            res.writeHead(200, { "Content-Type": "text/vtt" });
            res.end("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHola\n");
        } else {
            res.writeHead(404);
            res.end("Not found");
        }
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ext-sub-test-"));

    try {
        const res = await downloadSubtitlesForExternalPlayer(
            [
                { url: `http://127.0.0.1:${port}/en`, lang: "eng" },
                { url: `http://127.0.0.1:${port}/en`, lang: "eng" }, // duplicate
                { url: `http://127.0.0.1:${port}/missing`, lang: "deu" }, // 404
                { url: `http://127.0.0.1:${port}/es`, lang: "spa" },
            ],
            tempRoot,
            { timeoutMs: 2000 }
        );

        assert.ok(res.tempDir && fs.existsSync(res.tempDir));
        assert.equal(res.files.length, 2);
        assert.ok(res.files[0].endsWith("01-eng.srt"));
        assert.ok(res.files[1].endsWith("03-spa.vtt"));
        assert.match(fs.readFileSync(res.files[0], "utf8"), /Hello world/);
        assert.match(fs.readFileSync(res.files[1], "utf8"), /WEBVTT/);

        cleanupExternalSubtitlesDir(res.tempDir);
        assert.equal(fs.existsSync(res.tempDir), false);
    } finally {
        server.close();
        fs.rmSync(tempRoot, { recursive: true, force: true });
    }
});
