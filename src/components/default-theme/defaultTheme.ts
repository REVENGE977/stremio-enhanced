import { CLASSES } from "../../constants";
import { injectUiControlStyles } from "../ui-controls/uiControlsStyles";

export function getDefaultThemeTemplate(applied: boolean): string {
    injectUiControlStyles();
    const stateClass = applied ? `${CLASSES.APPLIED_BUTTON} disabled` : CLASSES.INSTALL_BUTTON;
    const label = applied ? "Applied" : "Apply";

    return `
<div class="enhanced-option">
    <div class="enhanced-option-heading">
        <div class="enhanced-option-label">Default</div>
    </div>
    <div class="enhanced-option-content">
        <div
            title="Default"
            id="Default"
            tabindex="0"
            role="button"
            data-theme-file="Default"
            class="enhanced-action-btn ${stateClass}"
        ><span class="enhanced-action-label">${label}</span></div>
    </div>
</div>`;
}
