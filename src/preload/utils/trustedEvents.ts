/**
 * Tells the user's own clicks and key presses apart from ones that a plugin made up.
 *
 * Plugins run in the page's world and share the DOM with our controls, so they can call `.click()` on any of them.
 * Preload runs in its own world, so the page can't read or change anything in this file.
 */

/** Events that preload itself is dispatching right now. */
const ownEvents = new WeakSet<Event>();

function isTestBridgeActive(): boolean {
    return process.env.STREMIO_TEST_BRIDGE === "1" || process.argv.includes("--test-bridge");
}

/**
 * Dispatches an event that `isTrustedUserEvent` accepts. Only this exact event counts: page listeners run while it's
 * being dispatched, and anything they dispatch themselves stays untrusted.
 */
export function dispatchTrustedEvent(target: EventTarget, event: Event): boolean {
    ownEvents.add(event);
    try {
        return target.dispatchEvent(event);
    } finally {
        ownEvents.delete(event);
    }
}

/** Clicks an element on behalf of the user, for input that isn't a real click, like a controller button. */
export function dispatchTrustedClick(target: HTMLElement): boolean {
    // Unlike `.click()`, dispatchEvent() also works on disabled buttons.
    if (target.matches(":disabled")) return false;
    return dispatchTrustedEvent(target, new MouseEvent("click", { bubbles: true, cancelable: true, composed: true }));
}

/** True for real user input and for events from `dispatchTrustedEvent`. E2E tests can also use synthetic events. */
export function isTrustedUserEvent(event: Event | null | undefined): boolean {
    if (!event) return false;
    return event.isTrusted || ownEvents.has(event) || isTestBridgeActive();
}
