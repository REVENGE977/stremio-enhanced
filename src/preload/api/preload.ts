import { ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../../constants';
import type { AutoPreloadPrefs, PreloadCacheInfo, PreloadStatusPayload } from '../../utils/NextEpisodeMatcher';
import type { ActiveEpisodeContextPayload, PreloadTriggerPayload } from '../../controllers/preloadController';

export const preloadAPI = {
    getPrefs: (): Promise<AutoPreloadPrefs> => {
        return ipcRenderer.invoke(IPC_CHANNELS.PRELOAD_GET_PREFS);
    },
    setPrefs: (partial: Partial<AutoPreloadPrefs>): Promise<AutoPreloadPrefs> => {
        return ipcRenderer.invoke(IPC_CHANNELS.PRELOAD_SET_PREFS, partial);
    },
    getStatus: (): Promise<PreloadStatusPayload> => {
        return ipcRenderer.invoke(IPC_CHANNELS.PRELOAD_GET_STATUS);
    },
    getCacheInfo: (): Promise<PreloadCacheInfo> => {
        return ipcRenderer.invoke(IPC_CHANNELS.PRELOAD_GET_CACHE_INFO);
    },
    /** prefs is null when nothing was changed: cancelled, or error says why. */
    chooseLocation: (): Promise<{ prefs: AutoPreloadPrefs | null; error?: string }> => {
        return ipcRenderer.invoke(IPC_CHANNELS.PRELOAD_CHOOSE_LOCATION);
    },
    clearCache: (): Promise<{ removedCount: number; freedBytes: number }> => {
        return ipcRenderer.invoke(IPC_CHANNELS.PRELOAD_CLEAR_CACHE);
    },
    triggerNext: (payload: PreloadTriggerPayload): Promise<{ started: boolean; status: string }> => {
        return ipcRenderer.invoke(IPC_CHANNELS.PRELOAD_TRIGGER_NEXT, payload);
    },
    updateContext: (payload: ActiveEpisodeContextPayload | null): void => {
        ipcRenderer.send(IPC_CHANNELS.PRELOAD_UPDATE_CONTEXT, payload);
    },
    sendLoadHint: (videoId: string | null): void => {
        ipcRenderer.send(IPC_CHANNELS.PRELOAD_LOAD_HINT, videoId);
    },
    markWatched: (videoId: string): void => {
        ipcRenderer.send(IPC_CHANNELS.PRELOAD_MARK_WATCHED, videoId);
    },
    onStatusChanged: (cb: (status: PreloadStatusPayload) => void): (() => void) => {
        const handler = (_event: Electron.IpcRendererEvent, status: PreloadStatusPayload) => cb(status);
        ipcRenderer.on(IPC_CHANNELS.PRELOAD_STATUS_CHANGED, handler);
        return () => ipcRenderer.removeListener(IPC_CHANNELS.PRELOAD_STATUS_CHANGED, handler);
    },
};
