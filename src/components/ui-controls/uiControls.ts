import { CLASSES } from "../../constants";
import { dispatchTrustedClick, isTrustedUserEvent } from "../../preload/utils/trustedEvents";
import { injectUiControlStyles } from "./uiControlsStyles";

export interface OptionRowConfig {
    id?: string;
    label: string;
    description?: string;
    descriptionHtml?: string;
    content?: HTMLElement;
    className?: string;
    hidden?: boolean;
    marginTop?: string;
}

export interface ToggleConfig {
    id?: string;
    title?: string;
    checked: boolean;
    className?: string;
    dataKey?: string;
    name?: string;
    onChange?: (nextChecked: boolean, el: HTMLElement) => void | Promise<void>;
}

export interface ToggleHandle {
    el: HTMLElement;
    isChecked: () => boolean;
    setChecked: (checked: boolean) => void;
}

export interface ToggleOptionConfig {
    id: string;
    rowId?: string;
    label: string;
    description?: string;
    descriptionHtml?: string;
    checked: boolean;
    hidden?: boolean;
    marginTop?: string;
    onChange: (nextChecked: boolean, toggleEl: HTMLElement) => void | Promise<void>;
}

export interface SelectOptionItem {
    value: string;
    label: string;
}

export interface SelectConfig {
    id?: string;
    options: readonly SelectOptionItem[];
    value?: string;
    minWidth?: string;
    className?: string;
    dataKey?: string;
    onChange?: (value: string, selectEl: HTMLSelectElement) => void | Promise<void>;
}

export interface SelectOptionConfig extends SelectConfig {
    rowId?: string;
    label: string;
    description?: string;
    descriptionHtml?: string;
    hidden?: boolean;
}

export interface TextInputConfig {
    id?: string;
    value?: string;
    placeholder?: string;
    className?: string;
    dataKey?: string;
}

export interface SliderOptionConfig {
    id: string;
    label: string;
    description?: string;
    min: number;
    max: number;
    step: number;
    value: number;
    formatValue: (v: number) => string;
    onChange: (v: number) => void;
    /** When true, updates the label/track live during drag and only invokes onChange on pointer release (`change`). */
    commitOnRelease?: boolean;
}

export interface ButtonConfig {
    id?: string;
    label: string;
    title?: string;
    className?: string;
    onClick?: (e: MouseEvent) => void | Promise<void>;
}

export function createSubsectionTitle(title: string): HTMLElement {
    const sub = document.createElement("div");
    sub.className = "enhanced-subsection-title";
    sub.textContent = title;
    return sub;
}

export function createOptionRow(config: OptionRowConfig): HTMLElement {
    injectUiControlStyles();

    const row = document.createElement("div");
    row.className = config.className ? `${CLASSES.OPTION} ${config.className}` : CLASSES.OPTION;
    if (config.id) row.id = config.id;
    if (config.hidden) row.style.display = "none";
    if (config.marginTop) row.style.marginTop = config.marginTop;

    const heading = document.createElement("div");
    heading.className = "enhanced-option-heading";

    const labelEl = document.createElement("div");
    labelEl.className = "enhanced-option-label";
    labelEl.textContent = config.label;
    heading.appendChild(labelEl);

    if (config.descriptionHtml) {
        const descEl = document.createElement("div");
        descEl.className = "enhanced-option-description";
        descEl.innerHTML = config.descriptionHtml;
        heading.appendChild(descEl);
    } else if (config.description) {
        const descEl = document.createElement("div");
        descEl.className = "enhanced-option-description";
        descEl.textContent = config.description;
        heading.appendChild(descEl);
    }

    row.appendChild(heading);

    if (config.content) {
        const contentWrap = document.createElement("div");
        contentWrap.className = CLASSES.CONTENT;
        contentWrap.appendChild(config.content);
        row.appendChild(contentWrap);
    }

    return row;
}

export function createToggle(config: ToggleConfig): ToggleHandle {
    injectUiControlStyles();

    const el = document.createElement("div");
    if (config.id) el.id = config.id;
    el.tabIndex = 0;
    el.setAttribute("role", "switch");
    if (config.title) el.title = config.title;
    if (config.dataKey) el.setAttribute("data-key", config.dataKey);
    if (config.name) el.setAttribute("name", config.name);

    const extra = config.className ? ` ${config.className}` : "";
    el.className = `${CLASSES.TOGGLE}${extra}${config.checked ? ` ${CLASSES.CHECKED}` : ""}`;
    el.setAttribute("aria-checked", config.checked ? "true" : "false");

    const thumb = document.createElement("div");
    thumb.className = "enhanced-toggle-thumb";
    el.appendChild(thumb);

    const isChecked = () => el.classList.contains(CLASSES.CHECKED);

    const setChecked = (checked: boolean) => {
        el.classList.toggle(CLASSES.CHECKED, checked);
        el.setAttribute("aria-checked", checked ? "true" : "false");
    };

    if (config.onChange) {
        const activate = () => {
            const next = !isChecked();
            setChecked(next);
            void config.onChange?.(next, el);
        };
        el.addEventListener("click", (e: MouseEvent) => {
            if (!isTrustedUserEvent(e)) return;
            activate();
        });
        el.addEventListener("keydown", (e: KeyboardEvent) => {
            if (!isTrustedUserEvent(e)) return;
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                activate();
            }
        });
    }

    return { el, isChecked, setChecked };
}

