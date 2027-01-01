import { ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../../constants';
import { type ExternalPlayer, type PlayerPaths, type SetPlayerPathResult } from '../../interfaces/ExternalPlayerTypes';

export const externalPlayerAPI = {
    launchExternalPlayer: (
        player: ExternalPlayer,
        streamUrl: string,
        subtitles?: { url: string; lang: string }[],
        startTime?: number
    ): Promise<{ success: boolean; error?: string }> => {
        return ipcRenderer.invoke(IPC_CHANNELS.LAUNCH_EXTERNAL_PLAYER, player, streamUrl, subtitles, startTime);
    },
    getExternalPlayer: (): Promise<ExternalPlayer | null> => {
        return ipcRenderer.invoke(IPC_CHANNELS.GET_EXTERNAL_PLAYER);
    },
    setExternalPlayer: (
        player: ExternalPlayer,
        options?: { confirm?: boolean }
    ): Promise<{ status: 'saved' | 'declined' | 'invalid'; player: ExternalPlayer }> => {
        return ipcRenderer.invoke(IPC_CHANNELS.SET_EXTERNAL_PLAYER, player, options);
    },
    getExternalPlayerPaths: (): Promise<PlayerPaths> => {
        return ipcRenderer.invoke(IPC_CHANNELS.GET_EXTERNAL_PLAYER_PATHS);
    },
    getCustomPlayerPaths: (): Promise<PlayerPaths> => {
        return ipcRenderer.invoke(IPC_CHANNELS.GET_CUSTOM_PLAYER_PATHS);
    },
    /** Asks the user to confirm the path in a native dialog. An empty path goes back to auto-detect. */
    setCustomPlayerPath: (player: string, path: string): Promise<SetPlayerPathResult> => {
        return ipcRenderer.invoke(IPC_CHANNELS.SET_CUSTOM_PLAYER_PATH, player, path);
    },
};
