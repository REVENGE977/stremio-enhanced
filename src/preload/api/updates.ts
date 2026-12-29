import { ipcRenderer } from "electron";
import { IPC_CHANNELS } from "../../constants";
import type { UpdateCheckResponse } from "../../controllers/updateController";
import type { UpdateCheckOptions, UpdateState } from "../../core/UpdateManager";

/** Internal to the preload. Not exposed to the page, themes or plugins. */
export const updatesAPI = {
    check: (options?: UpdateCheckOptions): Promise<UpdateCheckResponse> =>
        ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CHECK, options),
    getState: (): Promise<UpdateState> => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_GET_STATE),
    download: (): Promise<UpdateState> => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_DOWNLOAD),
    install: (): Promise<UpdateState> => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_INSTALL),
    openDownloaded: (): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_OPEN_DOWNLOADED),
    onStateChanged: (callback: (state: UpdateState) => void): (() => void) => {
        const handler = (_event: Electron.IpcRendererEvent, state: UpdateState) => callback(state);
        ipcRenderer.on(IPC_CHANNELS.UPDATE_STATE_CHANGED, handler);
        return () => ipcRenderer.removeListener(IPC_CHANNELS.UPDATE_STATE_CHANGED, handler);
    },
};
