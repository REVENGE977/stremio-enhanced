/**
 * Checks that the Themes and Plugins settings follow their folders while they're open.
 *
 * Uses temporary app data folders, so your real themes and plugins are never touched.
 *
 * Usage:
 *   npm run dist && npm run test:e2e:mod-folders
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { launchApp, waitForStremioReady, waitFor, runStep, sleep, useTemporaryAppData } = require("./harness");

const { appData, plugins, themes, remove } = useTemporaryAppData();

const mod = (name, version = "1.0.0") =>
    `/**\n * @name ${name}\n * @description Test\n * @updateUrl none\n * @version ${version}\n * @author Test\n */\n`;

async function main() {
    fs.writeFileSync(path.join(plugins, "b.plugin.js"), mod("B"));

    const { api, close } = await launchApp();
    const evaluate = async (code) => (await api("POST", "/eval", { code })).result;
    const cards = (list) => evaluate(`Array.from(document.querySelectorAll('#enhanced-${list}-list > [name$="-box"]'))
        .map((c) => c.querySelector('.enhanced-mod-name').textContent + ' ' + c.querySelector('.enhanced-mod-version').textContent)`);
    const expectCards = async (list, expected) => {
        let last;
        await waitFor(async () => {
            last = await cards(list);
            return JSON.stringify(last) === JSON.stringify(expected);
        }, `${list} to be ${JSON.stringify(expected)}`, 8000).catch((err) => {
            throw new Error(`${err.message}, got ${JSON.stringify(last)}`);
        });
    };

    try {
        await waitForStremioReady(api);

        await runStep("1. Lists the installed mods when the settings open", async () => {
            await api("POST", "/navigate", { hash: "#/settings/enhanced/plugins" });
            await expectCards("plugins", ["B 1.0.0"]);
            await expectCards("themes", []);
            await evaluate(`document.getElementById('enhanced').dataset.testMarker = 'same'; true`);
        });

        await runStep("2. Shows new plugins and themes, in order and once", async () => {
            fs.writeFileSync(path.join(plugins, "a.plugin.js"), mod("A"));
            fs.writeFileSync(path.join(appData, "moved.js"), mod("C"));
            fs.renameSync(path.join(appData, "moved.js"), path.join(plugins, "c.plugin.js"));
            fs.writeFileSync(path.join(themes, "t.theme.css"), mod("T"));
            fs.writeFileSync(path.join(plugins, "notes.txt"), "not a plugin");
            await expectCards("plugins", ["A 1.0.0", "B 1.0.0", "C 1.0.0"]);
            await expectCards("themes", ["T 1.0.0"]);
        });

        await runStep("3. A plugin that was just added can be turned on", async () => {
            const state = await evaluate(`(() => {
                document.querySelector('.plugin[name="c.plugin.js"]').click();
                return [Boolean(document.querySelector('script[id="c.plugin.js"]')), localStorage.getItem('enabledPlugins')];
            })()`);
            assert.deepEqual(state, [true, '["c.plugin.js"]']);
        });

        await runStep("4. A half-written file shows up once it's complete", async () => {
            const file = path.join(plugins, "d.plugin.js");
            fs.writeFileSync(file, mod("D").slice(0, 30));
            await sleep(1000);
            assert.equal((await cards("plugins")).length, 3);
            fs.writeFileSync(file, mod("D"));
            await expectCards("plugins", ["A 1.0.0", "B 1.0.0", "C 1.0.0", "D 1.0.0"]);
        });

        await runStep("5. Follows changed and removed files, and keeps the toggle", async () => {
            fs.writeFileSync(path.join(plugins, "c.plugin.js"), mod("C", "2.0.0"));
            fs.unlinkSync(path.join(plugins, "a.plugin.js"));
            fs.unlinkSync(path.join(themes, "t.theme.css"));
            await expectCards("plugins", ["B 1.0.0", "C 2.0.0", "D 1.0.0"]);
            await expectCards("themes", []);
            assert.equal(await evaluate(`document.querySelector('.plugin[name="c.plugin.js"]').getAttribute('aria-checked')`), "true");
        });

        await runStep("6. Works again after the folder is deleted and recreated", async () => {
            fs.rmSync(themes, { recursive: true, force: true });
            await sleep(1000);
            fs.mkdirSync(themes, { recursive: true });
            fs.writeFileSync(path.join(themes, "u.theme.css"), mod("U"));
            await evaluate(`window.dispatchEvent(new Event('focus')); true`);
            await expectCards("themes", ["U 1.0.0"]);
            fs.writeFileSync(path.join(themes, "v.theme.css"), mod("V"));
            await expectCards("themes", ["U 1.0.0", "V 1.0.0"]);
        });

        await runStep("7. None of that rebuilt the settings page", async () => {
            assert.equal(await evaluate(`document.getElementById('enhanced').dataset.testMarker`), "same");
        });

        await runStep("8. Still works after leaving the settings and after a reload", async () => {
            await api("POST", "/navigate", { hash: "#/" });
            await sleep(1000);
            fs.writeFileSync(path.join(plugins, "e.plugin.js"), mod("E"));
            await api("POST", "/navigate", { hash: "#/settings/enhanced/plugins" });
            await expectCards("plugins", ["B 1.0.0", "C 2.0.0", "D 1.0.0", "E 1.0.0"]);

            await evaluate(`setTimeout(() => location.reload(), 50); true`);
            await sleep(1500);
            await waitForStremioReady(api);
            await expectCards("plugins", ["B 1.0.0", "C 2.0.0", "D 1.0.0", "E 1.0.0"]);
            fs.unlinkSync(path.join(plugins, "e.plugin.js"));
            await expectCards("plugins", ["B 1.0.0", "C 2.0.0", "D 1.0.0"]);
        });
    } finally {
        await close();
        remove();
    }
}

main().then(() => process.exit(0), (err) => {
    console.error("\n[E2E] FAILED:", err);
    process.exit(1);
});
