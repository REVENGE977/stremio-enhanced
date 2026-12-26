import { MetaData } from "../../interfaces/MetaData";
import { CLASSES } from "../../constants";
import Helpers from "../../utils/Helpers";
import { injectUiControlStyles } from "../ui-controls/uiControlsStyles";

export function getThemeItemTemplate(
    filename: string,
    metaData: MetaData,
    applied: boolean
): string {
    injectUiControlStyles();

    const name = Helpers.escapeHtml(metaData.name || "");
    const version = Helpers.escapeHtml(metaData.version || "");
    const description = Helpers.escapeHtml(metaData.description || "");
    const author = Helpers.escapeHtml(metaData.author || "");
    const escapedFileName = Helpers.escapeHtml(filename);
    const stateClass = applied ? `${CLASSES.APPLIED_BUTTON} disabled` : CLASSES.INSTALL_BUTTON;
    const label = applied ? "Applied" : "Apply";

    return `
<div class="enhanced-mod-card animation-fade-in">
    <div class="enhanced-mod-info">
        <div class="enhanced-mod-header">
            <div class="enhanced-mod-name" title="${name}">${name}</div>
            ${version ? `<div class="enhanced-mod-version" title="${version}">${version}</div>` : ""}
        </div>
        <div class="enhanced-mod-desc">
            <b>Description:</b> ${description}<br>
            <b>Author:</b> ${author}
        </div>
    </div>
    <div class="enhanced-mod-footer">
        <div tabindex="0" role="button" class="enhanced-action-btn ${stateClass}" data-theme-file="${escapedFileName}" id="${escapedFileName}">
            <span class="enhanced-action-label">${label}</span>
        </div>
        <div tabindex="0" role="button" class="enhanced-action-btn is-update" style="display: none;" id="${escapedFileName}-update">
            <span class="enhanced-action-label">Update</span>
        </div>
    </div>
</div>`;
}
