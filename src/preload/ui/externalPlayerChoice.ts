import { STORAGE_KEYS } from '../../constants';
import { VALID_EXTERNAL_PLAYERS, type ExternalPlayer } from '../../interfaces/ExternalPlayerTypes';
import { externalPlayerAPI } from '../api/externalPlayer';

/**
 * Which external player to use. The main process keeps this, so that plugins can't change it. Older versions kept it in
 * localStorage, which plugins can write to, so a player that's only in there has to be confirmed by the user first.
 */

/** Null until it's known. It stays null while a player from an older version isn't confirmed yet. */
let savedChoice: ExternalPlayer | null = null;
let loading: Promise<void> | null = null;
let resolving: Promise<ExternalPlayer> | null = null;

export function getExternalPlayerChoice(): ExternalPlayer | null {
    return savedChoice;
}

export function setExternalPlayerChoice(player: ExternalPlayer): void {
    savedChoice = player;
    try {
        localStorage.setItem(STORAGE_KEYS.EXTERNAL_PLAYER, player);
    } catch {
        // Only plugins and older versions read it from here
    }
}

/** The player that an older version saved, if there is one. */
function readUnconfirmedPlayer(): ExternalPlayer | null {
    try {
        const player = localStorage.getItem(STORAGE_KEYS.EXTERNAL_PLAYER);
        return player !== 'disabled' && (VALID_EXTERNAL_PLAYERS as readonly (string | null)[]).includes(player)
            ? (player as ExternalPlayer)
            : null;
    } catch {
        return null;
    }
}

/** Whether streams go to an external player, or will if the user confirms the one from an older version. */
export function mayUseExternalPlayer(): boolean {
    return (savedChoice ?? readUnconfirmedPlayer() ?? 'disabled') !== 'disabled';
}

/** Asks the main process for the saved choice, once. */
export function loadExternalPlayerChoice(): Promise<void> {
    loading ??= externalPlayerAPI.getExternalPlayer().then((player) => {
        if (player !== null && savedChoice === null) setExternalPlayerChoice(player);
    }, () => {
        loading = null; // try again next time
    });
    return loading;
}

/** Returns the player to use. The user is asked to confirm one from an older version, but never twice at the same time. */
export function resolveExternalPlayer(): Promise<ExternalPlayer> {
    resolving ??= (async () => {
        await loadExternalPlayerChoice();
        if (savedChoice !== null) return savedChoice;
        const unconfirmed = readUnconfirmedPlayer();
        if (unconfirmed === null) return 'disabled';
        setExternalPlayerChoice((await externalPlayerAPI.setExternalPlayer(unconfirmed, { confirm: true })).player);
        return savedChoice ?? 'disabled';
    })().finally(() => {
        resolving = null;
    });
    return resolving;
}
