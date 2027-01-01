import { ipcRenderer, shell } from "electron";
import { CLASSES, IPC_CHANNELS, SERVER_JS_URL, STORAGE_KEYS, URLS } from "../../../constants";
import Helpers from "../../../utils/Helpers";
import { getLogger } from "../../../utils/logger";
import { showRichAlert } from "../../../components/alert-modal/alertModal";
import { createButton, createToggleOption } from "../../../components/ui-controls/uiControls";
import { reloadServer } from "../../setup/initialization";
import { isTrustedUserEvent } from "../../utils/trustedEvents";
import type { OptimizeServerSettingsResult, StreamingServerStatus, TorrentLimits } from "../../../utils/StreamingServer";

const logger = getLogger("ServerSettings");

let isCheckingServer = false;

function showToast(id: string, title: string, message: string, status: "success" | "fail" | "info"): void {
    void Helpers.createToast(id, title, message, status, 4000);
}

function openExternalUrl(url: string): void {
    if (/^https?:\/\//i.test(url)) {
        shell.openExternal(url).catch((err) => {
            logger.error(`Failed to open external URL ${url}: ${(err as Error).message}`);
        });
    }
}

async function getServerStatus(): Promise<StreamingServerStatus> {
    return ipcRenderer.invoke(IPC_CHANNELS.SERVER_GET_STATUS) as Promise<StreamingServerStatus>;
}

function openStreamingServerFolder(): void {
    ipcRenderer.send(IPC_CHANNELS.SERVER_OPEN_FOLDER);
}

async function startStreamingServer(): Promise<{ ok: boolean; error?: string }> {
    return ipcRenderer.invoke(IPC_CHANNELS.SERVER_START) as Promise<{ ok: boolean; error?: string }>;
}

async function fetchLatestServerVersion(): Promise<{ version: string; downloadUrl: string } | null> {
    return ipcRenderer.invoke(IPC_CHANNELS.SERVER_CHECK_LATEST) as Promise<{ version: string; downloadUrl: string } | null>;
}

async function optimizeStreamingServerSettings(): Promise<OptimizeServerSettingsResult> {
    return ipcRenderer.invoke(IPC_CHANNELS.SERVER_OPTIMIZE_SETTINGS) as Promise<OptimizeServerSettingsResult>;
}

async function getTorrentLimits(): Promise<TorrentLimits | null> {
    return ipcRenderer.invoke(IPC_CHANNELS.SERVER_GET_TORRENT_LIMITS).catch(() => null) as Promise<TorrentLimits | null>;
}

function describeTorrentLimits({ downloadLimit, maxConnections }: TorrentLimits): string {
    return `${Math.round(downloadLimit / 1048576 * 10) / 10} MB/s and ${maxConnections} connections`;
}

/** Applies the faster streaming server settings and reports the result in a toast. */
async function applyFasterServerSettings(): Promise<void> {
    try {
        const res = await optimizeStreamingServerSettings();
        if (!res?.ok) throw new Error(res?.error || "Could not change the streaming server settings.");
        if (res.liveApplied) void reloadServer();
        showToast(
            "server-optimized",
            "Faster Streaming Settings Applied",
            res.liveApplied
                ? "The streaming server is now using them."
                : "They'll take effect the next time the streaming server starts.",
            "success"
        );
    } catch (err) {
        showToast(
            "server-optimize-err",
            "Could Not Apply Settings",
            (err as Error).message || "Could not change the streaming server settings.",
            "fail"
        );
    }
}

/**
 * Offers the faster torrent settings once, to users whose streaming server still has Stremio's low default limit.
 * Nothing changes unless they accept.
 */
