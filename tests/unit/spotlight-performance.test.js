const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const { EventEmitter } = require("node:events");

const distDir = path.resolve(__dirname, "../../dist");
const modulePath = path.join(distDir, "preload/ui/spotlightPerformanceFix.js");
const WINDOW_HIDDEN_CHANGED = "window-hidden-changed";

function createFakeDom({ focused = true, hidden = false, hasHead = true } = {}) {
    const classSet = new Set();
    const elementsById = new Map();
    const headChildren = [];
    const docListeners = new EventEmitter();
    const winListeners = new EventEmitter();
    const ipc = new EventEmitter();

    let isFocused = focused;
    let isHidden = hidden;

    const makeContainer = (children) => ({
        children,
        get lastElementChild() {
            return children.length ? children[children.length - 1] : null;
        },
        appendChild(el) {
            const idx = children.indexOf(el);
            if (idx !== -1) children.splice(idx, 1);
            if (el.parentNode && el.parentNode !== this) {
                const oldChildren = el.parentNode.children;
                const oldIdx = oldChildren.indexOf(el);
                if (oldIdx !== -1) oldChildren.splice(oldIdx, 1);
            }
            el.parentNode = this;
            children.push(el);
            if (el.id) elementsById.set(el.id, el);
            return el;
        },
    });

    const rootChildren = [];
    const documentElement = Object.assign(makeContainer(rootChildren), {
        classList: {
            add: (cls) => classSet.add(cls),
            remove: (cls) => classSet.delete(cls),
            contains: (cls) => classSet.has(cls),
            toggle: (cls, force) => {
                if (force === undefined) {
                    if (classSet.has(cls)) {
                        classSet.delete(cls);
                        return false;
                    }
                    classSet.add(cls);
                    return true;
                }
                if (force) classSet.add(cls);
                else classSet.delete(cls);
                return Boolean(force);
            },
        },
    });

    const head = makeContainer(headChildren);

    const fakeDocument = {
        documentElement,
        head: hasHead ? head : null,
        get hidden() {
            return isHidden;
        },
        hasFocus: () => isFocused,
        getElementById: (id) => elementsById.get(id) || null,
        createElement: (tag) => ({ tagName: tag.toUpperCase(), id: "", textContent: "", parentNode: null }),
        addEventListener: (name, fn) => docListeners.on(name, fn),
    };

    const fakeWindow = {
        addEventListener: (name, fn, opts) => {
            if (opts && opts.once) winListeners.once(name, fn);
            else winListeners.on(name, fn);
        },
    };

    const globals = { document: fakeDocument, window: fakeWindow };
    const previous = Object.fromEntries(
        Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)])
    );
    for (const [k, v] of Object.entries(globals)) {
        Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    }

    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === "electron") {
            return { ipcRenderer: ipc };
        }
        return origLoad.call(this, request, parent, isMain);
    };

    let mod;
    try {
        delete require.cache[require.resolve(modulePath)];
        mod = require(modulePath);
    } finally {
        Module._load = origLoad;
    }

    return {
        mod,
        head,
        documentElement,
        fakeDocument,
        classSet,
        ipc,
        setFocused: (v) => { isFocused = v; },
        setHidden: (v) => { isHidden = v; },
        emitWindow: (name) => winListeners.emit(name),
        emitDocument: (name) => docListeners.emit(name),
        emitHiddenIpc: (v) => ipc.emit(WINDOW_HIDDEN_CHANGED, {}, v),
        cleanup: () => {
            delete require.cache[require.resolve(modulePath)];
            for (const [k, d] of Object.entries(previous)) {
                if (d) Object.defineProperty(globalThis, k, d);
                else delete globalThis[k];
            }
        },
    };
}