export function createToggleOption(config: ToggleOptionConfig): {
    row: HTMLElement;
    toggle: HTMLElement;
    setChecked: (checked: boolean) => void;
} {
    const handle = createToggle({
        id: config.id,
        title: config.label,
        checked: config.checked,
        onChange: config.onChange,
    });

    const row = createOptionRow({
        id: config.rowId,
        label: config.label,
        description: config.description,
        descriptionHtml: config.descriptionHtml,
        content: handle.el,
        hidden: config.hidden,
        marginTop: config.marginTop,
    });

    return { row, toggle: handle.el, setChecked: handle.setChecked };
}

export function createSelect(config: SelectConfig): HTMLSelectElement {
    injectUiControlStyles();

    const select = document.createElement("select");
    if (config.id) select.id = config.id;
    select.className = config.className ? `enhanced-ui-select ${config.className}` : "enhanced-ui-select";
    if (config.minWidth) select.style.minWidth = config.minWidth;
    if (config.dataKey) select.setAttribute("data-key", config.dataKey);

    for (const opt of config.options) {
        const optEl = document.createElement("option");
        optEl.value = opt.value;
        optEl.textContent = opt.label;
        select.appendChild(optEl);
    }

    if (config.value !== undefined) {
        select.value = config.value;
    }

    if (config.onChange) {
        select.addEventListener("change", (e: Event) => {
            if (!isTrustedUserEvent(e)) return;
            void config.onChange?.(select.value, select);
        });
    }

    return select;
}

export function createSelectOption(config: SelectOptionConfig): {
    row: HTMLElement;
    select: HTMLSelectElement;
} {
    const select = createSelect(config);
    const row = createOptionRow({
        id: config.rowId,
        label: config.label,
        description: config.description,
        descriptionHtml: config.descriptionHtml,
        content: select,
        hidden: config.hidden,
    });
    return { row, select };
}

export function createTextInput(config: TextInputConfig): HTMLInputElement {
    injectUiControlStyles();

    const input = document.createElement("input");
    input.type = "text";
    if (config.id) input.id = config.id;
    input.className = config.className ? `enhanced-input ${config.className}` : "enhanced-input";
    if (config.placeholder) input.placeholder = config.placeholder;
    if (config.value !== undefined) input.value = config.value;
    if (config.dataKey) input.setAttribute("data-key", config.dataKey);
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("autocorrect", "off");
    input.setAttribute("autocapitalize", "off");
    return input;
}

export function updateSliderProgress(input: HTMLInputElement): void {
    const min = parseFloat(input.min);
    const max = parseFloat(input.max);
    const val = parseFloat(input.value);
    const pct = Number.isFinite(min) && Number.isFinite(max) && max > min && Number.isFinite(val)
        ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100))
        : 0;
    input.style.setProperty("--slider-progress", `${pct}%`);
}

export function createSliderOption(config: SliderOptionConfig): HTMLElement {
    injectUiControlStyles();

    const wrap = document.createElement("div");
    wrap.className = "enhanced-slider-wrap";

    const input = document.createElement("input");
    input.id = config.id;
    input.type = "range";
    input.className = "enhanced-slider";
    input.min = String(config.min);
    input.max = String(config.max);
    input.step = String(config.step);
    input.value = String(config.value);
    updateSliderProgress(input);

    const valueEl = document.createElement("span");
    valueEl.id = `${config.id}-value`;
    valueEl.className = "enhanced-slider-value";
    valueEl.textContent = config.formatValue(config.value);

    input.addEventListener("input", (e: Event) => {
        if (!isTrustedUserEvent(e)) return;
        const val = parseFloat(input.value);
        updateSliderProgress(input);
        valueEl.textContent = config.formatValue(val);
        if (!config.commitOnRelease) {
            config.onChange(val);
        }
    });

    if (config.commitOnRelease) {
        input.addEventListener("change", (e: Event) => {
            if (!isTrustedUserEvent(e)) return;
            const val = parseFloat(input.value);
            updateSliderProgress(input);
            valueEl.textContent = config.formatValue(val);
            config.onChange(val);
        });
    }

    wrap.appendChild(input);
    wrap.appendChild(valueEl);

    return createOptionRow({
        label: config.label,
        description: config.description,
        content: wrap,
    });
}

export function createButton(config: ButtonConfig): HTMLElement {
    injectUiControlStyles();

    const btn = document.createElement("div");
    if (config.id) btn.id = config.id;
    btn.tabIndex = 0;
    btn.setAttribute("role", "button");
    btn.setAttribute("title", config.title ?? config.label);
    btn.className = config.className
        ? `${CLASSES.BUTTON} button ${config.className}`
        : `${CLASSES.BUTTON} button`;
    btn.textContent = config.label;

    if (config.onClick) {
        btn.addEventListener("click", (e) => {
            if (!isTrustedUserEvent(e)) return;
            void config.onClick?.(e);
        });
    }

    btn.addEventListener("keydown", (e: KeyboardEvent) => {
        if (!isTrustedUserEvent(e)) return;
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            dispatchTrustedClick(btn);
        }
    });

    return btn;
}