export async function offerFasterTorrents(): Promise<void> {
    if (localStorage.getItem(STORAGE_KEYS.FASTER_TORRENTS_OFFERED) === "true") return;
    const limits = await getTorrentLimits();
    if (!limits?.isLimited || location.hash.startsWith("#/player")) return;

    localStorage.setItem(STORAGE_KEYS.FASTER_TORRENTS_OFFERED, "true");
    const choice = await showRichAlert(
        "info",
        "Speed Up Torrent Streams?",
        `<div style="color:#e4e4e7;line-height:1.5;">
            <p style="margin:0 0 10px;">Your streaming server limits torrents to <strong>${Helpers.escapeHtml(describeTorrentLimits(limits))}</strong>. High-quality streams can need more than that.</p>
            <p style="margin:0 0 6px;">The faster settings:</p>
            <ul style="margin:0 0 10px;padding-left:1.3rem;">
                <li>raise the speed limit and allow up to 200 connections</li>
                <li>use up to 10 GB of disk space for cached videos (unless you turned caching off)</li>
                <li>keep up to 4K quality when a video has to be converted, such as for casting</li>
            </ul>
            <p style="margin:0;">Torrents may use more of your connection. You can also do this later in Settings &gt; Enhanced &gt; Server.</p>
        </div>`,
        ["Speed Up", "Not Now"]
    );
    if (choice === 0) await applyFasterServerSettings();
}

async function showMissingServerInstructions(
    downloadUrl: string,
    serverDir: string,
    isUpdate = false
): Promise<boolean> {
    let done = false;

    while (!done) {
        const html = `
            <div style="color:#e4e4e7;line-height:1.5;">
                <p style="margin:0 0 10px;">${isUpdate ? "Download the updated <code>server.js</code> and replace the existing file in the folder below." : "To enable video playback and add-on streaming, a local streaming server is required."}</p>
                <p style="margin:0 0 8px;"><strong>Option 1: Standalone server.js</strong></p>
                <ol style="margin:0 0 12px;padding-left:1.3rem;">
                    <li>Click <strong>Download server.js</strong> and save the file as <code>server.js</code>.</li>
                    <li>Place it in: <code style="word-break:break-all;">${Helpers.escapeHtml(serverDir)}</code></li>
                </ol>
                ${isUpdate ? "" : `<p style="margin:0 0 8px;"><strong>Option 2: Stremio Service</strong></p>
                <p style="margin:0;">Start Stremio Service in your system tray so port 11470 is active, or download it from Stremio.</p>`}
            </div>
        `;

        const choice = await showRichAlert(
            "info",
            isUpdate ? "Update Streaming Server" : "Streaming Server Setup Required",
            html,
            ["Open Folder", "Download server.js", "Stremio Service", "Done / Check", "Cancel"]
        );

        if (choice === 0) {
            openStreamingServerFolder();
        } else if (choice === 1) {
            openExternalUrl(downloadUrl);
        } else if (choice === 2) {
            openExternalUrl(URLS.STREMIO_SERVICE_DOWNLOAD_PAGE);
        } else if (choice === 3) {
            const freshStatus = await getServerStatus();
            if (freshStatus.exists && (isUpdate || !freshStatus.running)) {
                const started = await startStreamingServer();
                if (started.ok) {
                    void reloadServer();
                    showToast(
                        "server-started",
                        isUpdate ? "Streaming Server Updated" : "Streaming Server Started",
                        isUpdate ? "Restarted local streaming server with the updated file." : "Local streaming server started successfully.",
                        "success"
                    );
                    return true;
                }
            }
            if (freshStatus.running) {
                void reloadServer();
                showToast("server-connected", "Streaming Server Connected", "Local streaming server is online.", "success");
                return true;
            }

            const retryChoice = await showRichAlert(
                "warning",
                "Streaming Server Not Detected",
                `<div>Neither <code>server.js</code> was found in <code>${Helpers.escapeHtml(serverDir)}</code> nor is Stremio Service running on port 11470.</div>`,
                ["Try Again", "Cancel"]
            );
            if (retryChoice !== 0) {
                done = true;
            }
        } else {
            done = true;
        }
    }

    return false;
}

