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

function createSub(title: string): HTMLElement {
    const sub = document.createElement("div");
    sub.className = "enhanced-subsection-title";
    sub.textContent = title;
    return sub;
}

function createToggleOption(
    id: string,
    label: string,
    description: string,
    initialValue: boolean,
    onToggle: (next: boolean, toggleEl: HTMLElement) => void
): { container: HTMLElement; toggleEl: HTMLElement; setChecked: (val: boolean) => void } {
    const option = document.createElement("div");
    option.className = "enhanced-option";
    option.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">${label}</div>
            <div class="enhanced-option-description">${description}</div>
        </div>
        <div class="enhanced-option-content">
            <div id="${id}" tabindex="0" role="switch" title="${label}"
                class="toggle-container-lZfHP button-container-zVLH6${initialValue ? " checked" : ""}"
                aria-checked="${initialValue ? "true" : "false"}"
                style="cursor: pointer;">
                <div class="toggle-toOWM"></div>
            </div>
        </div>
    `;
    const toggleEl = option.querySelector<HTMLElement>(`#${id}`)!;
    let current = initialValue;

    const setChecked = (val: boolean) => {
        current = val;
        toggleEl.classList.toggle("checked", val);
        toggleEl.setAttribute("aria-checked", val ? "true" : "false");
    };

    const handleToggle = () => {
        const next = !current;
        setChecked(next);
        onToggle(next, toggleEl);
    };

    toggleEl.addEventListener("click", handleToggle);
    toggleEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleToggle();
        }
    });

    return { container: option, toggleEl, setChecked };
}

function createSliderOption(
    id: string,
    label: string,
    description: string,
    min: number,
    max: number,
    step: number,
    initialValue: number,
    formatValue: (v: number) => string,
    onChange: (v: number) => void
): HTMLElement {
    const option = document.createElement("div");
    option.className = "enhanced-option";
    option.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">${label}</div>
            <div class="enhanced-option-description">${description}</div>
        </div>
        <div class="enhanced-option-content" style="display: flex; align-items: center; gap: 12px;">
            <input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${initialValue}"
                style="width: 140px; accent-color: var(--accent-color, #7b5bf5); cursor: pointer;" />
            <span id="${id}-value" style="min-width: 48px; text-align: right; font-variant-numeric: tabular-nums; opacity: 0.9;">
                ${formatValue(initialValue)}
            </span>
        </div>
    `;
    const input = option.querySelector<HTMLInputElement>(`#${id}`)!;
    const valueEl = option.querySelector<HTMLElement>(`#${id}-value`)!;
    input.addEventListener("input", () => {
        const val = parseFloat(input.value);
        valueEl.textContent = formatValue(val);
        onChange(val);
    });
    return option;
}

