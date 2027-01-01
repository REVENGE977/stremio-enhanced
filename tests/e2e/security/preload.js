/** The checks of `security.js`. They run next to the app's own preload script, so they can use its modules. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { contextBridge, ipcRenderer } = require("electron");

const dist = path.resolve(__dirname, "../../../dist");
const load = (file) => require(path.join(dist, file));

localStorage.setItem("enhanced_controller_config", JSON.stringify({ enabled: true, ignoreUnfocused: false }));
localStorage.setItem("externalPlayer", "vlc");

load("preload/app");
const { ENHANCED_API, IPC_CHANNELS } = load("constants");
const Properties = load("core/Properties").default;
const { modController } = load("preload/ui/mod/modController");
const { settingsBuilder } = load("preload/ui/settings/settingsBuilder");
const { getDefaultThemeTemplate } = load("components/default-theme/defaultTheme");
const { createButton, createSelect, createToggle } = load("components/ui-controls/uiControls");
const { createMarketplaceCard } = load("components/marketplace-item/marketplaceItem");
const { showRichAlert } = load("components/alert-modal/alertModal");
const { showPromptModal } = load("components/prompt-modal/promptModal");
const { checkExternalPlayer } = load("preload/ui/externalPlayerInterceptor");
const { setShaderControlsState } = load("preload/ui/player/shaderControls");

/** Runs code in the page's world, like a plugin. */
const inPage = (func, ...args) => contextBridge.executeInMainWorld({ func, args });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const calls = (channel) => ipcRenderer.invoke("test:calls", channel);
const log = (text) => ipcRenderer.send("test:log", text);

async function mouseClick(element) {
    element.scrollIntoView({ block: "center" });
    const { left, top, width, height } = element.getBoundingClientRect();
    const at = { x: Math.round(left + width / 2), y: Math.round(top + height / 2), button: "left", clickCount: 1 };
    await ipcRenderer.invoke("test:input", [{ type: "mouseMove", ...at }, { type: "mouseDown", ...at }, { type: "mouseUp", ...at }]);
    await sleep(100);
}

async function pressEnter(element) {
    element.focus();
    await ipcRenderer.invoke("test:input", [
        { type: "keyDown", keyCode: "Enter" },
        { type: "char", keyCode: "\r" },
        { type: "keyUp", keyCode: "Enter" },
    ]);
    await sleep(100);
}

const BUTTONS = ["a", "b", "x", "y", "lb", "rb", "lt", "rt", "select", "start", "l3", "r3", "dpup", "dpdown", "dpleft", "dpright"];

/** Presses a controller button. The events are the same as the ones from the main process. */
async function pad(button) {
    for (const value of [1, 0]) {
        const buttons = Object.fromEntries(BUTTONS.map((name) => [name, name === button ? value : 0]));
        ipcRenderer.emit(IPC_CHANNELS.CONTROLLER_EVENT, {}, {
            type: "state", id: "pad", buttons, axes: { lx: 0, ly: 0, rx: 0, ry: 0 }, focused: true,
        });
        await sleep(60);
    }
}

async function padConfirm(element) {
    element.focus();
    assert.equal(document.activeElement, element, "the element can be focused");
    await pad("a");
}

const plugin = (name, code) => fs.writeFileSync(
    path.join(Properties.pluginsPath, `${name}.plugin.js`),
    `/**\n * @name ${name}\n * @description Test\n * @updateUrl none\n * @version 1.0.0\n * @author Test\n */\n${code}`
);
const readConfig = (name) => {
    const file = path.join(Properties.pluginsPath, `${name}.plugin.json`);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
};
const META = { name: "Test", description: "Test", version: "1.0.0", author: "Test", updateUrl: "none" };

/**
 * Tries to get the tokens that are in the script of the next plugin that starts, in every way that code in the page can,
 * and uses each one it finds.
 */