export async function checkServerJsUpdateAndSetup(isManual = false): Promise<void> {
    if (isCheckingServer) return;
    isCheckingServer = true;

    const checkBtn = document.getElementById("checkserverupdatesBtn");
    if (checkBtn) {
        checkBtn.style.pointerEvents = "none";
        checkBtn.textContent = "Checking...";
    }

    try {
        const status = await getServerStatus();
        const remote = await fetchLatestServerVersion();
        const latestVersion = remote?.version || "v4.20.17";
        const downloadUrl = remote?.downloadUrl || SERVER_JS_URL;

        if (!status.exists && !status.running) {
            if (remote?.version) {
                ipcRenderer.send(IPC_CHANNELS.SERVER_PREPARE_UPDATE, remote.version);
            }
            const ok = await showMissingServerInstructions(downloadUrl, status.serverDir, false);
            if (!ok) {
                ipcRenderer.send(IPC_CHANNELS.SERVER_PREPARE_UPDATE, "");
            }
            return;
        }

        if (!status.running && status.exists) {
            const started = await startStreamingServer();
            if (started.ok) {
                void reloadServer();
            }
        }

        if (!remote) {
            if (isManual) {
                showToast(
                    "server-check-error",
                    "Check Failed",
                    "Could not reach GitHub to check for streaming server updates.",
                    "fail"
                );
            }
            return;
        }

        if (!status.exists && status.stremioServiceRunning) {
            if (isManual) {
                showToast(
                    "server-service-managed",
                    "Stremio Service Active",
                    "Streaming is handled by Stremio Service. Updates for Stremio Service are managed separately.",
                    "info"
                );
            }
            return;
        }

        const currentVer = status.currentVersion;
        const skippedVer = status.skippedVersion;
        const normalizedCurrent = currentVer ? currentVer.replace(/^v/i, "") : null;
        const normalizedLatest = latestVersion.replace(/^v/i, "");
        const normalizedSkipped = skippedVer ? skippedVer.replace(/^v/i, "") : null;

        const isNewer = Boolean(
            normalizedCurrent && Helpers.isNewerVersion(normalizedLatest, normalizedCurrent)
        );

        if (isNewer && (isManual || normalizedLatest !== normalizedSkipped)) {
            const choice = await showRichAlert(
                "info",
                "Server Update Available",
                `<div>A new version of the Stremio local server (<strong>${Helpers.escapeHtml(latestVersion)}</strong>) is available. Do you want to see how to update it yourself?</div>`,
                ["Yes", "No", "No and don't ask again"]
            );

            if (choice === 0) {
                ipcRenderer.send(IPC_CHANNELS.SERVER_PREPARE_UPDATE, latestVersion);
                const updated = await showMissingServerInstructions(downloadUrl, status.serverDir, true);
                if (!updated) {
                    ipcRenderer.send(IPC_CHANNELS.SERVER_PREPARE_UPDATE, "");
                    if (status.exists) {
                        await startStreamingServer();
                    }
                }
            } else if (choice === 2) {
                ipcRenderer.send(IPC_CHANNELS.SERVER_SKIP_VERSION, latestVersion);
            }
        } else if (isManual) {
            showToast(
                "server-up-to-date",
                "Server Up to Date",
                `Streaming server is up to date (${currentVer || latestVersion}).`,
                "info"
            );
        }
    } catch (err) {
        logger.error(`Error checking for server updates: ${(err as Error).message}`);
        if (isManual) {
            showToast(
                "server-check-error",
                "Check Failed",
                `Failed to check for server updates: ${(err as Error).message}`,
                "fail"
            );
        }
    } finally {
        isCheckingServer = false;
        if (checkBtn) {
            checkBtn.style.pointerEvents = "";
            checkBtn.textContent = "Check for Server Updates";
        }
    }
}

