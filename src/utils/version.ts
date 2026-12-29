interface ParsedVersion {
    core: number[];
    prerelease: string[];
}

function parseVersion(raw: string): ParsedVersion {
    const cleaned = raw.trim().replace(/^v/i, "").split("+")[0];
    const dash = cleaned.indexOf("-");
    const core = dash === -1 ? cleaned : cleaned.slice(0, dash);
    return {
        core: core.split(".").map((n) => parseInt(n, 10) || 0),
        prerelease: dash === -1 ? [] : cleaned.slice(dash + 1).split("."),
    };
}

function comparePrerelease(a: string[], b: string[]): number {
    // A finished release is newer than its own previews
    if (a.length === 0 || b.length === 0) return b.length - a.length;

    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (a[i] === undefined) return -1;
        if (b[i] === undefined) return 1;
        if (a[i] === b[i]) continue;
        const aNumeric = /^\d+$/.test(a[i]);
        const bNumeric = /^\d+$/.test(b[i]);
        if (aNumeric && bNumeric) {
            const diff = Number(a[i]) - Number(b[i]);
            if (diff !== 0) return diff;
        } else if (aNumeric !== bNumeric) {
            return aNumeric ? -1 : 1;
        } else {
            return a[i] < b[i] ? -1 : 1;
        }
    }
    return 0;
}

/**
 * Compare two version strings using semantic versioning order.
 * @returns true if version1 > version2
 */
export function isNewerVersion(version1: string, version2: string): boolean {
    const a = parseVersion(version1);
    const b = parseVersion(version2);
    for (let i = 0; i < Math.max(a.core.length, b.core.length); i++) {
        const diff = (a.core[i] ?? 0) - (b.core[i] ?? 0);
        if (diff !== 0) return diff > 0;
    }
    return comparePrerelease(a.prerelease, b.prerelease) > 0;
}

/** True for versions such as "1.3.3-preview.3". */
export function isPreviewVersion(version: string): boolean {
    return parseVersion(version).prerelease.length > 0;
}

/**
 * Resolve whether preview updates should be included.
 * When unset, preview installs default to true so manual preview testers receive newer previews
 * and the final stable release, while stable installs default to false.
 */
export function shouldIncludePreviewUpdates(storedValue: string | null, currentVersion: string): boolean {
    if (storedValue === "true") return true;
    if (storedValue === "false") return false;
    return isPreviewVersion(currentVersion);
}
