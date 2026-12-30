import * as path from "path";
import { BrowserWindow, ipcMain } from "electron";
import { IPC_CHANNELS } from "../constants";
import {
    CanonicalButton,
    ConnectedControllerInfo,
    ControllerAxesState,
    ControllerButtonsState,
    ControllerKeyEvent,
    ControllerMouseEvent,
    HostControllerEvent,
    ResolvedGlyphStyle,
} from "../interfaces/ControllerTypes";
import { isWindowFullscreen, setWindowFullscreen } from "../utils/WindowFullscreen";
import { getLogger } from "../utils/logger";

const logger = getLogger("GamepadController");

const STATE_EMIT_INTERVAL_MS = 16; // ~60Hz max state emission per controller
const IS_GAMESCOPE = Boolean(
    process.env.GAMESCOPE_WAYLAND_DISPLAY ||
    process.env.SteamGamepadUI
);

interface OpenedDevice {
    key: string;
    info: ConnectedControllerInfo;
    kind: "controller" | "joystick";
    instance: any;
    lastEmitTs: number;
    pendingTimer: ReturnType<typeof setTimeout> | null;
    lastButtonsJson: string;
    // DirectInput / PS2 adapters can report uninitialized axes at +/-1.0 or stuck buttons at open.
    // Ignore any axis/button that is already active on open until it first returns to rest.
    saturatedInitialAxes: Set<number>;
    stuckInitialButtons: Set<number>;
    // @kmamal/sdl maps GameController triggers through joystick::mapAxisValue using the raw
    // joystick axis initial state. On Linux evdev (SteamOS / Steam Virtual Gamepad / Xbox / etc.),
    // raw trigger axes have initial = -32768 while SDL_GameControllerGetAxis returns 0 at rest,
    // yielding (0 - (-32768)) / 65535 = +0.5000076 at rest (which trips BUTTON_PRESS_THRESHOLD=0.5).
    // Track each trigger's resting baseline and rescale [baseline..1] -> [0..1].
    ltBaseline: number;
    rtBaseline: number;
}

let getWindowFn: (() => BrowserWindow | null) | null = null;
let sdlModule: any = null;
let sdlLoadError: string | null = null;
let enabled = false;
let listenersAttached = false;
const openedDevices = new Map<string, OpenedDevice>();

function createEmptyButtons(): ControllerButtonsState {
    return {
        a: 0, b: 0, x: 0, y: 0,
        lb: 0, rb: 0, lt: 0, rt: 0,
        select: 0, start: 0,
        l3: 0, r3: 0,
        dpup: 0, dpdown: 0, dpleft: 0, dpright: 0,
    };
}

function inferGlyphStyle(name: string, vendor?: number): ResolvedGlyphStyle {
    const lower = (name || "").toLowerCase();
    // Sony VID 0x054c, Twin USB / PlayStation adapters (0x0810, 0x0e8f, etc.)
    if (
        vendor === 0x054c ||
        vendor === 0x0810 ||
        lower.includes("dualshock") ||
        lower.includes("dualsense") ||
        lower.includes("playstation") ||
        lower.includes("ps2") ||
        lower.includes("ps3") ||
        lower.includes("ps4") ||
        lower.includes("ps5") ||
        lower.includes("ps(r)") ||
        lower.includes("twin usb")
    ) {
        return "playstation";
    }
    // Nintendo VID 0x057e
    if (
        vendor === 0x057e ||
        lower.includes("nintendo") ||
        lower.includes("switch") ||
        lower.includes("joy-con") ||
        lower.includes("pro controller")
    ) {
        return "nintendo";
    }
    // Microsoft / Xbox / Steam Virtual Gamepad (emulates Xbox 360 layout)
    if (
        vendor === 0x045e ||
        vendor === 0x28de ||
        lower.includes("xbox") ||
        lower.includes("x-box") ||
        lower.includes("xinput") ||
        lower.includes("steam")
    ) {
        return "xbox";
    }
    return "generic";
}

