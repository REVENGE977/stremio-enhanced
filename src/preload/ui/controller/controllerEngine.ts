import { SELECTORS } from "../../../constants";
import {
    CANONICAL_BUTTONS,
    CanonicalButton,
    ConnectedControllerInfo,
    ControllerAxesState,
    ControllerButtonsState,
    ControllerConfig,
    ControllerHostAdapter,
    HostControllerEvent,
    ResolvedGlyphStyle,
} from "../../../interfaces/ControllerTypes";
import { dismissTopModal } from "../../../components/modal/modal";
import Helpers from "../../../utils/Helpers";
import {
    createDefaultControllerConfig,
    loadControllerConfig,
    saveControllerConfig,
} from "./controllerConfig";
import { closeSelectPicker, openSelectPicker } from "./selectPicker";
import { dispatchTrustedClick } from "../../utils/trustedEvents";

const BUTTON_PRESS_THRESHOLD = 0.5;
const STICK_DIR_THRESHOLD = 0.5;
const CURSOR_ELEMENT_ID = "stremio-enhanced-virtual-cursor";

const PLAYER_DRAWER_SELECTOR = [
    '[class*="subtitles-menu-container-"]',
    '[class*="audio-menu-container-"]',
    '[class*="videos-menu-container-"]',
    '[class*="speed-menu-container-"]',
    '[class*="options-menu-container-"]',
    '[class*="info-menu-container-"]',
    '[class*="statistics-menu-container-"]',
    '[class*="side-drawer-"]',
    '[class*="modal-dialog-container-"]',
    '.enhanced-modal-dialog',
    '#stremio-enhanced-shader-popover',
    '#enhanced-controller-select-modal',
    '[id^="alert-modal-"]',
].join(", ");

const MODAL_SELECTOR = [
    '#enhanced-controller-select-modal',
    '[class*="modal-dialog-container-"]',
    '.enhanced-modal-dialog',
    '[id^="alert-modal-"]',
    '[id$="-settings-modal"]',
    '[id^="prompt-modal-"]',
    '[class*="modals-container-"] > *',
].join(", ");

interface PerControllerRuntime {
    info: ConnectedControllerInfo;
    buttons: ControllerButtonsState;
    prevButtons: ControllerButtonsState;
    latchedPresses: Set<CanonicalButton>;
    axes: ControllerAxesState;
    focused: boolean;
    repeatStates: Map<string, RepeatState>;
}

interface RepeatState {
    active: boolean;
    nextFireAt: number;
}

type StateListener = () => void;

function createZeroButtons(): ControllerButtonsState {
    return {
        a: 0, b: 0, x: 0, y: 0,
        lb: 0, rb: 0, lt: 0, rt: 0,
        select: 0, start: 0,
        l3: 0, r3: 0,
        dpup: 0, dpdown: 0, dpleft: 0, dpright: 0,
    };
}

function applyRadialDeadzone(x: number, y: number, deadzone: number): { x: number; y: number } {
    const mag = Math.hypot(x, y);
    if (mag <= deadzone) return { x: 0, y: 0 };
    const scaled = Math.min(1, (mag - deadzone) / Math.max(0.001, 1 - deadzone));
    return { x: (x / mag) * scaled, y: (y / mag) * scaled };
}

function isElementVisible(el: Element | null): boolean {
    if (!el || !el.isConnected) return false;
    if (el.getClientRects().length === 0) return false;
    const style = window.getComputedStyle(el);
    if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse" ||
        parseFloat(style.opacity) <= 0.05 ||
        style.pointerEvents === "none"
    ) {
        return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    // Reject off-screen slid-out drawers (e.g. transform: translateX(100%))
    if (
        rect.right <= 4 ||
        rect.left >= window.innerWidth - 4 ||
        rect.bottom <= 4 ||
        rect.top >= window.innerHeight - 4
    ) {
        return false;
    }
    let anc = el.parentElement;
    while (anc && anc !== document.documentElement) {
        const ancStyle = window.getComputedStyle(anc);
        if (
            ancStyle.display === "none" ||
            ancStyle.visibility === "hidden" ||
            parseFloat(ancStyle.opacity) <= 0.05
        ) {
            return false;
        }
        anc = anc.parentElement;
    }
    return true;
}

function isPlayerRoute(): boolean {
    const hash = window.location.hash || "";
    if (hash.startsWith("#/player") || hash.includes("/player/")) return true;
    return document.querySelector('[class*="player-container"]') !== null;
}

function getOpenPlayerDrawers(): HTMLElement[] {
    const open: HTMLElement[] = [];
    const matches = document.querySelectorAll<HTMLElement>(PLAYER_DRAWER_SELECTOR);
    for (let i = 0; i < matches.length; i++) {
        const el = matches[i];
        // Never treat the bottom control bar, top nav bar, or collapsed side-drawer toggle tab as an open drawer
        if (
            el.closest('[class*="control-bar-container-"], [class*="horizontal-nav-bar"]') ||
            el.matches('[class*="side-drawer-button"]')
        ) {
            continue;
        }
        if (!isElementVisible(el)) continue;
        // Must contain actual interactive/menu content (ignores empty always-mounted wrapper divs)
        if (
            el.id === "stremio-enhanced-shader-popover" ||
            el.id === "enhanced-controller-select-modal" ||
            el.querySelector('button, a[href], [tabindex], [role="button"], input, [class*="option-"], [class*="item-"]')
        ) {
            open.push(el);
        }
    }
    return open;
}

function isPlayerDrawerOpen(): boolean {
    return getOpenPlayerDrawers().length > 0;
}

