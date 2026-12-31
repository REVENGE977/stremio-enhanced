const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");

const originalLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === "electron") {
        return { ipcRenderer: { on() {}, invoke: async () => null }, shell: {}, webFrame: {}, app: undefined };
    }
    return originalLoad.call(this, request, ...rest);
};
const { renderPatchNotesMarkdown } = require(path.resolve(__dirname, "../../dist/preload/ui/settings/updatesSettings.js"));
Module._load = originalLoad;

test("release notes show earlier previews in collapsible sections", () => {
    const html = renderPatchNotesMarkdown("- New\n\n<details>\n<summary>v1.5.0-preview.1</summary>\n\n### Fixed\n- **Old**\n\n</details>\n");
    assert.match(html, /<details><summary>v1\.5\.0-preview\.1<\/summary>\s*<h3>Fixed<\/h3>[\s\S]*<strong>Old<\/strong>[\s\S]*<\/details>/);
    assert.doesNotMatch(html, /&lt;/);
});

test("release notes can't contain any other HTML", () => {
    for (const markdown of [
        "<script>alert(1)</script>",
        "<img src=x onerror=alert(1)>",
        "text <b onclick=alert(1)>bold</b>",
        "<details ontoggle=alert(1) open>\n<summary>x</summary>",
        "<details>\n<summary><img src=x onerror=alert(1)></summary>",
        "<details>\n<summary>x</summary>\n<script>alert(1)</script>",
        "</details><script>alert(1)</script>",
    ]) {
        const html = renderPatchNotesMarkdown(markdown);
        assert.doesNotMatch(html, /<(?:script|img|b|details|summary)\b/, markdown);
    }
});
