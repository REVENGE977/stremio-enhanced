import { createButton } from "../../../components/ui-controls/uiControls";
import type { ActiveDownloadRow, DownloadProgress } from "../../../interfaces/Downloads";
import { formatBytes, formatRemaining } from "../../../utils/DownloadFormat";

const CONFIRM_MS = 4000;
const SPEED_SMOOTHING = 0.25;

export function createDiv(className: string, text = ""): HTMLElement {
    const el = document.createElement("div");
    el.className = className;
    el.textContent = text;
    return el;
}

/** For things that delete files: has to be pressed twice. */
export function createConfirmButton(label: string, question: string, onConfirm: () => Promise<void>): HTMLElement {
    let timer: number | null = null;
    const reset = () => {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        button.textContent = label;
        button.title = label;
        button.classList.remove("is-confirming");
    };
    const button = createButton({
        label,
        onClick: async () => {
            if (timer !== null) {
                reset();
                await onConfirm();
                return;
            }
            button.textContent = question;
            button.title = question;
            button.classList.add("is-confirming");
            timer = window.setTimeout(reset, CONFIRM_MS);
        },
    });
    return button;
}

export function createRow(name: string, version?: string | null): { el: HTMLElement; info: HTMLElement; status: HTMLElement; actions: HTMLElement } {
    const el = createDiv("enhanced-download");
    const info = createDiv("enhanced-download-info");
    const status = createDiv("enhanced-download-status");
    const actions = createDiv("enhanced-download-actions");
    info.append(createDiv("enhanced-download-name", name), ...(version ? [createDiv("enhanced-download-version", version)] : []), status);
    el.append(info, actions);
    return { el, info, status, actions };
}

export function updateSpeed(row: ActiveDownloadRow, received: number): void {
    const now = performance.now();
    if (!row.sample || received < row.sample.received) {
        row.sample = { time: now, received };
        return;
    }
    const seconds = (now - row.sample.time) / 1000;
    if (seconds < 0.4) return;
    const current = (received - row.sample.received) / seconds;
    row.speed = row.speed === null ? current : row.speed + (current - row.speed) * SPEED_SMOOTHING;
    row.sample = { time: now, received };
}

export function describe(download: DownloadProgress, speed: number | null): string {
    const { state, received, total } = download;
    const amount = total ? `${formatBytes(received)} of ${formatBytes(total)} (${Math.floor((received / total) * 100)}%)` : formatBytes(received);
    switch (state) {
        case "queued":
            return received ? `Waiting · ${amount}` : "Waiting";
        case "preparing":
            return "Connecting…";
        case "paused":
            return received ? `Paused · ${amount}` : "Paused";
        case "failed":
            return `Failed: ${download.error ?? "Unknown error"}`;
        default: {
            const parts = [amount];
            if (speed !== null) parts.push(`${formatBytes(speed)}/s`);
            if (speed && total) parts.push(formatRemaining((total - received) / speed));
            return parts.join(" · ");
        }
    }
}
