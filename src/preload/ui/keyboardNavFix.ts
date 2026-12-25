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
        'a[href]:not([tabindex="-1"]):not([data-gamepad-skip])',
        'button:not([disabled]):not([tabindex="-1"]):not([data-gamepad-skip])',
        'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"]):not([data-gamepad-skip])',
        'select:not([disabled]):not([tabindex="-1"]):not([data-gamepad-skip])',
        'textarea:not([disabled]):not([tabindex="-1"]):not([data-gamepad-skip])',
        '[tabindex]:not([tabindex="-1"]):not([data-gamepad-skip])',
        '[role="button"]:not([aria-disabled="true"]):not([tabindex="-1"]):not([data-gamepad-skip])',
        '[role="switch"]:not([aria-disabled="true"]):not([tabindex="-1"]):not([data-gamepad-skip])'
    ].join(', ');

    const CARD_CONTAINER_SELECTOR = [
        '[class*="meta-item-container-"]',
        '[class*="meta-item-"]:not([class*="meta-item-link-"])',
        '[class*="video-container-"]',
        '[class*="addon-container-"]',
        '.marketplace-item-card',
        '.enhanced-option',
        '.enhanced-shader-card'
    ].join(', ');

    const MODAL_SELECTOR = [
        '#enhanced-controller-select-modal',
        '#stremio-enhanced-shader-popover',
        '[class*="subtitles-menu-container-"]',
        '[class*="audio-menu-container-"]',
        '[class*="videos-menu-container-"]',
        '[class*="speed-menu-container-"]',
        '[class*="options-menu-container-"]',
        '[class*="info-menu-container-"]',
        '[class*="statistics-menu-container-"]',
        '[class*="side-drawer-"]',
        '[class*="modal-dialog-container-"]',
        '[id^="alert-modal-"]',
        '[id$="-settings-modal"]',
        '[id^="prompt-modal-"]',
        '[class*="modals-container-"] > *'
    ].join(', ');

    let patchedSearch = false;
    let patchedFocus = false;
    let lastInputWasNav = false;
    let lastNavTimestamp = 0;
    let lastNavDir = null;
    let lastNavOrigin = null;
    let pendingSpatialTarget = null;
    let lastContentFocus = null;
    let cachedStyleEl = null;
    let lastNavBarScanAt = 0;
    let cachedInterfaceScale = 1;
    let cachedInterfaceScaleAt = 0;
    let cachedTopOverlayBottom = 0;
    let cachedTopOverlayScale = 0;
    let cachedTopOverlayAt = 0;
    const reducedMotionQuery = typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const HAS_CHECK_VISIBILITY = typeof Element !== 'undefined' && typeof Element.prototype.checkVisibility === 'function';
    const CHECK_VISIBILITY_OPTS = {
        checkOpacity: true,
        checkVisibilityCSS: true,
        opacityProperty: true,
        visibilityProperty: true
    };
    const ROUTE_CONTAINERS_LIVE = document.getElementsByClassName('route-container');

    function isInertOrAriaHiddenAncestor(el) {
        let p = el.parentElement;
        while (p && p !== document.documentElement) {
            if (p.hasAttribute('inert') || p.getAttribute('aria-hidden') === 'true') {
                return true;
            }
            p = p.parentElement;
        }
        return false;
    }

    function isPlayerRoute() {
        const hash = window.location.hash || '';
        return hash.startsWith('#/player') || hash.includes('/player/');
    }

    function markNavInput(dir, origin) {
        lastInputWasNav = true;
        lastNavTimestamp = Date.now();
        if (dir !== undefined) {
            lastNavDir = dir;
        }
        if (origin !== undefined) {
            lastNavOrigin = origin;
        }
    }

    function getInterfaceScale() {
        const now = performance.now();
        if (now - cachedInterfaceScaleAt < 1500) {
            return cachedInterfaceScale;
        }
        cachedInterfaceScaleAt = now;
        const raw = parseFloat(
            window.getComputedStyle(document.documentElement).getPropertyValue('--interface-scale')
        );
        cachedInterfaceScale = Number.isFinite(raw) && raw > 0 ? raw : 1;
        return cachedInterfaceScale;
    }

    window.addEventListener('resize', () => {
        cachedInterfaceScaleAt = 0;
        cachedTopOverlayAt = 0;
    }, { passive: true });
    window.addEventListener('hashchange', () => {
        lastNavBarScanAt = 0;
        cachedTopOverlayAt = 0;
    }, { passive: true });

    function toInterfaceRect(rect, scale) {
        if (scale === 1) {
            return {
                left: rect.left,
                right: rect.right,
                top: rect.top,
                bottom: rect.bottom,
                width: rect.width,
                height: rect.height
            };
        }
        return {
            left: rect.left / scale,
            right: rect.right / scale,
            top: rect.top / scale,
            bottom: rect.bottom / scale,
            width: rect.width / scale,
            height: rect.height / scale
        };
    }

    function getHorizontalRowContainer(el) {
        if (!(el instanceof Element)) return null;
        const items = el.closest('[class*="meta-items-container-"]');
        if (!items) return null;
        const style = window.getComputedStyle(items);
        const isScrollableX =
            style.overflowX === 'auto' ||
            style.overflowX === 'scroll' ||
            style.overflowX === 'overlay';
        const isSingleRowFlex =
            (style.display === 'flex' || style.display === 'inline-flex') &&
            style.flexDirection === 'row' &&
            style.flexWrap !== 'wrap';
        return (isScrollableX || isSingleRowFlex) ? items : null;
    }

    function findHorizontalRowCandidate(origin, row, dir) {
        if (!(origin instanceof Element) || !(row instanceof Element)) return null;
        if (dir !== 'left' && dir !== 'right') return null;
        const all = row.querySelectorAll(FOCUSABLE_SELECTOR);
        if (!all.length) return null;

        const originRect = origin.getBoundingClientRect();
        const originCx = originRect.left + originRect.width / 2;
        const originCy = originRect.top + originRect.height / 2;

        let best = null;
        let bestScore = Infinity;

        for (let i = 0; i < all.length; i++) {
            const el = all[i];
            if (el === origin) continue;
            const r = getVisibleRectForSpatialNav(el);
            if (!r) continue;
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;

            let primary = 0;
            if (dir === 'right') {
                if (cx <= originCx + 2) continue;
                primary = Math.max(0, r.left - originRect.right) + (cx - originCx) * 0.25;
            } else {
                if (cx >= originCx - 2) continue;
                primary = Math.max(0, originRect.left - r.right) + (originCx - cx) * 0.25;
            }

            const score = primary + Math.abs(cy - originCy) * 2;
            if (score < bestScore) {
                bestScore = score;
                best = el;
            }
        }

        return best;
    }

    function isActiveRouteElement(el) {
        const count = ROUTE_CONTAINERS_LIVE.length;
        if (count <= 1) return true;
        const activeRc = ROUTE_CONTAINERS_LIVE[count - 1];
        if (activeRc.contains(el)) return true;
        const rc = el.closest('.route-container');
        if (!rc || !rc.parentElement) return true;
        return rc === rc.parentElement.lastElementChild;
    }

    function getVisibleRectForSpatialNav(el) {
        if (!(el instanceof Element)) return null;
        if (!el.isConnected) return null;
        if (el.hasAttribute('disabled')) return null;
        if (el.getAttribute('aria-disabled') === 'true') return null;
        if (el.getAttribute('aria-hidden') === 'true') return null;
        if (!isActiveRouteElement(el)) return null;

        if (HAS_CHECK_VISIBILITY) {
            // Native C++ Blink visibility pass checks display:none, visibility:hidden/collapse,
            // and opacity:0 across the entire ancestor chain without JS getComputedStyle loops.
            if (!el.checkVisibility(CHECK_VISIBILITY_OPTS)) return null;
        } else {
            if (el.getClientRects().length === 0) return null;
            const style = window.getComputedStyle(el);
            if (
                style.display === 'none' ||
                style.visibility === 'hidden' ||
                style.visibility === 'collapse' ||
                parseFloat(style.opacity) === 0
            ) {
                return null;
            }
            let anc = el.parentElement;
            while (anc && anc !== document.documentElement) {
                const ancStyle = window.getComputedStyle(anc);
                if (parseFloat(ancStyle.opacity) === 0) {
                    return null;
                }
                anc = anc.parentElement;
            }
        }

        if (el.hasAttribute('inert') || isInertOrAriaHiddenAncestor(el)) return null;

        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        return rect;
    }

    function isCandidateVisibleForSpatialNav(el) {
        return getVisibleRectForSpatialNav(el) !== null;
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

    function ensureNavBarsFocusable(force) {
        const now = performance.now();
        if (!force && now - lastNavBarScanAt < 500) return;
        lastNavBarScanAt = now;
        const navItems = document.querySelectorAll(
            '[class*="vertical-nav-bar"] [class*="nav-tab-button"], ' +
            '[class*="horizontal-nav-bar"] [class*="back-button"], ' +
            '[class*="horizontal-nav-bar"] [class*="button-container"]'
        );
        for (let i = 0; i < navItems.length; i++) {
            const item = navItems[i];
            if (!(item instanceof HTMLElement)) continue;
            if (item.tabIndex >= 0) continue;
            if (!isCandidateVisibleForSpatialNav(item)) continue;
            if (item.querySelector(FOCUSABLE_SELECTOR)) continue;
            item.setAttribute('tabindex', '0');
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
        const count = ROUTE_CONTAINERS_LIVE.length;
        if (count > 0) {
            return ROUTE_CONTAINERS_LIVE[count - 1];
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

    function getTopOverlayBottom(scale) {
        const s = scale || 1;
        const now = performance.now();
        if (cachedTopOverlayScale === s && now - cachedTopOverlayAt < 500) {
            return cachedTopOverlayBottom;
        }
        const vpHeight = window.innerHeight / s;
        let maxBottom = 0;
        const bars = document.querySelectorAll('[class*="horizontal-nav-bar"], #title-bar, .title-bar');
        for (let i = 0; i < bars.length; i++) {
            const bar = bars[i];
            const rRaw = getVisibleRectForSpatialNav(bar);
            if (!rRaw) continue;
            const r = toInterfaceRect(rRaw, s);
            if (r.height > 0 && r.top <= 80 && r.bottom < vpHeight * 0.45) {
                if (r.bottom > maxBottom) {
                    maxBottom = r.bottom;
                }
            }
        }
        cachedTopOverlayBottom = maxBottom;
        cachedTopOverlayScale = s;
        cachedTopOverlayAt = now;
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

        const scale = getInterfaceScale();
        const vpWidth = window.innerWidth / scale;
        const vpHeight = window.innerHeight / scale;

        const originRow = lastNavOrigin ? getHorizontalRowContainer(lastNavOrigin) : null;
        const targetRow = getHorizontalRowContainer(el);
        const stayHorizontalOnly =
            (lastNavDir === 'left' || lastNavDir === 'right') &&
            Boolean(originRow && targetRow && originRow === targetRow);

        const card = el.closest('[class*="meta-item-container-"]') || el.closest(CARD_CONTAINER_SELECTOR);
        let frameRect = toInterfaceRect(el.getBoundingClientRect(), scale);

        if (card && isCandidateVisibleForSpatialNav(card)) {
            const cRect = toInterfaceRect(card.getBoundingClientRect(), scale);
            if (cRect.width <= vpWidth * 0.85) {
                frameRect = cRect;
            }
        }

        let headerExtraTop = 0;
        if (!stayHorizontalOnly) {
            const metaRow = (card || el).closest('[class*="meta-row-container-"]');
            if (metaRow) {
                const header = metaRow.querySelector('[class*="header-container-"], h2, h3');
                if (header && isCandidateVisibleForSpatialNav(header)) {
                    const hRect = toInterfaceRect(header.getBoundingClientRect(), scale);
                    if (hRect.bottom <= frameRect.top + 16 && frameRect.top - hRect.top <= 140) {
                        headerExtraTop = Math.min(120, Math.max(0, Math.ceil(frameRect.top - hRect.top) + 12));
                    }
                }
            }
        }

        const isInsideTopBar = Boolean(el.closest('[class*="horizontal-nav-bar"], #title-bar, .title-bar'));
        const overlayBottom = (isInsideTopBar || stayHorizontalOnly) ? 0 : getTopOverlayBottom(scale);
        const prefersReduced = Boolean(reducedMotionQuery && reducedMotionQuery.matches);
        const behavior = prefersReduced ? 'auto' : 'smooth';

        const padTop = Math.max(20, headerExtraTop);
        const padBottom = 24;
        const padX = 24;

        const scrollers = getScrollableAncestors(el);
        for (let i = 0; i < scrollers.length; i++) {
            const { el: scroller, canY, canX, isRoot } = scrollers[i];
            const allowY = canY && !stayHorizontalOnly;
            if (!allowY && !canX) continue;

            const sRect = isRoot
                ? { left: 0, right: vpWidth, top: 0, bottom: vpHeight }
                : toInterfaceRect(scroller.getBoundingClientRect(), scale);

            const visTop = overlayBottom > 0 ? Math.max(sRect.top, overlayBottom + 8) : sRect.top;
            const visBottom = isRoot ? vpHeight : sRect.bottom;
            const visLeft = isRoot ? 0 : sRect.left;
            const visRight = isRoot ? vpWidth : sRect.right;

            let deltaY = 0;
            if (allowY) {
                const topBoundary = visTop + padTop;
                const bottomBoundary = visBottom - padBottom;
                const topAlign = frameRect.height <= (bottomBoundary - topBoundary)
                    ? topBoundary
                    : (visTop + 8);
                if (frameRect.top < topAlign) {
                    deltaY = frameRect.top - topAlign;
                } else if (frameRect.bottom > bottomBoundary) {
                    deltaY = Math.min(
                        frameRect.bottom - bottomBoundary,
                        Math.max(0, frameRect.top - topAlign)
                    );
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
            if (allowY && deltaY < 0 && targetTop <= 100) targetTop = 0;
            targetTop = Math.max(0, Math.min(maxScrollTop, targetTop));

            let targetLeft = scroller.scrollLeft + deltaX;
            if (deltaX < 0 && targetLeft <= 48) targetLeft = 0;
            targetLeft = Math.max(0, Math.min(maxScrollLeft, targetLeft));

            const appliedY = allowY ? (targetTop - scroller.scrollTop) : 0;
            const appliedX = canX ? (targetLeft - scroller.scrollLeft) : 0;

            const shouldScrollY = Math.abs(appliedY) >= 1;
            const shouldScrollX = Math.abs(appliedX) >= 1;
            if (!shouldScrollX && !shouldScrollY) continue;

            if (typeof scroller.scrollTo === 'function') {
                const scrollOpts = { behavior };
                if (shouldScrollX) scrollOpts.left = targetLeft;
                if (shouldScrollY) scrollOpts.top = targetTop;
                scroller.scrollTo(scrollOpts);
            } else {
                if (shouldScrollX) scroller.scrollLeft = targetLeft;
                if (shouldScrollY) scroller.scrollTop = targetTop;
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
                const target = pendingSpatialTarget;
                queueMicrotask(() => {
                    if (pendingSpatialTarget === target) pendingSpatialTarget = null;
                });
                return origFocus.call(this, Object.assign({}, options || {}, { preventScroll: true }));
            }
            return origFocus.call(this, options);
        };
        wrappedFocus.__isEnhancedFocusPatched = true;
        proto.focus = wrappedFocus;

        // Also suppress spatial-navigation-polyfill's raw element.scrollIntoView() (block: "start")
        // on pendingSpatialTarget so it cannot slam a Board card behind the fixed top bar before
        // smoothScrollElementIntoView runs on focusin.
        const elProto = Element.prototype;
        const origScrollIntoView = elProto.scrollIntoView;
        if (typeof origScrollIntoView === 'function' && !origScrollIntoView.__isEnhancedScrollPatched) {
            const wrappedScrollIntoView = function (...args) {
                if (this === pendingSpatialTarget && !isPlayerRoute()) {
                    return;
                }
                return origScrollIntoView.apply(this, args);
            };
            wrappedScrollIntoView.__isEnhancedScrollPatched = true;
            elProto.scrollIntoView = wrappedScrollIntoView;
        }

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
            markNavInput(dir, this);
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
        if (cachedStyleEl && cachedStyleEl.isConnected && (!document.head || cachedStyleEl.parentNode === document.head)) {
            return;
        }
        const existing = document.getElementById(STYLE_ID);
        if (existing) {
            cachedStyleEl = existing;
            if (document.head && existing.parentNode !== document.head) {
                document.head.appendChild(existing);
            }
            return;
        }
        const parent = document.head || document.documentElement;
        if (!parent) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        cachedStyleEl = style;
        // --spatial-navigation-action is non-inherited in WICG spatial-navigation-polyfill
        style.textContent = [
            ':root, *, *::before, *::after {',
            '    --spatial-navigation-action: focus !important;',
            '}',
            '[class*="vertical-nav-bar"] [class*="nav-tab-button"]:focus-visible,',
            '[class*="horizontal-nav-bar"] [class*="back-button"]:focus-visible,',
            '[class*="horizontal-nav-bar"] [class*="button-container"]:focus-visible,',
            '[class*="settings-content-"] > nav a:focus-visible,',
            'html.enhanced-controller-nav [class*="vertical-nav-bar"] [class*="nav-tab-button"]:focus,',
            'html.enhanced-controller-nav [class*="horizontal-nav-bar"] [class*="back-button"]:focus,',
            'html.enhanced-controller-nav [class*="horizontal-nav-bar"] [class*="button-container"]:focus,',
            'html.enhanced-controller-nav [class*="settings-content-"] > nav a:focus,',
            'html.enhanced-controller-nav a[href]:focus,',
            'html.enhanced-controller-nav button:focus,',
            'html.enhanced-controller-nav input:focus,',
            'html.enhanced-controller-nav select:focus,',
            'html.enhanced-controller-nav [tabindex]:not([tabindex="-1"]):focus,',
            'html.enhanced-controller-nav [role="button"]:focus,',
            'html.enhanced-controller-nav [role="switch"]:focus {',
            '    outline: 2px solid var(--accent-color, var(--primary-accent-color, #7b5bf5)) !important;',
            '    outline-offset: 2px !important;',
            '    border-radius: var(--border-radius, 0.5rem);',
            '}',
            'html.enhanced-controller-nav [class*="vertical-nav-bar"] [class*="nav-tab-button"]:focus,',
            'html.enhanced-controller-nav [class*="settings-content-"] > nav a:focus {',
            '    background-color: rgba(123, 91, 245, 0.22) !important;',
            '}'
        ].join('\\n');
        parent.appendChild(style);
    }

    window.addEventListener('keydown', (e) => {
        if (!e.ctrlKey && !e.altKey && !e.metaKey && NAV_KEYS.has(e.key)) {
            if (isPlayerRoute() && ARROW_TO_DIR[e.key]) {
                const active = document.activeElement;
                const inDrawerOrInput =
                    active instanceof Element &&
                    active !== document.body &&
                    active !== document.documentElement &&
                    Boolean(
                        active.closest(MODAL_SELECTOR) ||
                        /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)
                    );
                if (!inDrawerOrInput) {
                    // Prevent spatial-navigation-polyfill from running a full-DOM layout/geometry
                    // scan on every ArrowUp/Down/Left/Right keypress during video playback
                    // while leaving Stremio Web's volume & seek shortcuts (and Volume UI) intact.
                    e.spatialNavigationPrevented = true;
                    return;
                }
            }
            markNavInput(ARROW_TO_DIR[e.key] || null, document.activeElement);
        }
    }, true);

    window.addEventListener('pointerdown', () => {
        lastInputWasNav = false;
        lastNavDir = null;
        lastNavOrigin = null;
        pendingSpatialTarget = null;
        document.documentElement.classList.remove('enhanced-controller-nav');
    }, { capture: true, passive: true });

    window.addEventListener('mousedown', () => {
        lastInputWasNav = false;
        lastNavDir = null;
        lastNavOrigin = null;
        pendingSpatialTarget = null;
        document.documentElement.classList.remove('enhanced-controller-nav');
    }, { capture: true, passive: true });

    window.addEventListener('wheel', () => {
        lastInputWasNav = false;
        lastNavDir = null;
        lastNavOrigin = null;
        document.documentElement.classList.remove('enhanced-controller-nav');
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
        if (!target.closest('#enhanced, [id$="-settings-modal"], [id^="enhanced-"]')) return;

        if (target.matches('.toggle-container-lZfHP, .enhanced-button, .modActionBtn, .button-container-zVLH6, [role="button"], [role="switch"]')) {
            e.preventDefault();
            target.click();
        }
    }, false);

    injectSpatialNavStyle();
    tryPatchFocus();
    tryPatchSpatialNavigationSearch();
    ensureNavBarsFocusable();

    function openSelectPicker(selectEl) {
        if (!(selectEl instanceof HTMLSelectElement)) return false;
        const existing = document.getElementById('enhanced-controller-select-modal');
        if (existing) existing.remove();

        const overlay = document.createElement('div');
        overlay.id = 'enhanced-controller-select-modal';
        overlay.className = 'enhanced-select-modal-overlay';
        Object.assign(overlay.style, {
            position: 'fixed',
            inset: '0',
            background: 'rgba(0, 0, 0, 0.65)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: '2147483646',
        });

        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        Object.assign(dialog.style, {
            background: '#181720',
            border: '1px solid rgba(255, 255, 255, 0.14)',
            borderRadius: '14px',
            padding: '16px',
            minWidth: '280px',
            maxWidth: '440px',
            maxHeight: '70vh',
            overflowY: 'auto',
            boxShadow: '0 16px 48px rgba(0, 0, 0, 0.6)',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
        });

        const closePicker = () => {
            overlay.remove();
            if (selectEl.isConnected) {
                selectEl.focus({ preventScroll: true });
            }
        };

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) closePicker();
        });

        let selectedBtn = null;
        const options = Array.from(selectEl.options);
        for (let i = 0; i < options.length; i++) {
            const opt = options[i];
            if (opt.disabled) continue;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = opt.textContent || opt.value;
            const isSelected = opt.value === selectEl.value;
            Object.assign(btn.style, {
                textAlign: 'left',
                padding: '10px 14px',
                borderRadius: '8px',
                border: '1px solid transparent',
                background: isSelected ? 'rgba(123, 91, 245, 0.32)' : 'rgba(255, 255, 255, 0.06)',
                color: '#ffffff',
                fontSize: '0.95rem',
                cursor: 'pointer',
                width: '100%',
            });
            btn.addEventListener('mouseenter', () => {
                btn.style.background = 'rgba(123, 91, 245, 0.45)';
            });
            btn.addEventListener('mouseleave', () => {
                btn.style.background = isSelected ? 'rgba(123, 91, 245, 0.32)' : 'rgba(255, 255, 255, 0.06)';
            });
            btn.addEventListener('click', () => {
                if (selectEl.value !== opt.value) {
                    selectEl.value = opt.value;
                    selectEl.dispatchEvent(new Event('input', { bubbles: true }));
                    selectEl.dispatchEvent(new Event('change', { bubbles: true }));
                }
                closePicker();
            });
            dialog.appendChild(btn);
            if (isSelected) selectedBtn = btn;
        }

        overlay.appendChild(dialog);
        document.body.appendChild(overlay);

        const toFocus = selectedBtn || dialog.querySelector('button');
        if (toFocus instanceof HTMLElement) {
            markNavInput();
            toFocus.focus({ preventScroll: true });
        }
        return true;
    }

    function activateElement(el) {
        if (!(el instanceof HTMLElement)) return false;
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            el.focus();
            if (el.type === 'checkbox' || el.type === 'radio' || el.type === 'button' || el.type === 'submit') {
                el.click();
            }
            return true;
        }
        if (el.tagName === 'SELECT') {
            return openSelectPicker(el);
        }
        el.click();
        return true;
    }

    function findOffscreenDirectionalCandidate(origin, dir, modal, excludeNav) {
        if (!(origin instanceof Element)) return null;
        const originRect = origin.getBoundingClientRect();
        const originCx = originRect.left + originRect.width / 2;
        const originCy = originRect.top + originRect.height / 2;

        // Scope search to modal, active settings pane, nav bar, or active route content
        let scope = modal;
        if (!scope) {
            const inSettingsNav = origin.closest('[class*="settings-content-"] > nav');
            const inVerticalNav = origin.closest('[class*="vertical-nav-bar"]');
            const inHorizontalNav = origin.closest('[class*="horizontal-nav-bar"]');
            const settingsPane = getActiveSettingsPane();
            if (inSettingsNav) scope = inSettingsNav;
            else if (inVerticalNav) scope = inVerticalNav;
            else if (inHorizontalNav) scope = inHorizontalNav;
            else if (settingsPane && settingsPane.contains(origin)) scope = settingsPane;
            else scope = getActiveContentRoot();
        }
        if (!scope) return null;

        const all = scope.querySelectorAll(FOCUSABLE_SELECTOR);
        if (!all.length) return null;

        let best = null;
        let bestScore = Infinity;

        for (let i = 0; i < all.length; i++) {
            const el = all[i];
            if (el === origin) continue;
            if (excludeNav && isNavOrModalElement(el)) continue;
            const r = getVisibleRectForSpatialNav(el);
            if (!r) continue;
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;

            let primary = 0;
            let secondary = 0;

            if (dir === 'down') {
                if (cy <= originCy + 4 || r.top < originRect.top + 4) continue;
                primary = Math.max(0, r.top - originRect.bottom) + (cy - originCy) * 0.25;
                secondary = Math.abs(cx - originCx);
            } else if (dir === 'up') {
                if (cy >= originCy - 4 || r.bottom > originRect.bottom - 4) continue;
                primary = Math.max(0, originRect.top - r.bottom) + (originCy - cy) * 0.25;
                secondary = Math.abs(cx - originCx);
            } else if (dir === 'right') {
                if (cx <= originCx + 4 || r.left < originRect.left + 4) continue;
                primary = Math.max(0, r.left - originRect.right) + (cx - originCx) * 0.25;
                secondary = Math.abs(cy - originCy);
            } else if (dir === 'left') {
                if (cx >= originCx - 4 || r.right > originRect.right - 4) continue;
                primary = Math.max(0, originRect.left - r.right) + (originCx - cx) * 0.25;
                secondary = Math.abs(cy - originCy);
            } else {
                continue;
            }

            const score = primary + secondary * 0.45;
            if (score < bestScore) {
                bestScore = score;
                best = el;
            }
        }

        return best;
    }

    function navigateDirection(dir) {
        if (!dir) return false;
        injectSpatialNavStyle();
        ensureNavBarsFocusable();

        const modal = getActiveModalContainer();
        const active = document.activeElement;
        markNavInput(dir, active);
        const hasValidFocus = Boolean(
            active &&
            active !== document.body &&
            active !== document.documentElement &&
            isCandidateVisibleForSpatialNav(active) &&
            (!modal || modal.contains(active))
        );

        if (!hasValidFocus) {
            if (modal) {
                const modalFocusables = Array.from(modal.querySelectorAll(FOCUSABLE_SELECTOR))
                    .filter(isCandidateVisibleForSpatialNav);
                if (modalFocusables.length && modalFocusables[0] instanceof HTMLElement) {
                    modalFocusables[0].focus({ preventScroll: true });
                    return true;
                }
                return false;
            }
            const first = pickBestContentTarget(document.body, true) || findDirectionalFallback(document.body, dir);
            if (first instanceof HTMLElement) {
                first.focus({ preventScroll: true });
                return true;
            }
            return false;
        }

        let next = null;
        const originInNav = isNavOrModalElement(active);
        const originRow = (!modal && !originInNav) ? getHorizontalRowContainer(active) : null;

        // Inside a horizontal Board row, keep left/right navigation strictly inside that row
        // (including horizontally offscreen items) so focus never escapes to another row or "See All".
        if (originRow && (dir === 'left' || dir === 'right')) {
            next = findHorizontalRowCandidate(active, originRow, dir);
            if (next instanceof HTMLElement) {
                next.focus({ preventScroll: true });
                return true;
            }
            if (dir === 'left') {
                const sidebarFallback = findDirectionalFallback(active, 'left');
                if (sidebarFallback instanceof HTMLElement) {
                    sidebarFallback.focus({ preventScroll: true });
                    return true;
                }
            }
            return false;
        }

        if (typeof active.spatialNavigationSearch === 'function') {
            next = active.spatialNavigationSearch(dir, modal ? { container: modal } : undefined);
        }
        // When pressing Up from page content, don't jump straight to the fixed topbar
        // if there is still another content item/row above the current element.
        if (
            dir === 'up' &&
            !modal &&
            !originInNav &&
            next instanceof Element &&
            Boolean(next.closest('[class*="horizontal-nav-bar"], #title-bar, .title-bar'))
        ) {
            const contentAbove = findOffscreenDirectionalCandidate(active, 'up', null, true);
            if (contentAbove) {
                next = contentAbove;
            }
        }
        // First look for off-screen candidates in the same scrollable pane/list (so Down/Up auto-scrolls!)
        if (!next) {
            next = findOffscreenDirectionalCandidate(active, dir, modal, !originInNav);
        }
        // Then try cross-pane directional fallbacks (e.g. Left into sidebar, Right into pane)
        if (!next && !modal) {
            next = findDirectionalFallback(active, dir);
        }
        if (next instanceof HTMLElement) {
            next.focus({ preventScroll: true });
            return true;
        }
        // If no more focusables exist yet (e.g., virtualized/lazy list), nudge scroll in that direction
        if (dir === 'down' || dir === 'up') {
            const scrollers = getScrollableAncestors(active);
            const yScroller = scrollers.find((s) => s.canY);
            if (yScroller) {
                yScroller.el.scrollBy({ top: dir === 'down' ? 280 : -280, behavior: 'smooth' });
                return true;
            }
        }
        return false;
    }

    function closeActiveModal() {
        const selectModal = document.getElementById('enhanced-controller-select-modal');
        if (selectModal) {
            // Clicking the overlay backdrop runs closePicker() and restores focus to the <select> without dispatching Escape.
            selectModal.click();
            if (selectModal.isConnected) {
                selectModal.remove();
            }
            return true;
        }
        const modal = getActiveModalContainer();
        if (!modal) return false;
        const closeBtn = modal.querySelector(
            '[class*="close-button"], [aria-label*="Close" i], [title*="Close" i], .modal-close-btn'
        );
        if (closeBtn instanceof HTMLElement && isCandidateVisibleForSpatialNav(closeBtn)) {
            closeBtn.click();
            return true;
        }
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        return true;
    }

    function cycleNavTab(delta) {
        ensureNavBarsFocusable();
        const settingsNav = Array.from(document.querySelectorAll('[class*="settings-content-"] > nav'))
            .find(isCandidateVisibleForSpatialNav);
        const verticalNav = Array.from(document.querySelectorAll('[class*="vertical-nav-bar"]'))
            .find(isCandidateVisibleForSpatialNav);

        const navContainer = (window.location.hash.startsWith('#/settings') && settingsNav)
            ? settingsNav
            : verticalNav;
        if (!navContainer) return false;

        const items = Array.from(navContainer.querySelectorAll('a, [class*="nav-tab-button"]'))
            .filter(isCandidateVisibleForSpatialNav);
        if (!items.length) return false;

        let currentIdx = items.findIndex((el) =>
            Array.from(el.classList).some((c) => c === 'selected' || c.startsWith('selected-')) ||
            el.getAttribute('aria-selected') === 'true' ||
            el.getAttribute('aria-current') === 'page'
        );
        if (currentIdx < 0) currentIdx = 0;
        const nextIdx = (currentIdx + delta + items.length) % items.length;
        const target = items[nextIdx];
        if (target instanceof HTMLElement) {
            markNavInput();
            target.click();
            target.focus({ preventScroll: true });
            return true;
        }
        return false;
    }

    window.__STREMIO_ENHANCED_NAV__ = {
        navigate: navigateDirection,
        activateFocused: () => {
            const active = document.activeElement;
            if (active && active !== document.body && active !== document.documentElement && isCandidateVisibleForSpatialNav(active)) {
                return activateElement(active);
            }
            const first = pickBestContentTarget(document.body, true);
            if (first instanceof HTMLElement) {
                markNavInput();
                first.focus({ preventScroll: true });
                return true;
            }
            return false;
        },
        focusFirst: () => {
            const modal = getActiveModalContainer();
            if (modal) {
                const firstModal = Array.from(modal.querySelectorAll(FOCUSABLE_SELECTOR)).find(isCandidateVisibleForSpatialNav);
                if (firstModal instanceof HTMLElement) {
                    markNavInput();
                    firstModal.focus({ preventScroll: true });
                    return true;
                }
            }
            const first = pickBestContentTarget(document.body, true);
            if (first instanceof HTMLElement) {
                markNavInput();
                first.focus({ preventScroll: true });
                return true;
            }
            return false;
        },
        isModalOpen: () => Boolean(getActiveModalContainer()),
        closeActiveModal,
        cycleNavTab,
    };

    const PLAYER_CONTROL_BTN_SELECTOR = [
        '[class*="control-bar-buttons-container-"] [class*="control-bar-button-"]',
        '[class*="control-bar-container-"] [class*="control-bar-button-"]',
        '[class*="control-bar-container-"] [class*="button-container"]',
        '[class*="control-bar-container-"] button',
        '[class*="player-container"] [class*="back-button"]'
    ].join(', ');

    function getPlayerControlButtons() {
        const all = Array.from(document.querySelectorAll(PLAYER_CONTROL_BTN_SELECTOR));
        const unique = [];
        const seen = new Set();
        for (let i = 0; i < all.length; i++) {
            const el = all[i];
            if (!(el instanceof HTMLElement)) continue;
            if (seen.has(el)) continue;
            if (!isCandidateVisibleForSpatialNav(el)) continue;
            seen.add(el);
            if (el.tabIndex < 0) el.setAttribute('tabindex', '0');
            unique.push(el);
        }
        return unique;
    }

    function focusPlayerControlBar() {
        injectSpatialNavStyle();
        markNavInput();
        const player = document.querySelector('[class*="player-container"]');
        if (player) {
            player.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: window.innerWidth / 2, clientY: window.innerHeight - 60 }));
        }
        const buttons = getPlayerControlButtons();
        if (!buttons.length) return false;
        // Prefer the first button inside the bottom control bar (Play/Pause)
        const bottomBtn = buttons.find((b) => Boolean(b.closest('[class*="control-bar-"]'))) || buttons[0];
        bottomBtn.focus({ preventScroll: true });
        return true;
    }

    function navigatePlayerControlBar(dir) {
        const buttons = getPlayerControlButtons();
        if (!buttons.length) return false;
        const active = document.activeElement;
        const idx = buttons.indexOf(active);
        if (idx < 0) {
            const bottomBtn = buttons.find((b) => Boolean(b.closest('[class*="control-bar-"]'))) || buttons[0];
            bottomBtn.focus({ preventScroll: true });
            return true;
        }
        if (dir === 'left' || dir === 'up') {
            const prev = buttons[(idx - 1 + buttons.length) % buttons.length];
            prev.focus({ preventScroll: true });
            return true;
        }
        if (dir === 'right' || dir === 'down') {
            const next = buttons[(idx + 1) % buttons.length];
            next.focus({ preventScroll: true });
            return true;
        }
        return false;
    }

    window.addEventListener('stremio-enhanced-nav', (e) => {
        const detail = e && e.detail;
        if (!detail || typeof detail.cmd !== 'string') return;
        const nav = window.__STREMIO_ENHANCED_NAV__;
        if (!nav) return;
        document.documentElement.classList.add('enhanced-controller-nav');
        if (detail.cmd === 'navigate') nav.navigate(detail.dir);
        else if (detail.cmd === 'activate') nav.activateFocused();
        else if (detail.cmd === 'focusFirst') nav.focusFirst();
        else if (detail.cmd === 'closeModal') nav.closeActiveModal();
        else if (detail.cmd === 'cycleTab') nav.cycleNavTab(detail.delta || 1);
        else if (detail.cmd === 'focusPlayerControls') focusPlayerControlBar();
        else if (detail.cmd === 'navigatePlayerControls') navigatePlayerControlBar(detail.dir);
        else if (detail.cmd === 'blurFocus') {
            if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
            }
        }
        else if (detail.cmd === 'openSelectAt' && typeof detail.x === 'number' && typeof detail.y === 'number') {
            const hit = document.elementFromPoint(detail.x, detail.y);
            const sel = hit && hit.closest ? hit.closest('select') : null;
            if (sel instanceof HTMLSelectElement) {
                openSelectPicker(sel);
            }
        }
    });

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
