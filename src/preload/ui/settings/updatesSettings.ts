import { shell } from "electron";
import { Marked } from "marked";
import Updater, { LatestClientRelease } from "../../../core/Updater";
import type { UpdateCheckResult, UpdateState } from "../../../core/UpdateManager";
import { updatesAPI } from "../../api/updates";
import { isTrustedUserEvent } from "../../utils/trustedEvents";
import { CLASSES, STORAGE_KEYS, URLS } from "../../../constants";
import Helpers from "../../../utils/Helpers";
import { getLogger } from "../../../utils/logger";
import { isPreviewVersion, shouldIncludePreviewUpdates } from "../../../utils/version";
import { showRichAlert } from "../../../components/alert-modal/alertModal";
import { createButton, createToggleOption } from "../../../components/ui-controls/uiControls";

const logger = getLogger("UpdatesSettings");

let clientUpdateCheckInProgress = false;
let updateModalOpen = false;
let latestRelease: LatestClientRelease | null = null;
let latestReleaseChannel: boolean | null = null;
let latestFetchSeq = 0;
let updateState: UpdateState | null = null;
let stateListenerBound = false;

function isPreviewUpdatesEnabled(): boolean {
    if (process.env.FLATPAK_ID) return false;
    return shouldIncludePreviewUpdates(
        localStorage.getItem(STORAGE_KEYS.INCLUDE_PREVIEW_UPDATES),
        Updater.getCurrentVersion()
    );
}

function bindUpdateState(): void {
    if (stateListenerBound) return;
    stateListenerBound = true;
    updatesAPI.onStateChanged((state) => {
        updateState = state;
        renderClientVersionInfo();
    });
}

/** Ask the main process for the latest release. Throws with a message that can be shown to the user. */
async function fetchLatest(): Promise<UpdateCheckResult> {
    bindUpdateState();
    const seq = ++latestFetchSeq;
    const includePreviews = isPreviewUpdatesEnabled();
    const response = await updatesAPI.check({ includePreviews });
    if (!response.ok) throw new Error(response.error);
    if (seq === latestFetchSeq) {
        latestRelease = response.result.release;
        latestReleaseChannel = includePreviews;
        updateState = await updatesAPI.getState();
    }
    return response.result;
}

function getDownloadPercent(state: UpdateState): number {
    return state.total > 0 ? Math.min(100, Math.floor((state.received / state.total) * 100)) : 0;
}

function getStateSummary(state: UpdateState | null): string {
    switch (state?.status) {
        case "downloading": return `Downloading ${getDownloadPercent(state)}%`;
        case "ready": return state.mode === "reveal" ? "Downloaded" : "Ready to install";
        case "installing": return "Installing...";
        case "error": return "Update failed";
        default: return "";
    }
}

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function openExternalUrl(url: string): void {
    try {
        if (/^https?:\/\//i.test(url)) {
            shell.openExternal(url).catch((err) => {
                logger.error(`Failed to open external URL ${url}: ${(err as Error).message}`);
            });
        }
    } catch (err) {
        logger.error(`Failed to open external URL ${url}: ${(err as Error).message}`);
    }
}

function showToast(id: string, title: string, message: string, status: "success" | "fail" | "info"): void {
    void Helpers.createToast(id, title, message, status, 4000);
}

function sanitizeUrl(raw?: string | null): string | null {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed;
    return null;
}

const patchNotesMarked = new Marked({
    gfm: true,
    breaks: true,
    async: false,
    renderer: {
        html({ text }) {
            // The notes of earlier previews are in collapsible sections. No other HTML is allowed.
            const html = text.trim();
            const summary = /^<details>\s*<summary>([^<>]*)<\/summary>$/.exec(html);
            if (summary) return `<details><summary>${escapeHtml(summary[1])}</summary>`;
            if (html === "</details>") return html;
            return escapeHtml(text);
        },
        link({ href, title, tokens }) {
            const label = this.parser.parseInline(tokens);
            const safeHref = sanitizeUrl(href);
            if (!safeHref) return label;
            const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
            return `<a href="${escapeHtml(safeHref)}"${titleAttr} target="_blank" rel="noopener noreferrer">${label}</a>`;
        },
        image({ href, title, text }) {
            const safeSrc = sanitizeUrl(href);
            const alt = escapeHtml(text || "");
            if (!safeSrc) return alt;
            const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
            return `<img src="${escapeHtml(safeSrc)}" alt="${alt}"${titleAttr} loading="lazy" />`;
        },
    },
});

