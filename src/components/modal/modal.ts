import { isTrustedUserEvent } from "../../preload/utils/trustedEvents";
import { injectModalStyles } from "./modalStyles";

export type ModalButtonVariant = "primary" | "secondary" | "danger";

export interface ModalButtonConfig {
    id?: string;
    label: string;
    variant?: ModalButtonVariant;
    keepOpen?: boolean;
    onClick?: (btnEl: HTMLElement, close: () => void) => void | Promise<void>;
}

export interface ModalOptions {
    id: string;
    title: string;
    subtitle?: string;
    body?: HTMLElement | string;
    size?: "md" | "lg";
    showCloseButton?: boolean;
    closeOnEscape?: boolean;
    closeOnBackdrop?: boolean;
    autoFocusBody?: boolean;
    buttons?: ModalButtonConfig[];
    onDismiss?: () => void;
}

export interface ModalHandle {
    backdrop: HTMLElement;
    dialog: HTMLElement;
    body: HTMLElement;
    close: () => void;
}

/** The open modals that can be dismissed, from bottom to top. */
const openModals: Array<{ backdrop: HTMLElement; dismiss: () => void }> = [];

/** Dismisses the top modal, like its close button and Escape do. Returns false if there is none. */
export function dismissTopModal(): boolean {
    for (let modal = openModals.pop(); modal; modal = openModals.pop()) {
        if (!modal.backdrop.isConnected) continue; // removed without being closed
        modal.dismiss();
        return true;
    }
    return false;
}

const CLOSE_ICON_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>`;

/**
 * Creates and mounts a reusable, Stremio-themed modal dialog.
 * Styled exclusively via Stremio CSS variables (no fragile Webpack CSS module hashes).
 */
export function createModal(options: ModalOptions): ModalHandle {
    injectModalStyles();
    document.getElementById(options.id)?.remove();

    const backdrop = document.createElement("div");
    backdrop.id = options.id;
    backdrop.className = "enhanced-modal-backdrop modal-container";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("data-focus-lock-disabled", "false");

    const dialog = document.createElement("div");
    dialog.className = `enhanced-modal-dialog${options.size === "lg" ? " size-lg" : ""}`;

    // Header
    const header = document.createElement("div");
    header.className = "enhanced-modal-header";

    const heading = document.createElement("div");
    heading.className = "enhanced-modal-heading";

    const titleEl = document.createElement("div");
    titleEl.className = "enhanced-modal-title";
    titleEl.textContent = options.title;
    heading.appendChild(titleEl);

    if (options.subtitle) {
        const subtitleEl = document.createElement("div");
        subtitleEl.className = "enhanced-modal-subtitle";
        subtitleEl.textContent = options.subtitle;
        heading.appendChild(subtitleEl);
    }

    header.appendChild(heading);

    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        const index = openModals.findIndex((modal) => modal.backdrop === backdrop);
        if (index !== -1) openModals.splice(index, 1);
        window.removeEventListener("keydown", keyHandler);
        backdrop.remove();
    };

    const dismiss = () => {
        if (closed) return;
        if (options.onDismiss) {
            options.onDismiss();
        }
        close();
    };

    if (options.showCloseButton) {
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "enhanced-modal-close";
        closeBtn.title = "Close";
        closeBtn.setAttribute("aria-label", "Close");
        closeBtn.innerHTML = CLOSE_ICON_SVG;
        closeBtn.addEventListener("click", (e: MouseEvent) => {
            if (!isTrustedUserEvent(e)) return;
            dismiss();
        });
        header.appendChild(closeBtn);
    }

    dialog.appendChild(header);

    // Body
    const bodyEl = document.createElement("div");
    bodyEl.className = "enhanced-modal-body";
    bodyEl.tabIndex = 0;

    if (options.body instanceof HTMLElement) {
        bodyEl.appendChild(options.body);
    } else if (typeof options.body === "string") {
        bodyEl.innerHTML = options.body;
    }

    bodyEl.addEventListener("wheel", (e: WheelEvent) => {
        e.stopPropagation();
    }, { passive: true });

    dialog.appendChild(bodyEl);

    // Footer buttons
    if (options.buttons && options.buttons.length > 0) {
        const footer = document.createElement("div");
        footer.className = "enhanced-modal-footer";

        for (const def of options.buttons) {
            const btn = document.createElement("div");
            btn.tabIndex = 0;
            btn.setAttribute("role", "button");
            btn.setAttribute("title", def.label);
            if (def.id) btn.id = def.id;
            const variant = def.variant ?? "secondary";
            btn.className = `enhanced-modal-btn variant-${variant}`;

            const labelEl = document.createElement("span");
            labelEl.className = "enhanced-modal-btn-label";
            labelEl.textContent = def.label;
            btn.appendChild(labelEl);

            const activate = () => {
                if (def.keepOpen && def.onClick) {
                    void def.onClick(btn, close);
                    return;
                }
                if (def.onClick) {
                    void def.onClick(btn, close);
                }
                close();
            };

            btn.addEventListener("click", (e: MouseEvent) => {
                if (!isTrustedUserEvent(e)) return;
                activate();
            });
            btn.addEventListener("keydown", (e: KeyboardEvent) => {
                if (!isTrustedUserEvent(e)) return;
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    activate();
                }
            });

            footer.appendChild(btn);
        }

        dialog.appendChild(footer);
    }

    backdrop.appendChild(dialog);

    // Forward wheel scroll from backdrop/chrome to the scrollable body
    backdrop.addEventListener("wheel", (e: WheelEvent) => {
        if (!bodyEl.contains(e.target as Node)) {
            bodyEl.scrollTop += e.deltaY;
            e.preventDefault();
            e.stopPropagation();
        }
    }, { passive: false });

    if (options.closeOnBackdrop) {
        backdrop.addEventListener("click", (e: MouseEvent) => {
            if (!isTrustedUserEvent(e)) return;
            if (e.target === backdrop) {
                dismiss();
            }
        });
    }

    const keyHandler = (e: KeyboardEvent) => {
        if (options.closeOnEscape !== false && e.key === "Escape") {
            if (!isTrustedUserEvent(e)) return;
            e.preventDefault();
            e.stopPropagation();
            dismiss();
        }
    };
    window.addEventListener("keydown", keyHandler);

    document.body.appendChild(backdrop);
    openModals.push({ backdrop, dismiss });

    if (options.autoFocusBody) {
        try {
            bodyEl.focus();
        } catch {
            // ignore focus errors
        }
    }

    return { backdrop, dialog, body: bodyEl, close };
}
