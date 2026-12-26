const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const distDir = path.resolve(__dirname, "../../dist");

const { repairUtf8Mojibake, extractSubs5Info } = require(path.join(distDir, "utils/SubtitleEncodingFix.js"));
const { parseSubtitleText, calculateSyncedDelay } = require(path.join(distDir, "utils/SubtitleSync.js"));
const { parseEpisodeFromVideoId, formatEpisodeCode, shouldTriggerPreload } = require(path.join(distDir, "utils/NextEpisodeMatcher.js"));
const { getNextAudioMode, parseAudioMode, buildAudioModeFilterPlan } = require(path.join(distDir, "utils/AudioMode.js"));
const { isAllowedMpvCommandName, isAllowedMpvSetPropertyName } = require(path.join(distDir, "utils/mpvSecurity.js"));

test("SubtitleEncodingFix repairs UTF-8-as-CP1252 mojibake without touching clean UTF-8", () => {
    const clean = "Café — ¿Qué tal? 日本語";
    assert.equal(repairUtf8Mojibake(clean), clean);

    const broken = "CafÃ© â€” hello";
    assert.equal(repairUtf8Mojibake(broken), "Café — hello");

    const info = extractSubs5Info("https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/12345");
    assert.ok(info);
    assert.equal(info.isLocalVtt, false);
    assert.equal(info.rawSubs5Url, "https://subs5.strem.io/en/download/src-api/file/12345");
});

test("SubtitleSync parses SRT/VTT cues and computes sync delay", () => {
    const srt = "1\n00:00:10,000 --> 00:00:12,500\nHello world\n\n2\n00:00:15,000 --> 00:00:18,000\nSecond line\n";
    const cues = parseSubtitleText(srt);
    assert.equal(cues.length, 2);
    assert.equal(cues[0].start, 10);
    assert.equal(cues[0].end, 12.5);
    assert.equal(cues[0].text, "Hello world");

    // Cue originally at 10s, spoken at 13s -> delay should be +3s
    const delay = calculateSyncedDelay(13, cues[0].start);
    assert.equal(delay, 3);
});

test("NextEpisodeMatcher parses episode IDs and evaluates trigger thresholds", () => {
    assert.deepEqual(parseEpisodeFromVideoId("tt0903747:2:5"), { season: 2, episode: 5 });
    assert.equal(formatEpisodeCode(2, 5), "S02E05");
    assert.equal(shouldTriggerPreload(750, 1000, "percent:70"), true);
    assert.equal(shouldTriggerPreload(600, 1000, "percent:70"), false);
    assert.equal(shouldTriggerPreload(850, 1000, "remaining:5"), true);
});

test("AudioMode cycles modes and builds MPV filter plans", () => {
    assert.equal(parseAudioMode("night"), "night");
    assert.equal(parseAudioMode("bogus"), "off");
    assert.equal(getNextAudioMode("off"), "night");
    assert.equal(getNextAudioMode("night"), "dialogue");
    assert.equal(getNextAudioMode("dialogue"), "off");

    const plan = buildAudioModeFilterPlan("night", "stereo");
    assert.ok(plan.filterSpec && plan.filterSpec.length > 0);
});

test("mpvSecurity enforces command and property allowlists", () => {
    assert.equal(isAllowedMpvCommandName("seek"), true);
    assert.equal(isAllowedMpvCommandName("run"), false);
    assert.equal(isAllowedMpvSetPropertyName("volume"), true);
    assert.equal(isAllowedMpvSetPropertyName("script-opts"), false);
});
