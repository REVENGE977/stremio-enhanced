import { ipcRenderer } from 'electron';
import { ENHANCED_API } from '../../constants';
import { ChapterInfo, PlaybackStats, PlayerEnhancementPrefs, ShaderPresetUiData, ThumbnailPayload } from '../../interfaces/PlayerEnhancements';

export const mpvPlayerAPI = {
    isAvailable: (): boolean => {
        return Boolean(ipcRenderer.sendSync(ENHANCED_API.MPV.IS_AVAILABLE));
    },
    getBackendInfo: () => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.BACKEND_INFO);
    },
    command: (...args: (string | number | boolean)[]) => {
        ipcRenderer.send(ENHANCED_API.MPV.COMMAND, ...args);
    },
    setProperty: (property: string, value: string | number | boolean) => {
        ipcRenderer.send(ENHANCED_API.MPV.SET_PROPERTY, property, value);
    },
    getProperty: (property: string): string | null => {
        return ipcRenderer.sendSync(ENHANCED_API.MPV.GET_PROPERTY, property);
    },
    stop: () => {
        ipcRenderer.send(ENHANCED_API.MPV.STOP);
    },
    getPlaybackStats: (): Promise<PlaybackStats> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.GET_PLAYBACK_STATS);
    },
    getChapters: (): Promise<ChapterInfo[]> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.GET_CHAPTERS);
    },
    getPlayerPrefs: (): Promise<PlayerEnhancementPrefs> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.GET_PLAYER_PREFS);
    },
    setShaderPreset: (presetId: string): Promise<{
        success: boolean;
        preset: string;
        shaderPresets: ShaderPresetUiData[];
        error?: string | null;
    }> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.SET_SHADER_PRESET, presetId);
    },
    setThumbnailPreview: (enabled: boolean): Promise<boolean> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.SET_THUMBNAIL_PREVIEW, enabled);
    },
    setChapterMarkers: (enabled: boolean): Promise<boolean> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.SET_CHAPTER_MARKERS, enabled);
    },
    setFrameInterpolation: (enabled: boolean): Promise<boolean> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.SET_FRAME_INTERPOLATION, enabled);
    },
    setAspectRatio: (ratio: string): Promise<string> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.SET_ASPECT_RATIO, ratio);
    },
    requestThumbnail: (time: number, maxWidth?: number): void => {
        ipcRenderer.send(ENHANCED_API.MPV.REQUEST_THUMBNAIL, time, maxWidth);
    },
    onChaptersUpdated: (cb: (chapters: ChapterInfo[]) => void): (() => void) => {
        const handler = (_event: Electron.IpcRendererEvent, chapters: ChapterInfo[]) => cb(chapters);
        ipcRenderer.on(ENHANCED_API.MPV.CHAPTERS_UPDATED, handler);
        return () => ipcRenderer.removeListener(ENHANCED_API.MPV.CHAPTERS_UPDATED, handler);
    },
    onThumbnailReady: (cb: (payload: ThumbnailPayload) => void): (() => void) => {
        const handler = (_event: Electron.IpcRendererEvent, payload: ThumbnailPayload) => cb(payload);
        ipcRenderer.on(ENHANCED_API.MPV.THUMBNAIL_READY, handler);
        return () => ipcRenderer.removeListener(ENHANCED_API.MPV.THUMBNAIL_READY, handler);
    },
};
