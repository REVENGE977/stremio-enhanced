import { createModal, ModalButtonVariant } from "../modal/modal";

export interface RichAlertButton {
    label: string;
    primary?: boolean;
    keepOpen?: boolean;
    onClick?: (btnEl: HTMLElement, close: () => void) => void | Promise<void>;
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

        const normalized: RichAlertButton[] =
            Array.isArray(buttons) && buttons.length > 0
                ? buttons.map((btn, index) =>
                    typeof btn === "string"
                        ? { label: btn, primary: index === 0 }
                        : { ...btn, primary: btn.primary ?? index === 0 }
                )
                : [{ label: "OK", primary: true }];

        let settled = false;
        const finish = (index: number) => {
            if (settled) return;
            settled = true;
            resolve(index);
        };

        const bodyWrap = document.createElement("div");
        bodyWrap.className = "enhanced-rich-html";
        bodyWrap.style.whiteSpace = "normal";
        bodyWrap.style.lineHeight = "1.55";
        bodyWrap.innerHTML = bodyHtml;

        createModal({
            id: modalId,
            title,
            body: bodyWrap,
            size: "lg",
            autoFocusBody: true,
            onDismiss: () => finish(normalized.length > 1 ? normalized.length - 1 : 0),
            buttons: normalized.map((def, idx) => {
                const variant: ModalButtonVariant = def.primary
                    ? (alertType === "danger" ? "danger" : "primary")
                    : "secondary";
                return {
                    label: def.label,
                    variant,
                    keepOpen: def.keepOpen,
                    onClick: async (btnEl, close) => {
                        if (def.onClick) {
                            await def.onClick(btnEl, () => {
                                close();
                                finish(idx);
                            });
                        }
                        if (!def.keepOpen) {
                            finish(idx);
                        }
                    },
                };
            }),
        });
    });
}
