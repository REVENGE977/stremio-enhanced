import { webFrame } from 'electron';

let initialized = false;

const MAIN_WORLD_NAV_FIX_SCRIPT = `
(() => {
    'use strict';

    if (window.__STREMIO_ENHANCED_KEYBOARD_NAV_FIX__) return;
    window.__STREMIO_ENHANCED_KEYBOARD_NAV_FIX__ = true;

    try {

    const STYLE_ID = 'stremio-enhanced-spatial-nav-fix';
    const PATCH_POLL_INTERVAL_MS = 100;
    const PATCH_TIMEOUT_MS = 15000;
    const NAV_INPUT_TTL_MS = 1200;

    const NAV_KEYS = new Set([
        'ArrowUp',
        'ArrowDown',
        'ArrowLeft',
        'ArrowRight',
        'Tab',
        'PageUp',
        'PageDown',
        'Home',
        'End'
    ]);

    const ARROW_TO_DIR = {
        ArrowUp: 'up',
        ArrowDown: 'down',
        ArrowLeft: 'left',
        ArrowRight: 'right'
    };

    const FOCUSABLE_SELECTOR = [
        'a[href]',
        'button:not([disabled])',
        'input:not([disabled]):not([type="hidden"])',
        'select:not([disabled])',
        'textarea:not([disabled])',
        '[tabindex]:not([tabindex="-1"])',
        '[role="button"]:not([aria-disabled="true"])',
        '[role="switch"]:not([aria-disabled="true"])'
    ].join(', ');

    const CARD_CONTAINER_SELECTOR = [
        '[class*="meta-item-container-"]',
        '[class*="meta-item-"]',
        '[class*="video-container-"]',
        '[class*="addon-container-"]',
        '.marketplace-item-card',
        '.enhanced-option',
        '.enhanced-shader-card'
    ].join(', ');

    const MODAL_SELECTOR = [
        '[class*="modal-dialog-container-"]',
        '#updateModalContainer',
        '[id$="-settings-modal"]',
        '[id^="enhanced-prompt-modal"]',
        '[class*="modals-container-"] > *'
    ].join(', ');

    let patchedSearch = false;
    let patchedFocus = false;
    let lastInputWasNav = false;
    let lastNavTimestamp = 0;
    let pendingSpatialTarget = null;
    let lastContentFocus = null;

    function isPlayerRoute() {
        const hash = window.location.hash || '';
        return hash.startsWith('#/player') || hash.includes('/player/');
    }

    function markNavInput() {
        lastInputWasNav = true;
        lastNavTimestamp = Date.now();
    }

    function isActiveRouteElement(el) {
        const rc = el.closest('.route-container');
        if (!rc || !rc.parentElement) return true;
        return rc === rc.parentElement.lastElementChild;
    }

    function isCandidateVisibleForSpatialNav(el) {
        if (!(el instanceof Element)) return false;
        if (!el.isConnected) return false;
        if (el.hasAttribute('disabled')) return false;
        if (el.getAttribute('aria-disabled') === 'true') return false;
        if (el.getAttribute('aria-hidden') === 'true') return false;
        if (el.closest('[inert], [aria-hidden="true"]')) return false;
        if (!isActiveRouteElement(el)) return false;

        if (el.getClientRects().length === 0) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;

        const style = window.getComputedStyle(el);
        if (
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            style.visibility === 'collapse' ||
            parseFloat(style.opacity) === 0
        ) {
            return false;
        }

        let anc = el.parentElement;
        while (anc && anc !== document.documentElement) {
            const ancStyle = window.getComputedStyle(anc);
            if (parseFloat(ancStyle.opacity) === 0) {
                return false;
            }
            anc = anc.parentElement;
        }

        return true;
    }

    function getActiveModalContainer() {
        const matches = Array.from(document.querySelectorAll(MODAL_SELECTOR));
        for (let i = matches.length - 1; i >= 0; i--) {
            const modal = matches[i];
            if (isCandidateVisibleForSpatialNav(modal)) {
                return modal;
            }
        }
        return null;
    }

    function isRootSearchContainer(container) {
        return (
            !container ||
            container === document ||
            container === document.documentElement ||
            container === document.body
        );
    }

    function ensureNavBarsFocusable() {
        const navItems = document.querySelectorAll(
            '[class*="vertical-nav-bar"] [class*="nav-tab-button"], ' +
            '[class*="horizontal-nav-bar"] [class*="back-button"], ' +
            '[class*="horizontal-nav-bar"] [class*="button-container"]'
        );
        for (let i = 0; i < navItems.length; i++) {
            const item = navItems[i];
            if (!(item instanceof HTMLElement)) continue;
            if (!isCandidateVisibleForSpatialNav(item)) continue;
            if (item.querySelector(FOCUSABLE_SELECTOR)) continue;
            if (item.tabIndex < 0) {
                item.setAttribute('tabindex', '0');
            }
        }
    }

    function getElementCenter(rect) {
        return {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2
        };
    }

    function pickNearestElement(candidates, refEl) {
        if (!candidates.length) return null;
        if (!(refEl instanceof Element) || refEl === document.body || refEl === document.documentElement) {
            return candidates[0];
        }
        const refCenter = getElementCenter(refEl.getBoundingClientRect());
        let best = candidates[0];
        let bestDist = Infinity;
        for (let i = 0; i < candidates.length; i++) {
            const el = candidates[i];
            const c = getElementCenter(el.getBoundingClientRect());
            const dx = c.x - refCenter.x;
            const dy = c.y - refCenter.y;
            const dist = dx * dx + dy * dy;
            if (dist < bestDist) {
                bestDist = dist;
                best = el;
            }
        }
        return best;
    }

    function pickSelectedOrNearest(container, selector, refEl) {
        if (!container) return null;
        const all = Array.from(container.querySelectorAll(selector)).filter(isCandidateVisibleForSpatialNav);
        if (!all.length) return null;
        const selected = all.find((el) =>
            Array.from(el.classList).some((c) => c === 'selected' || c.startsWith('selected-')) ||
            el.getAttribute('aria-selected') === 'true' ||
            el.getAttribute('aria-current') === 'page'
        );
        return selected || pickNearestElement(all, refEl);
    }

    function getActiveContentRoot() {
        const routeContainers = document.querySelectorAll('.route-container');
        if (routeContainers.length > 0) {
            return routeContainers[routeContainers.length - 1];
        }
        return document.body;
    }

    function isNavOrModalElement(el) {
        if (!(el instanceof Element)) return false;
        return Boolean(
            el.closest('[class*="vertical-nav-bar"]') ||
            el.closest('[class*="horizontal-nav-bar"]') ||
            el.closest('[class*="settings-content-"] > nav') ||
            el.closest(MODAL_SELECTOR)
        );
    }

    function getVisibleContentFocusables() {
        const root = getActiveContentRoot();
        if (!root) return [];
        const all = Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR));
        return all.filter((el) => !isNavOrModalElement(el) && isCandidateVisibleForSpatialNav(el));
    }

    function pickBestContentTarget(refEl, preferTopLeft) {
        if (
            lastContentFocus &&
            lastContentFocus.isConnected &&
            !isNavOrModalElement(lastContentFocus) &&
            isCandidateVisibleForSpatialNav(lastContentFocus)
        ) {
            const r = lastContentFocus.getBoundingClientRect();
            if (r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth) {
                return lastContentFocus;
            }
        }

        const candidates = getVisibleContentFocusables();
        if (!candidates.length) return null;

        const inViewport = candidates.filter((el) => {
            const r = el.getBoundingClientRect();
            return r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
        });
        const pool = inViewport.length ? inViewport : candidates;

        if (!preferTopLeft && refEl instanceof Element && refEl !== document.body && refEl !== document.documentElement) {
            const refRect = refEl.getBoundingClientRect();
            const refY = refRect.top + refRect.height / 2;
            let best = pool[0];
            let bestScore = Infinity;
            for (let i = 0; i < pool.length; i++) {
                const r = pool[i].getBoundingClientRect();
                const dy = Math.abs((r.top + r.height / 2) - refY);
                const score = r.left + dy * 0.65;
                if (score < bestScore) {
                    bestScore = score;
                    best = pool[i];
                }
            }
            return best;
        }

        let topLeft = pool[0];
        let bestScore = Infinity;
        for (let i = 0; i < pool.length; i++) {
            const r = pool[i].getBoundingClientRect();
            const score = r.top * 2 + r.left;
            if (score < bestScore) {
                bestScore = score;
                topLeft = pool[i];
            }
        }
        return topLeft;
    }

    function getActiveSettingsPane() {
        const settingsContent = document.querySelector('[class*="settings-content-"]');
        if (!settingsContent || !isCandidateVisibleForSpatialNav(settingsContent)) return null;

        if (settingsContent.classList.contains('enhanced-open')) {
            const page = document.getElementById('enhanced');
            const activeCat = page && page.getAttribute('data-show');
            if (page && activeCat) {
                const catEl = page.querySelector('.enhanced-category[data-category="' + activeCat + '"]');
                if (catEl && isCandidateVisibleForSpatialNav(catEl)) {
                    return catEl;
                }
            }
            if (page && isCandidateVisibleForSpatialNav(page)) {
                return page;
            }
        }

        const pane = settingsContent.querySelector('[class*="pane-"]');
        return pane && isCandidateVisibleForSpatialNav(pane) ? pane : null;
    }

    function findDirectionalFallback(originEl, dir) {
        if (isPlayerRoute()) return null;
        if (getActiveModalContainer()) return null;

        const origin = originEl instanceof Element ? originEl : document.activeElement;
        if (origin instanceof HTMLElement) {
            if (origin.tagName === 'SELECT') return null;
            if (
                (dir === 'left' || dir === 'right') &&
                (origin.tagName === 'INPUT' || origin.tagName === 'TEXTAREA' || origin.isContentEditable)
            ) {
                return null;
            }
        }

        ensureNavBarsFocusable();

        const verticalNav = Array.from(document.querySelectorAll('[class*="vertical-nav-bar"]'))
            .find(isCandidateVisibleForSpatialNav) || null;
        const horizontalNav = Array.from(document.querySelectorAll('[class*="horizontal-nav-bar"]'))
            .find(isCandidateVisibleForSpatialNav) || null;
        const settingsNav = Array.from(document.querySelectorAll('[class*="settings-content-"] > nav'))
            .find(isCandidateVisibleForSpatialNav) || null;
        const settingsPane = getActiveSettingsPane();

        const inVerticalNav = Boolean(origin && verticalNav && verticalNav.contains(origin));
        const inHorizontalNav = Boolean(origin && horizontalNav && horizontalNav.contains(origin));
        const inSettingsNav = Boolean(origin && settingsNav && settingsNav.contains(origin));
        const inSettingsPane = Boolean(
            origin && (
                (settingsPane && settingsPane.contains(origin)) ||
                origin.closest('[class*="settings-content-"] > [class*="pane-"]')
            )
        );

        if (dir === 'left') {
            if (inSettingsPane && settingsNav) {
                return pickSelectedOrNearest(settingsNav, FOCUSABLE_SELECTOR, origin);
            }
            if (inSettingsNav && verticalNav) {
                return pickSelectedOrNearest(verticalNav, FOCUSABLE_SELECTOR, origin);
            }
            if (!inVerticalNav && verticalNav) {
                return pickSelectedOrNearest(verticalNav, FOCUSABLE_SELECTOR, origin);
            }
            return null;
        }

        if (dir === 'right') {
            if (inVerticalNav) {
                if (settingsNav) {
                    return pickSelectedOrNearest(settingsNav, FOCUSABLE_SELECTOR, origin);
                }
                return pickBestContentTarget(origin, false);
            }
            if (inSettingsNav && settingsPane) {
                const paneFocusables = Array.from(settingsPane.querySelectorAll(FOCUSABLE_SELECTOR))
                    .filter(isCandidateVisibleForSpatialNav);
                return pickNearestElement(paneFocusables, origin);
            }
            return null;
        }

        if (dir === 'up') {
            if (!inHorizontalNav && !inVerticalNav && horizontalNav) {
                const hItems = Array.from(horizontalNav.querySelectorAll(FOCUSABLE_SELECTOR))
                    .filter(isCandidateVisibleForSpatialNav);
                return pickNearestElement(hItems, origin);
            }
            return null;
        }

        if (dir === 'down') {
            if (inHorizontalNav) {
                return pickBestContentTarget(origin, true);
            }
            return null;
        }

        return null;
    }

    function getTopOverlayBottom() {
        let maxBottom = 0;
        const bars = document.querySelectorAll('[class*="horizontal-nav-bar"], #title-bar');
        for (let i = 0; i < bars.length; i++) {
            const bar = bars[i];
            if (!isCandidateVisibleForSpatialNav(bar)) continue;
            const r = bar.getBoundingClientRect();
            if (r.height > 0 && r.top <= 40 && r.bottom < window.innerHeight * 0.35) {
                if (r.bottom > maxBottom) {
                    maxBottom = r.bottom;
                }
            }
        }
        return maxBottom;
    }

    function getScrollableAncestors(el) {
        const scrollers = [];
        const root = document.scrollingElement || document.documentElement;
        let cur = el.parentElement;
        while (cur && cur !== document.documentElement) {
            const style = window.getComputedStyle(cur);
            const canY =
                (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay') &&
                cur.scrollHeight > cur.clientHeight + 2;
            const canX =
                (style.overflowX === 'auto' || style.overflowX === 'scroll' || style.overflowX === 'overlay') &&
                cur.scrollWidth > cur.clientWidth + 2;
            if (canY || canX) {
                scrollers.push({ el: cur, canY, canX, isRoot: false });
            }
            cur = cur.parentElement;
        }
        if (root && (root.scrollHeight > root.clientHeight + 2 || root.scrollWidth > root.clientWidth + 2)) {
            scrollers.push({
                el: root,
                canY: root.scrollHeight > root.clientHeight + 2,
                canX: root.scrollWidth > root.clientWidth + 2,
                isRoot: true
            });
        }
        return scrollers;
    }

    function smoothScrollElementIntoView(el) {
        if (!(el instanceof Element) || !el.isConnected || isPlayerRoute()) return;

        const card = el.closest(CARD_CONTAINER_SELECTOR);
        const elRect = el.getBoundingClientRect();
        let frameRect = {
            left: elRect.left,
            right: elRect.right,
            top: elRect.top,
            bottom: elRect.bottom,
            width: elRect.width,
            height: elRect.height
        };

        if (card && isCandidateVisibleForSpatialNav(card)) {
            const cRect = card.getBoundingClientRect();
            if (cRect.height <= window.innerHeight * 0.78 && cRect.width <= window.innerWidth * 0.85) {
                frameRect = {
                    left: cRect.left,
                    right: cRect.right,
                    top: cRect.top,
                    bottom: cRect.bottom,
                    width: cRect.width,
                    height: cRect.height
                };
            }
        }

        let headerExtraTop = 0;
        const metaRow = (card || el).closest('[class*="meta-row-container-"]');
        if (metaRow) {
            const header = metaRow.querySelector('[class*="header-container-"], h2, h3');
            if (header && isCandidateVisibleForSpatialNav(header)) {
                const hRect = header.getBoundingClientRect();
                if (hRect.bottom <= frameRect.top + 16 && frameRect.top - hRect.top <= 90) {
                    headerExtraTop = Math.min(84, Math.max(0, Math.ceil(frameRect.top - hRect.top) + 12));
                }
            }
        }

        const isInsideTopBar = Boolean(el.closest('[class*="horizontal-nav-bar"], #title-bar'));
        const overlayBottom = isInsideTopBar ? 0 : getTopOverlayBottom();
        const prefersReduced =
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const behavior = prefersReduced ? 'auto' : 'smooth';

        const padTop = Math.max(20, headerExtraTop);
        const padBottom = 24;
        const padX = 24;

        const scrollers = getScrollableAncestors(el);
        for (let i = 0; i < scrollers.length; i++) {
            const { el: scroller, canY, canX, isRoot } = scrollers[i];
            const sRect = isRoot
                ? { left: 0, right: window.innerWidth, top: 0, bottom: window.innerHeight }
                : scroller.getBoundingClientRect();

            const visTop = overlayBottom > 0 ? Math.max(sRect.top, overlayBottom + 8) : sRect.top;
            const visBottom = isRoot ? window.innerHeight : sRect.bottom;
            const visLeft = isRoot ? 0 : sRect.left;
            const visRight = isRoot ? window.innerWidth : sRect.right;

            let deltaY = 0;
            if (canY) {
                const topBoundary = visTop + padTop;
                const bottomBoundary = visBottom - padBottom;
                if (frameRect.top < topBoundary) {
                    deltaY = frameRect.top - topBoundary;
                } else if (frameRect.bottom > bottomBoundary) {
                    deltaY = frameRect.bottom - bottomBoundary;
                }
            }

            let deltaX = 0;
            if (canX) {
                const leftBoundary = visLeft + padX;
                const rightBoundary = visRight - padX;
                if (frameRect.left < leftBoundary) {
                    deltaX = frameRect.left - leftBoundary;
                } else if (frameRect.right > rightBoundary) {
                    deltaX = frameRect.right - rightBoundary;
                }
            }

            if (Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1) continue;

            const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            const maxScrollLeft = Math.max(0, scroller.scrollWidth - scroller.clientWidth);

            let targetTop = scroller.scrollTop + deltaY;
            if (deltaY < 0 && targetTop <= 100) targetTop = 0;
            targetTop = Math.max(0, Math.min(maxScrollTop, targetTop));

            let targetLeft = scroller.scrollLeft + deltaX;
            if (deltaX < 0 && targetLeft <= 48) targetLeft = 0;
            targetLeft = Math.max(0, Math.min(maxScrollLeft, targetLeft));

            const appliedY = targetTop - scroller.scrollTop;
            const appliedX = targetLeft - scroller.scrollLeft;

            if (Math.abs(appliedX) < 1 && Math.abs(appliedY) < 1) continue;

            if (typeof scroller.scrollTo === 'function') {
                scroller.scrollTo({ left: targetLeft, top: targetTop, behavior });
            } else {
                scroller.scrollLeft = targetLeft;
                scroller.scrollTop = targetTop;
            }

            frameRect.top -= appliedY;
            frameRect.bottom -= appliedY;
            frameRect.left -= appliedX;
            frameRect.right -= appliedX;
        }
    }

    function tryPatchFocus() {
        if (patchedFocus) return true;
        const proto = HTMLElement.prototype;
        const origFocus = proto.focus;
        if (typeof origFocus !== 'function') return false;
        if (origFocus.__isEnhancedFocusPatched) {
            patchedFocus = true;
            return true;
        }

        const wrappedFocus = function (options) {
            if (
                this === pendingSpatialTarget &&
                !isPlayerRoute() &&
                (!options || options.preventScroll === undefined)
            ) {
                pendingSpatialTarget = null;
                return origFocus.call(this, Object.assign({}, options || {}, { preventScroll: true }));
            }
            return origFocus.call(this, options);
        };
        wrappedFocus.__isEnhancedFocusPatched = true;
        proto.focus = wrappedFocus;
        patchedFocus = true;
        return true;
    }

    function tryPatchSpatialNavigationSearch() {
        if (patchedSearch) return true;
        const proto = Element.prototype;
        const orig = proto.spatialNavigationSearch;
        if (typeof orig !== 'function') return false;
        if (orig.__isEnhancedPatched) {
            patchedSearch = true;
            return true;
        }

        const wrapped = function (dir, opts) {
            injectSpatialNavStyle();
            markNavInput();
            let nextOpts = opts;
            if (opts && Array.isArray(opts.candidates)) {
                let filtered = opts.candidates.filter(isCandidateVisibleForSpatialNav);
                const modal = getActiveModalContainer();
                if (modal && filtered.some((c) => modal.contains(c))) {
                    filtered = filtered.filter((c) => modal.contains(c));
                }
                nextOpts = Object.assign({}, opts, { candidates: filtered });
            }

            let result = orig.call(this, dir, nextOpts);

            if (!result && !isPlayerRoute() && isRootSearchContainer(nextOpts && nextOpts.container)) {
                if (this === document.body || this === document.documentElement) {
                    result = pickBestContentTarget(this, true) || findDirectionalFallback(this, dir);
                } else {
                    result = findDirectionalFallback(this, dir);
                }
            }

            if (result instanceof Element) {
                pendingSpatialTarget = result;
                queueMicrotask(() => {
                    if (pendingSpatialTarget === result) {
                        pendingSpatialTarget = null;
                    }
                });
            }

            return result;
        };
        wrapped.__isEnhancedPatched = true;
        proto.spatialNavigationSearch = wrapped;
        patchedSearch = true;
        return true;
    }

    function injectSpatialNavStyle() {
        const existing = document.getElementById(STYLE_ID);
        if (existing) {
            if (document.head && existing.parentNode !== document.head) {
                document.head.appendChild(existing);
            }
            return;
        }
        const parent = document.head || document.documentElement;
        if (!parent) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        // --spatial-navigation-action is non-inherited in WICG spatial-navigation-polyfill
        style.textContent = [
            ':root, *, *::before, *::after {',
            '    --spatial-navigation-action: focus !important;',
            '}',
            '[class*="vertical-nav-bar"] [class*="nav-tab-button"]:focus-visible,',
            '[class*="horizontal-nav-bar"] [class*="back-button"]:focus-visible,',
            '[class*="horizontal-nav-bar"] [class*="button-container"]:focus-visible,',
            '[class*="settings-content-"] > nav a:focus-visible {',
            '    outline: 2px solid var(--accent-color, var(--primary-accent-color, #7b5bf5)) !important;',
            '    outline-offset: 2px !important;',
            '    border-radius: var(--border-radius, 0.5rem);',
            '}'
        ].join('\\n');
        parent.appendChild(style);
    }

    window.addEventListener('keydown', (e) => {
        if (!e.ctrlKey && !e.altKey && !e.metaKey && NAV_KEYS.has(e.key)) {
            markNavInput();
        }
    }, true);

    window.addEventListener('pointerdown', () => {
        lastInputWasNav = false;
        pendingSpatialTarget = null;
    }, { capture: true, passive: true });

    window.addEventListener('mousedown', () => {
        lastInputWasNav = false;
        pendingSpatialTarget = null;
    }, { capture: true, passive: true });

    window.addEventListener('wheel', () => {
        lastInputWasNav = false;
    }, { capture: true, passive: true });

    document.addEventListener('focusin', (e) => {
        const target = e.target;
        if (!(target instanceof Element)) return;

        if (!isNavOrModalElement(target) && isCandidateVisibleForSpatialNav(target)) {
            const routeRoot = getActiveContentRoot();
            if (routeRoot && routeRoot.contains(target)) {
                lastContentFocus = target;
            }
        }

        if (lastInputWasNav && Date.now() - lastNavTimestamp < NAV_INPUT_TTL_MS && !isPlayerRoute()) {
            smoothScrollElementIntoView(target);
        }
    }, true);

    window.addEventListener('navnotarget', (e) => {
        if (e.defaultPrevented || isPlayerRoute()) return;
        const target = e.target;
        const isRootTarget =
            target === document ||
            target === document.documentElement ||
            target === document.body;
        if (!isRootTarget) return;

        const dir = e.dir;
        if (!dir) return;
        const fallback = findDirectionalFallback(document.activeElement, dir);
        if (fallback instanceof HTMLElement) {
            e.preventDefault();
            fallback.focus({ preventScroll: true });
        }
    }, false);

    window.addEventListener('keydown', (e) => {
        if (e.defaultPrevented || isPlayerRoute()) return;
        if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
        const dir = ARROW_TO_DIR[e.key];
        if (!dir) return;

        const active = document.activeElement;
        if (active && active !== document.body && active !== document.documentElement) return;

        const modal = getActiveModalContainer();
        if (modal) {
            const modalFocusables = Array.from(modal.querySelectorAll(FOCUSABLE_SELECTOR))
                .filter(isCandidateVisibleForSpatialNav);
            if (modalFocusables.length && modalFocusables[0] instanceof HTMLElement) {
                e.preventDefault();
                modalFocusables[0].focus({ preventScroll: true });
            }
            return;
        }

        let target = null;
        if (typeof document.body?.spatialNavigationSearch === 'function') {
            target = document.body.spatialNavigationSearch(dir);
        }
        if (!target) {
            target = pickBestContentTarget(document.body, true) || findDirectionalFallback(document.body, dir);
        }
        if (target instanceof HTMLElement) {
            e.preventDefault();
            target.focus({ preventScroll: true });
        }
    }, false);

    document.addEventListener('keydown', (e) => {
        if (e.defaultPrevented || isPlayerRoute()) return;
        if (e.key !== 'Enter' && e.key !== ' ') return;

        const target = e.target;
        if (!(target instanceof HTMLElement)) return;
        if (/^(INPUT|TEXTAREA|SELECT|A|BUTTON)$/.test(target.tagName) || target.isContentEditable) return;
        if (!target.closest('#enhanced, #updateModalContainer, [id$="-settings-modal"], [id^="enhanced-"]')) return;

        if (target.matches('.toggle-container-lZfHP, .enhanced-button, .modActionBtn, .button-container-zVLH6, [role="button"], [role="switch"]')) {
            e.preventDefault();
            target.click();
        }
    }, false);

    injectSpatialNavStyle();
    tryPatchFocus();
    tryPatchSpatialNavigationSearch();
    ensureNavBarsFocusable();

    const onReady = () => {
        injectSpatialNavStyle();
        tryPatchFocus();
        tryPatchSpatialNavigationSearch();
        ensureNavBarsFocusable();
    };
    window.addEventListener('DOMContentLoaded', onReady, { once: true });
    window.addEventListener('load', onReady);
    window.addEventListener('hashchange', () => {
        setTimeout(ensureNavBarsFocusable, 50);
    });

    if (!patchedSearch || !patchedFocus) {
        const startedAt = Date.now();
        const timer = setInterval(() => {
            injectSpatialNavStyle();
            tryPatchFocus();
            tryPatchSpatialNavigationSearch();
            if ((patchedSearch && patchedFocus) || Date.now() - startedAt >= PATCH_TIMEOUT_MS) {
                clearInterval(timer);
            }
        }, PATCH_POLL_INTERVAL_MS);
    }
    } catch (err) {
        window.__STREMIO_ENHANCED_KEYBOARD_NAV_FIX__ = false;
        throw err;
    }
})();
`;

export function setupKeyboardNavigationFix(): void {
    if (initialized) return;
    initialized = true;

    webFrame.executeJavaScript(MAIN_WORLD_NAV_FIX_SCRIPT).catch(() => {
        // Retry once on DOMContentLoaded if webFrame is not yet ready
        document.addEventListener('DOMContentLoaded', () => {
            webFrame.executeJavaScript(MAIN_WORLD_NAV_FIX_SCRIPT).catch(() => {});
        }, { once: true });
    });
}
