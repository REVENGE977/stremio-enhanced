import { shell } from "electron";
import { Marked } from "marked";
import Updater, { LatestClientRelease } from "../../../core/Updater";
import { CLASSES, STORAGE_KEYS, URLS } from "../../../constants";
import Helpers from "../../../utils/Helpers";
import { getLogger } from "../../../utils/logger";
import { showRichAlert } from "../../../components/alert-modal/alertModal";

const logger = getLogger("UpdatesSettings");

let clientUpdateCheckInProgress = false;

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
    document.getElementById(id)?.remove();
    void Helpers.createToast(id, escapeHtml(title), escapeHtml(message), status, 4000);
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

function renderClientVersionInfo(): void {
    const clientVersionInfo = document.getElementById("enhanced-client-version-info");
    const patchNotesContainer = document.getElementById("enhanced-client-patch-notes");
    if (!clientVersionInfo) return;

    const currentVer = Updater.getCurrentVersion();
    const latest = Updater.getLatestClientRelease();
    if (!latest) {
        clientVersionInfo.innerHTML = `<span style="color: #ddd; font-weight: 600;">Installed Version:</span> v${escapeHtml(currentVer)}`;
        if (patchNotesContainer) patchNotesContainer.style.display = "none";
        return;
    }

    const hasUpdate = Helpers.isNewerVersion(latest.version, currentVer);
    const badge = hasUpdate
        ? `<span style="color: #fcc419; font-weight: 600;">● Update available: v${escapeHtml(latest.version)}</span>`
        : `<span style="color: #51cf66;">● Up to date (v${escapeHtml(latest.version)})</span>`;
    clientVersionInfo.innerHTML = `<span style="color: #ddd; font-weight: 600;">Installed Version:</span> v${escapeHtml(currentVer)} &bull; ${badge}`;

    if (patchNotesContainer) {
        if (latest.body && latest.body.trim()) {
            const releaseTitle = latest.releaseName || `Release v${latest.version}`;
            patchNotesContainer.innerHTML = `
                <div style="font-weight:700;font-size:0.94rem;color:#fff;margin-bottom:8px;">Latest Release Notes &mdash; ${escapeHtml(releaseTitle)}</div>
                ${renderPatchNotesMarkdown(latest.body)}
            `;
            patchNotesContainer.style.display = "block";
        } else {
            patchNotesContainer.style.display = "none";
        }
    }
}

