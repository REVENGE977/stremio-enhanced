import {
    CanonicalButton,
    GlyphStyle,
    NavAction,
    PlayerAction,
    VirtualCursorMode,
} from "../../../interfaces/ControllerTypes";
import {
    formatButtonLabel,
    NAV_ACTION_LABELS,
    PLAYER_ACTION_LABELS,
} from "../controller/controllerConfig";
import { controllerEngine } from "../controller/controllerEngine";
import Helpers from "../../../utils/Helpers";
import {
    createButton,
    createOptionRow,
    createSelectOption,
    createSliderOption,
    createSubsectionTitle,
    createToggleOption,
} from "../../../components/ui-controls/uiControls";
import { isTrustedUserEvent } from "../../utils/trustedEvents";

export function buildControllerCategoryContent(category: HTMLElement): void {
    const cfg = controllerEngine.getConfig();

    // General & Master Toggle
    category.appendChild(createSubsectionTitle("General"));

    const masterToggle = createToggleOption({
        id: "enhancedControllerEnabledToggle",
        label: "Enable Enhanced Controller Support (SDL2)",
        description: "Replaces Stremio's built-in gamepad handler with a full SDL2 controller engine supporting Xbox, PlayStation, Switch, Steam Input / Gamescope, and generic USB adapters with custom bindings, deadzones, and virtual cursor.",
        checked: cfg.enabled,
        onChange: async (next) => {
            const res = await controllerEngine.updateConfig({ enabled: next });
            if (!res.ok) {
                masterToggle.setChecked(false);
                Helpers.createToast(
                    "controllerEnableError",
                    "Controller Backend Error",
                    res.error || "Could not initialize SDL2 controller backend.",
                    "fail",
                    5000
                );
            }
            syncConnectedStatus();
            syncBindingsList();
        },
    });
    category.appendChild(masterToggle.row);

    // Connected controllers readout
    const statusOption = document.createElement("div");
    statusOption.className = "enhanced-option";
    statusOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Connected Controllers</div>
            <div id="enhanced-controller-status-list" class="enhanced-option-description"></div>
        </div>
    `;
    const statusListEl = statusOption.querySelector<HTMLElement>("#enhanced-controller-status-list")!;
    const syncConnectedStatus = () => {
        const currentCfg = controllerEngine.getConfig();
        if (!currentCfg.enabled) {
            statusListEl.textContent = "Enable Enhanced Controller Support above to detect connected controllers.";
            return;
        }
        const list = controllerEngine.getConnectedControllers();
        if (list.length === 0) {
            statusListEl.textContent = "No controllers detected. Plug in or wake your controller (supports Xbox, PlayStation, Switch, Steam Input, and USB adapters).";
            return;
        }
        statusListEl.innerHTML = list
            .map((c) => `<b>${escapeHtml(c.name)}</b> <span style="opacity:0.7;">(${c.glyphStyle}, ${c.isStandardMapped ? "SDL mapped" : "generic joystick"})</span>`)
            .join("<br/>");
    };
    category.appendChild(statusOption);

    // Ignore Unfocused
    const focusToggle = createToggleOption({
        id: "enhancedControllerIgnoreUnfocusedToggle",
        label: "Ignore Input When Window Unfocused",
        description: "Prevents controller inputs from controlling Stremio while another app or game has focus. (Automatically adjusted for Gamescope.)",
        checked: cfg.ignoreUnfocused,
        onChange: (next) => {
            controllerEngine.updateConfig({ ignoreUnfocused: next }).catch(() => {});
        },
    });
    category.appendChild(focusToggle.row);

    // Button Glyph Style selector
    const { row: glyphOption } = createSelectOption({
        id: "enhancedControllerGlyphSelect",
        label: "Button Labels / Glyph Style",
        description: "Choose how controller buttons are labeled in the remapper.",
        value: cfg.glyphStyle,
        options: [
            { value: "auto", label: "Auto-detect" },
            { value: "xbox", label: "Xbox (A / B / X / Y)" },
            { value: "playstation", label: "PlayStation (✕ / ○ / □ / △)" },
            { value: "nintendo", label: "Nintendo (B / A / Y / X)" },
            { value: "generic", label: "Generic" },
        ],
        onChange: (val) => {
            controllerEngine.updateConfig({ glyphStyle: val as GlyphStyle }).then(() => {
                syncBindingsList();
            }).catch(() => {});
        },
    });
    category.appendChild(glyphOption);

    // Stick & Cursor Tuning
    category.appendChild(createSubsectionTitle("Stick & Virtual Cursor Tuning"));

    category.appendChild(createSliderOption({
        id: "enhancedControllerLeftDeadzone",
        label: "Left Stick Deadzone",
        description: "Ignore small stick drift on the left analog stick.",
        min: 0.05, max: 0.6, step: 0.05, value: cfg.leftDeadzone,
        formatValue: (v) => `${Math.round(v * 100)}%`,
        onChange: (v) => { controllerEngine.updateConfig({ leftDeadzone: v }).catch(() => {}); },
    }));

    category.appendChild(createSliderOption({
        id: "enhancedControllerRightDeadzone",
        label: "Right Stick Deadzone",
        description: "Ignore small stick drift on the right analog stick (used for virtual cursor / scrolling).",
        min: 0.05, max: 0.6, step: 0.05, value: cfg.rightDeadzone,
        formatValue: (v) => `${Math.round(v * 100)}%`,
        onChange: (v) => { controllerEngine.updateConfig({ rightDeadzone: v }).catch(() => {}); },
    }));

    category.appendChild(createSliderOption({
        id: "enhancedControllerRepeatDelay",
        label: "Navigation Repeat Delay",
        description: "Time before holding a direction starts repeating.",
        min: 150, max: 700, step: 25, value: cfg.repeatDelayMs,
        formatValue: (v) => `${Math.round(v)}ms`,
        onChange: (v) => { controllerEngine.updateConfig({ repeatDelayMs: v }).catch(() => {}); },
    }));

    category.appendChild(createSliderOption({
        id: "enhancedControllerRepeatInterval",
        label: "Navigation Repeat Interval",
        description: "Speed of repeated movement while holding a direction.",
        min: 40, max: 250, step: 5, value: cfg.repeatIntervalMs,
        formatValue: (v) => `${Math.round(v)}ms`,
        onChange: (v) => { controllerEngine.updateConfig({ repeatIntervalMs: v }).catch(() => {}); },
    }));

    // Virtual Cursor Mode selector
    const { row: cursorModeOption } = createSelectOption({
        id: "enhancedControllerCursorMode",
        label: "Virtual Mouse Cursor",
        description: "Move an on-screen mouse cursor with your analog stick to click anything that isn't keyboard-focusable.",
        value: cfg.cursorMode,
        minWidth: "190px",
        options: [
            { value: "toggle", label: "Toggle with R3 (Recommended)" },
            { value: "always", label: "Right Stick Always On" },
            { value: "off", label: "Disabled" },
        ],
        onChange: (val) => {
            controllerEngine.updateConfig({ cursorMode: val as VirtualCursorMode }).catch(() => {});
        },
    });
    category.appendChild(cursorModeOption);

    category.appendChild(createSliderOption({
        id: "enhancedControllerCursorSpeed",
        label: "Virtual Cursor Speed",
        description: "Pointer movement speed when using the Virtual Mouse Cursor.",
        min: 4, max: 28, step: 1, value: cfg.cursorSpeed,
        formatValue: (v) => `${Math.round(v)}`,
        onChange: (v) => { controllerEngine.updateConfig({ cursorSpeed: v }).catch(() => {}); },
    }));

    // Button Remapping section
    category.appendChild(createSubsectionTitle("Button Remapping"));

    let activeTab: "nav" | "player" = "nav";

    const tabBar = document.createElement("div");
    tabBar.className = "enhanced-option";
    tabBar.style.display = "flex";
    tabBar.style.justifyContent = "space-between";
    tabBar.style.alignItems = "center";

    const tabGroup = document.createElement("div");
    tabGroup.style.display = "flex";
    tabGroup.style.gap = "8px";
    const navTabBtn = createButton({ id: "controllerTabNav", label: "Navigation" });
    const playerTabBtn = createButton({ id: "controllerTabPlayer", label: "Video Player" });
    const resetBtn = createButton({ id: "controllerResetBindingsBtn", label: "Reset to Defaults" });
    tabGroup.appendChild(navTabBtn);
    tabGroup.appendChild(playerTabBtn);
    tabBar.appendChild(tabGroup);
    tabBar.appendChild(resetBtn);
    category.appendChild(tabBar);

    const bindingsContainer = document.createElement("div");
    bindingsContainer.id = "enhanced-controller-bindings-list";
    category.appendChild(bindingsContainer);

    const syncTabStyles = () => {
        navTabBtn.style.opacity = activeTab === "nav" ? "1" : "0.6";
        playerTabBtn.style.opacity = activeTab === "player" ? "1" : "0.6";
    };

    const syncBindingsList = () => {
        syncTabStyles();
        const currentCfg = controllerEngine.getConfig();
        const style = controllerEngine.getEffectiveGlyphStyle();
        bindingsContainer.innerHTML = "";

        const entries: Array<{ action: string; label: string; buttons: CanonicalButton[] }> =
            activeTab === "nav"
                ? (Object.keys(NAV_ACTION_LABELS) as NavAction[]).map((a) => ({
                    action: a,
                    label: NAV_ACTION_LABELS[a],
                    buttons: currentCfg.navBindings[a] || [],
                }))
                : (Object.keys(PLAYER_ACTION_LABELS) as PlayerAction[]).map((a) => ({
                    action: a,
                    label: PLAYER_ACTION_LABELS[a],
                    buttons: currentCfg.playerBindings[a] || [],
                }));

        for (const item of entries) {
            const btnText = item.buttons.length > 0
                ? item.buttons.map((b) => formatButtonLabel(b, style)).join(" / ")
                : "Unbound";

            const remapBtn = createButton({
                label: btnText,
                className: "enhanced-remap-btn",
                onClick: async () => {
                    if (!controllerEngine.getConfig().enabled) {
                        Helpers.createToast(
                            "controllerRemapDisabled",
                            "Controller Support Disabled",
                            "Enable Enhanced Controller Support first to remap buttons.",
                            "info",
                            2500
                        );
                        return;
                    }
                    remapBtn.textContent = "Press button... (Esc)";
                    const captured = await controllerEngine.captureNextButton();
                    if (!captured) {
                        syncBindingsList();
                        return;
                    }
                    const latest = controllerEngine.getConfig();
                    if (activeTab === "nav") {
                        await controllerEngine.updateConfig({
                            navBindings: { ...latest.navBindings, [item.action]: [captured] },
                        });
                    } else {
                        await controllerEngine.updateConfig({
                            playerBindings: { ...latest.playerBindings, [item.action]: [captured] },
                        });
                    }
                    syncBindingsList();
                },
            });
            remapBtn.style.minWidth = "130px";
            remapBtn.style.justifyContent = "center";

            const row = createOptionRow({
                label: item.label,
                content: remapBtn,
            });
            bindingsContainer.appendChild(row);
        }
    };

    navTabBtn.addEventListener("click", (e) => {
        if (!isTrustedUserEvent(e)) return;
        activeTab = "nav";
        syncBindingsList();
    });
    playerTabBtn.addEventListener("click", (e) => {
        if (!isTrustedUserEvent(e)) return;
        activeTab = "player";
        syncBindingsList();
    });
    resetBtn.addEventListener("click", async (e) => {
        if (!isTrustedUserEvent(e)) return;
        await controllerEngine.resetBindingsToDefaults();
        syncBindingsList();
        Helpers.createToast("controllerResetToast", "Controller Bindings", "Reset to defaults.", "info", 2000);
    });

    // Subscribe to live controller connect/disconnect updates while this settings page is mounted
    const unsubscribe = controllerEngine.subscribe(() => {
        if (!category.isConnected) {
            unsubscribe();
            return;
        }
        syncConnectedStatus();
    });

    syncConnectedStatus();
    syncBindingsList();
}

function escapeHtml(str: string): string {
    return str
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}
