import { mpvPlayerAPI } from '../../api/mpvPlayer';
import { addShellMessageListener } from '../mpvShellBridge';

// Stremio Web's ShellVideo maps 100% subtitle size to MPV sub-scale = 36 / 55 (~0.654545).
export const STREMIO_SUB_SCALE_BASE = 36 / 55;
export const SUBTITLE_SIZE_MIN_PERCENT = 10;
export const SUBTITLE_SIZE_MAX_PERCENT = 400;
export const DEFAULT_SUBTITLE_SIZE_STEP = 5;
export const SUBTITLE_SIZE_STEP_PRESETS: readonly number[] = [1, 2, 5, 10, 15, 25];

// Small +1e-4 epsilon prevents floor truncation in Stremio Web's sub-scale -> % conversion.
export function percentToMpvSubScale(percent: number): number {
    const clamped = Math.max(SUBTITLE_SIZE_MIN_PERCENT, Math.min(SUBTITLE_SIZE_MAX_PERCENT, Math.round(percent)));
    return Number((clamped * (STREMIO_SUB_SCALE_BASE / 100) + 1e-4).toFixed(6));
}

export function mpvSubScaleToPercent(scale: number): number {
    return Math.round((scale / STREMIO_SUB_SCALE_BASE) * 100);
}

let initialized = false;
let observer: MutationObserver | null = null;
let observerIncludesStyle = false;
let enhanceScheduled = false;
let applyHtmlSubtitlesScheduled = false;
let currentSubScale: number | null = null;
let currentPercent = 100;
let subtitleSizeStep = DEFAULT_SUBTITLE_SIZE_STEP;
let hasKnownScale = false;
let editingInput: HTMLInputElement | null = null;
let cachedVideoContainer: HTMLElement | null = null;
let cachedControlBar: HTMLElement | null = null;
let cachedSubMenu: HTMLElement | null = null;

interface SizeControlRefs {
    decBtn: HTMLElement;
    incBtn: HTMLElement;
    valueEl: HTMLElement;
}

const SIZE_LABEL_RE = /\bsize\b|tamaño|taille|größe|dimensione|tamanho|размер|boyut|μέγεθ|حجم|サイズ|크기|大小/i;
const EXCLUDED_LABEL_RE = /\boffset\b|\bvertical\b|\bdelay\b|\bposition\b/i;

function isPlayerRoute(): boolean {
    const hash = window.location.hash || '';
    if (hash.startsWith('#/player') || hash.includes('/player/')) return true;
    return document.querySelector('[class*="player-container"]') !== null;
}

function getNextStep(percent: number, direction: -1 | 1): number {
    const step = subtitleSizeStep;
    if (direction < 0) {
        const prev = Math.ceil(percent / step) * step - step;
        return Math.max(SUBTITLE_SIZE_MIN_PERCENT, prev);
    }
    const next = Math.floor(percent / step) * step + step;
    return Math.min(SUBTITLE_SIZE_MAX_PERCENT, next);
}

export function setSubtitleSizeStepState(step: number): void {
    const rounded = Math.round(Number(step));
    if (Number.isFinite(rounded) && rounded >= 1 && rounded <= 50) {
        subtitleSizeStep = rounded;
    } else {
        subtitleSizeStep = DEFAULT_SUBTITLE_SIZE_STEP;
    }
}

export function getSubtitleSizeStep(): number {
    return subtitleSizeStep;
}

function percentToHtmlFontSize(percent: number): string {
    // Stremio's withHTMLSubtitles uses 100% = 4vmin (75% = 3vmin, 50% = 2vmin).
    // Using continuous vmin instead of Stremio's Math.floor(size / 25) gives smooth 1%/5% steps down to 10%.
    const clamped = Math.max(SUBTITLE_SIZE_MIN_PERCENT, Math.min(SUBTITLE_SIZE_MAX_PERCENT, percent));
    return `${(clamped / 25).toFixed(3)}vmin`;
}

