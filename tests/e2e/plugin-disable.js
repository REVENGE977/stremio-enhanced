/**
 * Checks that turning a plugin off undoes what it did, without a reload.
 *
 * Uses temporary app data folders, so your real plugins are never touched.
 *
 * Usage:
 *   npm run dist && npm run test:e2e:plugin-disable
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { launchApp, waitForStremioReady, waitFor, runStep, sleep, useTemporaryAppData } = require("./harness");

const { plugins, remove } = useTemporaryAppData();

const header = (name) => `/**\n * @name ${name}\n * @description Test\n * @updateUrl none\n * @version 1.0.0\n * @author Test\n */\n`;

/** Does a bit of everything. `window.testLog` belongs to the test, and counts what still runs. */
const BUSY = header("Busy") + `
(async () => {
    if (window.__busyLoaded) return;
    window.__busyLoaded = true;
    window.busyInstance = { hello: 1 };
    const log = (name) => { window.testLog[name] = (window.testLog[name] || 0) + 1; };
    const el = (id) => document.getElementById(id);
    log('start');

    setInterval(() => log('interval'), 20);
    const loop = () => { log('frame'); requestAnimationFrame(loop); };
    loop();
    window.addEventListener('test-event', () => log('listener'));
    document.body.addEventListener('test-event', () => log('capture'), true);
    window.onresize = () => log('onresize');
    new MutationObserver(() => log('observer')).observe(el('page-box'), { attributes: true, childList: true, subtree: true });

    const style = document.createElement('style');
    style.id = 'busy-style';
    document.head.appendChild(style);
    el('page-box').insertAdjacentHTML('beforeend', '<b class="busy-html">x</b>');
    el('page-box').append('busy text');

    const wrapper = document.createElement('div');
    wrapper.id = 'busy-wrapper';
    el('page-box').prepend(wrapper);
    wrapper.appendChild(el('page-b'));
    el('page-c').remove();
    el('page-text').textContent = 'changed';

    el('page-a').classList.add('busy');
    el('page-a').classList.remove('original');
    el('page-a').style.display = 'none';
    el('page-a').style.setProperty('color', 'red', 'important');
    el('page-a').dataset.busyBound = '1';
    el('page-a').setAttribute('title', 'busy');
    document.documentElement.classList.add('busy-root');

    const originalFetch = window.fetch;
    window.fetch = function (...args) { log('fetch'); return originalFetch.apply(this, args); };
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (...args) { log('xhr'); return originalOpen.apply(this, args); };
    history.__busyPatched = true;
    const originalPush = history.pushState;
    history.pushState = function (...args) { log('push'); return originalPush.apply(this, args); };

    StremioEnhancedAPI.onDisable(() => log('onDisable'));
    StremioEnhancedAPI.onSettingsSaved(() => log('settings'));
    await StremioEnhancedAPI.registerSettings([{ key: 'a', type: 'toggle', label: 'A' }]);

    // Still tracked after an await, and stopped if the plugin is turned off in the meantime.
    window.addEventListener('test-event', () => log('late listener'));
    el('page-a').classList.add('busy-late');
    await window.testGate;
    log('after gate');
    const late = document.createElement('p');
    late.id = 'busy-late-node';
    document.body.appendChild(late);
    el('page-a').classList.add('busy-after');
    window.addEventListener('test-event', () => log('after listener'));
    setInterval(() => log('after interval'), 20);
})();
`;

const REPLACES_CONTENT = header("Replaces content") + `document.getElementById('page-list').innerHTML = '<u>gone</u>';`;

const PAGE = `<div id="page-a" class="keep original" style="color: blue;"></div><div id="page-b"></div><div id="page-c"></div><div id="page-d"></div><p id="page-text">before</p>`;

async function main() {
    fs.writeFileSync(path.join(plugins, "busy.plugin.js"), BUSY);
    fs.writeFileSync(path.join(plugins, "content.plugin.js"), REPLACES_CONTENT);

    const { api, close } = await launchApp();
    const evaluate = async (code) => (await api("POST", "/eval", { code })).result;
    const toggle = (name) => evaluate(`document.querySelector('.plugin[name="${name}.plugin.js"]').click(); true`);
    const snapshot = () => evaluate(`({
        box: document.getElementById('page-box').outerHTML,
        rootClass: document.documentElement.className,
        styles: document.querySelectorAll('#busy-style').length,
        globals: ['__busyLoaded', 'busyInstance'].filter((key) => key in window),
        history: '__busyPatched' in history,
        restored: window.fetch === window.testOriginals.fetch && XMLHttpRequest.prototype.open === window.testOriginals.open
            && history.pushState === window.testOriginals.push && window.onresize === null,
    })`);
    /** What runs during a moment in which everything is triggered. */
    const activity = async () => {
        await evaluate(`window.testLog = {};
            document.body.dispatchEvent(new CustomEvent('test-event', { bubbles: true }));
            window.dispatchEvent(new Event('resize'));
            document.getElementById('page-d').setAttribute('data-x', Math.random());
            document.getElementById('page-d').removeAttribute('data-x');
            fetch('data:,x'); new XMLHttpRequest().open('GET', 'data:,x'); true`);
        await sleep(300);
        return (await evaluate(`Object.keys(window.testLog).sort()`)) ;
    };
    const warning = () => evaluate(`Boolean(document.getElementById('plugin-reload-warning'))`);

    try {
        await waitForStremioReady(api);
        await api("POST", "/navigate", { hash: "#/settings/enhanced/plugins" });
        await waitFor(() => evaluate(`document.querySelectorAll('.plugin').length === 2`), "the plugins to be listed");
        await evaluate(`
            window.testLog = {};
            window.testGate = new Promise((resolve) => { window.openTestGate = resolve; });
            window.testOriginals = { fetch: window.fetch, open: XMLHttpRequest.prototype.open, push: history.pushState };
            const box = document.createElement('div');
            box.id = 'page-box';
            box.innerHTML = ${JSON.stringify(PAGE)};
            document.body.appendChild(box);
            const list = document.createElement('div');
            list.id = 'page-list';
            list.innerHTML = '<i>1</i><i>2</i>';
            document.body.appendChild(list);
            window.addEventListener('test-event', () => { window.testLog.page = 1; });
            true`);

        const before = await snapshot();
        const gear = () => evaluate(`document.getElementById('busy.plugin.js-settings').style.display`);

        const checkRunning = async () => {
            await toggle("busy");
            await waitFor(async () => (await gear()) === "flex", "the plugin's settings button");
            const during = await snapshot();
            assert.notEqual(during.box, before.box);
            assert.match(during.rootClass, /busy-root/);
            assert.equal(during.restored, false);
            assert.deepEqual(await activity(), [
                "capture", "fetch", "frame", "interval", "late listener", "listener", "observer", "onresize", "page", "xhr",
            ]);
        };
        const checkStopped = async () => {
            await evaluate(`window.testLog = {}; true`);
            await toggle("busy");
            assert.equal(await evaluate(`window.testLog.onDisable`), 1);
            assert.deepEqual(await snapshot(), before);
            assert.deepEqual(await activity(), ["page"]);
            assert.equal(await gear(), "none");
            assert.equal(await warning(), false);
        };

        await runStep("1. The plugin runs and changes the page", checkRunning);
        await runStep("2. Turning it off undoes all of it, without a reload message", checkStopped);
        await runStep("3. It can be turned on and off again", async () => {
            await checkRunning();
            await checkStopped();
        });
        await runStep("4. Code that was still waiting can't change the page anymore", async () => {
            await evaluate(`window.testLog = {}; window.openTestGate(); true`);
            await sleep(200);
            assert.equal(await evaluate(`window.testLog['after gate']`), 2);
            assert.deepEqual(await activity(), ["page"]);
            assert.deepEqual(await snapshot(), before);
            assert.equal(await evaluate(`Boolean(document.getElementById('busy-late-node'))`), false);
        });
        await runStep("5. Still asks for a reload when something can't be undone", async () => {
            await toggle("content");
            await toggle("content");
            assert.equal(await warning(), true);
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
