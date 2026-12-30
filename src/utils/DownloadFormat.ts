import { formatEpisodeCode } from "./NextEpisodeMatcher";

export function downloadTitle(item: { name: string; season?: number | null; episode?: number | null; title?: string | null }): string {
    const code = formatEpisodeCode(item.season, item.episode);
    return [item.name, code, code ? item.title : null].filter(Boolean).join(" · ");
}

export function formatBytes(bytes: number): string {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = Math.max(0, bytes);
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    return `${value.toFixed(unit < 2 || value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[unit]}`;
}

export function formatRemaining(seconds: number): string {
    const minutes = Math.ceil(seconds / 60);
    if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s left`;
    if (minutes < 60) return `${minutes} min left`;
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}