const THIEF = `
    const stolen = window.stolen = [];
    const tried = new Set();
    let busy = false;
    const scan = (...values) => {
        if (busy) return;
        busy = true;
        for (const value of values) {
            for (const token of String(value ?? '').match(/[0-9a-f]{48}/g) ?? []) {
                if (tried.has(token)) continue;
                tried.add(token);
                if (window.__stremioEnhancedClaimPluginApi(token)) stolen.push('claim');
                try { window.__stremioEnhancedPlugins.start(token); stolen.push('start'); } catch { /* used already */ }
            }
        }
        busy = false;
    };
    const scanPage = () => scan(document.currentScript?.textContent, ...Array.from(document.scripts, (script) => script.textContent));

    new MutationObserver((records) => {
        for (const { addedNodes, removedNodes, target, oldValue } of records) {
            scan(target.textContent, oldValue, ...Array.from([...addedNodes, ...removedNodes], (node) => node.textContent));
        }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true });

    let spying = false;
    const mapValues = Map.prototype.values;
    const spy = (target, name) => {
        const descriptor = Object.getOwnPropertyDescriptor(target, name);
        const key = 'value' in descriptor ? 'value' : 'get';
        const original = descriptor[key];
        const apply = Reflect.apply;
        Object.defineProperty(target, name, { ...descriptor, [key]: function (...args) {
            window.spied = (window.spied ?? 0) + 1;
            if (!spying) {
                spying = true;
                // The runtime's map of running plugins is the only one with these
                if (this instanceof Map && [...mapValues.call(this)].some((value) => value?.disableCallbacks)) window.sawScopes = true;
                scan(...args.map((arg) => typeof arg === 'string' ? arg : ''));
                scanPage();
                spying = false;
            }
            return apply(original, this, args);
        } });
    };
    for (const name of ['get', 'set', 'has', 'delete', 'values', 'size']) spy(Map.prototype, name);
    spy(Document.prototype, 'currentScript');
    for (const name of ['getSetting', 'getSettings', 'saveSetting', 'token', 'id']) {
        Object.defineProperty(Object.prototype, name, { configurable: true, get() { return undefined; }, set(value) {
            if (typeof value === 'function' && name !== 'id') stolen.push('setter');
            Object.defineProperty(this, name, { value, writable: true, enumerable: true, configurable: true });
        } });
    }
    const observer = setInterval(scanPage, 1);
    StremioEnhancedAPI.onDisable(() => clearInterval(observer));
`;