export function buildServerCategoryContent(category: HTMLElement): void {
    const optionRow = document.createElement("div");
    optionRow.className = CLASSES.OPTION;
    const contentDiv = document.createElement("div");
    contentDiv.className = CLASSES.CONTENT;
    contentDiv.style.flexWrap = "wrap";

    const openServerBtn = createButton({
        id: "openserverfolderBtn",
        label: "Open Server Folder",
        title: "Open Streaming Server Folder",
    });
    const checkServerUpdatesBtn = createButton({
        id: "checkserverupdatesBtn",
        label: "Check for Server Updates",
    });
    const serverActionBtn = createButton({
        id: "enhanced-server-action-btn",
        label: "Reload Server",
    });
    serverActionBtn.style.display = "none";

    contentDiv.appendChild(openServerBtn);
    contentDiv.appendChild(checkServerUpdatesBtn);
    contentDiv.appendChild(serverActionBtn);
    optionRow.appendChild(contentDiv);

    const serverStatusInfo = document.createElement("div");
    serverStatusInfo.id = "enhanced-server-status-info";
    serverStatusInfo.style.cssText = "font-size: 0.9rem; color: #a0a0a0; margin-top: 0.25rem; margin-left: 0.2rem; line-height: 1.5;";
    serverStatusInfo.textContent = "Checking streaming server status...";

    let currentStatus: StreamingServerStatus | null = null;

    const renderServerInfo = (status: StreamingServerStatus) => {
        currentStatus = status;

        if (!status.exists && !status.running && !status.stremioServiceInstalled) {
            serverStatusInfo.innerHTML = `<span style="color: #ff6b6b; font-weight: 600;">Status:</span> Not installed / missing (server.js or Stremio Service required)`;
            serverActionBtn.style.display = "none";
            return;
        }

        const ver = status.currentVersion && status.exists
            ? `v${Helpers.escapeHtml(status.currentVersion.replace(/^v/i, ""))}`
            : (status.stremioServiceRunning || status.stremioServiceInstalled) && !status.exists
                ? "Stremio Service"
                : "Installed";

        const runningBadge = status.running
            ? '<span style="color: #51cf66;">● Running</span>'
            : '<span style="color: #fcc419;">● Stopped</span>';

        serverStatusInfo.innerHTML = `<span style="color: #ddd; font-weight: 600;">Status:</span> ${ver} &nbsp;(${runningBadge}) &bull; <span style="color: #888; font-size: 0.85rem;">${Helpers.escapeHtml(status.serverDir)}</span>`;

        serverActionBtn.style.display = "";
        serverActionBtn.style.pointerEvents = "";
        if (status.running) {
            serverActionBtn.textContent = "Reload Server";
            serverActionBtn.setAttribute("title", "Reload Streaming Server");
        } else {
            serverActionBtn.textContent = "Start Server";
            serverActionBtn.setAttribute("title", "Start Streaming Server");
        }
    };

    serverActionBtn.addEventListener("click", async (e) => {
        if (!isTrustedUserEvent(e)) return;
        if (!currentStatus) return;
        if (currentStatus.running) {
            void reloadServer();
            showToast("server-reloaded", "Streaming Server Reloaded", "Reconnected to the local streaming server.", "info");
            return;
        }

        serverActionBtn.style.pointerEvents = "none";
        serverActionBtn.textContent = "Starting...";
        const res = await startStreamingServer();
        if (res.ok) {
            void reloadServer();
            showToast("server-started", "Streaming Server Started", "Local streaming server is starting.", "success");
            await new Promise((r) => setTimeout(r, 400));
        } else {
            showToast("server-start-err", "Start Failed", res.error || "Could not start streaming server.", "fail");
        }
        const updated = await getServerStatus();
        renderServerInfo(updated);
    });

    openServerBtn.addEventListener("click", (e) => {
        if (!isTrustedUserEvent(e)) return;
        openStreamingServerFolder();
    });

    checkServerUpdatesBtn.addEventListener("click", (e) => {
        if (!isTrustedUserEvent(e)) return;
        void checkServerJsUpdateAndSetup(true).then(async () => {
            const updated = await getServerStatus();
            renderServerInfo(updated);
        });
    });

    // Optimize streaming server settings (on-demand button so user settings are never automatically overwritten)
    const optimizeOption = document.createElement("div");
    optimizeOption.className = CLASSES.OPTION;
    optimizeOption.style.marginTop = "0.75rem";

    const optimizeHeading = document.createElement("div");
    optimizeHeading.className = "enhanced-option-heading";
    const optimizeLabel = document.createElement("div");
    optimizeLabel.className = "enhanced-option-label";
    optimizeLabel.textContent = "Faster Torrent Streams";
    const optimizeDesc = document.createElement("div");
    optimizeDesc.className = "enhanced-option-description";
    optimizeDesc.textContent =
        "Raises the streaming server's limits: up to 200 torrent connections, a higher download speed, and a cache of at least 10 GB. Also keeps up to 4K quality when a video has to be converted, such as for casting. Only changes your settings when you click it, and never shrinks your cache.";
    const optimizeStatus = document.createElement("div");
    optimizeStatus.id = "torrentLimitsStatus";
    optimizeStatus.className = "enhanced-option-description";
    optimizeStatus.hidden = true;
    optimizeHeading.appendChild(optimizeLabel);
    optimizeHeading.appendChild(optimizeDesc);
    optimizeHeading.appendChild(optimizeStatus);

    const refreshTorrentLimits = async () => {
        const limits = await getTorrentLimits();
        optimizeStatus.hidden = !limits;
        if (!limits) return;
        optimizeStatus.textContent = limits.isLimited
            ? `Torrents are currently limited to ${describeTorrentLimits(limits)}.`
            : "You're already using faster limits.";
        optimizeStatus.style.color = limits.isLimited ? "#fcc419" : "#51cf66";
    };
    void refreshTorrentLimits();

    const optimizeContent = document.createElement("div");
    optimizeContent.className = CLASSES.CONTENT;

    const optimizeServerBtn = createButton({
        id: "optimizeserversettingsBtn",
        label: "Use Faster Settings",
        title: "Raise the streaming server's torrent limits",
    });

    optimizeServerBtn.addEventListener("click", async (e) => {
        if (!isTrustedUserEvent(e)) return;
        optimizeServerBtn.style.pointerEvents = "none";
        optimizeServerBtn.textContent = "Applying...";
        await applyFasterServerSettings();
        optimizeServerBtn.style.pointerEvents = "";
        optimizeServerBtn.textContent = "Use Faster Settings";
        void refreshTorrentLimits();
    });

    optimizeContent.appendChild(optimizeServerBtn);
    optimizeOption.appendChild(optimizeHeading);
    optimizeOption.appendChild(optimizeContent);

    // Kill Stremio Service on exit toggle
    const autokillInitial = localStorage.getItem(STORAGE_KEYS.AUTOKILL_SERVICE) !== "false";
    const { row: autokillOption } = createToggleOption({
        id: "autokillService",
        label: "Kill Stremio Service on exit",
        description: "Automatically terminate Stremio Service when closing Stremio Enhanced.",
        checked: autokillInitial,
        marginTop: "0.75rem",
        onChange: (isChecked) => {
            logger.info(`Kill Stremio Service on exit toggled ${isChecked ? "ON" : "OFF"}`);
            localStorage.setItem(STORAGE_KEYS.AUTOKILL_SERVICE, isChecked ? "true" : "false");
            ipcRenderer.send(IPC_CHANNELS.SET_AUTOKILL_SERVICE, isChecked);
        },
    });

    category.appendChild(optionRow);
    category.appendChild(serverStatusInfo);
    category.appendChild(optimizeOption);
    category.appendChild(autokillOption);

    getServerStatus().then(renderServerInfo).catch((err) => {
        logger.warn(`Failed to fetch streaming server status: ${err}`);
        serverStatusInfo.textContent = "Unable to check streaming server status.";
    });
}
