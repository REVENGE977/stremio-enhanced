import { MetaData } from "../../interfaces/MetaData";
import { CLASSES } from "../../constants";
import Helpers from "../../utils/Helpers";
import { injectUiControlStyles } from "../ui-controls/uiControlsStyles";

const SETTINGS_GEAR_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.14 12.94c.04-.31.06-.63.06-.94 0-.31-.02-.63-.06-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/></svg>`;

export function getPluginItemTemplate(
    filename: string,
    metaData: MetaData,
    checked: boolean
): string {
    injectUiControlStyles();

    const name = Helpers.escapeHtml(metaData.name || "");
    const version = Helpers.escapeHtml(metaData.version || "");
    const description = Helpers.escapeHtml(metaData.description || "");
    const author = Helpers.escapeHtml(metaData.author || "");
    const escapedFileName = Helpers.escapeHtml(filename);
    const checkedClass = checked ? ` ${CLASSES.CHECKED}` : "";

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
        <div tabindex="0" role="button" id="${escapedFileName}-settings" title="Plugin settings" class="enhanced-icon-action" style="display: none;">
            ${SETTINGS_GEAR_SVG}
        </div>
        <div tabindex="0" role="switch" aria-checked="${checked ? "true" : "false"}" class="${CLASSES.TOGGLE} plugin${checkedClass}" name="${escapedFileName}">
            <div class="enhanced-toggle-thumb"></div>
        </div>
        <div tabindex="0" role="button" class="enhanced-action-btn is-update" style="display: none;" id="${escapedFileName}-update">
            <span class="enhanced-action-label">Update</span>
        </div>
    </div>
</div>`;
}