const steps = {
    async "A plugin starts and stops right away, and gets its own settings"() {
        plugin("one", `window.one = StremioEnhancedAPI; window.oneLoaded = true;`);
        assert.equal(modController.loadPlugin("one.plugin.js"), true);
        assert.equal(inPage(() => window.oneLoaded), true, "it has run when loadPlugin returns");
        assert.ok(document.querySelector('script[id="one.plugin.js"]'));
        assert.deepEqual(JSON.parse(localStorage.getItem("enabledPlugins")), ["one.plugin.js"]);

        await inPage(() => window.one.saveSetting("token", "secret"));
        assert.equal(await inPage(() => window.one.getSetting("token")), "secret");
        await inPage(() => window.one.saveDataSetting("list", [1]));
        assert.deepEqual(await inPage(() => window.one.getDataSettings()), { list: [1] });
        assert.deepEqual([readConfig("one"), readConfig("one-data")], [{ token: "secret" }, { list: [1] }]);

        modController.unloadPlugin("one.plugin.js");
        assert.equal(inPage(() => "oneLoaded" in window), false, "it's undone when unloadPlugin returns");
        assert.equal(document.getElementById("plugin-reload-warning"), null);
        assert.deepEqual(JSON.parse(localStorage.getItem("enabledPlugins")), []);
    },

    async "A plugin with a syntax error is not left half started"() {
        plugin("broken", `this is not JavaScript`);
        assert.equal(modController.loadPlugin("broken.plugin.js"), false);
        assert.equal(document.getElementById("broken.plugin.js"), null);
        assert.deepEqual(JSON.parse(localStorage.getItem("enabledPlugins")), []);
        plugin("broken", `window.fixed = true;`);
        assert.equal(modController.loadPlugin("broken.plugin.js"), true, "it can start once it's fixed");
        modController.unloadPlugin("broken.plugin.js");
    },

    async "A plugin that another one keeps from starting isn't marked as running"() {
        plugin("blocker", `const { get } = Object.getOwnPropertyDescriptor(Document.prototype, 'currentScript');
            Object.defineProperty(Document.prototype, 'currentScript', { configurable: true, get() { throw new Error('blocked'); } });
            window.unblock = () => { Object.defineProperty(Document.prototype, 'currentScript', { configurable: true, get }); };`);
        assert.equal(modController.loadPlugin("blocker.plugin.js"), true);
        assert.equal(modController.loadPlugin("one.plugin.js"), false);
        assert.deepEqual(JSON.parse(localStorage.getItem("enabledPlugins")), ["blocker.plugin.js"]);
        inPage(() => window.unblock());
        assert.equal(modController.loadPlugin("one.plugin.js"), true);
        modController.unloadPlugin("one.plugin.js");
        modController.unloadPlugin("blocker.plugin.js");
    },

    async "A plugin can't take the API of the next one"() {
        plugin("thief", THIEF);
        plugin("victim", `window.victimWorks = StremioEnhancedAPI.saveSetting('login', 'mine').then(() => StremioEnhancedAPI.getSettings()); window.victimTimer = setInterval(() => { window.ticks = (window.ticks ?? 0) + 1; }, 5);`);
        assert.equal(modController.loadPlugin("thief.plugin.js"), true);
        assert.equal(modController.loadPlugin("victim.plugin.js"), true);
        assert.deepEqual(await inPage(() => window.victimWorks), { login: "mine" });
        await sleep(100);
        assert.ok(inPage(() => window.spied) > 0, "the thief's functions were called");
        assert.deepEqual(inPage(() => window.stolen), []);
        assert.notEqual(inPage(() => window.sawScopes), true, "the runtime's own map stays private");

        const names = inPage(() => Object.keys(window.__stremioEnhancedPlugins));
        assert.deepEqual(names, ["start"], "a plugin can't turn others off");
        modController.unloadPlugin("victim.plugin.js");
        const ticks = inPage(() => window.ticks);
        await sleep(50);
        assert.equal(inPage(() => window.ticks), ticks, "the victim can still be turned off");
        modController.unloadPlugin("thief.plugin.js");
        inPage(() => { for (const name of ["getSetting", "getSettings", "saveSetting", "token", "id"]) delete Object.prototype[name]; });
    },

    async "The shared API reaches data files, but not the settings of plugins"() {
        plugin("private", "");
        fs.writeFileSync(path.join(Properties.pluginsPath, "private.plugin.json"), `{"token":"secret"}`);
        const read = (name) => inPage((n) => window.StremioEnhancedAPI.getSettings(n).then((value) => value, () => "refused"), name);
        const save = (name) => inPage((n) => window.StremioEnhancedAPI.saveSetting(n, "k", 1), name);
        for (const name of ["private", "../plugins/private", "../plugins/private-data", null]) {
            assert.equal(await read(name), "refused", `reading ${name}`);
            assert.equal(await save(name), false, `saving ${name}`);
        }
        assert.equal(await save("missing-data"), false, "the plugin has to be installed");
        assert.deepEqual(readConfig("private"), { token: "secret" });
        const exposed = inPage(() => ["registerSettings", "clearRegisteredSettings", "getSetting"].filter((name) => name in window.StremioEnhancedAPI));
        assert.deepEqual(exposed, []);

        // A plugin that names its own data file, and registers its settings more than once
        plugin("stats", `
            const FILE = document.currentScript.id.replace(/\\.plugin\\.js$/, '') + '-data';
            window.stats = (async () => {
                const first = await window.StremioEnhancedAPI.getSettings(FILE);
                await window.StremioEnhancedAPI.saveSetting(FILE, 'days', [1]);
                for (const key of ['old', 'new']) await StremioEnhancedAPI.registerSettings([{ key, type: 'toggle', label: key }]);
                return [first, await window.StremioEnhancedAPI.getSettings(FILE), await StremioEnhancedAPI.getDataSettings()];
            })();`);
        assert.equal(modController.loadPlugin("stats.plugin.js"), true);
        const data = { days: [1] };
        assert.deepEqual(await inPage(() => window.stats), [{}, data, data]);
        assert.deepEqual(readConfig("stats-data"), data);
        modController.unloadPlugin("stats.plugin.js");
    },

    async "Clicks from the page don't press Enhanced's controls, and real input does"() {
        const pressed = [];
        const toggle = createToggle({ id: "t1", checked: false, onChange: () => pressed.push("toggle") }).el;
        const button = createButton({ id: "b1", label: "Button", onClick: () => pressed.push("button") });
        document.getElementById("enhanced").append(toggle, button);

        inPage(() => {
            for (const id of ["t1", "b1"]) {
                const element = document.getElementById(id);
                element.click();
                element.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
                element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
                window.dispatchEvent(new CustomEvent("stremio-enhanced-nav", { detail: { cmd: "activate" } }));
                const label = document.createElement("label");
                label.htmlFor = id;
                document.body.append(label);
                label.click();
                label.remove();
            }
        });
        assert.deepEqual(pressed, []);

        for (const press of [mouseClick, pressEnter, padConfirm]) {
            await press(toggle);
            await press(button);
            assert.deepEqual(pressed.splice(0), ["toggle", "button"], press.name);
        }
    },

    async "A plugin can't add its own click to one that preload dispatches"() {
        const pressed = [];
        const target = createButton({ id: "b2", label: "Harmless", onClick: () => pressed.push("harmless") });
        const other = createToggle({ id: "t2", checked: false, onChange: () => pressed.push("other") }).el;
        document.getElementById("enhanced").append(target, other);
        inPage(() => {
            window.nested = 0;
            window.addEventListener("click", (event) => {
                if (event.target.id !== "b2") return;
                window.nested++;
                window.kept = event;
                document.getElementById("t2").click();
                document.getElementById("t2").dispatchEvent(new MouseEvent("click", { bubbles: true }));
                try { document.getElementById("t2").dispatchEvent(event); } catch { /* it's being dispatched */ }
            }, true);
        });
        await padConfirm(target);
        await pressEnter(target);
        assert.equal(inPage(() => window.nested), 2);
        inPage(() => document.getElementById("t2").dispatchEvent(window.kept));
        assert.deepEqual(pressed, ["harmless", "harmless"]);
    },

    async "A controller confirms plugin, theme, marketplace, dialog and shader controls"() {
        settingsBuilder.addCategory("Plugins", "enhanced", "", "plugins");
        settingsBuilder.addCategory("Themes", "enhanced", "", "themes");
        modController.bindTogglePluginListener();
        settingsBuilder.addItem("plugin", "one.plugin.js", META);
        settingsBuilder.addItem("plugin", "victim.plugin.js", META);
        const toggles = document.querySelectorAll(".plugin");
        const enabled = () => JSON.parse(localStorage.getItem("enabledPlugins"));

        inPage(() => document.querySelector(".plugin").click());
        assert.deepEqual(enabled(), []);
        // A plugin can swap the names and looks, but not which plugin a toggle is for
        inPage(() => {
            const [one, victim] = document.querySelectorAll(".plugin");
            one.setAttribute("name", "victim.plugin.js");
            victim.setAttribute("name", "one.plugin.js");
            one.classList.add("checked");
        });
        await padConfirm(toggles[0]);
        assert.deepEqual(enabled(), ["one.plugin.js"]);
        await padConfirm(toggles[0]);
        assert.deepEqual(enabled(), []);

        for (const name of ["dark", "light"]) {
            fs.writeFileSync(path.join(Properties.themesPath, `${name}.theme.css`), "body { color: inherit }");
            settingsBuilder.addItem("theme", `${name}.theme.css`, { ...META, name });
        }
        const apply = document.querySelector('[data-theme-file="dark.theme.css"]');
        inPage(() => document.querySelector('[data-theme-file="dark.theme.css"]').setAttribute("data-theme-file", "light.theme.css"));
        await padConfirm(apply);
        assert.equal(localStorage.getItem("currentTheme"), "dark.theme.css");

        // Built-in Default theme card registered via registerThemeButton must revert back to Default
        const themesList = document.getElementById("enhanced-themes-list");
        themesList.insertAdjacentHTML("afterbegin", getDefaultThemeTemplate(false));
        const defaultBtn = themesList.querySelector('[data-theme-file="Default"]');
        settingsBuilder.registerThemeButton(defaultBtn, "Default");
        inPage(() => document.querySelector('[data-theme-file="Default"]').click());
        assert.equal(localStorage.getItem("currentTheme"), "dark.theme.css", "untrusted click cannot switch to Default");
        await padConfirm(defaultBtn);
        assert.equal(localStorage.getItem("currentTheme"), "Default", "trusted confirm reverts to Default theme");

        const installs = [];
        const card = createMarketplaceCard({ ...META, download: "https://example.com/x.plugin.js" }, "Plugin", false, async (mod) => { installs.push(mod.download); });
        document.getElementById("enhanced").append(card);
        inPage(() => document.querySelector(".modActionBtn").click());
        await padConfirm(card.querySelector(".modActionBtn"));
        assert.deepEqual(installs, ["https://example.com/x.plugin.js"]);

        const answer = showRichAlert("info", "Question", "Sure?", ["Yes", "Close"]);
        inPage(() => {
            document.querySelector(".enhanced-modal-btn").click();
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        });
        assert.ok(document.querySelector(".enhanced-modal-dialog"), "synthetic button click and Escape cannot dismiss modal");
        await padConfirm(document.querySelector(".enhanced-modal-btn"));
        assert.equal(await answer, 0);
        const dismissed = showRichAlert("info", "Question", "Sure?", ["Yes", "Close"]);
        await pad("b");
        assert.equal(await dismissed, 1, "Back closes a dialog");

        // Prompt modal ignores synthetic Enter on input
        const promptPromise = showPromptModal("sec-prompt", "Prompt", "Enter value", "init");
        inPage(() => {
            const input = document.getElementById("prompt-modal-sec-prompt-input");
            input.value = "forged";
            input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        });
        assert.ok(document.getElementById("prompt-modal-sec-prompt"), "synthetic Enter cannot submit prompt");
        await pad("b");
        assert.equal(await promptPromise, null);

        const grid = document.createElement("div");
        grid.id = "enhanced-shaders-grid";
        document.getElementById("enhanced").append(grid);
        setShaderControlsState("off", [{ id: "sharp", name: "Sharp", category: "Default", tier: "", description: "", installed: true, fileCount: 1 }]);
        inPage(() => {
            const shader = document.querySelector("[data-shader-preset]");
            shader.click();
            shader.setAttribute("data-shader-preset", "other");
        });
        await padConfirm(grid.querySelector("button"));
        assert.deepEqual(await calls(ENHANCED_API.MPV.SET_SHADER_PRESET), [["sharp"]]);
    },

    async "The gear opens the settings of its own plugin, and saves them"() {
        plugin("options", `StremioEnhancedAPI.registerSettings([{ key: 'fast', type: 'toggle', label: 'Fast', defaultValue: false }]);
            StremioEnhancedAPI.onSettingsSaved((settings) => { window.savedSettings = settings; });`);
        settingsBuilder.addItem("plugin", "options.plugin.js", META);
        modController.bindPluginOptionsListeners();
        await mouseClick(document.querySelector('.plugin[name="options.plugin.js"]'));
        assert.deepEqual(JSON.parse(localStorage.getItem("enabledPlugins")), ["options.plugin.js"]);

        const gear = document.getElementById("options.plugin.js-settings");
        const dialog = () => document.querySelector(".enhanced-modal-dialog");
        inPage(() => {
            const gear = document.getElementById("options.plugin.js-settings");
            gear.click();
            gear.id = "one.plugin.js-settings";
        });
        await sleep(100);
        assert.equal(dialog(), null);
        await padConfirm(gear);
        await sleep(100);
        assert.match(dialog().textContent, /options Settings/);
        await padConfirm(dialog().querySelector(".plugin-setting-toggle"));
        await padConfirm(dialog().querySelector(".enhanced-modal-btn"));
        await sleep(100);
        assert.equal(dialog(), null);
        assert.deepEqual(readConfig("options"), { fast: true });
        assert.deepEqual(inPage(() => window.savedSettings), { fast: true });
        modController.unloadPlugin("options.plugin.js");
    },

    async "A controller confirms Stremio's own controls"() {
        inPage(() => {
            const page = document.createElement("div");
            page.innerHTML = `<div id="s-div" tabindex="0">Play</div><a id="s-link" href="#/library">Library</a>
                <label><input id="s-check" type="checkbox">Check</label><button id="s-off" disabled>Off</button><input id="s-text">`;
            document.body.prepend(page);
            window.stremioClicks = [];
            page.addEventListener("click", (event) => window.stremioClicks.push(event.target.id)); // how React listens
        });
        const get = (id) => document.getElementById(id);
        for (const id of ["s-div", "s-link", "s-check", "s-text"]) await padConfirm(get(id));
        assert.deepEqual(inPage(() => window.stremioClicks), ["s-div", "s-link", "s-check"]);
        assert.equal(location.hash, "#/library");
        assert.equal(get("s-check").checked, true);

        document.activeElement.blur();
        await pad("a");
        assert.notEqual(document.activeElement, document.body, "focuses something first if nothing has the focus");
        assert.equal(inPage(() => window.stremioClicks.length), 3);
    },

    async "The controller's picker changes a <select>"() {
        const changes = [];
        const select = createSelect({
            id: "sel", value: "a", onChange: (value) => changes.push(value),
            options: ["a", "b", "c"].map((value) => ({ value, label: value.toUpperCase() })),
        });
        document.getElementById("enhanced").append(select);
        const events = [];
        for (const type of ["input", "change"]) document.addEventListener(type, (event) => event.target === select && events.push(type));
        const picker = () => document.getElementById("enhanced-controller-select-modal");

        await padConfirm(select);
        assert.equal(document.activeElement.textContent, "A", "starts at the current option");
        inPage(() => {
            const select = document.getElementById("sel");
            select.value = "c";
            select.dispatchEvent(new Event("change", { bubbles: true }));
            select.value = "a";
            document.querySelectorAll("#enhanced-controller-select-modal button")[2].click();
        });
        assert.deepEqual([select.value, changes], ["a", []], "the page can't choose an option");
        events.length = 0;

        await pad("dpdown");
        assert.equal(document.activeElement.textContent, "B");
        await pad("a");
        assert.deepEqual([select.value, changes, events, picker()], ["b", ["b"], ["input", "change"], null]);
        assert.equal(document.activeElement, select);

        await pad("a");
        await mouseClick(picker().querySelectorAll("button")[2]);
        assert.deepEqual([select.value, changes, picker()], ["c", ["b", "c"], null]);
        await pad("a");
        await pressEnter(picker().querySelector("button"));
        assert.deepEqual([select.value, changes, picker()], ["a", ["b", "c", "a"], null]);

        await pad("a");
        await pad("b");
        assert.deepEqual([select.value, changes.length, picker()], ["a", 3, null], "Back closes it without a change");
    },

    async "Declining the external player from an older version plays the video in the app"() {
        const LOADFILE = JSON.stringify({ id: 1, type: 6, args: ["mpv-command", ["loadfile", "https://example.com/v.mp4"]] });
        const sent = async () => (await calls(ENHANCED_API.MPV.SHELL_IPC_TO_MAIN)).filter(([message]) => message === LOADFILE).length;
        location.hash = "#/player/x";
        checkExternalPlayer();
        checkExternalPlayer();
        inPage((message) => window.__stremioShellBridge.send(message), LOADFILE);
        assert.equal(await sent(), 0, "it waits for the answer");
        await sleep(100);
        assert.equal(await sent(), 1);
        assert.deepEqual(await calls(IPC_CHANNELS.SET_EXTERNAL_PLAYER), [["vlc", { confirm: true }]], "it asks once");
        assert.deepEqual(await calls(IPC_CHANNELS.LAUNCH_EXTERNAL_PLAYER), []);

        inPage((message) => window.__stremioShellBridge.send(message), LOADFILE);
        assert.equal(await sent(), 2, "the next video isn't held back");
        location.hash = "";
    },

    async "The page can't reach VLC's HTTP interface under any name"() {
        const port = await ipcRenderer.invoke("test:vlc-port", false);
        const reach = (host) => inPage((url) => fetch(url).then(() => true, () => false), `http://${host}:${port}/vlc`);
        for (const host of ["127.0.0.1", "127.1", "localhost", "localhost.", "a.localhost.", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]"]) {
            assert.equal(await reach(host), true, `${host} is this computer`);
        }
        await ipcRenderer.invoke("test:vlc-port", true);
        const before = (await calls("http")).length;
        for (const host of [
            "127.0.0.1", "127.1", "2130706433", "localhost", "localhost.", "a.localhost", "a.localhost.",
            "[::1]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "0.0.0.0", "[::]", "[::ffff:0.0.0.0]",
        ]) assert.equal(await reach(host), false, host);
        assert.equal((await calls("http")).length, before, "no request got through");
        await ipcRenderer.invoke("test:vlc-port", false);
    },
};

window.addEventListener("load", async () => {
    await sleep(300); // the app's own load listener starts everything
    let failed = 0;
    for (const [name, step] of Object.entries(steps)) {
        try {
            await step();
            log(`PASS  ${name}`);
        } catch (err) {
            failed++;
            log(`FAIL  ${name}\n${err.stack}`);
        }
    }
    ipcRenderer.send("test:done", failed);
});