export function renderPatchNotesMarkdown(markdown?: string): string {
    if (!markdown || !markdown.trim()) {
        return `<div style="color:rgba(255,255,255,0.55);font-style:italic;">No release notes provided for this release.</div>`;
    }

    const rendered = patchNotesMarked.parse(markdown) as string;
    return `<div class="enhanced-markdown">${rendered}</div>`;
}

/** @param root pass the settings category while it isn't attached to the page yet */
function renderClientVersionInfo(root: ParentNode = document): void {
    const clientVersionInfo = root.querySelector<HTMLElement>("#enhanced-client-version-info");
    const patchNotesContainer = root.querySelector<HTMLElement>("#enhanced-client-patch-notes");
    if (!clientVersionInfo) return;

    const currentVer = Updater.getCurrentVersion();
    const latest = latestRelease;
    if (!latest) {
        clientVersionInfo.innerHTML = `<span style="color: #ddd; font-weight: 600;">Installed Version:</span> v${escapeHtml(currentVer)}`;
        if (patchNotesContainer) patchNotesContainer.style.display = "none";
        return;
    }

    const hasUpdate = Helpers.isNewerVersion(latest.version, currentVer);
    const summary = !updateState?.version || updateState.version === latest.version ? getStateSummary(updateState) : "";
    const latestIsPreview = Boolean(latest.isPrerelease) || isPreviewVersion(latest.version);
    const currentIsPreview = isPreviewVersion(currentVer);

    let badge: string;
    if (hasUpdate) {
        const updateLabel = latestIsPreview ? "Preview update available" : "Update available";
        badge = `<span style="color: #fcc419; font-weight: 600;">● ${updateLabel}: v${escapeHtml(latest.version)}${summary ? ` (${escapeHtml(summary)})` : ""}</span>`;
    } else if (currentIsPreview) {
        if (latestIsPreview && !Helpers.isNewerVersion(currentVer, latest.version)) {
            badge = `<span style="color: #a78bfa;">● Up to date on preview (v${escapeHtml(latest.version)})</span>`;
        } else {
            const channelLabel = latestIsPreview ? "latest preview" : "latest stable";
            badge = `<span style="color: #a78bfa;">● Preview build (${channelLabel}: v${escapeHtml(latest.version)})</span>`;
        }
    } else {
        badge = `<span style="color: #51cf66;">● Up to date (v${escapeHtml(latest.version)})</span>`;
    }
    clientVersionInfo.innerHTML = `<span style="color: #ddd; font-weight: 600;">Installed Version:</span> v${escapeHtml(currentVer)} &bull; ${badge}`;

    if (patchNotesContainer) {
        if (latest.body && latest.body.trim()) {
            const releaseTitle = latest.releaseName || `Release v${latest.version}`;
            const notesHeading = latestIsPreview ? "Latest Preview Release Notes" : "Latest Release Notes";
            patchNotesContainer.innerHTML = `
                <div style="font-weight:700;font-size:0.94rem;color:#fff;margin-bottom:8px;">${notesHeading} &mdash; ${escapeHtml(releaseTitle)}</div>
                ${renderPatchNotesMarkdown(latest.body)}
            `;
            patchNotesContainer.style.display = "block";
        } else {
            patchNotesContainer.style.display = "none";
        }
    }
}

