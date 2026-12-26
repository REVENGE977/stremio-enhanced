import { STORAGE_KEYS } from "../../../constants";
import {
    CanonicalButton,
    ControllerConfig,
    GlyphStyle,
    NavAction,
    PlayerAction,
    ResolvedGlyphStyle,
} from "../../../interfaces/ControllerTypes";

const CONFIG_VERSION = 1;

export const DEFAULT_NAV_BINDINGS: Record<NavAction, CanonicalButton[]> = {
    navUp: ["dpup"],
    navDown: ["dpdown"],
    navLeft: ["dpleft"],
    navRight: ["dpright"],
    confirm: ["a"],
    back: ["b"],
    prevTab: ["lb"],
    nextTab: ["rb"],
    pageUp: ["lt"],
    pageDown: ["rt"],
    focusSearch: ["y"],
    openSettings: ["start"],
    toggleCursor: ["r3"],
};

export const DEFAULT_PLAYER_BINDINGS: Record<PlayerAction, CanonicalButton[]> = {
    playPause: ["a"],
    exitPlayer: ["b"],
    focusPlayerControls: ["start"],
    seekBack: ["dpleft"],
    seekForward: ["dpright"],
    seekBackLong: ["lt"],
    seekForwardLong: ["rt"],
    volumeUp: ["dpup"],
    volumeDown: ["dpdown"],
    prevChapter: ["lb"],
    nextChapter: ["rb"],
    cycleSubtitles: ["x"],
    toggleFullscreen: ["y"],
    toggleStats: ["select"],
    cycleAspectRatio: ["l3"],
    cycleAudioMode: [],
    openSubtitleSync: [],
    openShaderMenu: [],
};

export function createDefaultControllerConfig(): ControllerConfig {
    return {
        version: CONFIG_VERSION,
        enabled: false,
        ignoreUnfocused: true,
        leftDeadzone: 0.25,
        rightDeadzone: 0.25,
        repeatDelayMs: 350,
        repeatIntervalMs: 95,
        glyphStyle: "auto",
        cursorMode: "toggle",
        cursorSpeed: 12,
        navBindings: cloneBindings(DEFAULT_NAV_BINDINGS),
        playerBindings: cloneBindings(DEFAULT_PLAYER_BINDINGS),
    };
}

function cloneBindings<T extends string>(map: Record<T, CanonicalButton[]>): Record<T, CanonicalButton[]> {
    const out = {} as Record<T, CanonicalButton[]>;
    for (const key of Object.keys(map) as T[]) {
        out[key] = [...map[key]];
    }
    return out;
}

function clamp(val: unknown, min: number, max: number, fallback: number): number {
    if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
    return Math.max(min, Math.min(max, val));
}

function mergeBindings<T extends string>(
    defaults: Record<T, CanonicalButton[]>,
    saved: unknown
): Record<T, CanonicalButton[]> {
    const result = cloneBindings(defaults);
    if (!saved || typeof saved !== "object") return result;
    const record = saved as Record<string, unknown>;
    for (const key of Object.keys(defaults) as T[]) {
        const list = record[key];
        if (Array.isArray(list)) {
            result[key] = list.filter((item): item is CanonicalButton => typeof item === "string");
        }
    }
    return result;
}

export function loadControllerConfig(): ControllerConfig {
    const defaults = createDefaultControllerConfig();
    try {
        const raw = localStorage.getItem(STORAGE_KEYS.CONTROLLER_CONFIG);
        if (!raw) return defaults;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return defaults;

        const glyphStyle: GlyphStyle =
            parsed.glyphStyle === "xbox" ||
            parsed.glyphStyle === "playstation" ||
            parsed.glyphStyle === "nintendo" ||
            parsed.glyphStyle === "generic" ||
            parsed.glyphStyle === "auto"
                ? parsed.glyphStyle
                : defaults.glyphStyle;

        const cursorMode =
            parsed.cursorMode === "off" ||
            parsed.cursorMode === "toggle" ||
            parsed.cursorMode === "always"
                ? parsed.cursorMode
                : defaults.cursorMode;

        return {
            version: CONFIG_VERSION,
            enabled: Boolean(parsed.enabled),
            ignoreUnfocused: parsed.ignoreUnfocused !== false,
            leftDeadzone: clamp(parsed.leftDeadzone, 0.05, 0.6, defaults.leftDeadzone),
            rightDeadzone: clamp(parsed.rightDeadzone, 0.05, 0.6, defaults.rightDeadzone),
            repeatDelayMs: clamp(parsed.repeatDelayMs, 150, 800, defaults.repeatDelayMs),
            repeatIntervalMs: clamp(parsed.repeatIntervalMs, 40, 300, defaults.repeatIntervalMs),
            glyphStyle,
            cursorMode,
            cursorSpeed: clamp(parsed.cursorSpeed, 4, 28, defaults.cursorSpeed),
            navBindings: mergeBindings(DEFAULT_NAV_BINDINGS, parsed.navBindings),
            playerBindings: mergeBindings(DEFAULT_PLAYER_BINDINGS, parsed.playerBindings),
        };
    } catch {
        return defaults;
    }
}