export function buildControllerCategoryContent(category: HTMLElement): void {
    const cfg = controllerEngine.getConfig();

    // General & Master Toggle
    category.appendChild(createSub("General"));

    const masterToggle = createToggleOption(
        "enhancedControllerEnabledToggle",
        "Enable Enhanced Controller Support (SDL2)",
        "Replaces Stremio's built-in gamepad handler with a full SDL2 controller engine supporting Xbox, PlayStation, Switch, Steam Input / Gamescope, and generic USB adapters with custom bindings, deadzones, and virtual cursor.",
        cfg.enabled,
        async (next) => {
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
        }
    );
    category.appendChild(masterToggle.container);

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
    const focusToggle = createToggleOption(
        "enhancedControllerIgnoreUnfocusedToggle",
        "Ignore Input When Window Unfocused",
        "Prevents controller inputs from controlling Stremio while another app or game has focus. (Automatically adjusted for Gamescope.)",
        cfg.ignoreUnfocused,
        (next) => {
            controllerEngine.updateConfig({ ignoreUnfocused: next }).catch(() => {});
        }
    );
    category.appendChild(focusToggle.container);

    // Button Glyph Style selector
    const glyphOption = document.createElement("div");
    glyphOption.className = "enhanced-option";
    glyphOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Button Labels / Glyph Style</div>
            <div class="enhanced-option-description">Choose how controller buttons are labeled in the remapper.</div>
        </div>
        <div class="enhanced-option-content">
            <select id="enhancedControllerGlyphSelect" class="search-input-bAgAh text-input-hnLiz plugin-setting-select"
                style="min-width: 170px; padding: 0 15px; cursor: pointer; background-color: rgba(255, 255, 255, 0.08); color: white; border: 1px solid transparent; border-radius: 20px; outline: none; appearance: auto; box-sizing: border-box; height: 40px;">
                <option value="auto" style="background-color: #1a1a1a; color: white;">Auto-detect</option>
                <option value="xbox" style="background-color: #1a1a1a; color: white;">Xbox (A / B / X / Y)</option>
                <option value="playstation" style="background-color: #1a1a1a; color: white;">PlayStation (✕ / ○ / □ / △)</option>
                <option value="nintendo" style="background-color: #1a1a1a; color: white;">Nintendo (B / A / Y / X)</option>
                <option value="generic" style="background-color: #1a1a1a; color: white;">Generic</option>
            </select>
        </div>
    `;
    const glyphSelect = glyphOption.querySelector<HTMLSelectElement>("#enhancedControllerGlyphSelect")!;
    glyphSelect.value = cfg.glyphStyle;
    glyphSelect.addEventListener("change", () => {
        controllerEngine.updateConfig({ glyphStyle: glyphSelect.value as GlyphStyle }).then(() => {
            syncBindingsList();
        }).catch(() => {});
    });
    category.appendChild(glyphOption);

    // Stick & Cursor Tuning
    category.appendChild(createSub("Stick & Virtual Cursor Tuning"));

    category.appendChild(createSliderOption(
        "enhancedControllerLeftDeadzone",
        "Left Stick Deadzone",
        "Ignore small stick drift on the left analog stick.",
        0.05, 0.6, 0.05, cfg.leftDeadzone,
        (v) => `${Math.round(v * 100)}%`,
        (v) => { controllerEngine.updateConfig({ leftDeadzone: v }).catch(() => {}); }
    ));

    category.appendChild(createSliderOption(
        "enhancedControllerRightDeadzone",
        "Right Stick Deadzone",
        "Ignore small stick drift on the right analog stick (used for virtual cursor / scrolling).",
        0.05, 0.6, 0.05, cfg.rightDeadzone,
        (v) => `${Math.round(v * 100)}%`,
        (v) => { controllerEngine.updateConfig({ rightDeadzone: v }).catch(() => {}); }
    ));

    category.appendChild(createSliderOption(
        "enhancedControllerRepeatDelay",
        "Navigation Repeat Delay",
        "Time before holding a direction starts repeating.",
        150, 700, 25, cfg.repeatDelayMs,
        (v) => `${Math.round(v)}ms`,
        (v) => { controllerEngine.updateConfig({ repeatDelayMs: v }).catch(() => {}); }
    ));

    category.appendChild(createSliderOption(
        "enhancedControllerRepeatInterval",
        "Navigation Repeat Interval",
        "Speed of repeated movement while holding a direction.",
        40, 250, 5, cfg.repeatIntervalMs,
        (v) => `${Math.round(v)}ms`,
        (v) => { controllerEngine.updateConfig({ repeatIntervalMs: v }).catch(() => {}); }
    ));

    // Virtual Cursor Mode selector
    const cursorModeOption = document.createElement("div");
    cursorModeOption.className = "enhanced-option";
    cursorModeOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Virtual Mouse Cursor</div>
            <div class="enhanced-option-description">Move an on-screen mouse cursor with your analog stick to click anything that isn't keyboard-focusable.</div>
        </div>
        <div class="enhanced-option-content">
            <select id="enhancedControllerCursorMode" class="search-input-bAgAh text-input-hnLiz plugin-setting-select"
                style="min-width: 190px; padding: 0 15px; cursor: pointer; background-color: rgba(255, 255, 255, 0.08); color: white; border: 1px solid transparent; border-radius: 20px; outline: none; appearance: auto; box-sizing: border-box; height: 40px;">
                <option value="toggle" style="background-color: #1a1a1a; color: white;">Toggle with R3 (Recommended)</option>
                <option value="always" style="background-color: #1a1a1a; color: white;">Right Stick Always On</option>
                <option value="off" style="background-color: #1a1a1a; color: white;">Disabled</option>
            </select>
        </div>
    `;
    const cursorModeSelect = cursorModeOption.querySelector<HTMLSelectElement>("#enhancedControllerCursorMode")!;
    cursorModeSelect.value = cfg.cursorMode;
    cursorModeSelect.addEventListener("change", () => {
        controllerEngine.updateConfig({ cursorMode: cursorModeSelect.value as VirtualCursorMode }).catch(() => {});
    });
    category.appendChild(cursorModeOption);

    category.appendChild(createSliderOption(
        "enhancedControllerCursorSpeed",
        "Virtual Cursor Speed",
        "Pointer movement speed when using the Virtual Mouse Cursor.",
        4, 28, 1, cfg.cursorSpeed,
        (v) => `${Math.round(v)}`,
        (v) => { controllerEngine.updateConfig({ cursorSpeed: v }).catch(() => {}); }
    ));

    // Button Remapping section
    category.appendChild(createSub("Button Remapping"));

    let activeTab: "nav" | "player" = "nav";

    const tabBar = document.createElement("div");
    tabBar.className = "enhanced-option";
    tabBar.style.display = "flex";
    tabBar.style.justifyContent = "space-between";
    tabBar.style.alignItems = "center";
    tabBar.innerHTML = `
        <div style="display: flex; gap: 8px;">
            <div id="controllerTabNav" tabindex="0" role="button" class="enhanced-button button-container-zVLH6 button">Navigation</div>
            <div id="controllerTabPlayer" tabindex="0" role="button" class="enhanced-button button-container-zVLH6 button">Video Player</div>
        </div>
        <div id="controllerResetBindingsBtn" tabindex="0" role="button" class="enhanced-button button-container-zVLH6 button">Reset to Defaults</div>
    `;
    category.appendChild(tabBar);

    const bindingsContainer = document.createElement("div");
    bindingsContainer.id = "enhanced-controller-bindings-list";
    category.appendChild(bindingsContainer);

    const navTabBtn = tabBar.querySelector<HTMLElement>("#controllerTabNav")!;
    const playerTabBtn = tabBar.querySelector<HTMLElement>("#controllerTabPlayer")!;
    const resetBtn = tabBar.querySelector<HTMLElement>("#controllerResetBindingsBtn")!;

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
            const row = document.createElement("div");
            row.className = "enhanced-option";
            const btnText = item.buttons.length > 0
                ? item.buttons.map((b) => formatButtonLabel(b, style)).join(" / ")
                : "Unbound";

            row.innerHTML = `
                <div class="enhanced-option-heading">
                    <div class="enhanced-option-label">${escapeHtml(item.label)}</div>
                </div>
                <div class="enhanced-option-content">
                    <div tabindex="0" role="button" class="enhanced-button button-container-zVLH6 button enhanced-remap-btn"
                        style="min-width: 130px; justify-content: center;">
                        ${escapeHtml(btnText)}
                    </div>
                </div>
            `;

            const remapBtn = row.querySelector<HTMLElement>(".enhanced-remap-btn")!;
            const startRemap = async () => {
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
            };

            remapBtn.addEventListener("click", startRemap);
            remapBtn.addEventListener("keydown", (e) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    startRemap();
                }
            });

            bindingsContainer.appendChild(row);
        }
    };

    navTabBtn.addEventListener("click", () => {
        activeTab = "nav";
        syncBindingsList();
    });
    playerTabBtn.addEventListener("click", () => {
        activeTab = "player";
        syncBindingsList();
    });
    resetBtn.addEventListener("click", async () => {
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
