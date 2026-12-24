import { CanonicalButton, ResolvedGlyphStyle } from "../../../interfaces/ControllerTypes";
import { controllerEngine } from "./controllerEngine";

const BADGE_STYLE_ID = "stremio-enhanced-controller-badges-style";
const BADGE_CLASS = "enhanced-controller-badge";

interface GlyphVisual {
    text: string;
    bg: string;
    fg: string;
    border: string;
    round: boolean;
}

function getButtonGlyphVisual(button: CanonicalButton, style: ResolvedGlyphStyle): GlyphVisual {
    if (style === "playstation") {
        switch (button) {
            case "a": return { text: "✕", bg: "rgba(32, 68, 130, 0.92)", fg: "#8ec5ff", border: "#5c9ce6", round: true };
            case "b": return { text: "○", bg: "rgba(128, 36, 52, 0.92)", fg: "#ff99aa", border: "#e85d75", round: true };
            case "x": return { text: "□", bg: "rgba(104, 42, 118, 0.92)", fg: "#f1b5ff", border: "#d97be8", round: true };
            case "y": return { text: "△", bg: "rgba(24, 96, 76, 0.92)", fg: "#8ff5d6", border: "#4fd1a5", round: true };
            case "lb": return { text: "L1", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "rb": return { text: "R1", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "lt": return { text: "L2", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "rt": return { text: "R2", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "select": return { text: "SEL", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "start": return { text: "OPT", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "l3": return { text: "L3", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: true };
            case "r3": return { text: "R3", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: true };
            default: break;
        }
    } else if (style === "xbox") {
        switch (button) {
            case "a": return { text: "A", bg: "rgba(26, 98, 44, 0.94)", fg: "#a8ffba", border: "#4ec968", round: true };
            case "b": return { text: "B", bg: "rgba(128, 30, 30, 0.94)", fg: "#ffb0b0", border: "#e05555", round: true };
            case "x": return { text: "X", bg: "rgba(28, 66, 134, 0.94)", fg: "#a8ccff", border: "#4b8df8", round: true };
            case "y": return { text: "Y", bg: "rgba(128, 96, 18, 0.94)", fg: "#ffe89a", border: "#f0c43d", round: true };
            case "lb": return { text: "LB", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "rb": return { text: "RB", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "lt": return { text: "LT", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "rt": return { text: "RT", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "select": return { text: "VIEW", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "start": return { text: "MENU", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "l3": return { text: "LS", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: true };
            case "r3": return { text: "RS", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: true };
            default: break;
        }
    } else if (style === "nintendo") {
        switch (button) {
            case "a": return { text: "B", bg: "rgba(24, 24, 34, 0.94)", fg: "#fff", border: "rgba(255,255,255,0.55)", round: true };
            case "b": return { text: "A", bg: "rgba(24, 24, 34, 0.94)", fg: "#fff", border: "rgba(255,255,255,0.55)", round: true };
            case "x": return { text: "Y", bg: "rgba(24, 24, 34, 0.94)", fg: "#fff", border: "rgba(255,255,255,0.55)", round: true };
            case "y": return { text: "X", bg: "rgba(24, 24, 34, 0.94)", fg: "#fff", border: "rgba(255,255,255,0.55)", round: true };
            case "lb": return { text: "L", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "rb": return { text: "R", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "lt": return { text: "ZL", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "rt": return { text: "ZR", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: false };
            case "select": return { text: "-", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: true };
            case "start": return { text: "+", bg: "rgba(20, 20, 28, 0.92)", fg: "#fff", border: "rgba(255,255,255,0.45)", round: true };
            default: break;
        }
    }

    const fallbackText: Record<CanonicalButton, string> = {
        a: "A", b: "B", x: "X", y: "Y",
        lb: "LB", rb: "RB", lt: "LT", rt: "RT",
        select: "SEL", start: "STA",
        l3: "L3", r3: "R3",
        dpup: "▲", dpdown: "▼", dpleft: "◀", dpright: "▶",
    };
    return {
        text: fallbackText[button] || button.toUpperCase(),
        bg: "rgba(22, 22, 30, 0.92)",
        fg: "#ffffff",
        border: "rgba(255, 255, 255, 0.45)",
        round: button.length <= 2,
    };
}

function injectBadgeStyles(): void {
    if (document.getElementById(BADGE_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = BADGE_STYLE_ID;
    style.textContent = `
        .${BADGE_CLASS} {
            position: absolute;
            right: -4px;
            bottom: -4px;
            min-width: 18px;
            height: 18px;
            padding: 0 4px;
            border-radius: 9px;
            font-size: 10px;
            font-weight: 800;
            line-height: 16px;
            text-align: center;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            pointer-events: none;
            user-select: none;
            z-index: 5;
            box-shadow: 0 2px 6px rgba(0, 0, 0, 0.65);
            box-sizing: border-box;
            letter-spacing: 0.02em;
        }
        .${BADGE_CLASS}.round {
            width: 18px;
            padding: 0;
            border-radius: 50%;
        }
        .${BADGE_CLASS}.inline {
            position: static;
            margin-left: 6px;
            flex: none;
        }
    `;
    document.head.appendChild(style);
}

function clearAllBadges(): void {
    const existing = document.querySelectorAll(`.${BADGE_CLASS}`);
    for (let i = 0; i < existing.length; i++) {
        existing[i].remove();
    }
}

function attachBadge(
    target: HTMLElement | null,
    button: CanonicalButton | undefined,
    style: ResolvedGlyphStyle,
    key: string,
    inline = false
): void {
    if (!target || !button) return;

    const visual = getButtonGlyphVisual(button, style);
    let badge = target.querySelector<HTMLSpanElement>(`.${BADGE_CLASS}[data-badge-key="${key}"]`);
    if (!badge) {
        if (!inline) {
            const computed = window.getComputedStyle(target);
            if (computed.position === "static") {
                target.style.position = "relative";
            }
            if (computed.overflow === "hidden") {
                target.style.overflow = "visible";
            }
        }
        badge = document.createElement("span");
        badge.className = BADGE_CLASS;
        badge.setAttribute("data-badge-key", key);
        badge.setAttribute("aria-hidden", "true");
        target.appendChild(badge);
    }

    const sig = `${visual.text}|${visual.bg}|${visual.fg}|${visual.border}|${visual.round}|${inline}`;
    if (badge.dataset.badgeSig === sig) return;
    badge.dataset.badgeSig = sig;

    badge.classList.toggle("round", visual.round);
    badge.classList.toggle("inline", inline);
    if (badge.textContent !== visual.text) {
        badge.textContent = visual.text;
    }
    badge.style.background = visual.bg;
    badge.style.color = visual.fg;
    badge.style.border = `1.5px solid ${visual.border}`;
}

function syncBadgesNow(): void {
    const cfg = controllerEngine.getConfig();
    if (!cfg.enabled) {
        clearAllBadges();
        return;
    }

    injectBadgeStyles();
    const style = controllerEngine.getEffectiveGlyphStyle();
    const hash = window.location.hash || "";
    const inPlayer = hash.startsWith("#/player") || hash.includes("/player/") || Boolean(document.querySelector('[class*="player-container"]'));

    if (inPlayer) {
        const pb = cfg.playerBindings;
        const playerRoot = document.querySelector<HTMLElement>('[class*="player-container"]') || document.body;

        // Play / Pause button in the bottom control bar
        const playPauseBtn =
            playerRoot.querySelector<HTMLElement>('[class*="control-bar-button-"][title*="Play" i], [class*="control-bar-button-"][title*="Pause" i]') ||
            playerRoot.querySelector<HTMLElement>('[class*="control-bar-buttons-container-"] [class*="control-bar-button-"]');
        attachBadge(playPauseBtn, pb.playPause[0], style, "playPause");

        // Subtitles button
        const subBtn = playerRoot.querySelector<HTMLElement>(
            '[class*="control-bar-"] [title*="Subtitle" i], [class*="control-bar-"] [aria-label*="Subtitle" i], [class*="subtitles-button"]'
        );
        attachBadge(subBtn, pb.cycleSubtitles[0], style, "cycleSubtitles");

        // Fullscreen button
        const fsBtn = playerRoot.querySelector<HTMLElement>(
            '[title*="Fullscreen" i], [aria-label*="Fullscreen" i], [class*="fullscreen-button"]'
        );
        attachBadge(fsBtn, pb.toggleFullscreen[0], style, "toggleFullscreen");

        // Back / Exit player button
        const backBtn = playerRoot.querySelector<HTMLElement>('[class*="back-button"]');
        attachBadge(backBtn, pb.exitPlayer[0], style, "exitPlayer");
    } else {
        const nb = cfg.navBindings;
        // Top bar Back button
        const backBtn = document.querySelector<HTMLElement>('[class*="horizontal-nav-bar"] [class*="back-button"]');
        attachBadge(backBtn, nb.back[0], style, "navBack");

        // Top bar Search bar container
        const searchBar = document.querySelector<HTMLElement>('[class*="horizontal-nav-bar"] [class*="search-bar-container-"]');
        attachBadge(searchBar, nb.focusSearch[0], style, "navSearch", true);
    }
}

let initialized = false;
let syncTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleSync(): void {
    if (syncTimer) return;
    syncTimer = setTimeout(() => {
        syncTimer = null;
        syncBadgesNow();
    }, 120);
}

function isBadgeNode(node: Node): boolean {
    if (node instanceof HTMLElement) {
        return node.classList.contains(BADGE_CLASS) || Boolean(node.closest(`.${BADGE_CLASS}`));
    }
    const parent = node.parentElement;
    return Boolean(parent && (parent.classList.contains(BADGE_CLASS) || parent.closest(`.${BADGE_CLASS}`)));
}

export function setupControllerBadges(): void {
    if (initialized) return;
    initialized = true;

    const observer = new MutationObserver((mutations) => {
        if (!controllerEngine.getConfig().enabled) return;
        let hasRelevantMutation = false;
        for (const m of mutations) {
            if (m.type !== "childList") continue;
            if (isBadgeNode(m.target)) continue;
            let batchRelevant = false;
            for (const n of m.addedNodes) {
                if (!isBadgeNode(n)) {
                    batchRelevant = true;
                    break;
                }
            }
            if (!batchRelevant) {
                for (const n of m.removedNodes) {
                    if (!isBadgeNode(n)) {
                        batchRelevant = true;
                        break;
                    }
                }
            }
            if (batchRelevant) {
                hasRelevantMutation = true;
                break;
            }
        }
        if (hasRelevantMutation) {
            scheduleSync();
        }
    });

    let observing = false;
    const syncObserverState = () => {
        const enabled = controllerEngine.getConfig().enabled;
        if (enabled && !observing && document.body) {
            observer.observe(document.body, { childList: true, subtree: true });
            observing = true;
        } else if (!enabled && observing) {
            observer.disconnect();
            observing = false;
            if (syncTimer) {
                clearTimeout(syncTimer);
                syncTimer = null;
            }
        }
    };

    controllerEngine.subscribe(() => {
        syncObserverState();
        syncBadgesNow();
    });

    window.addEventListener("hashchange", scheduleSync);

    syncObserverState();
    syncBadgesNow();
}
