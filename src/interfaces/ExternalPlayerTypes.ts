export const VALID_EXTERNAL_PLAYERS = ["disabled", "vlc", "mpv", "potplayer"] as const;
export type ExternalPlayer = typeof VALID_EXTERNAL_PLAYERS[number];

export type PlayerPaths = Record<Exclude<ExternalPlayer, "disabled">, string | null>;

export type SetPlayerPathResult =
    | { status: "saved"; path: string | null }
    | { status: "declined" }
    | { status: "invalid" };
