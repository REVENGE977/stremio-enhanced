const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const distDir = path.resolve(__dirname, "../../dist");

const {
    parseEpisodeFromFilename,
    findNextEpisodeFileInTorrent,
    selectBestMatchingStream,
} = require(path.join(distDir, "utils/NextEpisodeMatcher.js"));
const {
    buildAudioModeFilterPlan,
    AUDIO_MODE_FILTER_LABEL,
} = require(path.join(distDir, "utils/AudioMode.js"));
const {
    sanitizeSubFont,
    formatCssFontFamily,
    normalizeSystemFontList,
} = require(path.join(distDir, "utils/SubtitleFont.js"));
const {
    parseSubtitleText,
    filterCuesForPicker,
    calculateSyncedDelay,
    getCueAnchorTime,
} = require(path.join(distDir, "utils/SubtitleSync.js"));

// ---------- Risk #7: Season-pack filename ambiguity ----------
test("Risk #7: NextEpisodeMatcher handles tricky anime/series season packs without false matches", () => {
    // Numeric show titles must NOT be mistaken for episode numbers
    assert.equal(parseEpisodeFromFilename("86 - Special.mkv"), null);
    assert.equal(parseEpisodeFromFilename("24 - Pilot.mkv"), null);
    assert.equal(parseEpisodeFromFilename("100 Things to Do.mkv"), null);

    // Valid numeric-title anime / fansub episode formats
    assert.deepEqual(parseEpisodeFromFilename("[SubsPlease] 86 Eighty-Six - 02 (1080p) [ABCDEF12].mkv"), {
        season: null,
        episodes: [2],
    });
    assert.deepEqual(parseEpisodeFromFilename("Mob Psycho 100 - 02 [1080p].mkv"), {
        season: null,
        episodes: [2],
    });
    assert.deepEqual(parseEpisodeFromFilename("Steins;Gate 0 - 02 (1080p).mkv"), {
        season: null,
        episodes: [2],
    });
    assert.deepEqual(parseEpisodeFromFilename("02 - The Cat's in the Bag.mkv"), {
        season: null,
        episodes: [2],
    });
    assert.deepEqual(parseEpisodeFromFilename("02.mkv"), {
        season: null,
        episodes: [2],
    });

    // Multi-season + Specials (S00) + OVA disambiguation when nextSeason is null (anime/kitsu)
    const files = [
        { path: "Show/Show - OVA 02 [1080p].mkv", name: "Show - OVA 02 [1080p].mkv", length: 500_000_000 },
        { path: "Show/Show - S00E02 [1080p].mkv", name: "Show - S00E02 [1080p].mkv", length: 600_000_000 },
        { path: "Show/Show - 01 [1080p].mkv", name: "Show - 01 [1080p].mkv", length: 450_000_000 },
        { path: "Show/Show - 02 [1080p].mkv", name: "Show - 02 [1080p].mkv", length: 460_000_000 },
        { path: "Show/NCOP 02.mkv", name: "NCOP 02.mkv", length: 120_000_000 },
    ];
    const matchNullSeason = findNextEpisodeFileInTorrent(files, null, 2, 2);
    assert.ok(matchNullSeason);
    assert.equal(matchNullSeason.fileIdx, 3);

    // Explicitly watching Season 0 Specials still allows S00E02
    const matchSpecials = findNextEpisodeFileInTorrent(files, 0, 2, 2);
    assert.ok(matchSpecials);
    assert.equal(matchSpecials.fileIdx, 1);

    // Multi-season pack respects season folder & explicit SxxExx
    const multiSeasonFiles = [
        { path: "Season 1/02 - Title.mkv", name: "02 - Title.mkv", length: 400_000_000 },
        { path: "Season 2/02 - Title.mkv", name: "02 - Title.mkv", length: 400_000_000 },
        { path: "Season 2/Show S02E02-E03.mkv", name: "Show S02E02-E03.mkv", length: 900_000_000 },
    ];
    const s2Match = findNextEpisodeFileInTorrent(multiSeasonFiles, 2, 2, -1);
    assert.ok(s2Match);
    assert.equal(s2Match.fileIdx, 1, "Should prefer single-episode file over multi-episode combined file in Season 2");
});