function sendEventToRenderer(event: HostControllerEvent): void {
    const win = getWindowFn?.();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    try {
        win.webContents.send(IPC_CHANNELS.CONTROLLER_EVENT, event);
    } catch {
        // Ignore IPC send errors during teardown
    }
}

function isWindowEffectivelyFocused(): boolean {
    const win = getWindowFn?.();
    if (!win || win.isDestroyed()) return false;
    if (IS_GAMESCOPE) {
        return !win.isMinimized() && win.isVisible();
    }
    return win.isFocused();
}

function clampAxis(val: unknown): number {
    if (typeof val !== "number" || !Number.isFinite(val)) return 0;
    return Math.max(-1, Math.min(1, val));
}

function clampTriggerRaw(val: unknown): number {
    if (typeof val !== "number" || !Number.isFinite(val)) return 0;
    return Math.max(0, Math.min(1, val));
}

function normalizeTrigger(raw: unknown, baseline: number): { value: number; nextBaseline: number } {
    const clamped = clampTriggerRaw(raw);
    const nextBaseline = clamped < baseline ? (clamped < 0.02 ? 0 : clamped) : baseline;
    const span = 1 - nextBaseline;
    if (span <= 0.05) {
        return { value: 0, nextBaseline };
    }
    const value = Math.max(0, Math.min(1, (clamped - nextBaseline) / span));
    return { value, nextBaseline };
}

function readSdlControllerState(
    entry: OpenedDevice
): { buttons: ControllerButtonsState; axes: ControllerAxesState } {
    // Read internal _buttons/_axes directly to avoid re-entrant Globals.events.poll()
    // inside SDL event callbacks (which causes stack overflow / dropped release events).
    const inst = entry.instance;
    const b = inst?._buttons || {};
    const a = inst?._axes || {};
    const ltNorm = normalizeTrigger(a.leftTrigger, entry.ltBaseline);
    entry.ltBaseline = ltNorm.nextBaseline;
    const rtNorm = normalizeTrigger(a.rightTrigger, entry.rtBaseline);
    entry.rtBaseline = rtNorm.nextBaseline;

    const buttons: ControllerButtonsState = {
        a: b.a ? 1 : 0,
        b: b.b ? 1 : 0,
        x: b.x ? 1 : 0,
        y: b.y ? 1 : 0,
        lb: b.leftShoulder ? 1 : 0,
        rb: b.rightShoulder ? 1 : 0,
        lt: ltNorm.value,
        rt: rtNorm.value,
        select: b.back ? 1 : 0,
        start: b.start ? 1 : 0,
        l3: b.leftStick ? 1 : 0,
        r3: b.rightStick ? 1 : 0,
        dpup: b.dpadUp ? 1 : 0,
        dpdown: b.dpadDown ? 1 : 0,
        dpleft: b.dpadLeft ? 1 : 0,
        dpright: b.dpadRight ? 1 : 0,
    };

    const axes: ControllerAxesState = {
        lx: clampAxis(a.leftStickX),
        ly: clampAxis(a.leftStickY),
        rx: clampAxis(a.rightStickX),
        ry: clampAxis(a.rightStickY),
    };

    return { buttons, axes };
}