export async function showPatchNotesModal(release?: LatestClientRelease | null): Promise<void> {
    const target = release || Updater.getLatestClientRelease() || (await Updater.fetchLatestClientRelease());
    if (!target) {
        showToast("patch-notes-err", "Release Notes Unavailable", "Could not fetch release notes from GitHub.", "fail");
        return;
    }

    renderClientVersionInfo();

    const dateLine = target.publishedAt
        ? `Published ${new Date(target.publishedAt).toLocaleDateString()}`
        : "";

    const html = `
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:12px;">
            <span style="padding:3px 9px;border-radius:999px;background:rgba(123,91,245,0.28);color:#dcd4ff;font-weight:700;font-size:0.82rem;">v${escapeHtml(target.version)}</span>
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
        const remote = await Updater.fetchLatestClientRelease();
        renderClientVersionInfo();

        if (!remote) {
            if (isManual) {
                showToast(
                    "client-update-error",
                    "Update Check Failed",
                    "Could not fetch the latest client version from GitHub.",
                    "fail"
                );
            }
            return false;
        }

        const hasUpdate = Helpers.isNewerVersion(remote.version, currentVersion);
        if (!hasUpdate) {
            if (isManual) {
                showToast(
                    "client-up-to-date",
                    "Client Up to Date",
                    `You are running the latest version (v${currentVersion}).`,
                    "info"
                );
            }
            return false;
        }

        if (!isManual && skippedVersion === remote.version) {
            logger.info(`Skipping v${remote.version} (marked as skipped by user).`);
            return true;
        }

        const detailsHtml = `
            <div style="margin-bottom:10px;color:#e4e4e7;">A new version of <strong>Stremio Enhanced</strong> is available!</div>
            <div style="display:grid;grid-template-columns:auto 1fr;gap:4px 12px;font-size:0.88rem;padding:10px 12px;border-radius:8px;background:rgba(255,255,255,0.05);margin-bottom:12px;">
                <div style="color:rgba(255,255,255,0.6);">Installed:</div>
                <div>v${escapeHtml(currentVersion)}</div>
                <div style="color:rgba(255,255,255,0.6);">Latest:</div>
                <div style="color:#a78bfa;font-weight:700;">v${escapeHtml(remote.version)}</div>
            </div>
            ${remote.body ? `
                <div style="font-size:0.82rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:rgba(255,255,255,0.58);margin-bottom:6px;">What's New</div>
                <div style="padding:10px 12px;border-radius:8px;background:rgba(0,0,0,0.28);border:1px solid rgba(255,255,255,0.08);">
                    ${renderPatchNotesMarkdown(remote.body)}
                </div>
            ` : ""}
        `;

        const choice = await showRichAlert(
            "info",
            "Client Update Available",
            detailsHtml,
            [
                {
                    label: "Download",
                    primary: true,
                    keepOpen: true,
                    onClick: async (btnEl) => {
                        if (btnEl.style.pointerEvents === "none") return;
                        btnEl.style.pointerEvents = "none";
                        const labelEl = btnEl.querySelector<HTMLElement>(".label-wbfsE") || btnEl;
                        await Updater.downloadAndExecuteUpdate(labelEl, remote.assets);
                        if (labelEl.innerText === "Download Failed") {
                            btnEl.style.pointerEvents = "auto";
                        }
                    },
                },
                { label: "Open Release Page" },
                { label: "Skip This Version" },
                { label: "Later" },
            ]
        );

        if (choice === 1) {
            openExternalUrl(remote.releaseUrl);
        } else if (choice === 2) {
            localStorage.setItem(STORAGE_KEYS.SKIPPED_CLIENT_VERSION, remote.version);
            showToast(
                "client-update-skipped",
                "Version Skipped",
                `Skipped client update v${remote.version}.`,
                "info"
            );
        }

        return true;
    } catch (err) {
        logger.error(`Error checking for client updates: ${(err as Error).message}`);
        if (isManual) {
            showToast(
                "client-update-error",
                "Update Check Failed",
                "An unexpected error occurred while checking for client updates.",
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

function createOptionButton(id: string, text: string, title?: string): HTMLElement {
    const btn = document.createElement("div");
    btn.id = id;
    btn.setAttribute("tabindex", "0");
    btn.setAttribute("role", "button");
    btn.setAttribute("title", title || text);
    btn.classList.add(CLASSES.BUTTON, CLASSES.BUTTON_CONTAINER, "button");
    btn.textContent = text;
    btn.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            btn.click();
        }
    });
    return btn;
}

export function buildUpdatesCategoryContent(category: HTMLElement): void {
    const optionRow = document.createElement("div");
    optionRow.className = CLASSES.OPTION;
    const contentDiv = document.createElement("div");
    contentDiv.className = CLASSES.CONTENT;
    contentDiv.style.flexWrap = "wrap";

    const checkClientUpdatesBtn = createOptionButton("checkclientupdatesBtn", "Check for Client Updates");
    const viewPatchNotesBtn = createOptionButton("viewpatchnotesBtn", "View Patch Notes");
    const openClientReleasesBtn = createOptionButton("openclientreleasesBtn", "View Releases", "View Releases on GitHub");

    checkClientUpdatesBtn.addEventListener("click", () => {
        void checkClientUpdate(true);
    });
    viewPatchNotesBtn.addEventListener("click", () => {
        void showPatchNotesModal(Updater.getLatestClientRelease());
    });
    openClientReleasesBtn.addEventListener("click", () => {
        const url = Updater.getLatestClientRelease()?.releaseUrl || URLS.RELEASES_PAGE;
        openExternalUrl(url);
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
    const startupOption = document.createElement("div");
    startupOption.className = CLASSES.OPTION;
    startupOption.style.marginTop = "0.75rem";
    startupOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Check for updates on startup</div>
            <div class="enhanced-option-description">Automatically check GitHub for newer releases when Stremio Enhanced launches.</div>
        </div>
        <div class="enhanced-option-content">
            <div tabindex="0" role="switch" title="Check for updates on startup"
                class="toggle-container-lZfHP button-container-zVLH6${checkOnStartup ? ` ${CLASSES.CHECKED}` : ""}"
                aria-checked="${checkOnStartup ? "true" : "false"}"
                id="checkForUpdatesOnStartup"
                style="cursor: pointer;">
                <div class="toggle-toOWM"></div>
            </div>
        </div>
    `;
    const startupToggle = startupOption.querySelector<HTMLElement>("#checkForUpdatesOnStartup");
    const toggleStartup = () => {
        if (!startupToggle) return;
        startupToggle.classList.toggle(CLASSES.CHECKED);
        const isChecked = startupToggle.classList.contains(CLASSES.CHECKED);
        startupToggle.setAttribute("aria-checked", isChecked ? "true" : "false");
        logger.info(`Check for updates on startup toggled ${isChecked ? "ON" : "OFF"}`);
        localStorage.setItem(STORAGE_KEYS.CHECK_UPDATES_ON_STARTUP, isChecked ? "true" : "false");
    };
    startupToggle?.addEventListener("click", toggleStartup);
    startupToggle?.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggleStartup();
        }
    });

    category.appendChild(optionRow);
    category.appendChild(clientVersionInfo);
    category.appendChild(patchNotesContainer);
    category.appendChild(startupOption);

    renderClientVersionInfo();
    if (!Updater.getLatestClientRelease()) {
        Updater.fetchLatestClientRelease().then(() => renderClientVersionInfo()).catch(() => {});
    }
}