// ---------- Risk #10: AudioMode S/PDIF passthrough + channel-layout plans ----------
test("Risk #10: AudioMode guards S/PDIF passthrough and distinguishes surround vs stereo", () => {
    // S/PDIF passthrough must NOT inject lavfi filters
    const spdifNight = buildAudioModeFilterPlan("night", { format: "spdif-ac3", channels: "5.1", "channel-count": 6 });
    assert.equal(spdifNight.filterSpec, null);
    assert.equal(spdifNight.detail, "Passthrough active");

    const spdifDialogue = buildAudioModeFilterPlan("dialogue", { format: "spdif-dts", channels: "5.1(side)", "channel-count": 6 });
    assert.equal(spdifDialogue.filterSpec, null);
    assert.equal(spdifDialogue.detail, "Passthrough active");

    // 5.1 surround -> stereo pan with boosted center channel
    const surround = buildAudioModeFilterPlan("dialogue", { format: "floatp", channels: "5.1(side)", "hr-channels": "5.1(side)", "channel-count": 6 });
    assert.equal(surround.isSurroundDownmix, true);
    assert.ok(surround.filterSpec.startsWith(`@${AUDIO_MODE_FILTER_LABEL}:lavfi=[pan=stereo|FL<1.2*FC`));
    assert.match(surround.detail, /5\.1/);

    // Stereo source -> NEVER pan, uses safe dynamic norm + vocal clarity
    const stereo = buildAudioModeFilterPlan("dialogue", { format: "floatp", channels: "stereo", "channel-count": 2 });
    assert.equal(stereo.isSurroundDownmix, false);
    assert.ok(!stereo.filterSpec.includes("pan=stereo"));
    assert.ok(stereo.filterSpec.includes("dynaudnorm"));

    // Off mode -> null filterSpec (leaves user mpv.conf untouched)
    const off = buildAudioModeFilterPlan("off", { format: "floatp", channels: "5.1", "channel-count": 6 });
    assert.equal(off.filterSpec, null);
    assert.equal(off.detail, null);
});

// ---------- Risk #11 & #12: SubtitleFont sanitization & SubtitleSync anchor edge math ----------
test("Risk #11 & #12: SubtitleFont sanitizes control chars & SubtitleSync calculates line start vs line end accurately", () => {
    assert.equal(sanitizeSubFont("  Segoe UI  "), "Segoe UI");
    assert.equal(sanitizeSubFont("Arial\nInjected"), null);
    assert.equal(sanitizeSubFont(""), null);
    assert.equal(formatCssFontFamily('My "Quoted" Font'), "");
    assert.match(formatCssFontFamily("Segoe UI"), /"Segoe UI", sans-serif/);
    assert.deepEqual(normalizeSystemFontList(["Segoe UI", "Arial", "arial", "@VertFont", "  "]), ["Arial", "Segoe UI"]);

    const cues = parseSubtitleText("1\n00:00:10,000 --> 00:00:12,500\nHello there\n");
    assert.equal(cues.length, 1);
    assert.equal(getCueAnchorTime(cues[0], "start"), 10);
    assert.equal(getCueAnchorTime(cues[0], "end"), 12.5);
    // Playback time is 13.5s: syncing to line start -> +3.5s; syncing to line end -> +1.0s
    assert.equal(calculateSyncedDelay(13.5, getCueAnchorTime(cues[0], "start")), 3.5);
    assert.equal(calculateSyncedDelay(13.5, getCueAnchorTime(cues[0], "end")), 1.0);

    const resEnd = filterCuesForPicker(cues, 13.5, 0, { windowSec: 60, anchorEdge: "end" });
    assert.equal(resEnd.items[0].resultingDelay, 1.0);
});

// ---------- Helper: load downloadController & preloadController in isolated temp Electron mock ----------
function loadControllersWithMockElectron(tempRoot) {
    const userDataDir = path.join(tempRoot, "userData");
    const downloadsDir = path.join(tempRoot, "downloads");
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.mkdirSync(downloadsDir, { recursive: true });

    const electronMock = {
        app: {
            getPath: (name) => (name === "downloads" ? downloadsDir : userDataDir),
        },
        ipcMain: { handle: () => {}, on: () => {} },
        BrowserWindow: { getAllWindows: () => [] },
        dialog: {},
        shell: {},
    };

    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") return electronMock;
        return origLoad.call(this, request, parent, isMain);
    };

    const toClear = [
        path.join(distDir, "utils/DownloadLibrary.js"),
        ...["Paths", "QueueFile", "Source", "Transfer", "Import"].map((m) => `controllers/downloads/download${m}.js`).map((m) => path.join(distDir, m)),
        path.join(distDir, "controllers/downloadController.js"),
        path.join(distDir, "controllers/preloadController.js"),
    ];
    for (const p of toClear) {
        try { delete require.cache[require.resolve(p)]; } catch {}
    }

    const DownloadLibrary = require(path.join(distDir, "utils/DownloadLibrary.js")).default;
    const { downloadController } = require(path.join(distDir, "controllers/downloadController.js"));
    const { preloadController } = require(path.join(distDir, "controllers/preloadController.js"));

    preloadController.init(userDataDir);

    const cleanup = () => {
        try { preloadController.destroy(); } catch {}
        try { DownloadLibrary.stop(); } catch {}
        Module._load = origLoad;
        for (const p of toClear) {
            try { delete require.cache[require.resolve(p)]; } catch {}
        }
        try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
    };

    return { DownloadLibrary, downloadController, preloadController, userDataDir, downloadsDir, cleanup };
}

