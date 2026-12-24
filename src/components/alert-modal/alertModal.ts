import TemplateCache from "../../utils/templateCache";

export interface RichAlertButton {
    label: string;
    primary?: boolean;
    keepOpen?: boolean;
    onClick?: (btnEl: HTMLElement, close: () => void) => void | Promise<void>;
}

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/**
 * Display an in-page scrollable modal with HTML body content and customizable buttons.
 * Callers are responsible for escaping any untrusted text inside `bodyHtml`.
 */
export function showRichAlert(
    alertType: "info" | "warning" | "danger",
    title: string,
    bodyHtml: string,
    buttons: Array<string | RichAlertButton> = ["OK"]
): Promise<number> {
    return new Promise((resolve) => {
        const modalId = `alert-modal-${Math.random().toString(36).substring(2, 9)}`;
        document.getElementById(modalId)?.remove();

        const normalized: RichAlertButton[] =
            Array.isArray(buttons) && buttons.length > 0
                ? buttons.map((btn, index) =>
                    typeof btn === "string"
                        ? { label: btn, primary: index === 0 }
                        : { ...btn, primary: btn.primary ?? index === 0 }
                )
                : [{ label: "OK", primary: true }];

        const buttonsHtml = normalized
            .map((btn, index) => {
                const bgStyle = btn.primary
                    ? alertType === "danger"
                        ? "background-color: var(--danger-color, #dc2626); color: white;"
                        : "background-color: var(--accent-color, var(--primary-accent-color, #735bf2)); color: white;"
                    : "background-color: rgba(255,255,255,0.1); color: #ccc;";
                return `
                    <div tabindex="0" role="button" class="button-container-zVLH6 alert-dialog-btn" data-index="${index}" style="cursor: pointer; padding: 10px 22px; border-radius: 4px; font-weight: 600; ${bgStyle}">
                        <div class="label-wbfsE">${escapeHtml(btn.label)}</div>
                    </div>
                `;
            })
            .join("");

        const wrappedHtml = `<div class="enhanced-rich-html" style="white-space: normal; line-height: 1.55;">${bodyHtml}</div>`;
        const template = TemplateCache.load(__dirname, "alert-modal");
        const html = template
            .replace(/\{\{\s*modalId\s*\}\}/g, () => modalId)
            .replace("{{ title }}", () => escapeHtml(title))
            .replace("{{ message }}", () => wrappedHtml)
            .replace("{{ buttonsHtml }}", () => buttonsHtml);

        document.body.insertAdjacentHTML("beforeend", html);
        const modal = document.getElementById(modalId);
        if (!modal) {
            resolve(-1);
            return;
        }

        const scrollContainer = modal.querySelector<HTMLElement>(".modal-dialog-message-scroll");
        if (scrollContainer) {
            try { scrollContainer.focus(); } catch { /* ignore */ }
            scrollContainer.addEventListener("wheel", (e: WheelEvent) => {
                e.stopPropagation();
            }, { passive: true });
        }

        modal.addEventListener("wheel", (e: WheelEvent) => {
            if (scrollContainer && !scrollContainer.contains(e.target as Node)) {
                scrollContainer.scrollTop += e.deltaY;
                e.preventDefault();
                e.stopPropagation();
            }
        }, { passive: false });

        let closed = false;
        const closeWithResult = (resIndex: number) => {
            if (closed) return;
            closed = true;
            window.removeEventListener("keydown", keyHandler);
            modal.remove();
            resolve(resIndex);
        };

        const keyHandler = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                closeWithResult(normalized.length > 1 ? normalized.length - 1 : 0);
            }
        };

        modal.querySelectorAll<HTMLElement>(".alert-dialog-btn").forEach((btnEl) => {
            const idx = Number(btnEl.getAttribute("data-index")) || 0;
            const def = normalized[idx];
            const activate = () => {
                if (def.keepOpen && def.onClick) {
                    void def.onClick(btnEl, () => closeWithResult(idx));
                    return;
                }
                if (def.onClick) {
                    void def.onClick(btnEl, () => closeWithResult(idx));
                }
                closeWithResult(idx);
            };
            btnEl.addEventListener("click", activate);
            btnEl.addEventListener("keydown", (e: KeyboardEvent) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    activate();
                }
            });
        });

        window.addEventListener("keydown", keyHandler);
    });
}