function readSdlJoystickState(
    inst: any,
    glyphStyle: ResolvedGlyphStyle,
    saturatedInitialAxes: Set<number>,
    stuckInitialButtons: Set<number>
): { buttons: ControllerButtonsState; axes: ControllerAxesState } {
    // Read internal _buttons/_axes/_hats directly to avoid re-entrant Globals.events.poll().
    const rawButtons: boolean[] = Array.isArray(inst?._buttons) ? inst._buttons : [];
    const rawAxes: number[] = Array.isArray(inst?._axes) ? inst._axes : [];
    const rawHats: string[] = Array.isArray(inst?._hats) ? inst._hats : [];

    const buttons = createEmptyButtons();
    const btn = (idx: number): number => {
        const pressed = Boolean(rawButtons[idx]);
        if (stuckInitialButtons.has(idx)) {
            if (!pressed) {
                stuckInitialButtons.delete(idx);
            }
            return 0;
        }
        return pressed ? 1 : 0;
    };

    if (glyphStyle === "playstation") {
        // Common PS2-to-USB / PlayStation DirectInput adapter button order:
        // 0: Triangle (y), 1: Circle (b), 2: Cross (a), 3: Square (x),
        // 4: L2 (lt), 5: R2 (rt), 6: L1 (lb), 7: R1 (rb),
        // 8: Select, 9: Start, 10: L3, 11: R3
        buttons.y = btn(0);
        buttons.b = btn(1);
        buttons.a = btn(2);
        buttons.x = btn(3);
        buttons.lt = btn(4);
        buttons.rt = btn(5);
        buttons.lb = btn(6);
        buttons.rb = btn(7);
        buttons.select = btn(8);
        buttons.start = btn(9);
        buttons.l3 = btn(10);
        buttons.r3 = btn(11);
    } else {
        // Standard DirectInput generic gamepad order
        buttons.a = btn(0);
        buttons.b = btn(1);
        buttons.x = btn(2);
        buttons.y = btn(3);
        buttons.lb = btn(4);
        buttons.rb = btn(5);
        buttons.lt = btn(6);
        buttons.rt = btn(7);
        buttons.select = btn(8);
        buttons.start = btn(9);
        buttons.l3 = btn(10);
        buttons.r3 = btn(11);
    }

    // D-pad via hat 0 (most USB adapters report D-pad as hat)
    const hat0 = typeof rawHats[0] === "string" ? rawHats[0].toLowerCase() : "";
    if (hat0.includes("up")) buttons.dpup = 1;
    if (hat0.includes("down")) buttons.dpdown = 1;
    if (hat0.includes("left")) buttons.dpleft = 1;
    if (hat0.includes("right")) buttons.dpright = 1;

    // Some PS2 adapters report D-pad as buttons 12..15 instead of hat
    if (!hat0 || hat0 === "centered") {
        if (rawButtons.length >= 16) {
            if (btn(12)) buttons.dpup = 1;
            if (btn(13)) buttons.dpright = 1;
            if (btn(14)) buttons.dpdown = 1;
            if (btn(15)) buttons.dpleft = 1;
        }
    }

    const readCleanAxis = (idx: number): number => {
        const val = clampAxis(rawAxes[idx]);
        if (saturatedInitialAxes.has(idx)) {
            if (Math.abs(val) < 0.5) {
                saturatedInitialAxes.delete(idx);
            } else {
                return 0;
            }
        }
        return val;
    };

    const axes: ControllerAxesState = {
        lx: readCleanAxis(0),
        ly: readCleanAxis(1),
        rx: readCleanAxis(2),
        ry: readCleanAxis(3),
    };

    return { buttons, axes };
}

function emitDeviceState(entry: OpenedDevice, immediate = false): void {
    if (!enabled) return;

    const now = Date.now();
    const { buttons, axes } = entry.kind === "controller"
        ? readSdlControllerState(entry)
        : readSdlJoystickState(
            entry.instance,
            entry.info.glyphStyle,
            entry.saturatedInitialAxes,
            entry.stuckInitialButtons
        );

    const buttonsJson = JSON.stringify(buttons);
    const buttonsChanged = buttonsJson !== entry.lastButtonsJson;

    if (!immediate && !buttonsChanged && now - entry.lastEmitTs < STATE_EMIT_INTERVAL_MS) {
        if (!entry.pendingTimer) {
            const delay = Math.max(1, STATE_EMIT_INTERVAL_MS - (now - entry.lastEmitTs));
            entry.pendingTimer = setTimeout(() => {
                entry.pendingTimer = null;
                if (openedDevices.has(entry.key)) {
                    emitDeviceState(entry, true);
                }
            }, delay);
        }
        return;
    }

    if (entry.pendingTimer) {
        clearTimeout(entry.pendingTimer);
        entry.pendingTimer = null;
    }

    entry.lastEmitTs = now;
    entry.lastButtonsJson = buttonsJson;

    sendEventToRenderer({
        type: "state",
        id: entry.key,
        buttons,
        axes,
        focused: isWindowEffectivelyFocused(),
    });
}