async function waitUntil(fn, timeoutMs = 6000, intervalMs = 25) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const val = fn();
        if (val) return val;
        await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error("Timed out in waitUntil");
}

// ---------- Risks #1, #3, #5, #6, #8, #9: Full controller integration tests ----------
test("Risks #1, #3, #5, #6, #8, #9: Preload & Download controllers handle hijack, HTML errors, disk space, exit race, pause/resume race & locked cleanup", async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "preload-risks-test-"));
    const payload = Buffer.alloc(128 * 1024, 0x42);
    let nonRangeHits = 0;

    const server = http.createServer((req, res) => {
        const urlPath = (req.url || "/").split("?")[0];

        if (urlPath === "/ok.mp4") {
            const range = /^bytes=(\d+)-$/.exec(req.headers.range || "");
            if (range) {
                const start = Number(range[1]);
                const slice = payload.subarray(start);
                res.writeHead(206, {
                    "Content-Type": "video/mp4",
                    "Content-Length": slice.length,
                    "Content-Range": `bytes ${start}-${payload.length - 1}/${payload.length}`,
                });
                res.end(slice);
            } else {
                res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": payload.length });
                res.end(payload);
            }
            return;
        }

        if (urlPath === "/throttled.mp4") {
            const range = /^bytes=(\d+)-$/.exec(req.headers.range || "");
            const start = range ? Number(range[1]) : 0;
            const remaining = payload.subarray(start);
            res.writeHead(range ? 206 : 200, {
                "Content-Type": "video/mp4",
                "Content-Length": remaining.length,
                ...(range ? { "Content-Range": `bytes ${start}-${payload.length - 1}/${payload.length}` } : {}),
            });
            let offset = 0;
            const chunkSize = 8192;
            const iv = setInterval(() => {
                if (res.destroyed || res.writableEnded) {
                    clearInterval(iv);
                    return;
                }
                const next = remaining.subarray(offset, offset + chunkSize);
                if (next.length === 0) {
                    clearInterval(iv);
                    res.end();
                    return;
                }
                res.write(next);
                offset += next.length;
            }, 25);
            req.on("close", () => clearInterval(iv));
            return;
        }

        if (urlPath === "/non-range.mp4") {
            nonRangeHits++;
            res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": payload.length });
            let offset = 0;
            const iv = setInterval(() => {
                if (res.destroyed || res.writableEnded) { clearInterval(iv); return; }
                const next = payload.subarray(offset, offset + 4096);
                if (next.length === 0) { clearInterval(iv); res.end(); return; }
                res.write(next);
                offset += next.length;
            }, 20);
            req.on("close", () => clearInterval(iv));
            return;
        }

        if (urlPath === "/expired.mp4") {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end("<html><body>Your debrid link has expired</body></html>");
            return;
        }

        if (urlPath === "/huge.mp4") {
            res.writeHead(200, {
                "Content-Type": "video/mp4",
                "Content-Length": String(999_999_999_999_999),
            });
            res.write(Buffer.alloc(1024));
            return;
        }

        if (urlPath.startsWith("/slow-addon/stream/")) {
            setTimeout(() => {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ streams: [{ url: `http://127.0.0.1:${port}/ok.mp4`, name: "Test" }] }));
            }, 160);
            return;
        }

        res.writeHead(404);
        res.end();
    });

    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    const env = loadControllersWithMockElectron(tempRoot);

    try {
        await env.DownloadLibrary.serverUrl();
        env.preloadController.setPrefs({ enabled: true, mode: "preload", amount: "full", trigger: "percent:50", notifyReady: true });

        // --- Risk #1: Complete preload -> Next Episode instant local match -> manual stream switch must NOT hijack ---
        env.preloadController.updateActiveContext({ metaId: "tt100", type: "series", videoId: "tt100:1:1", seriesName: "Show" });
        const trig1 = await env.preloadController.triggerPreloadNext({
            metaId: "tt100",
            type: "series",
            seriesName: "Show",
            currentVideoId: "tt100:1:1",
            currentSeason: 1,
            currentEpisode: 1,
            nextVideo: { id: "tt100:1:2", season: 1, episode: 2, title: "Ep 2" },
            nextStreams: [{ url: `${base}/ok.mp4`, name: "Stream A" }],
        });
        assert.equal(trig1.started, true);
        await waitUntil(() => env.preloadController.getStatus().state === "ready");
        assert.equal(env.preloadController.getCacheInfo().count, 1);

        // Initial advance to Ep 2 with a freshly tokenized debrid URL matches via videoId fallback
        env.preloadController.setLoadHintVideoId("tt100:1:2");
        const firstMatch = env.preloadController.resolveLocalPlaybackForLoadfile("https://debrid.example/fresh-token/ep2.mp4");
        assert.ok(firstMatch, "Initial Next Episode advance should match preloaded local file");
        assert.equal(firstMatch.videoId, "tt100:1:2");
        env.preloadController.onLocalPlaybackStarted(firstMatch);

        // Now user switches to a DIFFERENT stream (Stream B) for the SAME Ep 2 -> MUST NOT hijack!
        env.preloadController.setLoadHintVideoId("tt100:1:2");
        const hijackCheck1 = env.preloadController.resolveLocalPlaybackForLoadfile("https://other-host.example/stream-b-4k.mkv");
        assert.equal(hijackCheck1, null, "Manual stream switch for same episode must NOT be hijacked by Priority 3 videoId match");
        env.preloadController.onPlaybackSwitchedToRemote("https://other-host.example/stream-b-4k.mkv");

        // Even after stopping and re-picking Stream B, it stays bypassed
        env.preloadController.onPlaybackStopped();
        env.preloadController.setLoadHintVideoId("tt100:1:2");
        assert.equal(env.preloadController.resolveLocalPlaybackForLoadfile("https://other-host.example/stream-b-4k.mkv"), null);

        // Picking the exact original Stream A still resolves locally via Priority 1!
        const exactMatch = env.preloadController.resolveLocalPlaybackForLoadfile(`${base}/ok.mp4`);
        assert.ok(exactMatch, "Exact sourceUrl (Priority 1) must still resolve locally");

        // --- Risk #9: Watched cleanup handles deletion cleanly without throwing ---
        env.preloadController.onLocalPlaybackStarted(exactMatch);
        env.preloadController.markVideoWatched("tt100:1:2");
        env.preloadController.onPlaybackEof();
        await waitUntil(() => env.preloadController.getCacheInfo().count === 0, 3000);

        // --- Risk #3: Expired HTML 200 OK page rejected as non-media ---
        env.preloadController.updateActiveContext({ metaId: "tt100", type: "series", videoId: "tt100:1:2", seriesName: "Show" });
        await env.preloadController.triggerPreloadNext({
            metaId: "tt100",
            type: "series",
            seriesName: "Show",
            currentVideoId: "tt100:1:2",
            currentSeason: 1,
            currentEpisode: 2,
            nextVideo: { id: "tt100:1:3", season: 1, episode: 3 },
            nextStreams: [{ url: `${base}/expired.mp4`, name: "Expired" }],
        });
        await waitUntil(() => env.preloadController.getStatus().state === "error");
        assert.match(env.preloadController.getStatus().reason || "", /non-media/i);
        assert.equal(env.preloadController.getCacheInfo().count, 0);

        // --- Risk #5: Huge Content-Length exceeding free disk space rejected immediately ---
        await env.preloadController.triggerPreloadNext({
            metaId: "tt100",
            type: "series",
            seriesName: "Show",
            currentVideoId: "tt100:1:2",
            currentSeason: 1,
            currentEpisode: 2,
            nextVideo: { id: "tt100:1:4", season: 1, episode: 4 },
            nextStreams: [{ url: `${base}/huge.mp4`, name: "Huge 1PB" }],
        });
        await waitUntil(() => env.preloadController.getStatus().state === "error");
        assert.match(env.preloadController.getStatus().reason || "", /disk space/i);

        // Also verify pre-enqueue expected videoSize check in preloadController
        const hugeHintRes = await env.preloadController.triggerPreloadNext({
            metaId: "tt100",
            type: "series",
            seriesName: "Show",
            currentVideoId: "tt100:1:2",
            currentSeason: 1,
            currentEpisode: 2,
            nextVideo: { id: "tt100:1:4b", season: 1, episode: 4 },
            nextStreams: [{ url: `${base}/ok.mp4`, name: "Huge Hint", behaviorHints: { videoSize: 999_999_999_999_999 } }],
        });
        assert.equal(hugeHintRes.started, false);
        assert.equal(hugeHintRes.status, "low-disk-space");

        // --- Risk #6: Leaving player while addon fetch is resolving aborts enqueue ---
        env.preloadController.updateActiveContext({ metaId: "tt100", type: "series", videoId: "tt100:1:4", seriesName: "Show" });
        const slowPromise = env.preloadController.triggerPreloadNext({
            metaId: "tt100",
            type: "series",
            seriesName: "Show",
            currentVideoId: "tt100:1:4",
            currentSeason: 1,
            currentEpisode: 4,
            addonTransportUrl: `${base}/slow-addon/manifest.json`,
            nextVideo: { id: "tt100:1:5", season: 1, episode: 5 },
        });
        await new Promise((r) => setTimeout(r, 40));
        env.preloadController.updateActiveContext(null); // user exited #/player!
        const slowRes = await slowPromise;
        assert.equal(slowRes.started, false);
        assert.equal(slowRes.status, "context-changed");
        assert.equal(env.downloadController.getActivePreloadJobs().length, 0);

        // --- Risk #8: Pause/resume mid-abort race in downloadController must NEVER strand job in "paused" ---
        env.preloadController.updateActiveContext({ metaId: "tt100", type: "series", videoId: "tt100:1:5", seriesName: "Show" });
        const raceTrig = await env.preloadController.triggerPreloadNext({
            metaId: "tt100",
            type: "series",
            seriesName: "Show",
            currentVideoId: "tt100:1:5",
            currentSeason: 1,
            currentEpisode: 5,
            nextVideo: { id: "tt100:1:6", season: 1, episode: 6 },
            nextStreams: [{ url: `${base}/throttled.mp4`, name: "Throttled" }],
        });
        assert.equal(raceTrig.started, true);
        await waitUntil(() => {
            const job = env.downloadController.getJobById("preload:tt100:1:6");
            return job && job.state === "progressing" && job.received >= 8192;
        });

        // Fire pause AND resume synchronously in the SAME tick while abort is still unwinding!
        env.downloadController.pausePreloadDownloads();
        env.downloadController.resumePreloadDownloads();

        // Job MUST recover automatically via Range resume and complete 100% with intact bytes!
        await waitUntil(() => env.preloadController.getStatus().state === "ready" && env.preloadController.getStatus().videoId === "tt100:1:6", 6000);
        assert.equal(env.preloadController.getCacheInfo().totalBytes, payload.length);

        // --- Risk #3b: Non-Range server restart loop cap on repeated buffering pauses ---
        const [nonRangeRes] = env.downloadController.enqueueRequests([{
            id: "preload:nonrange",
            name: "NonRange",
            source: { url: `${base}/non-range.mp4` },
            relativePath: "nonrange_ep",
            folder: path.join(env.userDataDir, "preload-cache"),
            isPreload: true,
            preloadMode: "preload",
            skipLibraryAdd: true,
            minFreeHeadroomBytes: 0,
        }]);
        assert.equal(nonRangeRes.success, true);

        // Interrupt 3 times; on the 3rd non-Range 200 OK restart, it must fail cleanly instead of looping forever
        for (let i = 0; i < 3; i++) {
            await waitUntil(() => {
                const j = env.downloadController.getJobById("preload:nonrange");
                return j && (j.state === "failed" || (j.state === "progressing" && j.received >= 4096));
            }, 4000);
            const cur = env.downloadController.getJobById("preload:nonrange");
            if (cur.state === "failed") break;
            env.downloadController.pausePreloadDownloads();
            await waitUntil(() => env.downloadController.getJobById("preload:nonrange")?.state === "paused", 2000);
            env.downloadController.resumePreloadDownloads();
        }
        await waitUntil(() => env.downloadController.getJobById("preload:nonrange")?.state === "failed", 4000);
        assert.match(env.downloadController.getJobById("preload:nonrange").error || "", /resumable|range/i);
        assert.ok(nonRangeHits >= 4);
    } finally {
        server.close();
        env.cleanup();
    }
});