export async function showPatchNotesModal(release?: LatestClientRelease | null): Promise<void> {
    const channelMatches = latestReleaseChannel === isPreviewUpdatesEnabled();
    let target = release || (channelMatches ? latestRelease : null);
    if (!target) {
        try {
            target = (await fetchLatest()).release;
        } catch (err) {
            showToast("patch-notes-err", "Release Notes Unavailable", (err as Error).message, "fail");
            return;
        }
    }

    renderClientVersionInfo();

    const targetIsPreview = Boolean(target.isPrerelease) || isPreviewVersion(target.version);
    const dateLine = target.publishedAt
        ? `Published ${new Date(target.publishedAt).toLocaleDateString()}`
        : "";

    const html = `
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:12px;">
            <span style="padding:3px 9px;border-radius:999px;background:rgba(123,91,245,0.28);color:#dcd4ff;font-weight:700;font-size:0.82rem;">v${escapeHtml(target.version)}</span>
            ${targetIsPreview ? `<span style="padding:3px 8px;border-radius:999px;background:rgba(252,196,25,0.18);color:#fcc419;font-weight:700;font-size:0.76rem;text-transform:uppercase;letter-spacing:0.04em;">Preview</span>` : ""}
            ${dateLine ? `<span style="font-size:0.82rem;color:rgba(255,255,255,0.6);">${escapeHtml(dateLine)}</span>` : ""}
        </div>
        <div style="padding:12px 14px;border-radius:8px;background:rgba(0,0,0,0.28);border:1px solid rgba(255,255,255,0.08);">
            ${renderPatchNotesMarkdown(target.body)}
        </div>
    `;

    const choice = await showRichAlert(
        "info",
        target.releaseName || `Release Notes (v${target.version})`,
        html,
        ["Open Release Page", "Close"]
    );

    if (choice === 0) {
        openExternalUrl(target.releaseUrl);
    }
}

/** What the main button does and says for each state of the update. */
function getPrimaryAction(state: UpdateState): { label: string; run: (() => Promise<unknown>) | null } {
    switch (state.status) {
        case "downloading":
            return { label: `Downloading... ${getDownloadPercent(state)}%`, run: null };
        case "ready":
            return { label: state.mode === "reveal" ? "Show New Version" : "Restart & Install", run: updatesAPI.install };
        case "installing":
            return { label: "Installing...", run: null };
        case "error":
            return { label: "Retry", run: updatesAPI.download };
        default:
            return { label: "Download", run: updatesAPI.download };
    }
}

function renderUpdateModalState(statusEl: HTMLElement, state: UpdateState): void {
    const button = statusEl.closest(".enhanced-modal-dialog")?.querySelector<HTMLElement>(".enhanced-modal-btn.variant-primary");
    if (button) {
        const action = getPrimaryAction(state);
        const labelEl = button.querySelector<HTMLElement>(".enhanced-modal-btn-label") || button;
        labelEl.textContent = action.label;
        button.title = action.label;
        button.style.pointerEvents = action.run ? "auto" : "none";
        button.setAttribute("aria-disabled", action.run ? "false" : "true");
    }

    statusEl.replaceChildren();
    statusEl.hidden = true;
    const showText = (text: string, color: string) => {
        const line = document.createElement("div");
        line.textContent = text;
        line.style.color = color;
        statusEl.appendChild(line);
        statusEl.hidden = false;
    };

    if (state.status === "error") {
        showText(state.error || "The update failed.", "#ff8787");
        if (state.hasFile) {
            const openBtn = document.createElement("button");
            openBtn.type = "button";
            openBtn.className = "enhanced-modal-btn variant-secondary";
            openBtn.textContent = "Open Downloaded File";
            openBtn.style.marginTop = "8px";
            openBtn.addEventListener("click", (e) => {
                if (!isTrustedUserEvent(e)) return;
                void updatesAPI.openDownloaded();
            });
            statusEl.appendChild(openBtn);
        }
    } else if (state.status === "ready") {
        showText(
            state.mode === "reveal"
                ? "The new version is downloaded. Close the app, then use the new file in place of the old one."
                : "The update is ready. The app will close and reopen on the new version.",
            "#8ce99a"
        );
    }
}