function deviceKey(device: any, kind: "controller" | "joystick"): string {
    const id = device?.id ?? device?.path ?? device?.name ?? "unknown";
    return `${kind}:${String(id)}`;
}

function isControllerAlreadyOpenForDevice(device: any): boolean {
    for (const entry of openedDevices.values()) {
        if (entry.kind === "controller") {
            const openDev = entry.instance?.device;
            if (!openDev) continue;
            if (openDev.id !== undefined && openDev.id === device.id) return true;
            if (openDev.path && device.path && openDev.path === device.path) return true;
        }
    }
    return false;
}

function openSdlDevice(device: any, kind: "controller" | "joystick"): void {
    if (!enabled || !sdlModule || !device) return;

    const key = deviceKey(device, kind);
    if (openedDevices.has(key)) return;
    if (kind === "joystick" && isControllerAlreadyOpenForDevice(device)) return;

    try {
        const instance = kind === "controller"
            ? sdlModule.controller.openDevice(device)
            : sdlModule.joystick.openDevice(device);

        const name = String(device.name || "Game Controller").trim();
        const glyphStyle = inferGlyphStyle(name, device.vendor);
        const info: ConnectedControllerInfo = {
            id: key,
            name,
            glyphStyle,
            isStandardMapped: kind === "controller",
        };

        const saturatedInitialAxes = new Set<number>();
        const stuckInitialButtons = new Set<number>();
        let ltBaseline = 0;
        let rtBaseline = 0;
        if (kind === "controller") {
            const rawLt = clampTriggerRaw(instance?._axes?.leftTrigger);
            const rawRt = clampTriggerRaw(instance?._axes?.rightTrigger);
            ltBaseline = rawLt >= 0.02 ? rawLt : 0;
            rtBaseline = rawRt >= 0.02 ? rawRt : 0;
        } else if (kind === "joystick") {
            if (Array.isArray(instance?._axes)) {
                for (let i = 0; i < Math.min(4, instance._axes.length); i++) {
                    if (Math.abs(clampAxis(instance._axes[i])) > 0.45) {
                        saturatedInitialAxes.add(i);
                    }
                }
            }
            if (Array.isArray(instance?._buttons)) {
                for (let i = 0; i < instance._buttons.length; i++) {
                    if (instance._buttons[i]) {
                        stuckInitialButtons.add(i);
                    }
                }
            }
        }

        const entry: OpenedDevice = {
            key,
            info,
            kind,
            instance,
            lastEmitTs: 0,
            pendingTimer: null,
            lastButtonsJson: "",
            saturatedInitialAxes,
            stuckInitialButtons,
            ltBaseline,
            rtBaseline,
        };

        openedDevices.set(key, entry);

        const onInput = () => {
            setImmediate(() => {
                if (openedDevices.has(key)) emitDeviceState(entry, false);
            });
        };
        const onButton = () => {
            setImmediate(() => {
                if (openedDevices.has(key)) emitDeviceState(entry, true);
            });
        };
        const onClose = () => closeOpenedDevice(key, false);

        if (kind === "controller") {
            instance.on("buttonDown", onButton);
            instance.on("buttonUp", onButton);
            instance.on("axisMotion", onInput);
            instance.on("close", onClose);
        } else {
            instance.on("buttonDown", onButton);
            instance.on("buttonUp", onButton);
            instance.on("hatMotion", onButton);
            instance.on("axisMotion", onInput);
            instance.on("close", onClose);
        }

        updateSdlPollRate();
        logger.info(`Opened ${kind}: "${name}" (${key}, glyphs=${glyphStyle})`);
        sendEventToRenderer({ type: "connected", controller: info });
        emitDeviceState(entry, true);
    } catch (err) {
        logger.warn(`Failed to open ${kind} "${device?.name || "unknown"}": ${err}`);
    }
}

