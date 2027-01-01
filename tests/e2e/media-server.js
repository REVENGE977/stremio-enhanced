/**
 * Local media file plus a minimal stand-in for Stremio's streaming server, so playback can be tested
 * without an account or a real server. Serves a generated silent WAV, or the file in E2E_MEDIA_FILE.
 */
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const TEST_SUBTITLES = "1\n00:00:01,000 --> 00:00:20,000\nFirst <i>line</i>\n\n2\n00:00:20,500 --> 00:00:40,000\nSecond line\n";

const MIME_TYPES = { ".mp4": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska", ".wav": "audio/wav" };

const SERVER_SETTINGS = {
    baseUrl: "http://127.0.0.1",
    options: [],
    values: {
        appPath: "",
        cacheRoot: "",
        serverVersion: "4.20.0",
        remoteHttps: "",
        transcodeProfile: null,
        cacheSize: 0,
        proxyStreamsEnabled: false,
        btMaxConnections: 35,
        btHandshakeTimeout: 20000,
        btRequestTimeout: 4000,
        btDownloadSpeedSoftLimit: 1677721.6,
        btDownloadSpeedHardLimit: 2621440,
        btMinPeersForStable: 5,
    },
};

function createSilentWav(seconds) {
    const sampleRate = 8000;
    const dataSize = sampleRate * seconds;
    const wav = Buffer.alloc(44 + dataSize, 0x80); // 8-bit PCM silence
    wav.write("RIFF", 0);
    wav.writeUInt32LE(36 + dataSize, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); // PCM
    wav.writeUInt16LE(1, 22); // Mono
    wav.writeUInt32LE(sampleRate, 24);
    wav.writeUInt32LE(sampleRate, 28);
    wav.writeUInt16LE(1, 32);
    wav.writeUInt16LE(8, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(dataSize, 40);
    return wav;
}

async function serveMedia() {
    const file = process.env.E2E_MEDIA_FILE;
    const body = file ? fs.readFileSync(file) : createSilentWav(600);
    const ext = file ? path.extname(file).toLowerCase() : ".wav";
    const removedTorrents = [];
    const server = http.createServer((req, res) => {
        const { pathname } = new URL(req.url, "http://127.0.0.1");
        const [, infoHash, action] = /^\/([a-f0-9]{40})\/([^/]+)$/i.exec(pathname) ?? [];
        if (action === "create" || action === "remove") {
            if (action === "remove") removedTorrents.push(infoHash);
            res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
            res.end(JSON.stringify({ infoHash, files: [{ name: "test.mkv", length: body.length }] }));
            return;
        }
        if (infoHash && !req.headers.range && !/mpv|lavf|chrome/i.test(req.headers["user-agent"] ?? "")) {
            // The download manager. Never finishes, so that tests can look at a running download.
            res.writeHead(200, { "Content-Type": "video/x-matroska", "Content-Length": body.length });
            res.write(body.subarray(0, 1000));
            return;
        }
        if (pathname === "/test.srt") {
            res.writeHead(200, { "Content-Type": "application/x-subrip", "Access-Control-Allow-Origin": "*" });
            res.end(TEST_SUBTITLES);
            return;
        }
        if (pathname !== `/test${ext}` && action !== "0") {
            // Stremio Web only uses embedded MPV when a streaming server is online, so stand in for one.
            const isSettings = pathname === "/settings";
            res.writeHead(isSettings ? 200 : 404, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
            res.end(isSettings ? JSON.stringify(SERVER_SETTINGS) : "{}");
            return;
        }
        const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
        const start = range ? Number(range[1]) : 0;
        const end = range && range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
        res.writeHead(range ? 206 : 200, {
            "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
            "Content-Length": end - start + 1,
            "Accept-Ranges": "bytes",
            "Access-Control-Allow-Origin": "*",
            ...(range ? { "Content-Range": `bytes ${start}-${end}/${body.length}` } : {}),
        });
        res.end(req.method === "HEAD" ? undefined : body.subarray(start, end + 1));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const serverUrl = `http://127.0.0.1:${server.address().port}/`;
    return { server, serverUrl, mediaUrl: `${serverUrl}test${ext}`, subtitlesUrl: `${serverUrl}test.srt`, removedTorrents };
}

module.exports = { serveMedia };
