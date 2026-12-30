import { ipcRenderer } from 'electron';
import { ENHANCED_API } from '../../constants';
import { AudioMode, AudioModeChangeResult, ChapterInfo, PlaybackStats, PlayerEnhancementPrefs, SetMpvConfigResult, ShaderPresetUiData, ThumbnailPayload, VideoPlayer } from '../../interfaces/PlayerEnhancements';
import type { SubtitleCue, SubtitleSlot, SubtitleSyncSnapshot } from '../../utils/SubtitleSync';
import {
    isAllowedMpvCommandName,
    isAllowedMpvReadProperty,
    isAllowedMpvSetPropertyName,
} from '../../utils/mpvSecurity';

export const mpvPlayerAPI = {
    isAvailable: (): boolean => {
        return Boolean(ipcRenderer.sendSync(ENHANCED_API.MPV.IS_AVAILABLE));
    },
    getBackendInfo: () => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.BACKEND_INFO);
    },
    command: (...args: (string | number | boolean)[]) => {
        if (args.length === 0 || !isAllowedMpvCommandName(args[0])) {
            console.warn(`[Enhanced] Blocked disallowed mpvPlayerAPI.command('${String(args[0])}')`);
            return;
        }
        ipcRenderer.send(ENHANCED_API.MPV.COMMAND, ...args);
    },
    setProperty: (property: string, value: string | number | boolean) => {
        if (!isAllowedMpvSetPropertyName(property)) {
            console.warn(`[Enhanced] Blocked disallowed mpvPlayerAPI.setProperty('${String(property)}')`);
            return;
        }
        ipcRenderer.send(ENHANCED_API.MPV.SET_PROPERTY, property, value);
    },
    getProperty: (property: string): string | null => {
        if (!isAllowedMpvReadProperty(property)) {
            console.warn(`[Enhanced] Blocked disallowed mpvPlayerAPI.getProperty('${String(property)}')`);
            return null;
        }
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
    setAudioMode: (mode: AudioMode): Promise<AudioModeChangeResult> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.SET_AUDIO_MODE, mode);
    },
    setSubScale: (scale: number | null): Promise<number | null> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.SET_SUB_SCALE, scale);
    },
    setSubSizeStep: (step: number): Promise<number> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.SET_SUB_SIZE_STEP, step);
    },
    setSubFont: (font: string | null): Promise<string | null> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.SET_SUB_FONT, font);
    },
    setSubFontOverrideAss: (enabled: boolean): Promise<boolean> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.SET_SUB_FONT_OVERRIDE_ASS, enabled);
    },
    getSystemFonts: (): Promise<string[]> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.GET_SYSTEM_FONTS);
    },
    getSubtitleSyncData: (slot?: SubtitleSlot): Promise<SubtitleSyncSnapshot> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.GET_SUBTITLE_SYNC_DATA, slot);
    },
    applySubtitleDelay: (slot: SubtitleSlot, delaySec: number): Promise<{ ok: boolean; slot: SubtitleSlot; delay: number }> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.APPLY_SUBTITLE_DELAY, slot, delaySec);
    },
    fetchSubtitleCues: (url: string): Promise<SubtitleCue[]> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.FETCH_SUBTITLE_CUES, url);
    },
    setVideoPlayer: (player: VideoPlayer): Promise<VideoPlayer> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.SET_VIDEO_PLAYER, player);
    },
    /** Asks the user to confirm the file in a native dialog. An empty location goes back to the default one. */
    setMpvConfigLocation: (location: string): Promise<SetMpvConfigResult> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.SET_MPV_CONFIG_LOCATION, location);
    },
    browseMpvConfigFile: (): Promise<string | null> => {
        return ipcRenderer.invoke(ENHANCED_API.MPV.BROWSE_MPV_CONFIG_FILE);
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
