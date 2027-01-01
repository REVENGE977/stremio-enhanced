import Helpers from "../../../utils/Helpers";
import { getDownloadIcon } from "../../../utils/icons";
import { getLogger } from "../../../utils/logger";
import { DOWNLOAD_ID_PREFIX, isDownloadable } from "../../../utils/StreamDownload";
import { downloadsAPI } from "../../api/downloads";
import { dispatchTrustedClick, isTrustedUserEvent } from "../../utils/trustedEvents";
import { MENU_ATTR, NATIVE_ATTR, readMenuContext } from "./menuContext";
import { startDownload } from "./startDownload";

const logger = getLogger("DownloadMenus");

// The menu behind the "..." button in the player, and the right-click menu of a stream.
const PLAYER_MENU = '[class*="options-menu-container-"]';
const STREAM_OPTION = '[class*="menu-option-"]';
const OPTION_ATTR = "data-enhanced-download-option";

let nextMenuId = 1;

/** A menu entry that looks like Stremio's own ones, whose class names it copies. */
function createOption(sample: Element, icon: string, label: string, onSelect: () => void): HTMLElement {
    const option = document.createElement("div");
    option.className = Array.from(sample.classList).filter(c => c !== "disabled").join(" ");
    option.tabIndex = 0;
    option.title = label;
    option.setAttribute("role", "button");
    option.setAttribute(OPTION_ATTR, "");
    option.innerHTML = icon.replace('class="icon"', `class="${sample.querySelector("svg")?.getAttribute("class") ?? ""}"`);
    const text = document.createElement("div");
    text.className = sample.querySelector('[class*="label-"]')?.className ?? "";
    text.textContent = label;
    option.appendChild(text);

    option.addEventListener("click", (e) => {
        if (!isTrustedUserEvent(e)) return;
        e.stopPropagation(); // the stream below the menu would start playing
        onSelect();
    });
    option.addEventListener("keydown", (e) => {
        if (!isTrustedUserEvent(e)) return;
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        e.stopPropagation();
        dispatchTrustedClick(option);
    });
    return option;
}

async function extendMenu(menu: Element): Promise<void> {
    const menuId = String(nextMenuId++);
    menu.setAttribute(MENU_ATTR, menuId);
    const context = await readMenuContext(menuId);
    // Closed, or changed again and handled by a later call
    if (!context || !menu.isConnected || menu.getAttribute(MENU_ATTR) !== menuId) return;

    menu.querySelectorAll(`[${OPTION_ATTR}]`).forEach(el => el.remove());
    const isPlayerMenu = menu.matches(PLAYER_MENU);
    const sample = isPlayerMenu ? menu.lastElementChild : menu.querySelector(STREAM_OPTION);
    if (!sample || !isDownloadable(context)) return;

    // Stremio closes its menu when something outside of it is pressed
    const close = () => {
        if (!isPlayerMenu) document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    };
    const option = createOption(sample, getDownloadIcon(), "Download to folder", () => {
        close();
        void startDownload(context);
    });
    if (isPlayerMenu) sample.before(option);
    else menu.append(option);

    // Without Stremio's own downloads, its option only opens the link in the browser
    const native = menu.querySelector<HTMLElement>(`[${NATIVE_ATTR}]`);
    if (native && !context.nativeDownloads) native.style.display = "none";
}

function findMenu(node: Node): Element | null {
    if (!(node instanceof Element) || node.hasAttribute(OPTION_ATTR)) return null;
    return node.closest(PLAYER_MENU)
        ?? node.querySelector(PLAYER_MENU)
        ?? (node.matches(STREAM_OPTION) ? node : node.querySelector(STREAM_OPTION))?.parentElement
        ?? null;
}

/** Adds "Download to folder" to the menus of streams and the player. */
export function setupDownloadMenus(): void {
    new MutationObserver((mutations) => {
        const menus = new Set<Element>();
        for (const { addedNodes } of mutations) {
            for (const node of Array.from(addedNodes)) {
                const menu = findMenu(node);
                if (menu) menus.add(menu);
            }
        }
        menus.forEach(menu => {
            extendMenu(menu).catch(err => logger.warn(`Could not extend a stream menu: ${err}`));
        });
    }).observe(document.body, { childList: true, subtree: true });

    // Plugins that download show their own messages
    downloadsAPI.onDownloadProgress(({ id, name, state, error }) => {
        if (!id.startsWith(DOWNLOAD_ID_PREFIX)) return;
        if (state === "completed") {
            void Helpers.createToast(id, "Download finished", name, "success", 5000);
        } else if (state === "failed") {
            void Helpers.createToast(id, "Download failed", `${name}: ${error ?? "Unknown error"}`, "fail", 6000);
        }
    });
}