async function showUpdateModal(remote: LatestClientRelease, canDownload: boolean): Promise<void> {
    if (updateModalOpen) return;
    updateModalOpen = true;
    let unsubscribe: (() => void) | null = null;

    try {
        const state = await updatesAPI.getState();
        const statusId = "enhanced-update-status";
        const remoteIsPreview = Boolean(remote.isPrerelease) || isPreviewVersion(remote.version);
        const introText = remoteIsPreview
            ? "A new preview build of <strong>Stremio Enhanced</strong> is available!"
            : "A new version of <strong>Stremio Enhanced</strong> is available!";
        const latestLabel = remoteIsPreview ? "Latest preview:" : "Latest:";
        const detailsHtml = `
            <div style="margin-bottom:10px;color:#e4e4e7;">${introText}</div>
            <div style="display:grid;grid-template-columns:auto 1fr;gap:4px 12px;font-size:0.88rem;padding:10px 12px;border-radius:8px;background:rgba(255,255,255,0.05);margin-bottom:12px;">
                <div style="color:rgba(255,255,255,0.6);">Installed:</div>
                <div>v${escapeHtml(Updater.getCurrentVersion())}</div>
                <div style="color:rgba(255,255,255,0.6);">${latestLabel}</div>
                <div style="color:#a78bfa;font-weight:700;">v${escapeHtml(remote.version)}</div>
            </div>
            <div id="${statusId}" role="status" style="margin-bottom:12px;" hidden></div>
            ${remote.body ? `
                <div style="font-size:0.82rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:rgba(255,255,255,0.58);margin-bottom:6px;">What's New</div>
                <div style="padding:10px 12px;border-radius:8px;background:rgba(0,0,0,0.28);border:1px solid rgba(255,255,255,0.08);">
                    ${renderPatchNotesMarkdown(remote.body)}
                </div>
            ` : ""}
        `;

        const downloadButton = {
            label: "Download",
            primary: true,
            keepOpen: true,
            onClick: async () => {
                await getPrimaryAction(await updatesAPI.getState()).run?.();
            },
        };
        const modalTitle = remoteIsPreview ? "Preview Update Available" : "Client Update Available";
        const choicePromise = showRichAlert("info", modalTitle, detailsHtml, [
            ...(canDownload ? [downloadButton] : []),
            { label: "Open Release Page", primary: !canDownload },
            { label: "Skip This Version", primary: false },
            { label: "Later", primary: false },
        ]);

        // The dialog is in the page as soon as showRichAlert returns
        const statusEl = document.getElementById(statusId);
        if (canDownload && statusEl) {
            unsubscribe = updatesAPI.onStateChanged((next) => renderUpdateModalState(statusEl, next));
            renderUpdateModalState(statusEl, state);
        }

        const choice = (await choicePromise) - (canDownload ? 1 : 0);
        if (choice === 0) {
            openExternalUrl(remote.releaseUrl);
        } else if (choice === 1) {
            localStorage.setItem(STORAGE_KEYS.SKIPPED_CLIENT_VERSION, remote.version);
            showToast("client-update-skipped", "Version Skipped", `Skipped client update v${remote.version}.`, "info");
        }
    } finally {
        unsubscribe?.();
        updateModalOpen = false;
    }
}

async function downloadInBackground(remote: LatestClientRelease): Promise<void> {
    try {
        const state = await updatesAPI.download();
        if (updateModalOpen) return;
        const remoteIsPreview = Boolean(remote.isPrerelease) || isPreviewVersion(remote.version);
        if (remoteIsPreview && !isPreviewUpdatesEnabled()) return;
        if (latestRelease && latestRelease.version !== remote.version) return;
        if (state.status === "error") {
            showToast("client-update-error", "Update Download Failed", state.error || "The download failed.", "fail");
        } else if (state.status === "ready") {
            if (location.hash.startsWith("#/player")) {
                // Don't cover the video with a dialog
                showToast("client-update-ready", "Update Ready", `v${remote.version} is downloaded. Install it from Settings > Client Updates.`, "info");
            } else {
                await showUpdateModal(remote, true);
            }
        }
    } catch (err) {
        logger.error(`Background update download failed: ${(err as Error).message}`);
    }
}

/**
 * Check if a newer version of Stremio Enhanced is available on GitHub.
 */
