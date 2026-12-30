import { ICONS } from "../constants";

export function getThemeIcon(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="icon">
        <g><path fill="none" d="M0 0h24v24H0z"></path>
        <path d="${ICONS.THEME}" style="fill: currentcolor;"></path></g></svg>`;
}

export function getPluginIcon(): string {
    return `<svg icon="addons-outline" class="icon" viewBox="0 0 512 512" style="fill: currentcolor;">
        <path d="${ICONS.PLUGIN}" style="stroke:currentcolor;stroke-linecap:round;stroke-linejoin:round;stroke-width:32;fill: currentColor;"></path></svg>`;
}

export function getMarketplaceIcon(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="icon">
        <g><path fill="none" d="M0 0h24v24H0z"></path>
        <path d="${ICONS.MARKETPLACE}" style="fill: currentcolor;"></path></g></svg>`;
}

export function getPlayerIcon(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="icon">
        <g><path fill="none" d="M0 0h24v24H0z"></path>
        <path d="${ICONS.PLAYER}" style="fill: currentcolor;"></path></g></svg>`;
}

export function getControllerIcon(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="icon">
        <g><path fill="none" d="M0 0h24v24H0z"></path>
        <path d="${ICONS.CONTROLLER}" style="fill: currentcolor;"></path></g></svg>`;
}

export function getGeneralIcon(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="icon">
        <g><path fill="none" d="M0 0h24v24H0z"></path>
        <path d="${ICONS.GENERAL}" style="fill:currentcolor"></path></g></svg>`;
}

export function getServerIcon(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="icon">
        <g><path fill="none" d="M0 0h24v24H0z"></path>
        <path d="${ICONS.SERVER}" style="fill:currentcolor"></path></g></svg>`;
}

export function getDownloadIcon(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="icon">
        <g><path fill="none" d="M0 0h24v24H0z"></path>
        <path d="${ICONS.DOWNLOAD}" style="fill:currentcolor"></path></g></svg>`;
}

export function getUpdateIcon(): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="icon">
        <g><path fill="none" d="M0 0h24v24H0z"></path>
        <path d="${ICONS.UPDATE}" style="fill:currentcolor"></path></g></svg>`;
}

export const TWO_COLUMNS_ICON = `<svg viewBox="0 0 24 24" style="width: 1.15rem; height: 1.15rem; fill: currentcolor;">
    <rect x="3" y="4" width="8" height="7" rx="1.5"></rect>
    <rect x="13" y="4" width="8" height="7" rx="1.5"></rect>
    <rect x="3" y="13" width="8" height="7" rx="1.5"></rect>
    <rect x="13" y="13" width="8" height="7" rx="1.5"></rect>
</svg>`;

export const ONE_COLUMN_ICON = `<svg viewBox="0 0 24 24" style="width: 1.15rem; height: 1.15rem; fill: currentcolor;">
    <rect x="3" y="4" width="18" height="4.5" rx="1.25"></rect>
    <rect x="3" y="9.75" width="18" height="4.5" rx="1.25"></rect>
    <rect x="3" y="15.5" width="18" height="4.5" rx="1.25"></rect>
</svg>`;

export const WIDE_LIST_ICON = `<svg viewBox="0 0 24 24" style="width: 1.15rem; height: 1.15rem; fill: none; stroke: currentcolor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round;">
    <path d="M3 5v14M21 5v14M7 12h10M10 9l-3 3 3 3M14 9l3 3-3 3"></path>
</svg>`;

export const NARROW_LIST_ICON = `<svg viewBox="0 0 24 24" style="width: 1.15rem; height: 1.15rem; fill: none; stroke: currentcolor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round;">
    <path d="M10 5v14M14 5v14M2 12h5M5 9l3 3-3 3M22 12h-5M19 9l-3 3 3 3"></path>
</svg>`;