function closeOpenedDevice(key: string, callClose = true): void {
    const entry = openedDevices.get(key);
    if (!entry) return;
    openedDevices.delete(key);

    if (entry.pendingTimer) {
        clearTimeout(entry.pendingTimer);
        entry.pendingTimer = null;
    }

    if (callClose) {
        try {
            entry.instance?.close?.();
        } catch {
            // Ignore close errors
        }
    }

    logger.info(`Closed controller: "${entry.info.name}" (${key})`);
    sendEventToRenderer({ type: "disconnected", id: key });
    updateSdlPollRate();
}

function closeAllDevices(): void {
    for (const key of Array.from(openedDevices.keys())) {
        closeOpenedDevice(key, true);
    }
}

function onControllerAdded(event: any): void {
    if (!enabled) return;
    const device = event?.device;
    if (!device) return;
    // If a joystick fallback was open for the same hardware, replace it with the mapped controller
    for (const [key, entry] of Array.from(openedDevices.entries())) {
        if (entry.kind === "joystick") {
            const openDev = entry.instance?.device;
            if (openDev && (openDev.id === device.id || (openDev.path && openDev.path === device.path))) {
                closeOpenedDevice(key, true);
            }
        }
    }
    openSdlDevice(device, "controller");
}

function onControllerRemoved(event: any): void {
    const device = event?.device;
    if (!device) return;
    closeOpenedDevice(deviceKey(device, "controller"), true);
}

function onJoystickAdded(event: any): void {
    if (!enabled) return;
    const device = event?.device;
    if (!device) return;
    // Slight delay so sdl.controller deviceAdd fires first if this device is mapped
    setTimeout(() => {
        if (enabled && !isControllerAlreadyOpenForDevice(device)) {
            openSdlDevice(device, "joystick");
        }
    }, 80);
}

function onJoystickRemoved(event: any): void {
    const device = event?.device;
    if (!device) return;
    closeOpenedDevice(deviceKey(device, "joystick"), true);
}

const STALE_SDL_INSTANCE_ERROR = /SDL_(?:GameController|Joystick)FromInstanceID\(\d+\)/i;

function isStaleSdlInstanceError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err ?? "");
    return STALE_SDL_INSTANCE_ERROR.test(msg);
}

/**
 * Work around @kmamal/sdl 0.11.x throwing uncaught exceptions from its internal
 * `setInterval` poll loop when a controller disconnects while stale events remain
 * in the same SDL_PollEvent batch (or when closing an already-invalidated handle).
 * Because @kmamal/sdl's `poll()` has no try/finally, a single throw also leaves its
 * `polling` flag stuck `true` forever, breaking subsequent disconnect/reconnect events.
 */
function patchSdlBindings(): void {
    try {
        const sdlEntry = require.resolve("@kmamal/sdl");
        const bindingsPath = path.join(path.dirname(sdlEntry), "bindings.js");
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const bindings = require(bindingsPath);
        if (!bindings || typeof bindings !== "object") return;

        for (const method of ["events_poll", "controller_close", "joystick_close"] as const) {
            const orig = bindings[method];
            if (typeof orig !== "function" || orig.__stremioEnhancedPatched) continue;

            const wrapped = function (this: unknown, ...args: unknown[]) {
                try {
                    return orig.apply(this, args);
                } catch (err) {
                    if (isStaleSdlInstanceError(err)) {
                        logger.warn(`Ignored stale SDL instance error in ${method}: ${err}`);
                        return undefined;
                    }
                    throw err;
                }
            };
            (wrapped as any).__stremioEnhancedPatched = true;
            bindings[method] = wrapped;
        }
    } catch (err) {
        logger.warn(`Could not patch @kmamal/sdl bindings: ${err}`);
    }
}

