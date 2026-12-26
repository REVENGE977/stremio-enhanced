import Helpers from '../../../utils/Helpers';
import { mpvPlayerAPI } from '../../api/mpvPlayer';
import {
    AudioMode,
    AudioModeChangeResult,
    getAudioModeLabel,
    getNextAudioMode,
    parseAudioMode,
} from '../../../utils/AudioMode';

let currentAudioMode: AudioMode = 'off';
let initialized = false;
let pendingRequestId = 0;

function isPlayerRoute(): boolean {
    const hash = window.location.hash || '';
    if (hash.startsWith('#/player') || hash.includes('/player/')) return true;
    return document.querySelector('[class*="player-container"]') !== null;
}

function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

export function getActiveAudioMode(): AudioMode {
    return currentAudioMode;
}

export function getActiveAudioModeLabel(): string {
    return getAudioModeLabel(currentAudioMode);
}

export function syncAudioModeSettingsUI(): void {
    const selectEl = document.getElementById('audiomodeSelect') as HTMLSelectElement | null;
    if (selectEl && selectEl.value !== currentAudioMode) {
        selectEl.value = currentAudioMode;
    }
}

export function setAudioModeState(mode: unknown): void {
    currentAudioMode = parseAudioMode(mode);
    syncAudioModeSettingsUI();
}

function formatAudioToastMessage(mode: AudioMode, detail: string | null): string {
    const label = getAudioModeLabel(mode);
    if (mode === 'dialogue' && detail) {
        return `${label} (${detail})`;
    }
    return label;
}

export async function applyAudioMode(
    mode: AudioMode,
    options?: { showOsd?: boolean }
): Promise<AudioModeChangeResult | null> {
    const normalized = parseAudioMode(mode);
    const reqId = ++pendingRequestId;
    currentAudioMode = normalized;
    syncAudioModeSettingsUI();

    try {
        const result = await mpvPlayerAPI.setAudioMode(normalized);
        if (reqId !== pendingRequestId) {
            return result;
        }
        currentAudioMode = parseAudioMode(result?.mode ?? normalized);
        syncAudioModeSettingsUI();
        if (options?.showOsd && isPlayerRoute()) {
            void Helpers.createToast(
                'audio-mode-osd',
                'Audio Mode',
                formatAudioToastMessage(currentAudioMode, result?.detail ?? null),
                'info',
                2400
            );
        }
        return {
            mode: currentAudioMode,
            detail: result?.detail ?? null,
        };
    } catch {
        return null;
    }
}

export function cycleAudioMode(): Promise<AudioModeChangeResult | null> {
    const next = getNextAudioMode(currentAudioMode);
    return applyAudioMode(next, { showOsd: true });
}

export function setupAudioControls(): void {
    if (initialized) return;
    initialized = true;

    window.addEventListener(
        'keydown',
        (e: KeyboardEvent) => {
            if (!isPlayerRoute() || isEditableTarget(e.target)) return;

            if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'n') {
                e.preventDefault();
                e.stopPropagation();
                void cycleAudioMode();
            }
        },
        true
    );
}