function isInsideExcludedUi(el: HTMLElement): boolean {
    return Boolean(
        el.closest(
            '#stremio-enhanced-bridge-host, #stremio-enhanced-stats-hud, #stremio-enhanced-shader-popover, ' +
            '#stremio-enhanced-shader-osd, #stremio-enhanced-thumb-preview, #stremio-enhanced-virtual-cursor, ' +
            '[class*="control-bar"], [class*="menu-container"], [class*="nav-bar"], [class*="buffering-loader"], ' +
            '[class*="indicator-layer"], [class*="volume-change-indicator"]'
        )
    );
}

function scheduleApplyHtmlSubtitlesSize(): void {
    if (currentSubScale === null || applyHtmlSubtitlesScheduled || !isPlayerRoute()) return;
    applyHtmlSubtitlesScheduled = true;
    requestAnimationFrame(() => {
        applyHtmlSubtitlesScheduled = false;
        applyHtmlSubtitlesSize();
    });
}

function getVideoContainer(): HTMLElement | null {
    if (cachedVideoContainer && cachedVideoContainer.isConnected) {
        return cachedVideoContainer;
    }
    cachedVideoContainer = document.querySelector<HTMLElement>('[class*="video-container"]');
    return cachedVideoContainer;
}

function getControlBar(): HTMLElement | null {
    if (cachedControlBar && cachedControlBar.isConnected) {
        return cachedControlBar;
    }
    cachedControlBar = document.querySelector<HTMLElement>('[class*="control-bar"]');
    return cachedControlBar;
}

function applyHtmlSubtitlesSize(): void {
    if (currentSubScale === null || !isPlayerRoute()) return;

    const targetSize = percentToHtmlFontSize(currentPercent);
    const root =
        getVideoContainer() ||
        document.querySelector<HTMLElement>('[class*="player-container"]');
    if (!root) return;

    const candidates = root.querySelectorAll<HTMLElement>('[style*="font-size"], [class*="subtitle"]');
    for (let i = 0; i < candidates.length; i++) {
        const el = candidates[i];
        // Skip elements already set to targetSize before running expensive closest()/getComputedStyle checks.
        if (el.style.getPropertyValue('font-size') === targetSize && el.style.getPropertyPriority('font-size') === 'important') {
            continue;
        }
        if (isInsideExcludedUi(el)) continue;

        const hasInlineFontSize = Boolean(el.style.fontSize);
        const isSubtitleClass = typeof el.className === 'string' && /subtitle/i.test(el.className);
        if (!hasInlineFontSize && !isSubtitleClass) continue;

        // For inline font-size nodes without a subtitle class, verify they belong to a non-interactive overlay
        // (matching @stremio/stremio-video's withHTMLSubtitles overlay which has pointer-events: none).
        if (!isSubtitleClass) {
            let inOverlay = false;
            let curr: HTMLElement | null = el;
            while (curr && curr !== root) {
                if (curr.style.pointerEvents === 'none' || window.getComputedStyle(curr).pointerEvents === 'none') {
                    inOverlay = true;
                    break;
                }
                curr = curr.parentElement;
            }
            if (!inOverlay) continue;
        }

        el.style.setProperty('font-size', targetSize, 'important');
    }
}

export function setSubtitleScaleState(subScale: number | null): void {
    currentSubScale = subScale;
    if (typeof subScale === 'number' && Number.isFinite(subScale)) {
        currentPercent = Math.max(
            SUBTITLE_SIZE_MIN_PERCENT,
            Math.min(SUBTITLE_SIZE_MAX_PERCENT, mpvSubScaleToPercent(subScale))
        );
        hasKnownScale = true;
    }
    if (initialized) {
        syncObserver();
    }
    applyHtmlSubtitlesSize();
    scheduleEnhanceSubtitlesMenu();
}