test("Spotlight performance CSS converts fill width animation to compositor-only scaleX without breaking auto-advance or themes", () => {
    const env = createFakeDom();
    try {
        const css = env.mod.SPOTLIGHT_PERF_CSS;
        assert.match(css, /@keyframes\s+se-spotlight-fill-scale[\s\S]*transform:\s*scaleX\(0\)[\s\S]*transform:\s*scaleX\(1\)/);
        assert.match(css, /animation-name:\s*se-spotlight-fill-scale\s*!important/);
        // Do not hardcode animation-duration or animation-play-state so Stremio Web's native 8s
        // timing and hover/focus --spotlight-play-state overrides keep working seamlessly.
        assert.doesNotMatch(css, /animation-duration\s*:/);
        assert.doesNotMatch(css, /animation-play-state\s*:/);
        // Stopped state must disable animation and show full width via scaleX(1).
        assert.match(css, /\[class\*="pager-"\]\[class\*="stopped-"\][\s\S]*animation:\s*none\s*!important[\s\S]*transform:\s*scaleX\(1\)\s*!important/);
        // Scope to <section> so `.with-spotlight-*` on the Board container is never matched.
        assert.match(css, /section\[class\*="spotlight-"\]/);
        assert.doesNotMatch(css, /(?:^|[\s,{])\[class\*="spotlight-"\]/);
        // Use layout/style/paint containment (not size/strict) so theme customizations never collapse bar height.
        assert.match(css, /contain:\s*layout style paint/);
        assert.doesNotMatch(css, /contain:\s*strict/);
        // Pause when scrolled off-screen or window is inactive.
        assert.match(css, /\[class\*="board-content-container-"\]\[class\*="scrolled-"\]\s+section\[class\*="spotlight-"\]/);
        assert.match(css, new RegExp(`html\\.${env.mod.WINDOW_INACTIVE_CLASS}\\s+section\\[class\\*="spotlight-"\\]`));
    } finally {
        env.cleanup();
    }
});

test("setupSpotlightPerformanceFix injects stylesheet once and re-appends after Stremio Web stylesheets on load", () => {
    const env = createFakeDom({ hasHead: false });
    try {
        env.mod.setupSpotlightPerformanceFix();
        const styleEl = env.fakeDocument.getElementById(env.mod.SPOTLIGHT_PERF_STYLE_ID);
        assert.ok(styleEl, "style element should be injected into documentElement when head is not yet present");
        assert.equal(styleEl.parentNode, env.documentElement);

        // Simulate document.head appearing with Stremio Web's main.css appended after preload ran.
        env.fakeDocument.head = env.head;
        const stremioCss = { tagName: "LINK", id: "stremio-main-css", parentNode: null };
        env.head.appendChild(stremioCss);

        env.emitWindow("DOMContentLoaded");
        assert.equal(styleEl.parentNode, env.head);
        assert.equal(env.head.lastElementChild, styleEl, "spotlight fix style should move to end of head");

        // Another stylesheet arrives before load; load keeps ours last and idempotent (no duplicate).
        const lateCss = { tagName: "LINK", id: "late-css", parentNode: null };
        env.head.appendChild(lateCss);
        env.emitWindow("load");
        env.mod.setupSpotlightPerformanceFix();

        const styleCount = env.head.children.filter((el) => el.id === env.mod.SPOTLIGHT_PERF_STYLE_ID).length;
        assert.equal(styleCount, 1);
        assert.equal(env.head.lastElementChild, styleEl);
    } finally {
        env.cleanup();
    }
});

test("setupSpotlightPerformanceFix toggles inactive class on blur/focus, visibilitychange, and window-hidden IPC", () => {
    const env = createFakeDom({ focused: true, hidden: false });
    try {
        const cls = env.mod.WINDOW_INACTIVE_CLASS;
        env.mod.setupSpotlightPerformanceFix();
        assert.equal(env.classSet.has(cls), false, "focused visible window starts active");

        // Blur pauses Spotlight; focus resumes.
        env.setFocused(false);
        env.emitWindow("blur");
        assert.equal(env.classSet.has(cls), true, "blurred window becomes inactive");

        env.setFocused(true);
        env.emitWindow("focus");
        assert.equal(env.classSet.has(cls), false, "focused window becomes active again");

        // document.hidden pauses Spotlight; visibility restore resumes.
        env.setHidden(true);
        env.emitDocument("visibilitychange");
        assert.equal(env.classSet.has(cls), true, "hidden document becomes inactive");

        env.setHidden(false);
        env.emitDocument("visibilitychange");
        assert.equal(env.classSet.has(cls), false, "visible document becomes active again");

        // WINDOW_HIDDEN_CHANGED IPC (minimize/tray) pauses Spotlight even if blur didn't fire.
        env.emitHiddenIpc(true);
        assert.equal(env.classSet.has(cls), true, "IPC hidden=true marks window inactive");

        // If also blurred while hidden, IPC hidden=false must keep inactive until focused again.
        env.setFocused(false);
        env.emitWindow("blur");
        env.emitHiddenIpc(false);
        assert.equal(env.classSet.has(cls), true, "still blurred after IPC hidden=false stays inactive");

        env.setFocused(true);
        env.emitWindow("focus");
        assert.equal(env.classSet.has(cls), false, "focusing after unhide restores active state");
    } finally {
        env.cleanup();
    }
});

test("setupSpotlightPerformanceFix syncs initial focus state on load when window gains focus after preload", () => {
    const env = createFakeDom({ focused: false, hidden: false });
    try {
        const cls = env.mod.WINDOW_INACTIVE_CLASS;
        env.mod.setupSpotlightPerformanceFix();
        assert.equal(env.classSet.has(cls), true, "unfocused window starts inactive");

        // Electron may focus the window without re-firing a focus event before load completes.
        env.setFocused(true);
        env.emitWindow("load");
        assert.equal(env.classSet.has(cls), false, "load refreshes document.hasFocus() and activates Spotlight");
    } finally {
        env.cleanup();
    }
});
