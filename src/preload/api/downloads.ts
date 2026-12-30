import { ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../../constants';
import type { DownloadMeta, DownloadProgress, DownloadRequest, ImportCandidate, LibraryItem } from '../../interfaces/Downloads';

type ProgressCallback = (progress: DownloadProgress) => void;

export const downloadsAPI = {
    enqueueDownloads: (requests: DownloadRequest[]): Promise<{ id: string; success: boolean; error?: string }[]> => {
        return ipcRenderer.invoke(IPC_CHANNELS.ENQUEUE_DOWNLOADS, requests);
    },
    getDownloads: (): Promise<DownloadProgress[]> => {
        return ipcRenderer.invoke(IPC_CHANNELS.GET_DOWNLOADS);
    },
    retryDownload: (id: string): Promise<boolean> => {
        return ipcRenderer.invoke(IPC_CHANNELS.RETRY_DOWNLOAD, id);
    },
    pauseDownload: (id: string): Promise<boolean> => {
        return ipcRenderer.invoke(IPC_CHANNELS.PAUSE_DOWNLOAD, id);
    },
    resumeDownload: (id: string): Promise<boolean> => {
        return ipcRenderer.invoke(IPC_CHANNELS.RESUME_DOWNLOAD, id);
    },
    removeFailedDownload: (id: string): Promise<boolean> => {
        return ipcRenderer.invoke(IPC_CHANNELS.REMOVE_FAILED_DOWNLOAD, id);
    },
    getAllDownloaded: (): Promise<LibraryItem[]> => {
        return ipcRenderer.invoke(IPC_CHANNELS.GET_ALL_DOWNLOADED);
    },
    scanImportable: (folders: (string | null)[]): Promise<ImportCandidate[]> => {
        return ipcRenderer.invoke(IPC_CHANNELS.SCAN_IMPORTABLE, folders);
    },
    importDownloaded: (items: { path: string; meta: DownloadMeta }[], folders: (string | null)[]): Promise<number> => {
        return ipcRenderer.invoke(IPC_CHANNELS.IMPORT_DOWNLOADED, items, folders);
    },
    getDiskSpace: (folder?: string | null): Promise<{ free: number; total: number } | null> => {
        return ipcRenderer.invoke(IPC_CHANNELS.GET_DISK_SPACE, folder);
    },
    getDownloaded: (metaId: string): Promise<LibraryItem[]> => {
        return ipcRenderer.invoke(IPC_CHANNELS.GET_DOWNLOADED, metaId);
    },
    /** Several versions of a video can be downloaded. Without the token of one, the latest is deleted. */
    deleteDownloaded: (videoId: string, token?: string | null): Promise<boolean> => {
        return ipcRenderer.invoke(IPC_CHANNELS.DELETE_DOWNLOADED, videoId, token);
    },
    getLibraryServerUrl: (): Promise<string> => {
        return ipcRenderer.invoke(IPC_CHANNELS.GET_LIBRARY_SERVER_URL);
    },
    chooseDownloadFolder: (current?: string | null): Promise<string | null> => {
        return ipcRenderer.invoke(IPC_CHANNELS.CHOOSE_DOWNLOAD_FOLDER, current);
    },
    cancelDownload: (id: string): Promise<boolean> => {
        return ipcRenderer.invoke(IPC_CHANNELS.CANCEL_DOWNLOAD, id);
    },
    showDownload: (path: string): Promise<boolean> => {
        return ipcRenderer.invoke(IPC_CHANNELS.SHOW_DOWNLOAD, path);
    },
    getDownloadsPath: (): Promise<string> => {
        return ipcRenderer.invoke(IPC_CHANNELS.GET_DOWNLOADS_PATH);
    },
    onDownloadProgress: (callback: ProgressCallback): (() => void) => {
        const handler = (_event: Electron.IpcRendererEvent, progress: DownloadProgress) => callback(progress);
        ipcRenderer.on(IPC_CHANNELS.DOWNLOAD_PROGRESS, handler);
        return () => ipcRenderer.removeListener(IPC_CHANNELS.DOWNLOAD_PROGRESS, handler);
    },
};