function setButtonDisabled(btn: HTMLElement, disabled: boolean): void {
    if (disabled) {
        btn.classList.add('disabled');
        const saved = btn.dataset.enhancedDisabledClasses;
        if (saved) {
            for (const cls of saved.split(' ').filter(Boolean)) {
                btn.classList.add(cls);
            }
        }
        btn.setAttribute('aria-disabled', 'true');
        if (btn instanceof HTMLButtonElement) {
            btn.disabled = true;
        }
        btn.style.pointerEvents = '';
        btn.style.cursor = '';
        btn.style.opacity = '';
    } else {
        const hashedDisabled = Array.from(btn.classList).filter((cls) => /^disabled-/i.test(cls));
        if (hashedDisabled.length > 0) {
            btn.dataset.enhancedDisabledClasses = hashedDisabled.join(' ');
            for (const cls of hashedDisabled) {
                btn.classList.remove(cls);
            }
        }
        btn.classList.remove('disabled');
        btn.setAttribute('aria-disabled', 'false');
        btn.removeAttribute('disabled');
        if (btn instanceof HTMLButtonElement) {
            btn.disabled = false;
        }
        if (!btn.hasAttribute('tabindex') || btn.getAttribute('tabindex') === '-1') {
            btn.setAttribute('tabindex', '0');
        }
        btn.style.pointerEvents = 'auto';
        btn.style.cursor = 'pointer';
        btn.style.opacity = '1';
    }
}

function findStepperRowForValue(valueEl: HTMLElement, menu: HTMLElement): { decBtn: HTMLElement; incBtn: HTMLElement; row: HTMLElement } | null {
    let row: HTMLElement | null = valueEl.parentElement;
    for (let depth = 0; depth < 4 && row && row !== menu; depth++) {
        const decByAttr = row.querySelector<HTMLElement>('[data-value="decrement"]');
        const incByAttr = row.querySelector<HTMLElement>('[data-value="increment"]');
        if (decByAttr && incByAttr && decByAttr !== incByAttr) {
            return { decBtn: decByAttr, incBtn: incByAttr, row };
        }

        const rawBtns = Array.from(
            row.querySelectorAll<HTMLElement>('button, [role="button"], [class*="button"], [data-value]')
        ).filter((el) => el !== row && el !== valueEl && !el.contains(valueEl));
        const topBtns = rawBtns.filter((el) => !rawBtns.some((other) => other !== el && other.contains(el)));
        if (topBtns.length >= 2) {
            const before = topBtns.filter((el) => Boolean(el.compareDocumentPosition(valueEl) & Node.DOCUMENT_POSITION_FOLLOWING));
            const after = topBtns.filter((el) => Boolean(valueEl.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
            if (before.length > 0 && after.length > 0) {
                return { decBtn: before[before.length - 1], incBtn: after[0], row };
            }
        }

        const children = Array.from(row.children) as HTMLElement[];
        if (children.length === 3) {
            const valIdx = children.findIndex((c) => c === valueEl || c.contains(valueEl));
            if (valIdx === 1) {
                return { decBtn: children[0], incBtn: children[2], row };
            }
        }

        row = row.parentElement;
    }
    return null;
}

function getRowLabelText(row: HTMLElement, menu: HTMLElement): string {
    const parts: string[] = [];
    const parent = row.parentElement;
    if (parent && parent !== menu) {
        for (const child of Array.from(parent.children) as HTMLElement[]) {
            if (child === row || child.contains(row)) continue;
            const txt = (child.textContent || '').trim();
            if (txt) parts.push(txt);
        }
        const prev = parent.previousElementSibling as HTMLElement | null;
        if (prev && !prev.querySelector('button, [role="button"], [class*="button"]')) {
            const txt = (prev.textContent || '').trim();
            if (txt) parts.push(txt);
        }
    }
    const rowPrev = row.previousElementSibling as HTMLElement | null;
    if (rowPrev && !rowPrev.querySelector('button, [role="button"], [class*="button"]')) {
        const txt = (rowPrev.textContent || '').trim();
        if (txt) parts.push(txt);
    }
    for (const el of [row, parent]) {
        if (!el) continue;
        const hint = [
            el.getAttribute('title'),
            el.getAttribute('aria-label'),
            el.getAttribute('data-testid'),
            el.className,
        ].filter(Boolean).join(' ');
        if (hint) parts.push(hint);
    }
    return parts.join(' ');
}

function findSubtitleSizeControl(menu: HTMLElement): SizeControlRefs | null {
    const allElements = Array.from(menu.querySelectorAll<HTMLElement>('*'));
    const seenRows = new Set<HTMLElement>();
    const steppers: Array<{ refs: SizeControlRefs; label: string }> = [];

    for (const el of allElements) {
        if (el.children.length > 0) continue;
        const text = (el.textContent || '').trim();
        if (!/^\d+\s*%$/.test(text)) continue;

        const found = findStepperRowForValue(el, menu);
        if (!found || seenRows.has(found.row)) continue;
        seenRows.add(found.row);

        const label = getRowLabelText(found.row, menu);
        steppers.push({
            refs: { decBtn: found.decBtn, incBtn: found.incBtn, valueEl: el },
            label,
        });
    }

    if (steppers.length === 0) return null;

    const byLabel = steppers.find(
        (item) => SIZE_LABEL_RE.test(item.label) && !EXCLUDED_LABEL_RE.test(item.label)
    );
    if (byLabel) return byLabel.refs;

    const nonExcluded = steppers.find((item) => !EXCLUDED_LABEL_RE.test(item.label));
    if (nonExcluded) return nonExcluded.refs;

    return steppers[0].refs;
}

function applySubtitlePercent(percent: number, refs?: SizeControlRefs | null): void {
    const clamped = Math.max(SUBTITLE_SIZE_MIN_PERCENT, Math.min(SUBTITLE_SIZE_MAX_PERCENT, Math.round(percent)));
    const scale = percentToMpvSubScale(clamped);
    currentPercent = clamped;
    currentSubScale = scale;
    hasKnownScale = true;
    if (initialized) {
        syncObserver();
    }

    if (refs) {
        refs.valueEl.textContent = `${clamped}%`;
        setButtonDisabled(refs.decBtn, clamped <= SUBTITLE_SIZE_MIN_PERCENT);
        setButtonDisabled(refs.incBtn, clamped >= SUBTITLE_SIZE_MAX_PERCENT);
    }

    applyHtmlSubtitlesSize();
    mpvPlayerAPI.setSubScale(scale).catch(() => {});
}

function bindStepButton(btn: HTMLElement, direction: -1 | 1, getRefs: () => SizeControlRefs | null): void {
    if (btn.dataset.enhancedSubSizeBound === 'true') return;
    btn.dataset.enhancedSubSizeBound = 'true';

    const handleTrigger = (e: Event) => {
        const refs = getRefs();
        if (!refs) return;
        const valueText = (refs.valueEl.textContent || '').trim();
        if (!/%$/.test(valueText)) return;

        e.preventDefault();
        e.stopImmediatePropagation();

        if (editingInput) {
            editingInput.blur();
        }

        const displayedMatch = valueText.match(/^(\d+)\s*%$/);
        const basePercent = hasKnownScale
            ? currentPercent
            : displayedMatch
                ? Number(displayedMatch[1])
                : currentPercent;

        const nextPercent = getNextStep(basePercent, direction);
        if (nextPercent !== basePercent || currentSubScale === null) {
            applySubtitlePercent(nextPercent, refs);
        }
    };

    btn.addEventListener('click', handleTrigger, true);
    btn.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
            handleTrigger(e);
        }
    }, true);
}

