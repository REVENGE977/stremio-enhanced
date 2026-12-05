export const VALID_EXTERNAL_PLAYERS = ["disabled", "vlc", "mpv", "potplayer"] as const;
export type ExternalPlayer = typeof VALID_EXTERNAL_PLAYERS[number];