function isAnyModalOpen(): boolean {
    const matches = document.querySelectorAll(MODAL_SELECTOR);
    for (let i = 0; i < matches.length; i++) {
        if (isElementVisible(matches[i])) return true;
    }
    return false;
}

/** Sends a command to the navigation script in the page. Returns true if that script did something with it. */
function dispatchNavCommand(detail: { cmd: string; dir?: string; delta?: number }): boolean {
    return !window.dispatchEvent(new CustomEvent("stremio-enhanced-nav", { detail, cancelable: true }));
}

function dispatchSyntheticKey(key: string, opts: { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {}): void {
    const code = key === " " ? "Space" : (key.length === 1 ? `Key${key.toUpperCase()}` : key);
    const keyCodeMap: Record<string, number> = {
        " ": 32,
        ArrowLeft: 37,
        ArrowUp: 38,
        ArrowRight: 39,
        ArrowDown: 40,
        Escape: 27,
    };
    const numericKeyCode = keyCodeMap[key] || (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
    const ev = new KeyboardEvent("keydown", {
        key,
        code,
        keyCode: numericKeyCode,
        which: numericKeyCode,
        shiftKey: Boolean(opts.shiftKey),
        ctrlKey: Boolean(opts.ctrlKey),
        altKey: Boolean(opts.altKey),
        bubbles: true,
        cancelable: true,
    });
    document.dispatchEvent(ev);
}

/**
 * Host-agnostic Controller Engine.
 * Contains zero Electron imports so it can be reused directly in Rust shells
 * (stremio-shell-ng, stremio-linux-shell, stremio-shell-ng-macos).
 */
export class ControllerEngine {
    private adapter: ControllerHostAdapter | null = null;
    private setNativeSuppressedFn: ((suppressed: boolean) => void) | null = null;
    private unsubHost: (() => void) | null = null;
    private config: ControllerConfig = loadControllerConfig();
    private controllers = new Map<string, PerControllerRuntime>();
    private rafId: number | null = null;
    private lastFrameTs = 0;
    private listeners = new Set<StateListener>();

    // Remapping capture state
    private captureResolve: ((btn: CanonicalButton | null) => void) | null = null;

    // Virtual cursor state
    private cursorActive = false;
    private cursorX = 0;
    private cursorY = 0;
    private cursorEl: HTMLDivElement | null = null;
    private cursorMouseDown = false;
    private ignoreMouseHideUntil = 0;

    // Player bottom control bar focus mode
    private playerControlsFocused = false;
    private cachedDrawerOpen = false;
    private cachedDrawerCheckedAt = 0;
    private onWindowMouseMove: (() => void) | null = null;
    private onWindowKeyDown: ((e: KeyboardEvent) => void) | null = null;

    public init(
        adapter: ControllerHostAdapter,
        setNativeSuppressed?: (suppressed: boolean) => void
    ): void {
        if (this.adapter) return;
        this.adapter = adapter;
        this.setNativeSuppressedFn = setNativeSuppressed ?? null;
        this.config = loadControllerConfig();
        this.cursorX = Math.round(window.innerWidth / 2);
        this.cursorY = Math.round(window.innerHeight / 2);

        this.unsubHost = adapter.onEvent((ev) => this.handleHostEvent(ev));

        // Hide virtual cursor when real mouse moves
        this.onWindowMouseMove = () => {
            if (Date.now() < this.ignoreMouseHideUntil) return;
            if (this.cursorActive && this.config.cursorMode !== "always") {
                this.setCursorActive(false, false);
            } else if (this.cursorEl && this.cursorEl.style.display !== "none") {
                this.cursorEl.style.display = "none";
            }
        };
        window.addEventListener("mousemove", this.onWindowMouseMove, { passive: true });

        // Escape cancels active remapping capture
        this.onWindowKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape" && this.captureResolve) {
                e.preventDefault();
                e.stopPropagation();
                this.cancelCapture();
            }
        };
        window.addEventListener("keydown", this.onWindowKeyDown, true);

        if (this.config.enabled) {
            this.applyEnabledState(true).then((res) => {
                if (!res.ok) {
                    this.config = { ...this.config, enabled: false };
                    saveControllerConfig(this.config);
                    this.setNativeSuppressedFn?.(false);
                    this.notifyListeners();
                }
            }).catch(() => {
                this.setNativeSuppressedFn?.(false);
            });
        } else {
            this.setNativeSuppressedFn?.(false);
        }
    }

    public getConfig(): ControllerConfig {
        return this.config;
    }

    public getConnectedControllers(): ConnectedControllerInfo[] {
        return Array.from(this.controllers.values()).map((c) => c.info);
    }

    public getEffectiveGlyphStyle(): ResolvedGlyphStyle {
        if (this.config.glyphStyle !== "auto") {
            return this.config.glyphStyle;
        }
        const first = this.controllers.values().next().value as PerControllerRuntime | undefined;
        return first ? first.info.glyphStyle : "xbox";
    }

    public subscribe(listener: StateListener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private notifyListeners(): void {
        for (const fn of this.listeners) {
            try { fn(); } catch { /* ignore */ }
        }
    }

    public async updateConfig(patch: Partial<ControllerConfig>): Promise<{ ok: boolean; error?: string }> {
        const prevEnabled = this.config.enabled;
        this.config = { ...this.config, ...patch };
        saveControllerConfig(this.config);

        if (this.config.cursorMode === "off" && this.cursorActive) {
            this.setCursorActive(false, false);
        } else if (this.config.cursorMode === "always" && this.config.enabled) {
            this.setCursorActive(true, false);
        }

        let result: { ok: boolean; error?: string } = { ok: true };
        if (prevEnabled !== this.config.enabled) {
            result = await this.applyEnabledState(this.config.enabled);
            if (!result.ok && this.config.enabled) {
                this.config = { ...this.config, enabled: false };
                saveControllerConfig(this.config);
                this.setNativeSuppressedFn?.(false);
            }
        }

        this.notifyListeners();
        return result;
    }

    public async resetBindingsToDefaults(): Promise<void> {
        const defaults = createDefaultControllerConfig();
        await this.updateConfig({
            navBindings: defaults.navBindings,
            playerBindings: defaults.playerBindings,
        });
    }

    public captureNextButton(): Promise<CanonicalButton | null> {
        this.cancelCapture();
        return new Promise((resolve) => {
            this.captureResolve = resolve;
        });
    }

    public cancelCapture(): void {
        if (this.captureResolve) {
            const fn = this.captureResolve;
            this.captureResolve = null;
            fn(null);
        }
    }

    private async applyEnabledState(nextEnabled: boolean): Promise<{ ok: boolean; error?: string }> {
        this.setNativeSuppressedFn?.(nextEnabled);

        if (!this.adapter) return { ok: false, error: "Controller host adapter not initialized." };
        const res = await this.adapter.setEnabled(nextEnabled);
        if (!res.ok) {
            return res;
        }

        if (nextEnabled) {
            const existing = await this.adapter.getConnectedControllers().catch(() => []);
            for (const info of existing) {
                if (!this.controllers.has(info.id)) {
                    this.controllers.set(info.id, {
                        info,
                        buttons: createZeroButtons(),
                        prevButtons: createZeroButtons(),
                        latchedPresses: new Set(),
                        axes: { lx: 0, ly: 0, rx: 0, ry: 0 },
                        focused: document.hasFocus(),
                        repeatStates: new Map(),
                    });
                }
            }
            if (this.config.cursorMode === "always") {
                this.setCursorActive(true, false);
            }
            if (this.controllers.size > 0) {
                this.startLoop();
            }
        } else {
            this.stopLoop();
            this.cancelCapture();
            this.setCursorActive(false, false);
            this.controllers.clear();
        }

        this.notifyListeners();
        return { ok: true };
    }

    private handleHostEvent(event: HostControllerEvent): void {
        if (event.type === "connected") {
            const info = event.controller;
            const isNew = !this.controllers.has(info.id);
            this.controllers.set(info.id, {
                info,
                buttons: createZeroButtons(),
                prevButtons: createZeroButtons(),
                latchedPresses: new Set(),
                axes: { lx: 0, ly: 0, rx: 0, ry: 0 },
                focused: true,
                repeatStates: new Map(),
            });
            if (isNew && this.config.enabled) {
                Helpers.createToast(
                    "controllerConnectedToast",
                    "Controller Connected",
                    info.name,
                    "info",
                    2500
                );
            }
            this.notifyListeners();
        } else if (event.type === "disconnected") {
            const existing = this.controllers.get(event.id);
            this.controllers.delete(event.id);
            if (this.controllers.size === 0) {
                this.stopLoop();
            }
            if (existing && this.config.enabled) {
                Helpers.createToast(
                    "controllerDisconnectedToast",
                    "Controller Disconnected",
                    existing.info.name,
                    "info",
                    2000
                );
            }
            this.notifyListeners();
        } else if (event.type === "state") {
            const entry = this.controllers.get(event.id);
            if (!entry) return;
            for (const btn of CANONICAL_BUTTONS) {
                if (
                    event.buttons[btn] >= BUTTON_PRESS_THRESHOLD &&
                    entry.buttons[btn] < BUTTON_PRESS_THRESHOLD
                ) {
                    entry.latchedPresses.add(btn);
                }
            }
            entry.buttons = event.buttons;
            entry.axes = event.axes;
            entry.focused = event.focused;
            if (this.config.enabled) {
                this.startLoop();
            }
        } else if (event.type === "error") {
            Helpers.createToast("controllerErrorToast", "Controller Error", event.message, "fail", 4000);
        }
    }

    private startLoop(): void {
        if (this.rafId !== null) return;
        this.lastFrameTs = performance.now();
        const tick = (now: number) => {
            if (!this.config.enabled || this.controllers.size === 0) {
                this.rafId = null;
                return;
            }
            const dt = Math.min(50, Math.max(1, now - this.lastFrameTs));
            this.lastFrameTs = now;
            const hasActivity = this.processFrame(now, dt);
            if (hasActivity || this.captureResolve || this.cursorMouseDown) {
                this.rafId = requestAnimationFrame(tick);
            } else {
                this.rafId = null;
            }
        };
        this.rafId = requestAnimationFrame(tick);
    }

    private stopLoop(): void {
        if (this.rafId !== null) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
    }

    private processFrame(now: number, dtMs: number): boolean {
        let anyActive = false;
        for (const entry of this.controllers.values()) {
            const isFocused = entry.focused || document.hasFocus();
            if (this.config.ignoreUnfocused && !isFocused) {
                entry.prevButtons = { ...entry.buttons };
                entry.latchedPresses.clear();
                entry.repeatStates.clear();
                continue;
            }

            // Capture mode for interactive remapping
            if (this.captureResolve) {
                for (const btn of CANONICAL_BUTTONS) {
                    const downNow = entry.buttons[btn] >= BUTTON_PRESS_THRESHOLD;
                    const downPrev = entry.prevButtons[btn] >= BUTTON_PRESS_THRESHOLD;
                    if ((downNow && !downPrev) || entry.latchedPresses.has(btn)) {
                        const resolve = this.captureResolve;
                        this.captureResolve = null;
                        entry.prevButtons = { ...entry.buttons };
                        entry.latchedPresses.clear();
                        resolve(btn);
                        return true;
                    }
                }
                entry.prevButtons = { ...entry.buttons };
                entry.latchedPresses.clear();
                continue;
            }

            const leftStick = applyRadialDeadzone(entry.axes.lx, entry.axes.ly, this.config.leftDeadzone);
            const rightStick = applyRadialDeadzone(entry.axes.rx, entry.axes.ry, this.config.rightDeadzone);

            // Detect newly pressed & released buttons (including fast taps latched between rAF ticks)
            const justPressed = new Set<CanonicalButton>();
            const held = new Set<CanonicalButton>();
            const justReleased = new Set<CanonicalButton>();

            for (const btn of CANONICAL_BUTTONS) {
                const isDown = entry.buttons[btn] >= BUTTON_PRESS_THRESHOLD;
                const wasDown = entry.prevButtons[btn] >= BUTTON_PRESS_THRESHOLD;
                const latched = entry.latchedPresses.has(btn);
                if (isDown) held.add(btn);
                if ((isDown && !wasDown) || latched) justPressed.add(btn);
                if (!isDown && (wasDown || latched)) justReleased.add(btn);
            }

            entry.prevButtons = { ...entry.buttons };
            entry.latchedPresses.clear();

            const hasStickInput =
                Math.abs(leftStick.x) > 0.01 || Math.abs(leftStick.y) > 0.01 ||
                Math.abs(rightStick.x) > 0.01 || Math.abs(rightStick.y) > 0.01;
            const hasButtonInput = justPressed.size > 0 || held.size > 0 || justReleased.size > 0;
            if (!hasStickInput && !hasButtonInput && !this.cursorMouseDown) {
                if (entry.repeatStates.size > 0) entry.repeatStates.clear();
                continue;
            }
            if (hasStickInput || held.size > 0) {
                anyActive = true;
            }

            // Check Virtual Cursor toggle button
            if (this.config.cursorMode === "toggle" && this.matchesAny(justPressed, this.config.navBindings.toggleCursor)) {
                this.setCursorActive(!this.cursorActive, true);
                continue;
            }

            // Virtual Cursor movement (Right stick always moves cursor when mode !== 'off',
            // or Left stick also moves cursor when cursorActive is toggled ON)
            const cursorStick = this.cursorActive
                ? (Math.hypot(leftStick.x, leftStick.y) > Math.hypot(rightStick.x, rightStick.y) ? leftStick : rightStick)
                : (this.config.cursorMode === "always" ? rightStick : { x: 0, y: 0 });

            if (Math.hypot(cursorStick.x, cursorStick.y) > 0.01) {
                if (!this.cursorActive && this.config.cursorMode === "always") {
                    this.setCursorActive(true, false);
                }
                if (this.cursorActive) {
                    this.moveVirtualCursor(cursorStick.x, cursorStick.y, dtMs);
                }
            }

            if (this.cursorActive) {
                // Click with confirm (A) or RT while cursor is active
                const clickPressed = this.matchesAny(justPressed, this.config.navBindings.confirm) || justPressed.has("rt");
                const clickReleased = this.matchesAny(justReleased, this.config.navBindings.confirm) || justReleased.has("rt");
                if (clickPressed && !this.cursorMouseDown) {
                    const hitEl = document.elementFromPoint(this.cursorX, this.cursorY);
                    const selectEl = hitEl?.closest?.("select");
                    if (selectEl instanceof HTMLSelectElement) {
                        // Native <select> OS popups cannot be interacted with via virtual cursor or Gamescope.
                        // Open our preload-owned controller-friendly select picker instead.
                        openSelectPicker(selectEl);
                    } else {
                        this.cursorMouseDown = true;
                        this.sendCursorMouse("down");
                    }
                }
                if (clickReleased && this.cursorMouseDown) {
                    this.cursorMouseDown = false;
                    this.sendCursorMouse("up");
                }
                // Scroll with right stick when left stick is driving cursor
                if (Math.abs(rightStick.y) > 0.35 && cursorStick === leftStick) {
                    this.sendCursorMouse("wheel", -rightStick.y * 45);
                }
                // Back button exits virtual cursor mode if in toggle mode
                if (this.config.cursorMode === "toggle" && this.matchesAny(justPressed, this.config.navBindings.back)) {
                    this.setCursorActive(false, true);
                    continue;
                }
                if (this.config.cursorMode === "toggle" || clickPressed) {
                    // Avoid double-triggering spatial nav/player confirm when virtual cursor handled the click
                    continue;
                }
            }

            // Decide Player Mode vs Player Controls Mode vs UI Navigation Mode
            const onPlayer = isPlayerRoute();
            if (!onPlayer && this.playerControlsFocused) {
                this.playerControlsFocused = false;
            }

            if (onPlayer) {
                let drawerOpen: boolean;
                if (justPressed.size > 0 || now - this.cachedDrawerCheckedAt >= 80) {
                    drawerOpen = isPlayerDrawerOpen();
                    this.cachedDrawerOpen = drawerOpen;
                    this.cachedDrawerCheckedAt = now;
                } else {
                    drawerOpen = this.cachedDrawerOpen;
                }
                if (drawerOpen) {
                    this.handlePlayerDrawerInput(entry, now, justPressed, held, leftStick);
                } else if (this.playerControlsFocused) {
                    this.handlePlayerControlsBarInput(entry, now, justPressed, held, leftStick);
                } else {
                    this.handlePlayerInput(entry, now, justPressed, held, leftStick);
                }
            } else {
                this.handleNavInput(entry, now, justPressed, held, leftStick);
            }
        }
        return anyActive;
    }

    private matchesAny(set: Set<CanonicalButton>, bindings: CanonicalButton[] | undefined): boolean {
        if (!bindings) return false;
        for (let i = 0; i < bindings.length; i++) {
            if (set.has(bindings[i])) return true;
        }
        return false;
    }

    private shouldFireRepeat(entry: PerControllerRuntime, key: string, isActive: boolean, now: number): boolean {
        let state = entry.repeatStates.get(key);
        if (!state) {
            state = { active: false, nextFireAt: 0 };
            entry.repeatStates.set(key, state);
        }
        if (!isActive) {
            state.active = false;
            return false;
        }
        if (!state.active) {
            state.active = true;
            state.nextFireAt = now + this.config.repeatDelayMs;
            return true;
        }
        if (now >= state.nextFireAt) {
            state.nextFireAt = now + this.config.repeatIntervalMs;
            return true;
        }
        return false;
    }

    /** Clicks the focused element. This happens here and not in the page, because our own controls ignore clicks from there. */
    private activateFocusedControl(): void {
        const active = document.activeElement;
        // The page's script focuses something first if nothing usable has the focus.
        if (dispatchNavCommand({ cmd: "activate" })) return;
        if (!(active instanceof HTMLElement) || active === document.body || document.activeElement !== active) return;

        if (active instanceof HTMLSelectElement) {
            openSelectPicker(active);
        } else if (
            active instanceof HTMLTextAreaElement ||
            (active instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit"].includes(active.type))
        ) {
            active.focus();
        } else {
            dispatchTrustedClick(active);
        }
    }

    private handleNavInput(
        entry: PerControllerRuntime,
        now: number,
        justPressed: Set<CanonicalButton>,
        held: Set<CanonicalButton>,
        leftStick: { x: number; y: number }
    ): void {
        const b = this.config.navBindings;

        const upHeld = this.matchesAny(held, b.navUp) || leftStick.y < -STICK_DIR_THRESHOLD;
        const downHeld = this.matchesAny(held, b.navDown) || leftStick.y > STICK_DIR_THRESHOLD;
        const leftHeld = this.matchesAny(held, b.navLeft) || leftStick.x < -STICK_DIR_THRESHOLD;
        const rightHeld = this.matchesAny(held, b.navRight) || leftStick.x > STICK_DIR_THRESHOLD;

        if (this.shouldFireRepeat(entry, "nav:up", upHeld, now)) dispatchNavCommand({ cmd: "navigate", dir: "up" });
        if (this.shouldFireRepeat(entry, "nav:down", downHeld, now)) dispatchNavCommand({ cmd: "navigate", dir: "down" });
        if (this.shouldFireRepeat(entry, "nav:left", leftHeld, now)) dispatchNavCommand({ cmd: "navigate", dir: "left" });
        if (this.shouldFireRepeat(entry, "nav:right", rightHeld, now)) dispatchNavCommand({ cmd: "navigate", dir: "right" });

        if (this.matchesAny(justPressed, b.confirm)) {
            this.activateFocusedControl();
        }
        if (this.matchesAny(justPressed, b.back)) {
            if (closeSelectPicker() || dismissTopModal()) {
                // That was one of ours
            } else if (isAnyModalOpen()) {
                dispatchNavCommand({ cmd: "closeModal" });
            } else {
                window.history.back();
            }
        }
        if (this.matchesAny(justPressed, b.prevTab)) {
            dispatchNavCommand({ cmd: "cycleTab", delta: -1 });
        }
        if (this.matchesAny(justPressed, b.nextTab)) {
            dispatchNavCommand({ cmd: "cycleTab", delta: 1 });
        }
        const pageUpHeld = this.matchesAny(held, b.pageUp);
        const pageDownHeld = this.matchesAny(held, b.pageDown);
        if (this.shouldFireRepeat(entry, "nav:pageUp", pageUpHeld && !pageDownHeld, now)) {
            this.scrollActiveContainer(-Math.round(window.innerHeight * 0.6));
        }
        if (this.shouldFireRepeat(entry, "nav:pageDown", pageDownHeld && !pageUpHeld, now)) {
            this.scrollActiveContainer(Math.round(window.innerHeight * 0.6));
        }
        if (this.matchesAny(justPressed, b.focusSearch)) {
            const searchInput = document.querySelector<HTMLElement>(SELECTORS.SEARCH_INPUT);
            if (searchInput) {
                searchInput.focus();
                searchInput.click();
            } else {
                window.location.hash = "#/search";
            }
        }
        if (this.matchesAny(justPressed, b.openSettings)) {
            if (!window.location.hash.startsWith("#/settings")) {
                window.location.hash = "#/settings";
            } else {
                window.history.back();
            }
        }
    }

    private sendPlayerKey(
        electronKeyCode: string,
        fallbackKey: string,
        opts: { shiftKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {}
    ): void {
        if (this.adapter?.sendKeyEvent) {
            const modifiers: Array<"shift" | "control" | "alt" | "meta"> = [];
            if (opts.shiftKey) modifiers.push("shift");
            if (opts.ctrlKey) modifiers.push("control");
            if (opts.altKey) modifiers.push("alt");
            this.adapter.sendKeyEvent({ keyCode: electronKeyCode, modifiers });
        } else {
            dispatchSyntheticKey(fallbackKey, opts);
        }
    }

    private clickDrawerBackdrop(drawer: HTMLElement): boolean {
        const layer =
            drawer.closest<HTMLElement>('[class*="menu-layer"], [class*="layer-"]') ||
            drawer.parentElement;
        if (!layer || layer === drawer || drawer.contains(layer) || layer === document.body || layer === document.documentElement) {
            return false;
        }
        layer.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
        layer.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
        layer.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
        return true;
    }

    private closePlayerDrawers(): boolean {
        this.cachedDrawerCheckedAt = 0;
        // Never dispatch Escape inside the player to close drawers: Stremio Web's own Player
        // keydown handler intercepts Escape to exit fullscreen (when escExitFullscreen=true)
        // or navigate back out of the player (when escExitFullscreen=false).
        const shaderOverlay = document.getElementById("stremio-enhanced-shader-popover");
        if (shaderOverlay && isElementVisible(shaderOverlay)) {
            const closeBtn = shaderOverlay.querySelector<HTMLElement>("#stremio-enhanced-shader-popover-close");
            if (closeBtn) closeBtn.click();
            else shaderOverlay.style.display = "none";
            return true;
        }

        if (closeSelectPicker() || dismissTopModal()) {
            return true;
        }

        const openDrawers = getOpenPlayerDrawers();
        if (openDrawers.length === 0) return false;

        const topDrawer = openDrawers[openDrawers.length - 1];

        // 1. Direct close button inside the drawer (Stremio SideDrawer, ModalDialog, etc.)
        const closeBtn = topDrawer.querySelector<HTMLElement>(
            '[class*="close-button"], [aria-label*="Close" i], [title*="Close" i]'
        );
        if (closeBtn && isElementVisible(closeBtn)) {
            closeBtn.click();
            return true;
        }

        // 2. Side drawer toggle button in the player container
        const isSideDrawer = Array.from(topDrawer.classList).some((c) => c.includes("side-drawer"));
        if (isSideDrawer) {
            const playerRoot = document.querySelector<HTMLElement>('[class*="player-container"]') || document;
            const sideBtn = playerRoot.querySelector<HTMLElement>('[class*="side-drawer-button"]');
            if (sideBtn && isElementVisible(sideBtn)) {
                sideBtn.click();
                return true;
            }
        }

        // 3. Active control-bar button that opened the popup menu (Subtitles, Audio, Speed, Info, etc.)
        const playerRoot = document.querySelector<HTMLElement>('[class*="player-container"]') || document;
        const activeBarBtn = playerRoot.querySelector<HTMLElement>(
            '[class*="control-bar-"] [class*="control-bar-button-"][class*="active"]'
        );
        if (activeBarBtn && isElementVisible(activeBarBtn)) {
            activeBarBtn.click();
            return true;
        }

        // 4. Click the menu/drawer layer backdrop outside the drawer card
        if (this.clickDrawerBackdrop(topDrawer)) {
            return true;
        }

        // Fallback: click side-drawer-button if present anywhere in player
        const anySideBtn = playerRoot.querySelector<HTMLElement>('[class*="side-drawer-button"]');
        if (anySideBtn) {
            anySideBtn.click();
            return true;
        }

        return false;
    }

    private handlePlayerDrawerInput(
        entry: PerControllerRuntime,
        now: number,
        justPressed: Set<CanonicalButton>,
        held: Set<CanonicalButton>,
        leftStick: { x: number; y: number }
    ): void {
        const nb = this.config.navBindings;
        const pb = this.config.playerBindings;

        const upHeld = this.matchesAny(held, nb.navUp) || leftStick.y < -STICK_DIR_THRESHOLD;
        const downHeld = this.matchesAny(held, nb.navDown) || leftStick.y > STICK_DIR_THRESHOLD;
        const leftHeld = this.matchesAny(held, nb.navLeft) || leftStick.x < -STICK_DIR_THRESHOLD;
        const rightHeld = this.matchesAny(held, nb.navRight) || leftStick.x > STICK_DIR_THRESHOLD;

        if (this.shouldFireRepeat(entry, "nav:up", upHeld, now)) dispatchNavCommand({ cmd: "navigate", dir: "up" });
        if (this.shouldFireRepeat(entry, "nav:down", downHeld, now)) dispatchNavCommand({ cmd: "navigate", dir: "down" });
        if (this.shouldFireRepeat(entry, "nav:left", leftHeld, now)) dispatchNavCommand({ cmd: "navigate", dir: "left" });
        if (this.shouldFireRepeat(entry, "nav:right", rightHeld, now)) dispatchNavCommand({ cmd: "navigate", dir: "right" });

        if (this.matchesAny(justPressed, nb.confirm)) {
            this.activateFocusedControl();
        }
        // Pressing Back / Exit while any player dialog/menu is open closes ONLY that dialog,
        // never exiting the video player!
        if (this.matchesAny(justPressed, nb.back) || this.matchesAny(justPressed, pb.exitPlayer)) {
            this.closePlayerDrawers();
        }
    }

    private handlePlayerControlsBarInput(
        entry: PerControllerRuntime,
        now: number,
        justPressed: Set<CanonicalButton>,
        held: Set<CanonicalButton>,
        leftStick: { x: number; y: number }
    ): void {
        const nb = this.config.navBindings;
        const pb = this.config.playerBindings;

        // Toggle off with Start / focusPlayerControls or Back / exitPlayer
        if (
            this.matchesAny(justPressed, pb.focusPlayerControls) ||
            this.matchesAny(justPressed, nb.back) ||
            this.matchesAny(justPressed, pb.exitPlayer)
        ) {
            this.playerControlsFocused = false;
            dispatchNavCommand({ cmd: "blurFocus" });
            return;
        }

        const leftHeld = this.matchesAny(held, nb.navLeft) || leftStick.x < -STICK_DIR_THRESHOLD;
        const rightHeld = this.matchesAny(held, nb.navRight) || leftStick.x > STICK_DIR_THRESHOLD;
        const upHeld = this.matchesAny(held, nb.navUp) || leftStick.y < -STICK_DIR_THRESHOLD;
        const downHeld = this.matchesAny(held, nb.navDown) || leftStick.y > STICK_DIR_THRESHOLD;

        if (this.shouldFireRepeat(entry, "pbar:left", leftHeld, now)) {
            dispatchNavCommand({ cmd: "navigatePlayerControls", dir: "left" });
        }
        if (this.shouldFireRepeat(entry, "pbar:right", rightHeld, now)) {
            dispatchNavCommand({ cmd: "navigatePlayerControls", dir: "right" });
        }
        if (this.shouldFireRepeat(entry, "pbar:up", upHeld, now)) {
            dispatchNavCommand({ cmd: "navigatePlayerControls", dir: "up" });
        }
        if (this.shouldFireRepeat(entry, "pbar:down", downHeld, now)) {
            dispatchNavCommand({ cmd: "navigatePlayerControls", dir: "down" });
        }

        if (this.matchesAny(justPressed, nb.confirm)) {
            this.activateFocusedControl();
            // If clicking a control bar button opened a drawer (e.g. Subtitles/Audio/Episodes),
            // move focus into that drawer after it mounts.
            setTimeout(() => {
                if (isPlayerDrawerOpen()) {
                    dispatchNavCommand({ cmd: "focusFirst" });
                }
            }, 80);
        }
    }

    private handlePlayerInput(
        entry: PerControllerRuntime,
        now: number,
        justPressed: Set<CanonicalButton>,
        held: Set<CanonicalButton>,
        leftStick: { x: number; y: number }
    ): void {
        const b = this.config.playerBindings;

        if (this.matchesAny(justPressed, b.focusPlayerControls)) {
            this.playerControlsFocused = true;
            // Wake Stremio's auto-hidden player HUD, then focus the bottom control bar
            this.adapter?.sendMouseEvent({
                type: "move",
                x: Math.round(window.innerWidth / 2),
                y: Math.max(0, window.innerHeight - 60),
                viewportWidth: window.innerWidth,
                viewportHeight: window.innerHeight,
            });
            setTimeout(() => dispatchNavCommand({ cmd: "focusPlayerControls" }), 30);
            return;
        }

        if (this.matchesAny(justPressed, b.playPause)) {
            if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
                document.activeElement.blur();
            }
            this.sendPlayerKey("Space", " ");
        }
        if (this.matchesAny(justPressed, b.exitPlayer)) {
            if (isPlayerDrawerOpen()) {
                this.closePlayerDrawers();
            } else {
                window.history.back();
            }
            return;
        }

        const seekBackHeld = this.matchesAny(held, b.seekBack) || leftStick.x < -STICK_DIR_THRESHOLD;
        const seekFwdHeld = this.matchesAny(held, b.seekForward) || leftStick.x > STICK_DIR_THRESHOLD;
        const volUpHeld = this.matchesAny(held, b.volumeUp) || leftStick.y < -STICK_DIR_THRESHOLD;
        const volDownHeld = this.matchesAny(held, b.volumeDown) || leftStick.y > STICK_DIR_THRESHOLD;

        if (this.shouldFireRepeat(entry, "player:seekBack", seekBackHeld, now)) {
            this.sendPlayerKey("Left", "ArrowLeft");
        }
        if (this.shouldFireRepeat(entry, "player:seekFwd", seekFwdHeld, now)) {
            this.sendPlayerKey("Right", "ArrowRight");
        }
        if (this.shouldFireRepeat(entry, "player:seekBackLong", this.matchesAny(held, b.seekBackLong), now)) {
            this.sendPlayerKey("Left", "ArrowLeft", { shiftKey: true });
        }
        if (this.shouldFireRepeat(entry, "player:seekFwdLong", this.matchesAny(held, b.seekForwardLong), now)) {
            this.sendPlayerKey("Right", "ArrowRight", { shiftKey: true });
        }
        if (this.shouldFireRepeat(entry, "player:volUp", volUpHeld, now)) {
            this.sendPlayerKey("Up", "ArrowUp");
        }
        if (this.shouldFireRepeat(entry, "player:volDown", volDownHeld, now)) {
            this.sendPlayerKey("Down", "ArrowDown");
        }
        if (this.matchesAny(justPressed, b.prevChapter)) {
            this.sendPlayerKey("Left", "ArrowLeft", { altKey: true });
        }
        if (this.matchesAny(justPressed, b.nextChapter)) {
            this.sendPlayerKey("Right", "ArrowRight", { altKey: true });
        }
        if (this.matchesAny(justPressed, b.cycleSubtitles)) {
            const playerRoot = document.querySelector<HTMLElement>('[class*="player-container"]');
            const subBtn = playerRoot?.querySelector<HTMLElement>(
                '[class*="control-bar-"] [title*="Subtitle" i], [class*="control-bar-"] [aria-label*="Subtitle" i], [class*="subtitles-button"]'
            );
            if (subBtn) subBtn.click();
            else this.sendPlayerKey("S", "s");
        }
        if (this.matchesAny(justPressed, b.toggleFullscreen)) {
            if (this.adapter?.toggleFullscreen) {
                this.adapter.toggleFullscreen();
            } else {
                this.sendPlayerKey("F", "f");
            }
        }
        if (this.matchesAny(justPressed, b.toggleStats)) {
            this.sendPlayerKey("I", "i");
        }
        if (this.matchesAny(justPressed, b.cycleAspectRatio)) {
            this.sendPlayerKey("A", "A", { shiftKey: true });
        }
        if (this.matchesAny(justPressed, b.cycleAudioMode)) {
            this.sendPlayerKey("N", "N", { ctrlKey: true, shiftKey: true });
        }
        if (this.matchesAny(justPressed, b.openSubtitleSync)) {
            this.sendPlayerKey("S", "S", { ctrlKey: true, shiftKey: true });
        }
        if (this.matchesAny(justPressed, b.openShaderMenu)) {
            this.sendPlayerKey("U", "U", { ctrlKey: true, shiftKey: true });
        }
    }

    private scrollActiveContainer(deltaY: number): void {
        const active = document.activeElement as HTMLElement | null;
        let cur: HTMLElement | null = active;
        while (cur && cur !== document.documentElement) {
            const style = window.getComputedStyle(cur);
            if ((style.overflowY === "auto" || style.overflowY === "scroll") && cur.scrollHeight > cur.clientHeight + 4) {
                cur.scrollBy({ top: deltaY, behavior: "smooth" });
                return;
            }
            cur = cur.parentElement;
        }
        window.scrollBy({ top: deltaY, behavior: "smooth" });
    }

    private sendCursorMouse(type: "enter" | "move" | "down" | "up" | "wheel", deltaY?: number): void {
        this.ignoreMouseHideUntil = Date.now() + 180;
        this.adapter?.sendMouseEvent({
            type,
            x: this.cursorX,
            y: this.cursorY,
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
            deltaY,
        });
    }

    private ensureCursorElement(): HTMLDivElement {
        if (this.cursorEl && this.cursorEl.isConnected) return this.cursorEl;
        const el = document.createElement("div");
        el.id = CURSOR_ELEMENT_ID;
        Object.assign(el.style, {
            position: "fixed",
            left: "0px",
            top: "0px",
            width: "22px",
            height: "22px",
            borderRadius: "50%",
            border: "2px solid #ffffff",
            background: "rgba(123, 91, 245, 0.35)",
            boxShadow: "0 0 0 2px rgba(0,0,0,0.65), 0 4px 12px rgba(0,0,0,0.45)",
            pointerEvents: "none",
            zIndex: "2147483647",
            transform: "translate(-50%, -50%)",
            display: "none",
        });
        const dot = document.createElement("div");
        Object.assign(dot.style, {
            position: "absolute",
            left: "50%",
            top: "50%",
            width: "4px",
            height: "4px",
            borderRadius: "50%",
            background: "#ffffff",
            transform: "translate(-50%, -50%)",
        });
        el.appendChild(dot);
        document.body.appendChild(el);
        this.cursorEl = el;
        return el;
    }

    private setCursorActive(active: boolean, showToast: boolean): void {
        this.cursorActive = active;
        if (!active && this.cursorMouseDown) {
            this.cursorMouseDown = false;
            this.sendCursorMouse("up");
        }
        if (active) {
            const el = this.ensureCursorElement();
            el.style.left = `${this.cursorX}px`;
            el.style.top = `${this.cursorY}px`;
            el.style.display = "block";
            this.sendCursorMouse("enter");
        } else if (this.cursorEl) {
            this.cursorEl.style.display = "none";
        }
        if (showToast) {
            Helpers.createToast(
                "controllerCursorToast",
                "Virtual Mouse Cursor",
                active ? "Enabled (Stick to move, Confirm to click, Back to exit)" : "Disabled",
                "info",
                2000
            );
        }
    }

    private moveVirtualCursor(dx: number, dy: number, dtMs: number): void {
        // Gentle acceleration curve for fine precision + fast traversal
        const speed = this.config.cursorSpeed * (dtMs / 16.67);
        const curveX = Math.sign(dx) * Math.pow(Math.abs(dx), 1.35);
        const curveY = Math.sign(dy) * Math.pow(Math.abs(dy), 1.35);

        this.cursorX = Math.max(0, Math.min(window.innerWidth - 1, this.cursorX + curveX * speed));
        this.cursorY = Math.max(0, Math.min(window.innerHeight - 1, this.cursorY + curveY * speed));

        const el = this.ensureCursorElement();
        el.style.left = `${this.cursorX}px`;
        el.style.top = `${this.cursorY}px`;
        el.style.display = "block";

        this.sendCursorMouse("move");
    }

    public destroy(): void {
        this.stopLoop();
        this.cancelCapture();
        this.unsubHost?.();
        this.unsubHost = null;
        if (this.onWindowMouseMove) {
            window.removeEventListener("mousemove", this.onWindowMouseMove);
            this.onWindowMouseMove = null;
        }
        if (this.onWindowKeyDown) {
            window.removeEventListener("keydown", this.onWindowKeyDown, true);
            this.onWindowKeyDown = null;
        }
        this.adapter = null;
        this.cursorEl?.remove();
        this.cursorEl = null;
    }
}

export const controllerEngine = new ControllerEngine();