function openCustomSizeInput(valueEl: HTMLElement, getRefs: () => SizeControlRefs | null): void {
    if (editingInput && editingInput.isConnected) return;
    const parent = valueEl.parentElement;
    if (!parent) return;

    const displayedMatch = (valueEl.textContent || '').trim().match(/^(\d+)\s*%$/);
    const initialPercent = hasKnownScale
        ? currentPercent
        : displayedMatch
            ? Number(displayedMatch[1])
            : currentPercent;

    const rect = valueEl.getBoundingClientRect();
    const computed = window.getComputedStyle(valueEl);

    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'numeric';
    input.value = String(initialPercent);
    input.setAttribute('aria-label', 'Custom subtitle size percentage');
    Object.assign(input.style, {
        width: `${Math.max(48, Math.round(rect.width) + 10)}px`,
        height: rect.height > 0 ? `${Math.round(rect.height)}px` : '28px',
        fontSize: computed.fontSize || 'inherit',
        fontFamily: computed.fontFamily || 'inherit',
        fontWeight: computed.fontWeight || 'inherit',
        color: '#ffffff',
        backgroundColor: 'rgba(255, 255, 255, 0.14)',
        border: '1px solid rgba(255, 255, 255, 0.45)',
        borderRadius: '6px',
        textAlign: 'center',
        outline: 'none',
        padding: '0 4px',
        boxSizing: 'border-box',
        flexShrink: '0',
    });

    const prevDisplay = valueEl.style.display;
    valueEl.style.display = 'none';
    parent.insertBefore(input, valueEl.nextSibling);
    editingInput = input;

    let finished = false;
    const finish = (commit: boolean) => {
        if (finished) return;
        finished = true;
        const raw = input.value.replace(/%/g, '').trim();
        input.remove();
        valueEl.style.display = prevDisplay;
        if (editingInput === input) {
            editingInput = null;
        }
        if (commit && raw !== '') {
            const parsed = Number(raw);
            if (Number.isFinite(parsed) && parsed > 0) {
                applySubtitlePercent(parsed, getRefs());
                return;
            }
        }
        scheduleEnhanceSubtitlesMenu();
    };

    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('mousedown', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e: KeyboardEvent) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
            e.preventDefault();
            finish(true);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            finish(false);
        }
    });
    input.addEventListener('keyup', (e) => e.stopPropagation());
    input.addEventListener('keypress', (e) => e.stopPropagation());
    input.addEventListener('blur', () => finish(true));

    input.focus();
    input.select();
}

