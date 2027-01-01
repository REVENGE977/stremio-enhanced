import { dispatchTrustedEvent, isTrustedUserEvent } from "../../utils/trustedEvents";

const PICKER_ID = "enhanced-controller-select-modal";
const OPTION_BACKGROUND = "rgba(255, 255, 255, 0.06)";
const SELECTED_BACKGROUND = "rgba(123, 91, 245, 0.32)";

let openPicker: { overlay: HTMLElement; select: HTMLSelectElement; onKeyDown: (e: KeyboardEvent) => void } | null = null;

/** Closes the picker and gives the focus back to its `<select>`. Returns false if no picker is open. */
export function closeSelectPicker(): boolean {
    if (!openPicker) return false;
    const { overlay, select, onKeyDown } = openPicker;
    openPicker = null;

    window.removeEventListener("keydown", onKeyDown, true);
    overlay.remove();
    if (select.isConnected) select.focus({ preventScroll: true });
    return true;
}

function choose(select: HTMLSelectElement, value: string): void {
    closeSelectPicker();
    if (!select.isConnected || select.disabled || select.value === value) return;

    const previous = select.value;
    select.value = value;
    if (select.value !== value) {
        select.value = previous; // the option was removed while the picker was open
        return;
    }
    dispatchTrustedEvent(select, new Event("input", { bubbles: true, composed: true }));
    if (!select.isConnected || select.disabled) return;
    // Restore the chosen value if a page-world `input` listener mutated select.value.
    if (select.value !== value) {
        select.value = value;
        if (select.value !== value) return;
    }
    dispatchTrustedEvent(select, new Event("change", { bubbles: true }));
}

/**
 * Shows the options of a `<select>` in a dialog that works with a controller, because the native popup doesn't.
 *
 * This runs in preload instead of in the page, so that choosing an option counts as something the user did.
 */
export function openSelectPicker(select: HTMLSelectElement): boolean {
    if (select.disabled) return false;
    closeSelectPicker();

    const overlay = document.createElement("div");
    overlay.id = PICKER_ID;
    overlay.className = "enhanced-select-modal-overlay";
    Object.assign(overlay.style, {
        position: "fixed",
        inset: "0",
        background: "rgba(0, 0, 0, 0.65)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: "2147483646",
    });
    overlay.addEventListener("click", (e) => {
        if (e.target === overlay) closeSelectPicker();
    });

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    Object.assign(dialog.style, {
        background: "#181720",
        border: "1px solid rgba(255, 255, 255, 0.14)",
        borderRadius: "14px",
        padding: "16px",
        minWidth: "280px",
        maxWidth: "440px",
        maxHeight: "70vh",
        overflowY: "auto",
        boxShadow: "0 16px 48px rgba(0, 0, 0, 0.6)",
        display: "flex",
        flexDirection: "column",
        gap: "6px",
    });

    let toFocus: HTMLButtonElement | null = null;
    for (const option of select.options) {
        if (option.matches(":disabled")) continue;
        // Read these now. The page can change the options while the picker is open.
        const value = option.value;
        const background = option.selected ? SELECTED_BACKGROUND : OPTION_BACKGROUND;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = option.textContent || value;
        Object.assign(btn.style, {
            textAlign: "left",
            padding: "10px 14px",
            borderRadius: "8px",
            border: "1px solid transparent",
            background,
            color: "#ffffff",
            fontSize: "0.95rem",
            cursor: "pointer",
            width: "100%",
        });
        btn.addEventListener("mouseenter", () => { btn.style.background = "rgba(123, 91, 245, 0.45)"; });
        btn.addEventListener("mouseleave", () => { btn.style.background = background; });
        btn.addEventListener("click", (e) => {
            if (isTrustedUserEvent(e)) choose(select, value);
        });
        dialog.appendChild(btn);
        if (option.selected || !toFocus) toFocus = btn;
    }

    if (!toFocus) return false;

    const onKeyDown = (e: KeyboardEvent) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        closeSelectPicker();
    };
    window.addEventListener("keydown", onKeyDown, true);

    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    openPicker = { overlay, select, onKeyDown };
    toFocus?.focus();
    return true;
}
