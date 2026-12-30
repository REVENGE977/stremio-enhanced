import { AudioMode, AudioModeChangeResult } from '../utils/AudioMode';

export type { AudioMode, AudioModeChangeResult };

export interface ShaderPresetUiData {
    id: string;
    name: string;
    category: string;
    tier: string;
    description: string;
    installed: boolean;
    fileCount: number;
}

export interface ChapterInfo {
    title: string;
    time: number;
}

export interface PlaybackStats {
    mediaTitle?: string | null;
    path?: string | null;
    videoCodec?: string | null;
    videoFormat?: string | null;
    width?: number | null;
    height?: number | null;
    dwidth?: number | null;
    dheight?: number | null;
    outputWidth?: number | null;
    outputHeight?: number | null;
    containerFps?: number | null;
    estimatedVfFps?: number | null;
    displayFps?: number | null;
    hwdecCurrent?: string | null;
    videoBitrate?: number | null;
    colorPrimaries?: string | null;
    colorGamma?: string | null;
    colorMatrix?: string | null;
    sigPeak?: number | null;
    pixelFormat?: string | null;
    audioCodec?: string | null;
    audioChannels?: string | null;
    audioSampleRate?: number | null;
    audioBitrate?: number | null;
    audioMode?: AudioMode;
    audioModeDetail?: string | null;
    playbackSource?: 'local-preload' | 'local-download' | null;
    droppedFrames?: number | null;
    decoderDroppedFrames?: number | null;
    mistimedFrames?: number | null;
    avsync?: number | null;
    cacheDuration?: number | null;
    cacheSpeed?: number | null;
    pausedForCache?: boolean;
    speed?: number | null;
    volume?: number | null;
    timePos?: number | null;
    duration?: number | null;
    activeShaders?: string[];
}

export interface ThumbnailPayload {
    time: number;
    dataUrl: string;
    width: number;
    height: number;
    maxWidth?: number;
}

/** Which player Stremio Web uses: embedded libmpv, or Chromium's own <video> element. */
export type VideoPlayer = 'mpv' | 'html5';

export function isVideoPlayer(value: unknown): value is VideoPlayer {
    return value === 'mpv' || value === 'html5';
}

export interface PlayerEnhancementPrefs {
    videoPlayer: VideoPlayer;
    /** The choice this launch started with. A new choice only takes effect after a restart. */
    videoPlayerAtLaunch: VideoPlayer;
    thumbnailPreview: boolean;
    chapterMarkers: boolean;
    shaderPreset: string;
    shaderPresets: ShaderPresetUiData[];
    frameInterpolation: boolean;
    aspectRatio: string;
    audioMode: AudioMode;
    subScale: number | null;
    subSizeStep: number;
    subFont: string | null;
    subFontOverrideAss: boolean;
    mpvConfigLocation: string;
}

export interface SetMpvConfigResult {
    status: 'saved' | 'declined' | 'invalid';
    /** The location that is saved now. */
    location: string;
}
