import { createModal } from "../modal/modal";
import { createTextInput } from "../ui-controls/uiControls";
import { isTrustedUserEvent } from "../../preload/utils/trustedEvents";

/**
 * Displays an in-page text prompt modal and resolves with the entered text or null if cancelled.
 */
export function showPromptModal(
    promptId: string,
    title: string,
    message: string,
    defaultValue: string = ""
): Promise<string | null> {
    return new Promise((resolve) => {
        const safeId = String(promptId || "prompt").replace(/[^a-zA-Z0-9_-]/g, "");
        const modalId = `prompt-modal-${safeId}`;

        let settled = false;
        const finish = (value: string | null) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };

        const input = createTextInput({
            id: `${modalId}-input`,
            value: defaultValue ?? "",
        });

        const handle = createModal({
            id: modalId,
            title,
            subtitle: message,
            body: input,
            size: "md",
            onDismiss: () => finish(null),
            buttons: [
                {
                    id: `${modalId}-cancel`,
                    label: "Cancel",
                    variant: "secondary",
                    onClick: () => finish(null),
                },
                {
                    id: `${modalId}-save`,
                    label: "Submit",
                    variant: "primary",
                    onClick: () => finish(input.value),
                },
            ],
        });

        input.addEventListener("keydown", (e: KeyboardEvent) => {
            if (!isTrustedUserEvent(e)) return;
            if (e.key === "Enter") {
                e.preventDefault();
                finish(input.value);
                handle.close();
            } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                finish(null);
                handle.close();
            }
        });

        input.focus();
        input.select();
    });
}