function bindValueClick(valueEl: HTMLElement, getRefs: () => SizeControlRefs | null): void {
    valueEl.style.cursor = 'text';
    valueEl.title = `Click to enter custom subtitle size (${SUBTITLE_SIZE_MIN_PERCENT}–${SUBTITLE_SIZE_MAX_PERCENT}%)`;
    if (valueEl.dataset.enhancedSubSizeEditBound === 'true') return;
    valueEl.dataset.enhancedSubSizeEditBound = 'true';

    valueEl.addEventListener('click', (e) => {
        const text = (valueEl.textContent || '').trim();
        if (!/%$/.test(text)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        openCustomSizeInput(valueEl, getRefs);
    }, true);
}

function getSubtitlesMenuElement(): HTMLElement | null {
    if (cachedSubMenu && cachedSubMenu.isConnected) {
        return cachedSubMenu;
    }
    cachedSubMenu =
        document.querySelector<HTMLElement>('[class*="subtitles-menu-container-"]') ||
        document.querySelector<HTMLElement>('[class*="subtitles-menu-"]');
    return cachedSubMenu;
}

function enhanceSubtitlesMenu(): void {
    if (!isPlayerRoute()) return;
    if (editingInput && editingInput.isConnected) return;

    const menu = getSubtitlesMenuElement();
    if (!menu) return;

    const refs = findSubtitleSizeControl(menu);
    if (!refs) return;

    const valueText = (refs.valueEl.textContent || '').trim();
    if (!/%$/.test(valueText)) return;

    const displayedMatch = valueText.match(/^(\d+)\s*%$/);
    if (!hasKnownScale && displayedMatch) {
        currentPercent = Number(displayedMatch[1]);
    } else if (currentSubScale !== null && valueText !== `${currentPercent}%`) {
        refs.valueEl.textContent = `${currentPercent}%`;
    }

    setButtonDisabled(refs.decBtn, currentPercent <= SUBTITLE_SIZE_MIN_PERCENT);
    setButtonDisabled(refs.incBtn, currentPercent >= SUBTITLE_SIZE_MAX_PERCENT);

    const getLatestRefs = (): SizeControlRefs | null => {
        const currentMenu = getSubtitlesMenuElement();
        return currentMenu ? findSubtitleSizeControl(currentMenu) : null;
    };

    bindStepButton(refs.decBtn, -1, getLatestRefs);
    bindStepButton(refs.incBtn, 1, getLatestRefs);
    bindValueClick(refs.valueEl, getLatestRefs);
}

function scheduleEnhanceSubtitlesMenu(): void {
    if (enhanceScheduled) return;
    enhanceScheduled = true;
    requestAnimationFrame(() => {
        enhanceScheduled = false;
        enhanceSubtitlesMenu();
    });
}

function nodeMayContainSubtitlesMenu(node: Node): boolean {
    if (!(node instanceof HTMLElement)) return false;
    const cls = typeof node.className === 'string' ? node.className : '';
    if (cls.includes('subtitles-menu')) return true;
    if (cls.includes('menu-') || cls.includes('layer-') || cls.includes('popup')) {
        return Boolean(node.querySelector('[class*="subtitles-menu"]'));
    }
    return false;
}

function syncObserver(): void {
    if (isPlayerRoute()) {
        const wantStyleAttr = currentSubScale !== null;
        if (observer && observerIncludesStyle === wantStyleAttr) return;
        if (!document.body) return;
        if (observer) {
            observer.disconnect();
            observer = null;
        }
        const target = document.getElementById('app') || document.body;
        observerIncludesStyle = wantStyleAttr;
        observer = new MutationObserver((mutations) => {
            if (!isPlayerRoute()) {
                syncObserver();
                return;
            }
            const hasSubOverride = currentSubScale !== null;
            const controlBar = getControlBar();
            const videoContainer = hasSubOverride ? getVideoContainer() : null;
            const activeSubMenu = cachedSubMenu && cachedSubMenu.isConnected ? cachedSubMenu : null;

            let sawVideoChange = false;
            let sawMenuChange = false;

            for (let i = 0; i < mutations.length; i++) {
                const m = mutations[i];
                const targetEl = m.target instanceof HTMLElement ? m.target : m.target.parentElement;
                if (!targetEl) continue;

                // Fast O(1) skip for seekbar/time/control-bar ticks (the #1 source of player mutations).
                if (controlBar && controlBar.contains(targetEl)) {
                    continue;
                }

                if (m.type === 'attributes') {
                    if (m.attributeName === 'style') {
                        if (hasSubOverride && videoContainer && videoContainer.contains(targetEl) && !isInsideExcludedUi(targetEl)) {
                            sawVideoChange = true;
                        }
                    } else if (activeSubMenu && activeSubMenu.contains(targetEl)) {
                        sawMenuChange = true;
                    } else if (!activeSubMenu && typeof targetEl.className === 'string' && targetEl.className.includes('subtitles-menu')) {
                        sawMenuChange = true;
                    }
                    continue;
                }

                // childList mutation
                if (hasSubOverride && !sawVideoChange) {
                    if (videoContainer ? videoContainer.contains(targetEl) : !isInsideExcludedUi(targetEl)) {
                        sawVideoChange = true;
                    }
                }
                if (!sawMenuChange) {
                    if (activeSubMenu && activeSubMenu.contains(targetEl)) {
                        sawMenuChange = true;
                    } else if (m.addedNodes.length > 0) {
                        for (let j = 0; j < m.addedNodes.length; j++) {
                            if (nodeMayContainSubtitlesMenu(m.addedNodes[j])) {
                                sawMenuChange = true;
                                break;
                            }
                        }
                    }
                }
            }

            if (sawVideoChange) {
                scheduleApplyHtmlSubtitlesSize();
            }
            if (sawMenuChange) {
                scheduleEnhanceSubtitlesMenu();
            }
        });
        observer.observe(target, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: wantStyleAttr ? ['class', 'disabled', 'style'] : ['class', 'disabled'],
        });
        scheduleApplyHtmlSubtitlesSize();
        scheduleEnhanceSubtitlesMenu();
    } else if (observer) {
        observer.disconnect();
        observer = null;
        observerIncludesStyle = false;
        cachedVideoContainer = null;
        cachedControlBar = null;
        cachedSubMenu = null;
    }
}

export function setupSubtitleSizeControl(): void {
    if (initialized) return;
    initialized = true;

    addShellMessageListener((_message, parsed) => {
        if (
            parsed?.args?.[0] === 'mpv-prop-change' &&
            parsed.args[1]?.name === 'sub-scale' &&
            typeof parsed.args[1]?.data === 'number' &&
            Number.isFinite(parsed.args[1].data)
        ) {
            // Only overwrite currentPercent from external changes (not our own active override rounding)
            if (currentSubScale === null || Math.abs(parsed.args[1].data - currentSubScale) > 0.002) {
                currentPercent = Math.max(
                    SUBTITLE_SIZE_MIN_PERCENT,
                    Math.min(SUBTITLE_SIZE_MAX_PERCENT, mpvSubScaleToPercent(parsed.args[1].data))
                );
                hasKnownScale = true;
            }
            scheduleEnhanceSubtitlesMenu();
        }
    });

    window.addEventListener('hashchange', syncObserver);
    window.addEventListener('popstate', syncObserver);
    syncObserver();
}
