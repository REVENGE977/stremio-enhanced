import { readFileSync } from "fs";
import { getLogger } from "../utils/logger";
import { join } from "path";
import { URLS } from "../constants";
import type { FetchLike } from "../utils/updateDownload";
import { isNewerVersion, isPreviewVersion } from "../utils/version";

export interface GitHubReleaseAsset {
    name: string;
    browser_download_url: string;
    size?: number;
    /** SHA-256 computed by GitHub, as "sha256:<hex>". */
    digest?: string | null;
}

export interface LatestClientRelease {
    version: string;
    releaseUrl: string;
    tagName?: string;
    releaseName?: string;
    publishedAt?: string;
    body?: string;
    isPrerelease?: boolean;
    assets?: GitHubReleaseAsset[];
}

export interface ReleaseFetchOptions {
    includePreviews?: boolean;
}

class Updater {
    private static logger = getLogger("Updater");
    private static versionCache: string | null = null;

    /**
     * Extract a client version token (e.g. "1.3.1" or "5.0.27-enhanced.3") from a string.
     */
    public static extractVersionToken(raw?: string | null): string | null {
        if (!raw) return null;
        const match = raw.trim().match(/\bv?(\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9._-]+)?)\b/i);
        return match && match[1] ? match[1] : null;
    }

    /**
     * Extract a version string from JSON release data or a plain version file.
     */
    public static extractClientVersionFromRemote(content: string): string | null {
        const trimmed = content.trim();
        if (!trimmed) return null;

        if (trimmed.startsWith("{")) {
            try {
                const parsed = JSON.parse(trimmed);
                const fromVersion = this.extractVersionToken(typeof parsed.version === "string" ? parsed.version : null);
                if (fromVersion) return fromVersion;

                const fromReleaseName = this.extractVersionToken(typeof parsed.name === "string" ? parsed.name : null);
                if (fromReleaseName) return fromReleaseName;

                const fromTagName = this.extractVersionToken(typeof parsed.tag_name === "string" ? parsed.tag_name : null);
                if (fromTagName) return fromTagName;
            } catch {
                // Fall through to plain text parsing
            }
        }

        for (const line of trimmed.split(/\r?\n/)) {
            const l = line.trim();
            if (!l || l.startsWith("#")) continue;
            if (/^v?\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9._-]+)?$/.test(l)) {
                return l.replace(/^v/i, "");
            }
        }

        return null;
    }

    /**
     * Fetch the latest published release (including patch notes and assets) from GitHub.
     *
     * The version file on main is only a fallback for when the API can't be reached. It is usually bumped
     * before the release is published, so it must never override what the API says is available.
     * Throws with a message that can be shown to the user when neither source works.
     */
    public static async fetchLatestClientRelease(
        fetchImpl: FetchLike = fetch,
        options: ReleaseFetchOptions = {}
    ): Promise<LatestClientRelease> {
        let release: LatestClientRelease;
        try {
            release = await this.fetchPublishedRelease(fetchImpl, options);
        } catch (error) {
            this.logger.warn(`Failed to fetch latest release from API: ${(error as Error).message}`);
            const version = await this.fetchVersionFile(fetchImpl);
            if (!version) throw error;
            release = { version, releaseUrl: URLS.RELEASES_PAGE, isPrerelease: isPreviewVersion(version) };
        }

        this.logger.info(`Latest version available: v${release.version}`);
        return release;
    }

    /** Fetch the latest release from the GitHub API, with no fallback. */
    public static async fetchPublishedRelease(
        fetchImpl: FetchLike = fetch,
        options: ReleaseFetchOptions = {}
    ): Promise<LatestClientRelease> {
        const includePreviews = Boolean(options.includePreviews);
        const url = includePreviews ? URLS.RELEASES_LIST_API : URLS.RELEASES_API;
        const response = await fetchImpl(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
        if (!response.ok) {
            const limited = response.status === 429 ||
                (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
            throw new Error(
                limited
                    ? "GitHub is limiting requests from your network. Try again in about an hour."
                    : `GitHub returned an error (HTTP ${response.status}).`
            );
        }

        const data = await response.json();
        if (includePreviews) {
            if (!Array.isArray(data)) {
                throw new Error("GitHub returned an unexpected releases response.");
            }
            let best: LatestClientRelease | null = null;
            for (const item of data) {
                const parsed = this.parseRelease(item, URLS.RELEASES_ALL_PAGE);
                if (!parsed) continue;
                if (!best || isNewerVersion(parsed.version, best.version)) {
                    best = parsed;
                }
            }
            if (!best) throw new Error("GitHub returned no releases with a version number.");
            return best;
        }

        const release = this.parseRelease(data, URLS.RELEASES_PAGE);
        if (!release) throw new Error("GitHub returned a release without a version number.");
        return release;
    }

    private static parseRelease(data: unknown, fallbackUrl: string): LatestClientRelease | null {
        if (!data || typeof data !== "object") return null;
        const raw = data as Record<string, unknown>;
        if (raw.draft) return null;

        const fromName = this.extractVersionToken(typeof raw.name === "string" ? raw.name : null);
        const fromTag = this.extractVersionToken(typeof raw.tag_name === "string" ? raw.tag_name : null);
        // Pre-release titles can omit the "-preview.N" suffix, while the tag is validated by CI.
        const version = raw.prerelease ? (fromTag || fromName) : (fromName || fromTag);
        if (!version) return null;

        return {
            version,
            releaseUrl:
                typeof raw.html_url === "string" && raw.html_url.trim() ? raw.html_url.trim() : fallbackUrl,
            tagName: typeof raw.tag_name === "string" ? raw.tag_name : undefined,
            releaseName: typeof raw.name === "string" ? raw.name : undefined,
            publishedAt: typeof raw.published_at === "string" ? raw.published_at : undefined,
            body: typeof raw.body === "string" ? raw.body : undefined,
            isPrerelease: Boolean(raw.prerelease) || isPreviewVersion(version),
            assets: Array.isArray(raw.assets) ? (raw.assets as GitHubReleaseAsset[]) : undefined,
        };
    }

    private static async fetchVersionFile(fetchImpl: FetchLike): Promise<string | null> {
        try {
            const response = await fetchImpl(URLS.VERSION_CHECK, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
            return response.ok ? this.extractClientVersionFromRemote(await response.text()) : null;
        } catch (error) {
            this.logger.warn(`Failed to fetch version file: ${(error as Error).message}`);
            return null;
        }
    }

    /**
     * Get the current installed version
     */
    public static getCurrentVersion(): string {
        if (this.versionCache) {
            return this.versionCache;
        }
        
        try {
            this.versionCache = readFileSync(
                join(__dirname, "../", "../", "version"), 
                "utf-8"
            ).trim();
            return this.versionCache;
        } catch (error) {
            this.logger.error(`Failed to read version file: ${(error as Error).message}`);
            return "0.0.0";
        }
    }
}

export default Updater;