function ensureSdlLoaded(): boolean {
    if (sdlModule) return true;
    try {
        // Patch @kmamal/sdl's native bindings BEFORE loading the module so its
        // internal poll timer uses the guarded wrappers from the very first tick.
        patchSdlBindings();

        // Lazy-load @kmamal/sdl only when Enhanced Controller Support is turned ON.
        // SDL2 automatically respects Steam's SDL_GAMECONTROLLERCONFIG and
        // SDL_GAMECONTROLLER_IGNORE_DEVICES env vars (critical for Gamescope / Steam Input).
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        sdlModule = require("@kmamal/sdl");
        sdlLoadError = null;
        logger.info("Loaded @kmamal/sdl successfully.");
        return true;
    } catch (err: any) {
        sdlLoadError = err?.message || String(err);
        logger.error(`Failed to load @kmamal/sdl: ${sdlLoadError}`);
        return false;
    }
}

function attachSdlListeners(): void {
    if (listenersAttached || !sdlModule) return;
    listenersAttached = true;

    sdlModule.controller.on("deviceAdd", onControllerAdded);
    sdlModule.controller.on("deviceRemove", onControllerRemoved);
    sdlModule.joystick.on("deviceAdd", onJoystickAdded);
    sdlModule.joystick.on("deviceRemove", onJoystickRemoved);
}

function detachSdlListeners(): void {
    if (!listenersAttached || !sdlModule) return;
    listenersAttached = false;

    sdlModule.controller.off("deviceAdd", onControllerAdded);
    sdlModule.controller.off("deviceRemove", onControllerRemoved);
    sdlModule.joystick.off("deviceAdd", onJoystickAdded);
    sdlModule.joystick.off("deviceRemove", onJoystickRemoved);
}

/**
 * @kmamal/sdl polls about 1000 times a second as soon as anything listens for events, even with no controller
 * connected. Once a second is enough to notice one being plugged in.
 */
function updateSdlPollRate(): void {
    if (!sdlModule) return;
    try {
        const globalsPath = path.join(path.dirname(require.resolve("@kmamal/sdl")), "globals.js");
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { events } = require(globalsPath);
        if (enabled && openedDevices.size > 0) events.switchToPollingFast();
        else events.switchToPollingSlow();
    } catch (err) {
        logger.warn(`Could not change the controller poll rate: ${err}`);
    }
}

function scanAndOpenExistingDevices(): void {
    if (!sdlModule || !enabled) return;

    const controllers = Array.isArray(sdlModule.controller.devices) ? sdlModule.controller.devices : [];
    for (const dev of controllers) {
        openSdlDevice(dev, "controller");
    }

    const joysticks = Array.isArray(sdlModule.joystick.devices) ? sdlModule.joystick.devices : [];
    for (const dev of joysticks) {
        if (!isControllerAlreadyOpenForDevice(dev)) {
            openSdlDevice(dev, "joystick");
        }
    }
}

function setEnabled(nextEnabled: boolean): { ok: boolean; error?: string } {
    if (nextEnabled === enabled) {
        if (nextEnabled) {
            scanAndOpenExistingDevices();
            for (const entry of openedDevices.values()) {
                sendEventToRenderer({ type: "connected", controller: entry.info });
                emitDeviceState(entry, true);
            }
        }
        return { ok: true };
    }

    if (nextEnabled) {
        if (!ensureSdlLoaded()) {
            return { ok: false, error: sdlLoadError || "Failed to load SDL2 controller backend." };
        }
        enabled = true;
        attachSdlListeners();
        scanAndOpenExistingDevices();
        updateSdlPollRate();
        logger.info("Enhanced Controller Support enabled (SDL2 host active).");
        return { ok: true };
    } else {
        enabled = false;
        closeAllDevices();
        detachSdlListeners();
        updateSdlPollRate();
        logger.info("Enhanced Controller Support disabled (SDL2 host stopped).");
        return { ok: true };
    }
}

