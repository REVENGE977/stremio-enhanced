import PluginSettingSchema from "../../interfaces/PluginSettingSchema";
import { FILE_EXTENSIONS } from "../../constants";
import { createModal } from "../modal/modal";
import { createOptionRow, createSelect, createTextInput, createToggle } from "../ui-controls/uiControls";

/**
 * Opens a settings modal for a plugin built from its registered schema,
 * invoking `onSave` with the final setting values when the modal closes.
 */
export function openPluginSettingsModal(
    pluginName: string,
    schema: PluginSettingSchema[],
    currentValues: Record<string, unknown>,
    onSave: (values: Array<{ key: string; value: unknown }>) => void | Promise<void>
): void {
    const modalId = `${pluginName.replace(/[^a-zA-Z0-9]/g, "")}-settings-modal`;
    const displayName = pluginName.replace(FILE_EXTENSIONS.PLUGIN, "");

    const bodyContainer = document.createElement("div");
    bodyContainer.style.display = "flex";
    bodyContainer.style.flexDirection = "column";
    bodyContainer.style.gap = "0.5rem";

    const readers: Array<{ key: string; read: () => unknown }> = [];

    for (const setting of schema) {
        const currentValue = currentValues[setting.key] ?? "";

        if (setting.type === "toggle") {
            const checked = currentValue === true || currentValue === "true";
            const toggle = createToggle({
                title: setting.label,
                checked,
                className: "plugin-setting-toggle",
                dataKey: setting.key,
                onChange: () => {
                    // state is managed by the toggle element itself until modal closes
                },
            });
            readers.push({ key: setting.key, read: () => toggle.isChecked() });
            bodyContainer.appendChild(
                createOptionRow({
                    label: setting.label,
                    description: setting.description,
                    content: toggle.el,
                })
            );
        } else if (setting.type === "input") {
            const input = createTextInput({
                value: String(currentValue ?? ""),
                placeholder: setting.label,
                className: "plugin-setting-input",
                dataKey: setting.key,
            });
            input.style.width = "min(300px, 46vw)";
            readers.push({ key: setting.key, read: () => input.value });
            bodyContainer.appendChild(
                createOptionRow({
                    label: setting.label,
                    description: setting.description,
                    content: input,
                })
            );
        } else if (setting.type === "select") {
            const options = (setting.options ?? []).map((opt) => ({
                value: String(opt.value),
                label: opt.label,
            }));
            const select = createSelect({
                options,
                value: String(currentValue ?? ""),
                className: "plugin-setting-select",
                dataKey: setting.key,
                minWidth: "200px",
            });
            readers.push({ key: setting.key, read: () => select.value });
            bodyContainer.appendChild(
                createOptionRow({
                    label: setting.label,
                    description: setting.description,
                    content: select,
                })
            );
        }
    }

    let saved = false;
    const saveAndClose = () => {
        if (saved) return;
        saved = true;
        const pendingValues = readers.map(({ key, read }) => ({ key, value: read() }));
        void onSave(pendingValues);
    };

    createModal({
        id: modalId,
        title: `${displayName} Settings`,
        body: bodyContainer,
        size: "md",
        showCloseButton: true,
        onDismiss: saveAndClose,
        buttons: [
            {
                id: `${modalId}-close-btn`,
                label: "Save & Close",
                variant: "primary",
                onClick: saveAndClose,
            },
        ],
    });
}