export async function checkClientUpdate(isManual = false): Promise<boolean> {
    if (clientUpdateCheckInProgress) return false;
    clientUpdateCheckInProgress = true;

    const checkBtn = document.getElementById("checkclientupdatesBtn");
    if (checkBtn) {
        checkBtn.style.pointerEvents = "none";
        checkBtn.textContent = "Checking...";
    }

    try {
        const currentVersion = Updater.getCurrentVersion();

        if (process.env.FLATPAK_ID) {
            if (isManual) {
                await showRichAlert(
                    "info",
                    "Managed by Flatpak",
                    `<div>You're running Stremio Enhanced <strong>v${escapeHtml(currentVersion)}</strong> as a Flatpak.</div><div style="margin-top:8px;color:rgba(255,255,255,0.75);">Updates are delivered through Flathub / your software center (or via: <code style="background:rgba(255,255,255,0.1);padding:1px 5px;border-radius:4px;">flatpak update io.github.revenge977.stremio-enhanced</code>).</div>`,
                    ["OK"]
                );
            }
            return false;
        }

        const skippedVersion = localStorage.getItem(STORAGE_KEYS.SKIPPED_CLIENT_VERSION);
        const { release: remote, hasUpdate, hasAsset } = await fetchLatest();
        renderClientVersionInfo();

        if (!hasUpdate) {
            if (isManual) {
                const onPreview = isPreviewVersion(currentVersion);
                const remoteIsPreview = Boolean(remote.isPrerelease) || isPreviewVersion(remote.version);
                const message = onPreview && !remoteIsPreview
                    ? `You are running a preview build (v${currentVersion}). Latest stable is v${remote.version}.`
                    : onPreview
                        ? `You are running the latest preview (v${currentVersion}).`
                        : `You are running the latest version (v${currentVersion}).`;
                showToast(
                    "client-up-to-date",
                    "Client Up to Date",
                    message,
                    "info"
                );
            }
            return false;
        }

        if (!isManual && skippedVersion === remote.version) {
            logger.info(`Skipping v${remote.version} (marked as skipped by user).`);
            return true;
        }

        const canDownload = updateState?.mode === "restart" || updateState?.mode === "reveal";
        if (!isManual && canDownload && !hasAsset) {
            logger.info(`v${remote.version} has no download for this system yet.`);
            return true;
        }

        const autoDownload = localStorage.getItem(STORAGE_KEYS.AUTO_DOWNLOAD_UPDATES) === "true";
        if (!isManual && canDownload && autoDownload && updateState?.status === "idle") {
            // Not awaited, so a manual check can still open the dialog and show progress
            void downloadInBackground(remote);
            return true;
        }

        await showUpdateModal(remote, canDownload && hasAsset);
        return true;
    } catch (err) {
        logger.error(`Error checking for client updates: ${(err as Error).message}`);
        if (isManual) {
            showToast(
                "client-update-error",
                "Update Check Failed",
                (err as Error).message,
                "fail"
            );
        }
        return false;
    } finally {
        clientUpdateCheckInProgress = false;
        if (checkBtn) {
            checkBtn.style.pointerEvents = "";
            checkBtn.textContent = "Check for Client Updates";
        }
    }
}