function handleMouseEvent(ev: ControllerMouseEvent): void {
    if (!enabled) return;
    const win = getWindowFn?.();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;

    const [contentW, contentH] = win.getContentSize();
    const scaleX = ev.viewportWidth && ev.viewportWidth > 0 ? contentW / ev.viewportWidth : win.webContents.getZoomFactor();
    const scaleY = ev.viewportHeight && ev.viewportHeight > 0 ? contentH / ev.viewportHeight : win.webContents.getZoomFactor();

    const x = Math.max(0, Math.min(Math.max(1, contentW - 1), Math.round(ev.x * scaleX)));
    const y = Math.max(0, Math.min(Math.max(1, contentH - 1), Math.round(ev.y * scaleY)));

    try {
        if (ev.type === "enter") {
            win.webContents.sendInputEvent({ type: "mouseEnter", x, y });
            win.webContents.sendInputEvent({ type: "mouseMove", x, y });
        } else if (ev.type === "move") {
            win.webContents.sendInputEvent({ type: "mouseMove", x, y });
        } else if (ev.type === "down") {
            win.webContents.sendInputEvent({ type: "mouseMove", x, y });
            win.webContents.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
        } else if (ev.type === "up") {
            win.webContents.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
        } else if (ev.type === "wheel") {
            win.webContents.sendInputEvent({
                type: "mouseWheel",
                x,
                y,
                deltaX: 0,
                deltaY: Math.round(ev.deltaY || 0),
                canScroll: true,
            });
        }
    } catch {
        // Ignore input injection errors if window is transitioning
    }
}

function handleKeyEvent(ev: ControllerKeyEvent): void {
    if (!enabled) return;
    const win = getWindowFn?.();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    if (!ev || typeof ev.keyCode !== "string" || !ev.keyCode) return;

    const modifiers = Array.isArray(ev.modifiers) ? ev.modifiers : [];
    try {
        win.webContents.sendInputEvent({
            type: "keyDown",
            keyCode: ev.keyCode,
            modifiers,
        });
        win.webContents.sendInputEvent({
            type: "keyUp",
            keyCode: ev.keyCode,
            modifiers,
        });
    } catch {
        // Ignore input injection errors if window is transitioning
    }
}

export const gamepadController = {
    initIPC(getWindow: () => BrowserWindow | null): void {
        getWindowFn = getWindow;

        ipcMain.handle(IPC_CHANNELS.CONTROLLER_SET_ENABLED, (_, nextEnabled: boolean) => {
            return setEnabled(Boolean(nextEnabled));
        });

        ipcMain.handle(IPC_CHANNELS.CONTROLLER_GET_CONNECTED, (): ConnectedControllerInfo[] => {
            return Array.from(openedDevices.values()).map((entry) => entry.info);
        });

        ipcMain.on(IPC_CHANNELS.CONTROLLER_MOUSE_EVENT, (_, ev: ControllerMouseEvent) => {
            if (ev && typeof ev.x === "number" && typeof ev.y === "number") {
                handleMouseEvent(ev);
            }
        });

        ipcMain.on(IPC_CHANNELS.CONTROLLER_KEY_EVENT, (_, ev: ControllerKeyEvent) => {
            handleKeyEvent(ev);
        });

        ipcMain.on(IPC_CHANNELS.CONTROLLER_TOGGLE_FULLSCREEN, () => {
            const win = getWindowFn?.();
            if (win && !win.isDestroyed()) {
                setWindowFullscreen(win, !isWindowFullscreen(win));
            }
        });
    },

    destroy(): void {
        enabled = false;
        closeAllDevices();
    },
};

export type { CanonicalButton };
