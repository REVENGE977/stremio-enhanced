const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const distDir = path.resolve(__dirname, "../../dist");

const { repairUtf8Mojibake, extractSubs5Info } = require(path.join(distDir, "utils/SubtitleEncodingFix.js"));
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

test("mpvSecurity enforces command and property allowlists", () => {
    assert.equal(isAllowedMpvCommandName("seek"), true);
    assert.equal(isAllowedMpvCommandName("run"), false);
    assert.equal(isAllowedMpvSetPropertyName("volume"), true);
    assert.equal(isAllowedMpvSetPropertyName("script-opts"), false);
});