export function buildUpdatesCategoryContent(category: HTMLElement): void {
    const optionRow = document.createElement("div");
    optionRow.className = CLASSES.OPTION;
    const contentDiv = document.createElement("div");
    contentDiv.className = CLASSES.CONTENT;
    contentDiv.style.flexWrap = "wrap";

    const checkClientUpdatesBtn = createButton({
        id: "checkclientupdatesBtn",
        label: "Check for Client Updates",
        onClick: () => { void checkClientUpdate(true); },
    });
    const viewPatchNotesBtn = createButton({
        id: "viewpatchnotesBtn",
        label: "View Patch Notes",
        onClick: () => { void showPatchNotesModal(); },
    });
    const openClientReleasesBtn = createButton({
        id: "openclientreleasesBtn",
        label: "View Releases",
        title: "View Releases on GitHub",
        onClick: () => {
            const releaseForChannel = latestReleaseChannel === isPreviewUpdatesEnabled() ? latestRelease : null;
            const url = releaseForChannel?.releaseUrl || (isPreviewUpdatesEnabled() ? URLS.RELEASES_ALL_PAGE : URLS.RELEASES_PAGE);
            openExternalUrl(url);
        },
    });

    contentDiv.appendChild(checkClientUpdatesBtn);
    contentDiv.appendChild(viewPatchNotesBtn);
    contentDiv.appendChild(openClientReleasesBtn);
    optionRow.appendChild(contentDiv);

    const clientVersionInfo = document.createElement("div");
    clientVersionInfo.id = "enhanced-client-version-info";
    clientVersionInfo.style.cssText = "font-size: 0.9rem; color: #a0a0a0; margin-top: 0.5rem; margin-left: 0.2rem;";

    const patchNotesContainer = document.createElement("div");
    patchNotesContainer.id = "enhanced-client-patch-notes";
    patchNotesContainer.className = "enhanced-patch-notes";
    patchNotesContainer.style.display = "none";

    // Preserve the existing startup update check preference in the new Client Updates section
    const checkOnStartup = localStorage.getItem(STORAGE_KEYS.CHECK_UPDATES_ON_STARTUP) === "true";
    const { row: startupOption } = createToggleOption({
        id: "checkForUpdatesOnStartup",
        label: "Check for updates on startup",
        description: "Automatically check GitHub for newer releases when Stremio Enhanced launches.",
        checked: checkOnStartup,
        marginTop: "0.75rem",
        onChange: (isChecked) => {
            logger.info(`Check for updates on startup toggled ${isChecked ? "ON" : "OFF"}`);
            localStorage.setItem(STORAGE_KEYS.CHECK_UPDATES_ON_STARTUP, isChecked ? "true" : "false");
        },
    });

    const { row: autoDownloadOption } = createToggleOption({
        id: "autoDownloadUpdates",
        label: "Download updates automatically",
        description: "Download new versions in the background (about 200-300 MB). You choose when to install them. Requires \"Check for updates on startup\" to be turned on.",
        checked: localStorage.getItem(STORAGE_KEYS.AUTO_DOWNLOAD_UPDATES) === "true",
        // Flatpak updates come from Flathub
        hidden: Boolean(process.env.FLATPAK_ID),
        onChange: (isChecked) => {
            logger.info(`Automatic update downloads toggled ${isChecked ? "ON" : "OFF"}`);
            localStorage.setItem(STORAGE_KEYS.AUTO_DOWNLOAD_UPDATES, isChecked ? "true" : "false");
        },
    });

    const { row: previewUpdatesOption } = createToggleOption({
        id: "includePreviewUpdates",
        label: "Receive preview builds",
        description: "Include pre-release builds when checking for updates so you can try new features early (may contain bugs). Turning this off returns you to stable releases once the next full release is out.",
        checked: isPreviewUpdatesEnabled(),
        // Flatpak updates come from Flathub
        hidden: Boolean(process.env.FLATPAK_ID),
        onChange: (isChecked) => {
            logger.info(`Receive preview builds toggled ${isChecked ? "ON" : "OFF"}`);
            localStorage.setItem(STORAGE_KEYS.INCLUDE_PREVIEW_UPDATES, isChecked ? "true" : "false");
            latestRelease = null;
            latestReleaseChannel = null;
            renderClientVersionInfo();
            const pending = fetchLatest();
            const seq = latestFetchSeq;
            pending
                .then(async ({ release: remote, hasUpdate, hasAsset }) => {
                    if (seq !== latestFetchSeq) return;
                    renderClientVersionInfo();
                    if (isChecked && hasUpdate && isPreviewUpdatesEnabled() && !location.hash.startsWith("#/player")) {
                        const canDownload = updateState?.mode === "restart" || updateState?.mode === "reveal";
                        await showUpdateModal(remote, canDownload && hasAsset);
                    }
                })
                .catch((err) => {
                    logger.warn(`Could not refresh release info after toggling preview builds: ${(err as Error).message}`);
                });
        },
    });

    category.appendChild(optionRow);
    category.appendChild(clientVersionInfo);
    category.appendChild(patchNotesContainer);
    category.appendChild(startupOption);
    category.appendChild(autoDownloadOption);
    category.appendChild(previewUpdatesOption);

    const previewEnabled = isPreviewUpdatesEnabled();
    if (latestRelease && latestReleaseChannel !== previewEnabled) {
        latestRelease = null;
        latestReleaseChannel = null;
    }
    renderClientVersionInfo(category);
    if (!latestRelease) {
        fetchLatest().then(() => renderClientVersionInfo()).catch((err) => {
            logger.warn(`Could not fetch the latest release: ${(err as Error).message}`);
        });
    }
}
