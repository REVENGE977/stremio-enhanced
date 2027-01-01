/** What preload uses to control the runtime. */
export interface PluginRuntimeControls {
    /** Lets the script that has this token start as the plugin with this ID, once. */
    allowStart: (id: number, token: string) => void;
    hasStarted: (id: number) => boolean;
    /** Undoes everything a plugin did. Returns false if the page has to be reloaded to get rid of all of it. */
    stop: (id: number) => boolean;
}

/**
 * Runs in the page, next to the plugins, and keeps track of what each one does so that turning it off can undo it.
 *
 * Plugins share the page with Stremio, so this has to know which calls come from a plugin. Every plugin script has its
 * own source URL, and the page functions below look at who called them. That also works after an `await`.
 *
 * `installPluginRuntime` is turned into text and injected, so it can't use anything from outside of itself. Plugins could
 * use the controls against each other, so those are only returned to preload and never put anywhere in the page.
 */
export function installPluginRuntime(): PluginRuntimeControls | null {
    const page = window as any;
    if (page.__stremioEnhancedPlugins) return null;

    // Capture built-in constructors and intrinsics before any plugin runs so a hostile plugin
    // cannot intercept runtime bookkeeping via prototype or global constructor patching.
    const NativeMap = Map;
    const NativeSet = Set;
    const NativeWeakMap = WeakMap;
    const NativeWeakSet = WeakSet;
    const NativeWeakRef = WeakRef;
    const NativeAbortController = AbortController;
    const nativeParseInt = parseInt;
    const reflectApply = Reflect.apply;
    const mapForEach = NativeMap.prototype.forEach;
    const strIndexOf = String.prototype.indexOf;
    const strSlice = String.prototype.slice;

    type Descriptors = Map<PropertyKey, PropertyDescriptor>;
    interface ElementChanges {
        attributes: Map<string, { original: string | null; last: string | null }>;
        classes: Map<string, boolean>;
        styles: Map<string, { original: [string, string]; last: string }>;
    }

    /** Remembers objects without keeping them in memory. */
    class WeakList<T extends object> {
        private refs = new NativeSet<WeakRef<T>>();
        private known = new NativeWeakSet<T>();
        private pruneAt = 500;

        has(item: T): boolean {
            return this.known.has(item);
        }

        add(item: T): void {
            if (this.known.has(item)) return;
            this.known.add(item);
            this.refs.add(new NativeWeakRef(item));
            if (this.refs.size < this.pruneAt) return;
            for (const ref of this.refs) if (!ref.deref()) this.refs.delete(ref);
            this.pruneAt = Math.max(500, this.refs.size * 2);
        }

        items(): T[] {
            return Array.from(this.refs, (ref) => ref.deref()).filter((item): item is T => item !== undefined);
        }
    }

    interface Scope {
        id: number;
        active: boolean;
        source: string;
        abort: AbortController;
        disableCallbacks: Array<() => void>;
        cleanups: Set<() => void>;
        timeouts: Set<number>;
        frames: Set<number>;
        idles: Set<number>;
        observers: WeakList<{ disconnect(): void }>;
        media: WeakList<HTMLMediaElement>;
        /** Nodes the plugin made and put in the page. */
        inserted: WeakList<ChildNode>;
        /** Page nodes the plugin moved or removed, and where they were. */
        moved: WeakList<ChildNode>;
        places: WeakMap<ChildNode, { parent: Node; next: ChildNode | null; movedTo: Node | null }>;
        texts: Map<WeakRef<Element>, { original: string; last: string }>;
        changed: WeakList<Element>;
        changes: WeakMap<Element, ElementChanges>;
        /** Elements the plugin is changing right now, with their attributes from before. */
        touched: Map<Element, Map<string, string>>;
        globals: Map<object, Descriptors>;
        /** False once the plugin did something that can't be undone. */
        reversible: boolean;
    }

    const scopes = new NativeMap<number, Scope>();
    // Keep using the browser's own methods here, even if a plugin replaces the ones on Map.prototype.
    for (const name of ["get", "set", "forEach", "size"]) {
        Object.defineProperty(scopes, name, Object.getOwnPropertyDescriptor(NativeMap.prototype, name)!);
    }
    const forEachScope = (fn: (scope: Scope) => void): void => {
        reflectApply(mapForEach, scopes, [fn]);
    };
    let allowedStart: { id: number; token: string } | null = null;
    const captureStackTrace = Error.captureStackTrace;
    const setTimeoutNative = window.setTimeout.bind(window);

    /** The plugin whose code directly called the given page function. */
    function callingScope(calledFunction: Function): Scope | undefined {
        if (scopes.size === 0) return undefined;
        const limit = Error.stackTraceLimit;
        const hadPrepare = Object.prototype.hasOwnProperty.call(Error, "prepareStackTrace");
        const prevPrepare = (Error as any).prepareStackTrace;
        const trace: { stack?: unknown } = {};
        let stack: unknown;
        try {
            Error.stackTraceLimit = 1;
            if (prevPrepare !== undefined) (Error as any).prepareStackTrace = undefined;
            captureStackTrace(trace, calledFunction);
            stack = trace.stack;
        } finally {
            Error.stackTraceLimit = limit;
            if (hadPrepare) (Error as any).prepareStackTrace = prevPrepare;
            else delete (Error as any).prepareStackTrace;
        }
        if (typeof stack !== "string") return undefined;
        const start = reflectApply(strIndexOf, stack, ["stremio-enhanced-plugin://"]);
        return start === -1 ? undefined : scopes.get(nativeParseInt(reflectApply(strSlice, stack, [start + 26]), 10));
    }

    /** Replaces a method. The replacement gets the calling plugin, and only runs for calls from plugins. */
    function patchMethod(
        target: any,
        name: string,
        handler: (scope: Scope, original: Function, self: any, args: any[]) => unknown
    ): void {
        const descriptor = Object.getOwnPropertyDescriptor(target, name);
        const original = descriptor?.value;
        if (typeof original !== "function") return;
        const patched = {
            [name](this: any, ...args: any[]) {
                const scope = callingScope(patched);
                return scope ? handler(scope, original, this, args) : original.apply(this, args);
            },
        }[name] as Function;
        Object.defineProperty(target, name, { ...descriptor, value: patched });
    }

    /** Calls `before` when a plugin sets a property, or also when it reads it. */
    function patchProperty(target: any, name: string, onRead: boolean, before: (scope: Scope, self: any) => (() => void) | void): void {
        const descriptor = Object.getOwnPropertyDescriptor(target, name);
        if (!descriptor?.get || !descriptor.configurable) return;
        const { get, set } = descriptor;
        const patchedGet = function (this: any) {
            const scope = callingScope(patchedGet);
            if (scope) before(scope, this);
            return get.call(this);
        };
        const patchedSet = function (this: any, value: unknown) {
            const scope = callingScope(patchedSet);
            const after = scope && before(scope, this);
            set?.call(this, value);
            after?.();
        };
        Object.defineProperty(target, name, { ...descriptor, get: onRead ? patchedGet : get, set: set && patchedSet });
    }

    // ---- Timers, listeners and observers ----

    function patchTimer(name: string, kind: "timeouts" | "frames" | "idles", repeats: boolean): void {
        patchMethod(window, name, (scope, original, _self, [callback, ...rest]) => {
            if (!scope.active) return 0;
            if (typeof callback !== "function") return original.call(window, callback, ...rest);
            const id = original.call(window, function (this: unknown, ...args: unknown[]) {
                if (!repeats) scope[kind].delete(id);
                return callback.apply(this, args);
            }, ...rest);
            scope[kind].add(id);
            return id;
        });
    }

    patchTimer("setTimeout", "timeouts", false);
    patchTimer("setInterval", "timeouts", true);
    patchTimer("requestAnimationFrame", "frames", false);
    patchTimer("requestIdleCallback", "idles", false);

    patchMethod(EventTarget.prototype, "addEventListener", (scope, original, self, [type, listener, options]) => {
        const settings = typeof options === "object" && options !== null ? { ...options } : { capture: Boolean(options) };
        // Options can be inherited or come from getters, which the copy above misses.
        for (const key of ["capture", "once", "passive", "signal"]) {
            if (options?.[key] !== undefined) settings[key] = options[key];
        }
        settings.signal = settings.signal ? AbortSignal.any([settings.signal, scope.abort.signal]) : scope.abort.signal;
        return original.call(self ?? window, type, listener, settings);
    });

    for (const name of ["MutationObserver", "ResizeObserver", "IntersectionObserver", "PerformanceObserver"]) {
        if (!page[name]) continue;
        patchMethod(page[name].prototype, "observe", (scope, original, self, args) => {
            if (!scope.active) return undefined;
            scope.observers.add(self);
            return original.apply(self, args);
        });
    }

    patchMethod(HTMLMediaElement.prototype, "play", (scope, original, self, args) => {
        if (!isPageNode(scope, self)) {
            if (!scope.active) return Promise.resolve();
            scope.media.add(self);
        }
        return original.apply(self, args);
    });

    // ---- Nodes ----

    /** Whether a node belongs to Stremio (or another plugin) instead of to this plugin. */
    function isPageNode(scope: Scope, node: Node): boolean {
        if (scope.moved.has(node as ChildNode)) return true;
        if (!node.isConnected) return false;
        for (let current: Node | null = node; current; current = current.parentNode) {
            if (scope.inserted.has(current as ChildNode)) return false;
            if (scope.moved.has(current as ChildNode)) return true;
        }
        return true;
    }

    function rememberPlace(scope: Scope, node: ChildNode): void {
        if (scope.moved.has(node) || !node.parentNode || !isPageNode(scope, node)) return;
        scope.places.set(node, { parent: node.parentNode, next: node.nextSibling, movedTo: null });
        scope.moved.add(node);
    }

    function rememberMove(scope: Scope, nodes: ChildNode[]): void {
        for (const node of nodes) {
            const place = scope.places.get(node);
            if (place) place.movedTo = node.parentNode;
        }
    }

    function rememberInserted(scope: Scope, nodes: Iterable<Node>): void {
        for (const node of nodes) {
            if (node.parentNode && isPageNode(scope, node.parentNode) && !scope.moved.has(node as ChildNode)) {
                scope.inserted.add(node as ChildNode);
            }
        }
    }

    function patchInsertion(target: object, name: string, insertedArgs: number, displaced?: (self: any, args: any[]) => Node[]): void {
        patchMethod(target, name, (scope, original, self, args) => {
            // Code that was still waiting for something when the plugin was turned off.
            if (!scope.active) return insertedArgs === 1 ? args[0] : undefined;

            const count = Math.min(insertedArgs, args.length);
            const nodes: Node[] = [];
            for (let i = 0; i < count; i++) {
                if (insertedArgs === Infinity && !(args[i] instanceof Node)) args[i] = document.createTextNode(String(args[i]));
                if (args[i] instanceof DocumentFragment) nodes.push(...args[i].childNodes);
                else if (args[i] instanceof Node) nodes.push(args[i]);
            }
            const affected = [...nodes, ...(displaced?.(self, args) ?? [])] as ChildNode[];
            for (const node of affected) rememberPlace(scope, node);
            const result = original.apply(self, args);
            rememberInserted(scope, nodes);
            rememberMove(scope, affected);
            return result;
        });
    }

    patchInsertion(Node.prototype, "appendChild", 1);
    patchInsertion(Node.prototype, "insertBefore", 1);
    patchInsertion(Node.prototype, "replaceChild", 1, (_self, args) => [args[1]].filter((node) => node instanceof Node));
    patchInsertion(Node.prototype, "removeChild", 0, (_self, args) => args.filter((node) => node instanceof Node));
    for (const name of ["append", "prepend", "before", "after"]) patchInsertion(Element.prototype, name, Infinity);
    patchInsertion(Element.prototype, "replaceWith", Infinity, (self) => [self]);
    patchInsertion(Element.prototype, "replaceChildren", Infinity, (self) => [...self.childNodes]);
    patchInsertion(Element.prototype, "remove", 0, (self) => [self]);

    for (const name of ["insertAdjacentElement", "insertAdjacentHTML", "insertAdjacentText"]) {
        patchMethod(Element.prototype, name, (scope, original, self: Element, args) => {
            if (!scope.active) return null;
            if (args[1] instanceof Element) rememberPlace(scope, args[1]);
            const parent = /^(beforebegin|afterend)$/i.test(args[0]) ? self.parentNode : self;
            const before = new Set(parent?.childNodes);
            const result = original.apply(self, args);
            if (args[1] instanceof Element) rememberMove(scope, [args[1]]);
            rememberInserted(scope, Array.from(parent?.childNodes ?? []).filter((node) => !before.has(node)));
            return result;
        });
    }

    /** Setting the content of a page element replaces what was in it. Only plain text can be put back. */
    function beforeContentChange(scope: Scope, node: Node): (() => void) | void {
        if (!(node instanceof Element) || !isPageNode(scope, node)) return undefined;
        const original = node.childElementCount === 0 ? node.textContent ?? "" : null;
        return () => {
            if (!scope.active) {
                if (original !== null) node.textContent = original;
                return;
            }
            if (original === null) {
                scope.reversible = false;
                rememberInserted(scope, node.childNodes);
                return;
            }
            for (const [ref, text] of scope.texts) {
                if (ref.deref() === node) {
                    text.last = node.innerHTML;
                    return;
                }
                if (!ref.deref()) scope.texts.delete(ref);
            }
            scope.texts.set(new WeakRef(node), { original, last: node.innerHTML });
        };
    }

    patchProperty(Element.prototype, "innerHTML", false, beforeContentChange);
    patchProperty(Node.prototype, "textContent", false, beforeContentChange);
    patchProperty(HTMLElement.prototype, "innerText", false, beforeContentChange);

    // ---- Attributes, classes and styles of page elements ----

    const readAttributes = (element: Element) => new Map(Array.from(element.attributes, (a) => [a.name, a.value]));

    function readStyles(css: string): Map<string, [string, string]> {
        const { style } = document.createElement("i");
        style.cssText = css;
        return new Map(Array.from(style, (name) => [name, [style.getPropertyValue(name), style.getPropertyPriority(name)]]));
    }

    /** `style`, `classList` and `dataset` are changed after they're read, so compare once the plugin's code is done. */
    function touch(scope: Scope, element: Element): void {
        if (scope.touched.has(element) || !isPageNode(scope, element)) return;
        // Another plugin may be changing it too. Record its changes first, so they don't count as this plugin's.
        forEachScope((other) => {
            if (other !== scope && other.touched.has(element)) recordTouched(other);
        });
        if (scope.touched.size === 0) queueMicrotask(() => recordTouched(scope));
        scope.touched.set(element, readAttributes(element));
    }

    function recordTouched(scope: Scope): void {
        const touched = [...scope.touched];
        scope.touched.clear();
        for (const [element, before] of touched) {
            const after = readAttributes(element);
            for (const name of new Set([...before.keys(), ...after.keys()])) {
                const from = before.get(name) ?? null;
                const to = after.get(name) ?? null;
                if (from !== to) recordChange(scope, element, name, from, to);
            }
            if (!scope.active) restoreElement(scope, element);
        }
    }

    function recordChange(scope: Scope, element: Element, name: string, from: string | null, to: string | null): void {
        let changes = scope.changes.get(element);
        if (!changes) {
            changes = { attributes: new Map(), classes: new Map(), styles: new Map() };
            scope.changes.set(element, changes);
            scope.changed.add(element);
        }

        // Stremio changes these too, so only undo the classes and styles that the plugin changed.
        if (name === "class") {
            const before = new Set((from ?? "").split(/\s+/).filter(Boolean));
            const after = new Set((to ?? "").split(/\s+/).filter(Boolean));
            for (const token of new Set([...before, ...after])) {
                if (before.has(token) !== after.has(token) && !changes.classes.has(token)) {
                    changes.classes.set(token, before.has(token));
                }
            }
        } else if (name === "style") {
            const before = readStyles(from ?? "");
            const after = readStyles(to ?? "");
            for (const property of new Set([...before.keys(), ...after.keys()])) {
                const last = after.get(property)?.[0] ?? "";
                if (String(before.get(property)) === String(after.get(property))) continue;
                const known = changes.styles.get(property);
                if (known) known.last = last;
                else changes.styles.set(property, { original: before.get(property) ?? ["", ""], last });
            }
        } else {
            const known = changes.attributes.get(name);
            if (known) known.last = to;
            else changes.attributes.set(name, { original: from, last: to });
        }
    }

    function restoreElement(scope: Scope, element: Element): void {
        const changes = scope.changes.get(element);
        if (!changes) return;
        scope.changes.delete(element);

        for (const [token, wasPresent] of changes.classes) element.classList.toggle(token, wasPresent);
        if (element.getAttribute("class") === "" && changes.classes.size > 0) element.removeAttribute("class");

        const { style } = element as HTMLElement;
        for (const [property, { original, last }] of changes.styles) {
            if (style.getPropertyValue(property) === last) style.setProperty(property, ...original);
        }
        if (element.getAttribute("style") === "" && changes.styles.size > 0) element.removeAttribute("style");

        for (const [name, { original, last }] of changes.attributes) {
            if (element.getAttribute(name) !== last) continue;
            if (original === null) element.removeAttribute(name);
            else element.setAttribute(name, original);
        }
    }

    for (const name of ["setAttribute", "removeAttribute", "toggleAttribute"]) {
        patchMethod(Element.prototype, name, (scope, original, self, args) => {
            touch(scope, self);
            return original.apply(self, args);
        });
    }
    patchProperty(Element.prototype, "classList", true, touch);
    for (const name of ["className", "id"]) patchProperty(Element.prototype, name, false, touch);
    for (const name of ["title", "hidden", "tabIndex"]) patchProperty(HTMLElement.prototype, name, false, touch);
    for (const prototype of [HTMLElement.prototype, SVGElement.prototype]) {
        patchProperty(prototype, "style", true, touch);
        patchProperty(prototype, "dataset", true, touch);
    }

    // ---- Things plugins add to or replace on the page's own objects ----

    const descriptorsOf = (target: object): Descriptors =>
        new Map(Reflect.ownKeys(target).map((key) => [key, Object.getOwnPropertyDescriptor(target, key)!]));

    const findCores = (): object[] => [page.core, page.services?.core].filter((core) => core && typeof core === "object");

    const watchedObjects = [
        window, document, history, navigator, console, JSON,
        EventTarget.prototype, Node.prototype, Element.prototype, HTMLElement.prototype, Document.prototype,
        HTMLMediaElement.prototype, HTMLVideoElement.prototype, History.prototype, Storage.prototype,
        XMLHttpRequest.prototype, Response.prototype, Request.prototype, WebSocket.prototype,
    ];

    /** Stremio's core shows up after the first plugins have started. Note its functions before a plugin wraps them. */
    function watchForCore(attempts: number): void {
        const cores = findCores();
        for (const core of cores) {
            const originals = descriptorsOf(core);
            for (const [key, descriptor] of originals) {
                let ownedByPlugin = false;
                forEachScope((scope) => {
                    if (!ownedByPlugin && isDescriptorFrom(scope, descriptor)) ownedByPlugin = true;
                });
                if (ownedByPlugin) originals.delete(key);
            }
            forEachScope((scope) => {
                if (scope.active && !scope.globals.has(core)) scope.globals.set(core, new NativeMap(originals));
            });
        }
        if (cores.length === 0 && attempts > 0) setTimeoutNative(() => watchForCore(attempts - 1), 50);
    }

    /** A function's text is part of the file it came from. */
    const isFrom = (scope: Scope, value: unknown): boolean =>
        typeof value === "function" && scope.source.includes(Function.prototype.toString.call(value));

    const isDescriptorFrom = (scope: Scope, descriptor: PropertyDescriptor | undefined): boolean =>
        Boolean(descriptor) && [descriptor!.value, descriptor!.get, descriptor!.set].some((fn) => isFrom(scope, fn));

    function isAssignedBy(scope: Scope, target: object, key: string): boolean {
        if (!scope.source.includes(key)) return false;
        if (key.startsWith("__")) return true;
        const name = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const owner = target === window ? "\\b(?:window|globalThis|self)" : "";
        return new RegExp(`${owner}(?:\\.${name}|\\[["'\`]${name}["'\`]\\])\\s*(?:\\|\\||&&|\\?\\?)?=(?![=>])`).test(scope.source);
    }

    function restoreGlobals(scope: Scope): void {
        const cores = findCores();
        for (const core of cores) {
            if (!scope.globals.has(core)) scope.globals.set(core, new Map());
        }
        let restoredCore = false;

        for (const [target, originals] of scope.globals) {
            for (const [key, current] of descriptorsOf(target)) {
                const original = originals.get(key);
                try {
                    // Handlers like window.onresize are always there, and only their value changes.
                    if (target === window && typeof key === "string" && key.startsWith("on") && current.get) {
                        if (isFrom(scope, page[key])) page[key] = null;
                        continue;
                    }
                    const isPluginFunction = isDescriptorFrom(scope, current)
                        && !(original && original.value === current.value && original.get === current.get);
                    const isPluginValue = !original && typeof key === "string" && isAssignedBy(scope, target, key)
                        && (typeof current.value !== "function" || target === window);
                    if (!isPluginFunction && !isPluginValue) continue;

                    if (isPluginFunction && cores.includes(target)) {
                        // Stremio can't work without these, so keep the plugin's if the original was never seen.
                        if (!original && !(key in (Object.getPrototypeOf(target) ?? {}))) {
                            scope.reversible = false;
                            continue;
                        }
                        restoredCore = true;
                    }
                    if (original) Object.defineProperty(target, key, original);
                    else if (!Reflect.deleteProperty(target, key)) scope.reversible = false;
                } catch {
                    scope.reversible = false;
                }
            }
        }

        // Another plugin that wrapped this one's function still calls it, but must not bring it back later.
        forEachScope((other) => {
            if (other === scope || !other.active) return;
            for (const [target, originals] of other.globals) {
                for (const [key, descriptor] of originals) {
                    if (!isDescriptorFrom(scope, descriptor)) continue;
                    const original = scope.globals.get(target)?.get(key);
                    if (original) originals.set(key, original);
                    else originals.delete(key);
                    if (isDescriptorFrom(other, Object.getOwnPropertyDescriptor(target, key))) scope.reversible = false;
                }
            }
        });

        // Stremio Enhanced keeps its own references to core's functions, which could be the plugin's.
        if (restoredCore) {
            if (page.__permanentCore) page.__permanentCore = { getState: null, dispatch: null };
            // Stremio still shows what the plugin made core return, so have it read its state again.
            page.onCoreEvent?.({ name: "NewState", args: ["ctx"] });
        }
    }

    // ---- Turning plugins on and off ----

    const attempt = (scope: Scope, action: () => void): void => {
        try {
            action();
        } catch (err) {
            scope.reversible = false;
            console.error("[Enhanced] Failed to undo something a plugin did:", err);
        }
    };

    function allowStart(id: number, token: string): void {
        allowedStart = { id, token };
    }

    function start(token: string) {
        if (!allowedStart || token !== allowedStart.token) throw new Error("This plugin isn't allowed to start");
        const { id } = allowedStart;
        allowedStart = null;
        const scope: Scope = {
            id,
            active: true,
            source: document.currentScript?.textContent ?? "",
            abort: new NativeAbortController(),
            disableCallbacks: [],
            cleanups: new NativeSet(),
            timeouts: new NativeSet(),
            frames: new NativeSet(),
            idles: new NativeSet(),
            observers: new WeakList(),
            media: new WeakList(),
            inserted: new WeakList(),
            moved: new WeakList(),
            places: new NativeWeakMap(),
            texts: new NativeMap(),
            changed: new WeakList(),
            changes: new NativeWeakMap(),
            touched: new NativeMap(),
            globals: new NativeMap([...watchedObjects, ...findCores()].map((target) => [target, descriptorsOf(target)])),
            reversible: true,
        };
        scopes.set(id, scope);
        watchForCore(600);

        return {
            isActive: () => scope.active,
            onDisable: (callback: () => void) => {
                if (typeof callback === "function") scope.disableCallbacks.push(callback);
            },
            /** Keeps an unsubscribe function, and calls it when the plugin is turned off. */
            subscribe: (unsubscribe: () => void): (() => void) => {
                const once = () => {
                    if (scope.cleanups.delete(once)) unsubscribe();
                };
                scope.cleanups.add(once);
                if (!scope.active) once();
                return once;
            },
        };
    }

    function stop(id: number): boolean {
        if (allowedStart?.id === id) allowedStart = null;
        const scope = scopes.get(id);
        if (!scope || !scope.active) return true;

        for (const callback of scope.disableCallbacks) attempt(scope, callback);
        scope.active = false;
        attempt(scope, () => recordTouched(scope));

        scope.abort.abort();
        scope.timeouts.forEach((timer) => window.clearTimeout(timer));
        scope.frames.forEach((frame) => window.cancelAnimationFrame(frame));
        scope.idles.forEach((idle) => window.cancelIdleCallback(idle));
        for (const observer of scope.observers.items()) attempt(scope, () => observer.disconnect());
        for (const cleanup of [...scope.cleanups]) attempt(scope, cleanup);
        for (const media of scope.media.items()) attempt(scope, () => media.pause());
        attempt(scope, () => restoreGlobals(scope));

        // Later moves can depend on earlier ones, so go backwards.
        for (const node of scope.moved.items().reverse()) {
            const place = scope.places.get(node);
            // If it isn't where the plugin left it, Stremio has moved or removed it since.
            if (!place?.parent.isConnected || node.parentNode !== place.movedTo) continue;
            const next = place.next?.parentNode === place.parent ? place.next : null;
            if (node.parentNode === place.parent && (node.nextSibling === place.next || (place.next && !next))) continue;
            attempt(scope, () => void place.parent.insertBefore(node, next));
        }
        for (const node of scope.inserted.items()) attempt(scope, () => node.remove());
        for (const [ref, { original, last }] of scope.texts) {
            const element = ref.deref();
            if (element && element.innerHTML === last) attempt(scope, () => { element.textContent = original; });
        }
        for (const element of scope.changed.items()) attempt(scope, () => restoreElement(scope, element));

        // The scope stays known, so that code that's still running can't change anything anymore.
        scope.globals.clear();
        scope.source = "";
        return scope.reversible;
    }

    Object.defineProperty(page, "__stremioEnhancedPlugins", { value: Object.freeze({ start }) });
    return { allowStart, hasStarted: (id) => scopes.get(id) !== undefined, stop };
}
