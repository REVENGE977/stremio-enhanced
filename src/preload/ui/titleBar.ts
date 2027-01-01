import { ipcRenderer } from "electron";
import { ICONS, IPC_CHANNELS, SELECTORS } from "../../constants";
import { getTitleBarTemplate } from "../../components/title-bar/titleBar";
import logger from "../../utils/logger";
import { isTrustedUserEvent } from "../utils/trustedEvents";

let transparencyStatusCache: boolean | null = null;
let globalListenersBound = false;
let isWindowMaximized = false;
let isWindowFullscreen = false;
let isDragging = false;
let mouseOffsetX = 0;
let mouseOffsetY = 0;
let lastMoveX = Number.NaN;
let lastMoveY = Number.NaN;

function updateAllMaximizeIcons(isMax: boolean): void {
    const paths = document.querySelectorAll(".title-bar #maximizeApp-btn svg path");
    paths.forEach((pathElement) => {
        pathElement.setAttribute("d", isMax ? ICONS.RESTORE : ICONS.MAXIMIZE);
    });
}

function ensureGlobalTitleBarListeners(): void {
    if (globalListenersBound) return;
    globalListenersBound = true;

    ipcRenderer.on(IPC_CHANNELS.WINDOW_MAXIMIZED, (_, isMax: boolean) => {
        isWindowMaximized = isMax;
        updateAllMaximizeIcons(isMax);
    });

    ipcRenderer.on(IPC_CHANNELS.FULLSCREEN_CHANGED, (_, isFullscreen: boolean) => {
        isWindowFullscreen = isFullscreen;
        document.body.classList.toggle('is-fullscreen', isFullscreen);
    });

    document.addEventListener("mousemove", (e: MouseEvent) => {
        if (!isDragging) return;

        const moveX = Math.round(e.screenX - mouseOffsetX);
        const moveY = Math.round(e.screenY - mouseOffsetY);
        if (moveX === lastMoveX && moveY === lastMoveY) return;
        lastMoveX = moveX;
        lastMoveY = moveY;

        ipcRenderer.send(IPC_CHANNELS.DRAG_WINDOW, moveX, moveY);
    });

    document.addEventListener("mouseup", () => {
        isDragging = false;
    });

    window.addEventListener("blur", () => {
        isDragging = false;
    });
}

export async function getTransparencyStatus(): Promise<boolean> {
    if (transparencyStatusCache === null) {
        transparencyStatusCache = await ipcRenderer.invoke(IPC_CHANNELS.GET_TRANSPARENCY_STATUS) as boolean;
        if (transparencyStatusCache) {
            ensureGlobalTitleBarListeners();
        }
    }
    return transparencyStatusCache ?? false;
}

export function setTransparencyStatusCache(enabled: boolean): void {
    transparencyStatusCache = Boolean(enabled);
}

export function addTitleBar(): void {
    const activeRoute = document.querySelector(SELECTORS.ROUTE_CONTAINER);
    if (!activeRoute || activeRoute.querySelector(".title-bar")) return;

    ensureGlobalTitleBarListeners();
    logger.info("Adding title bar...");
    activeRoute.insertAdjacentHTML("afterbegin", getTitleBarTemplate());

    const titleBar = activeRoute.querySelector(".title-bar") as HTMLElement;
    if (!titleBar) return;

    updateAllMaximizeIcons(isWindowMaximized);
    ipcRenderer.invoke(IPC_CHANNELS.IS_MAXIMIZED).then((isMax: boolean) => {
        isWindowMaximized = isMax;
        updateAllMaximizeIcons(isMax);
    }).catch(() => {});

    titleBar.querySelector("#minimizeApp-btn")?.addEventListener("click", (e) => {
        if (!isTrustedUserEvent(e)) return;
        ipcRenderer.send(IPC_CHANNELS.MINIMIZE_WINDOW);
    });

    titleBar.querySelector("#maximizeApp-btn")?.addEventListener("click", (e) => {
        if (!isTrustedUserEvent(e)) return;
        ipcRenderer.send(IPC_CHANNELS.MAXIMIZE_WINDOW);
    });

    titleBar.querySelector("#closeApp-btn")?.addEventListener("click", (e) => {
        if (!isTrustedUserEvent(e)) return;
        ipcRenderer.send(IPC_CHANNELS.CLOSE_WINDOW);
    });

    titleBar.addEventListener("mousedown", (e: MouseEvent) => {
        if (!isTrustedUserEvent(e)) return;
        e.stopPropagation();

        if ((e.target as HTMLElement).closest('.title-bar-buttons') || isWindowMaximized || isWindowFullscreen) {
            return;
        }

        isDragging = true;
        mouseOffsetX = e.screenX - window.screenX;
        mouseOffsetY = e.screenY - window.screenY;
        lastMoveX = window.screenX;
        lastMoveY = window.screenY;
        ipcRenderer.send(IPC_CHANNELS.DRAG_WINDOW_START);
    });

    titleBar.addEventListener("dblclick", (e: MouseEvent) => {
        if (!isTrustedUserEvent(e)) return;
        e.stopPropagation();

        if ((e.target as HTMLElement).closest('.title-bar-buttons')) return;
        ipcRenderer.send(IPC_CHANNELS.MAXIMIZE_WINDOW);
    });
}