export function saveControllerConfig(config: ControllerConfig): void {
    try {
        localStorage.setItem(STORAGE_KEYS.CONTROLLER_CONFIG, JSON.stringify(config));
    } catch {
        // Ignore quota / storage errors
    }
}

const BUTTON_LABELS: Record<ResolvedGlyphStyle, Record<CanonicalButton, string>> = {
    xbox: {
        a: "A", b: "B", x: "X", y: "Y",
        lb: "LB", rb: "RB", lt: "LT", rt: "RT",
        select: "View", start: "Menu",
        l3: "LS", r3: "RS",
        dpup: "D-Up", dpdown: "D-Down", dpleft: "D-Left", dpright: "D-Right",
    },
    playstation: {
        a: "Cross (✕)", b: "Circle (○)", x: "Square (□)", y: "Triangle (△)",
        lb: "L1", rb: "R1", lt: "L2", rt: "R2",
        select: "Select / Share", start: "Start / Options",
        l3: "L3", r3: "R3",
        dpup: "D-Up", dpdown: "D-Down", dpleft: "D-Left", dpright: "D-Right",
    },
    nintendo: {
        a: "B", b: "A", x: "Y", y: "X",
        lb: "L", rb: "R", lt: "ZL", rt: "ZR",
        select: "Minus (-)", start: "Plus (+)",
        l3: "L3", r3: "R3",
        dpup: "D-Up", dpdown: "D-Down", dpleft: "D-Left", dpright: "D-Right",
    },
    generic: {
        a: "South (A)", b: "East (B)", x: "West (X)", y: "North (Y)",
        lb: "L1 / LB", rb: "R1 / RB", lt: "L2 / LT", rt: "R2 / RT",
        select: "Select", start: "Start",
        l3: "L3", r3: "R3",
        dpup: "D-Up", dpdown: "D-Down", dpleft: "D-Left", dpright: "D-Right",
    },
};

export function formatButtonLabel(button: CanonicalButton, style: ResolvedGlyphStyle): string {
    return BUTTON_LABELS[style]?.[button] || BUTTON_LABELS.xbox[button] || button;
}

export const NAV_ACTION_LABELS: Record<NavAction, string> = {
    navUp: "Move Up",
    navDown: "Move Down",
    navLeft: "Move Left",
    navRight: "Move Right",
    confirm: "Select / Confirm",
    back: "Back / Close Modal",
    prevTab: "Previous Sidebar Tab",
    nextTab: "Next Sidebar Tab",
    pageUp: "Scroll Page Up",
    pageDown: "Scroll Page Down",
    focusSearch: "Focus Search Bar",
    openSettings: "Open Settings",
    toggleCursor: "Toggle Virtual Mouse Cursor",
};

export const PLAYER_ACTION_LABELS: Record<PlayerAction, string> = {
    playPause: "Play / Pause",
    exitPlayer: "Exit Player / Close Menu",
    focusPlayerControls: "Focus Bottom Player Bar",
    seekBack: "Seek Backward (-10s)",
    seekForward: "Seek Forward (+10s)",
    seekBackLong: "Seek Backward Long (-60s)",
    seekForwardLong: "Seek Forward Long (+60s)",
    volumeUp: "Volume Up",
    volumeDown: "Volume Down",
    prevChapter: "Previous Chapter",
    nextChapter: "Next Chapter",
    cycleSubtitles: "Open / Toggle Subtitles",
    toggleFullscreen: "Toggle Fullscreen",
    toggleStats: "Toggle Stats for Nerds",
    cycleAspectRatio: "Cycle Aspect Ratio",
    cycleAudioMode: "Cycle Audio Mode",
    openSubtitleSync: "One-Click Subtitle Sync",
    openShaderMenu: "Open Quick Shader Menu",
};
