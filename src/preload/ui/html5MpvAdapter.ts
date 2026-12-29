import { mpvPlayerAPI } from "../api/mpvPlayer";
import { PlaybackStats } from "../../interfaces/PlayerEnhancements";
import { validateMpvCommand, validateMpvSetProperty, MpvPrimitive } from "../../utils/mpvSecurity";
import { formatCssFontFamily } from "../../utils/SubtitleFont";
import { SubtitleCue } from "../../utils/SubtitleSync";
import { getHtml5Video, isHtml5VideoPlaying } from "./html5Video";

/**
 * Lets the plugin API, which is written for mpv, control the HTML5 player: takes the same messages
 * as the mpv shell bridge, applies them to Stremio Web's <video>, and reports changes the way mpv does.
 * Stremio Web listens to the same <video>, so its controls stay in sync.
 */
export interface Html5MpvAdapter {
    send(args: any[]): void;
    getPlaybackStats(): PlaybackStats | null;
}

export type ShellEventHandler = (action: string, payload: unknown) => void;

/** Always reported, like the properties Stremio Web observes in mpv. Position goes before pause and seeking. */
const BASE_PROPERTIES = [
    "path", "duration", "time-pos", "pause", "seeking", "speed", "volume", "mute", "track-list", "vid", "aid", "sid",
];

const VIDEO_EVENTS = [
    "loadstart", "loadedmetadata", "durationchange", "timeupdate", "play", "playing", "pause", "waiting", "seeking",
    "seeked", "ended", "error", "ratechange", "volumechange", "progress", "resize",
];

const MIN_PLAYBACK_RATE = 0.0625;
const MAX_PLAYBACK_RATE = 16;
const FRAME_DURATION_SEC = 1 / 24;

/** Stremio Web's "100%" subtitle size is a sub-scale of 0.66 in mpv, and 4vmin in the HTML5 player. */
const CUE_VMIN_PER_SUB_SCALE = 4 / 0.66;

const FILTER_PROPERTIES = new Set(["brightness", "contrast", "saturation", "hue"]);
const LAYOUT_PROPERTIES = new Set(["video-aspect-override", "video-rotate", "video-zoom"]);

const PROPERTY_DEFAULTS: Record<string, MpvPrimitive> = {
    "brightness": 0,
    "contrast": 0,
    "saturation": 0,
    "hue": 0,
    "video-aspect-override": "-1",
    "video-rotate": "0",
    "video-zoom": 0,
    "sub-delay": 0,
    "sub-visibility": true,
};

interface TrackInfo {
    id: number;
    type: "video" | "audio" | "sub";
    title?: string;
    lang?: string;
    selected: boolean;
    external?: boolean;
}

function hasFile(video: HTMLVideoElement): boolean {
    // currentSrc keeps its old value after Stremio Web unloads a stream, so check networkState too.
    return Boolean(video.currentSrc) && !video.ended && !video.error
        && (video.networkState === video.NETWORK_IDLE || video.networkState === video.NETWORK_LOADING);
}

function getSubtitleTracks(video: HTMLVideoElement): TextTrack[] {
    return Array.from(video.textTracks).filter((track) => track.kind === "subtitles" || track.kind === "captions");
}

function getAudioTracks(video: HTMLVideoElement): any[] {
    return Array.from((video as any).audioTracks ?? []);
}

function getBufferedEnd(video: HTMLVideoElement): number {
    const { buffered, currentTime } = video;
    for (let i = 0; i < buffered.length; i++) {
        if (buffered.start(i) <= currentTime && currentTime <= buffered.end(i)) return buffered.end(i);
    }
    return currentTime;
}

function isBuffering(video: HTMLVideoElement): boolean {
    return isHtml5VideoPlaying(video) && video.readyState < video.HAVE_FUTURE_DATA;
}

function getDuration(video: HTMLVideoElement): number | null {
    return Number.isFinite(video.duration) ? video.duration : null;
}

/** mpv colors are #RRGGBB, #AARRGGBB, r/g/b[/a] with 0..1 parts, or a name. */
export function mpvColorToCss(color: string): string {
    const argb = /^#([0-9a-f]{2})([0-9a-f]{6})$/i.exec(color);
    if (argb) return `#${argb[2]}${argb[1]}`;
    if (color.includes("/")) {
        const [r, g, b, a = 1] = color.split("/").map(Number);
        return `rgba(${[r, g, b].map((part) => Math.round(part * 255)).join(", ")}, ${a})`;
    }
    return color;
}

function parseAspectOverride(value: MpvPrimitive | undefined): number | null {
    const [width, height = 1] = String(value ?? "-1").split(":").map(Number);
    const aspect = width / height;
    return Number.isFinite(aspect) && aspect > 0 ? aspect : null;
}

function toVttTime(seconds: number): string {
    return new Date(Math.max(0, seconds) * 1000).toISOString().slice(11, 23);
}

function toVtt(cues: SubtitleCue[]): string {
    const escape = (text: string) => text
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/\n\s*\n/g, "\n"); // A blank line would end the cue
    return "WEBVTT\n\n" + cues.map((c) => `${toVttTime(c.start)} --> ${toVttTime(c.end)}\n${escape(c.text)}\n`).join("\n");
}

export function createHtml5MpvAdapter(emit: ShellEventHandler): Html5MpvAdapter {
    const observed = new Set<string>(BASE_PROPERTIES);
    const lastSent = new Map<string, string>();
    const settings = new Map<string, MpvPrimitive>(); // mpv properties that <video> has no equivalent state for
    const boundTracks = new WeakSet<object>();
    const nativeCueTimes = new WeakMap<TextTrackCue, { start: number; end: number }>();
    const warned = new Set<string>();
    let trackIds = new WeakMap<TextTrack, number>();
    let nextTrackId = 1;
    let fitBeforeAspectOverride: string | null = null;
    let lastPaused = false;

    const warnUnsupported = (what: string): void => {
        if (warned.has(what)) return;
        warned.add(what);
        console.warn(`[Enhanced] ${what} is not supported by the HTML5 player.`);
    };

    // ---- Reading ----

    const getTrackId = (track: TextTrack): number => {
        let id = trackIds.get(track);
        if (id === undefined) {
            id = nextTrackId++;
            trackIds.set(track, id);
        }
        return id;
    };

    const getTrackList = (video: HTMLVideoElement): TrackInfo[] => {
        const tracks: TrackInfo[] = [];
        if (video.videoWidth > 0) tracks.push({ id: 1, type: "video", selected: true });

        const audioTracks = getAudioTracks(video);
        audioTracks.forEach((track, i) => tracks.push({
            id: i + 1,
            type: "audio",
            title: track.label || undefined,
            lang: track.language || undefined,
            selected: Boolean(track.enabled),
        }));
        // Chromium doesn't list the tracks of HLS streams, but one is playing.
        if (audioTracks.length === 0 && video.currentSrc.startsWith("blob:")) {
            tracks.push({ id: 1, type: "audio", selected: true });
        }

        const ownTracks = new Set(
            Array.from(video.querySelectorAll<HTMLTrackElement>("track[data-enhanced-plugin]"), (el) => el.track)
        );
        for (const track of getSubtitleTracks(video)) {
            tracks.push({
                id: getTrackId(track),
                type: "sub",
                title: track.label || undefined,
                lang: track.language || undefined,
                selected: track.mode === "showing",
                external: ownTracks.has(track),
            });
        }
        return tracks;
    };

    const getSelectedTrack = (video: HTMLVideoElement, type: TrackInfo["type"]): string => {
        const track = getTrackList(video).find((t) => t.type === type && t.selected);
        return track ? String(track.id) : "no";
    };

    const getSubtitleText = (video: HTMLVideoElement): string => {
        const track = getSubtitleTracks(video).find((t) => t.mode === "showing");
        return Array.from(track?.activeCues ?? [])
            .map((cue) => ((cue as VTTCue).getCueAsHTML?.().textContent ?? "").trim())
            .filter(Boolean)
            .join("\n");
    };

    const getVideoParams = (video: HTMLVideoElement) => {
        const { videoWidth: w, videoHeight: h } = video;
        return w > 0 && h > 0 ? { w, h, dw: w, dh: h, aspect: w / h } : null;
    };

    /** Properties that only have a value while something is loaded. */
    const fileReaders: Record<string, (video: HTMLVideoElement) => unknown> = {
        "path": (v) => v.currentSrc,
        "duration": getDuration,
        "time-pos": (v) => v.currentTime,
        "time-remaining": (v) => Number.isFinite(v.duration) ? v.duration - v.currentTime : null,
        "percent-pos": (v) => Number.isFinite(v.duration) && v.duration > 0 ? (v.currentTime / v.duration) * 100 : null,
        "seeking": (v) => v.seeking,
        "track-list": getTrackList,
        "vid": (v) => getSelectedTrack(v, "video"),
        "aid": (v) => getSelectedTrack(v, "audio"),
        "sid": (v) => getSelectedTrack(v, "sub"),
        "sub-text": getSubtitleText,
        "media-title": () => navigator.mediaSession?.metadata?.title || null,
        "video-params": getVideoParams,
        "video-params/w": (v) => v.videoWidth || null,
        "video-params/h": (v) => v.videoHeight || null,
        "video-params/aspect": (v) => getVideoParams(v)?.aspect ?? null,
        "width": (v) => v.videoWidth || null,
        "height": (v) => v.videoHeight || null,
        "dwidth": (v) => v.videoWidth || null,
        "dheight": (v) => v.videoHeight || null,
        "buffering": isBuffering,
        "paused-for-cache": isBuffering,
        "cache-buffering-state": (v) => isBuffering(v) ? 0 : 100,
        "demuxer-cache-time": getBufferedEnd,
        "demuxer-cache-duration": (v) => getBufferedEnd(v) - v.currentTime,
        "frame-drop-count": (v) => v.getVideoPlaybackQuality().droppedVideoFrames,
        "vo-configured": (v) => v.videoWidth > 0,
        "eof-reached": () => false,
        "chapter-list": () => [],
        "chapters": () => 0,
    };

    const emptyValues: Record<string, unknown> = {
        "seeking": false,
        "track-list": [],
        "vid": "no",
        "aid": "no",
        "sid": "no",
        "sub-text": "",
        "buffering": false,
        "paused-for-cache": false,
        "vo-configured": false,
    };

    const readProperty = (name: string, video: HTMLVideoElement | null, file: HTMLVideoElement | null): unknown => {
        switch (name) {
            case "pause":
                // Like mpv, a stream ending doesn't change it.
                if (file) lastPaused = !isHtml5VideoPlaying(file);
                return lastPaused;
            case "speed": return video?.playbackRate ?? 1;
            case "volume": return Math.round((video?.volume ?? 1) * 100);
            case "mute": return video?.muted ?? false;
            case "idle-active": return !file;
            case "core-idle": return !file || !isHtml5VideoPlaying(file) || isBuffering(file);
            case "osd-width": return video?.clientWidth ?? 0;
            case "osd-height": return video?.clientHeight ?? 0;
            case "panscan": return video?.style.objectFit === "cover" ? 1 : 0;
            case "keepaspect": return video?.style.objectFit !== "fill";
            case "secondary-sid": return "no";
            case "secondary-sub-text": return "";
        }
        const reader = fileReaders[name];
        if (reader) return file ? reader(file) : emptyValues[name] ?? null;
        return settings.get(name) ?? PROPERTY_DEFAULTS[name] ?? null;
    };

    // ---- Reporting changes ----

    const bindTracks = (video: HTMLVideoElement): void => {
        const bind = (target: EventTarget | undefined, events: string[]) => {
            if (!target || boundTracks.has(target)) return;
            boundTracks.add(target);
            for (const event of events) target.addEventListener(event, sync);
        };
        bind(video.textTracks, ["change", "addtrack", "removetrack"]);
        bind((video as any).audioTracks, ["change", "addtrack", "removetrack"]);
        for (const track of getSubtitleTracks(video)) bind(track, ["cuechange"]);
    };

    const reportProperty = (name: string, video: HTMLVideoElement | null, file: HTMLVideoElement | null): void => {
        const data = readProperty(name, video, file);
        if (name === "time-pos" && data === null) return; // Same as with mpv, see mpvPlayerController
        const json = JSON.stringify(data);
        if (lastSent.get(name) === json) return;
        lastSent.set(name, json);
        emit("mpv-prop-change", { name, data });
    };

    function sync(): void {
        const video = getHtml5Video();
        const file = video && hasFile(video) ? video : null;
        // Stremio Web empties the same <video> between two streams. That's not the end of playback.
        if (video && !file && !video.ended && !video.error) return;

        const path = JSON.stringify(file ? file.currentSrc : null);
        const previousPath = lastSent.get("path") ?? "null";
        if (path !== previousPath && previousPath !== "null") {
            trackIds = new WeakMap();
            nextTrackId = 1;
            for (const el of document.querySelectorAll<HTMLTrackElement>("track[data-enhanced-plugin]")) removeOwnTrack(el);
            if (!file) {
                const error = video?.error;
                emit("mpv-event-ended", {
                    reason: error ? "error" : video?.ended ? "eof" : "stop",
                    error: error ? { message: error.message || "Stream failed to load", critical: true } : null,
                });
            }
        }

        // Report it again for every file, so plugins get a "play" event when one starts.
        if (file && path !== previousPath) lastSent.delete("pause");

        if (file) {
            bindTracks(file);
            applySubtitleDelay(file);
        }
        for (const name of observed) reportProperty(name, video, file);
    }

    // ---- Changing ----

    /** Changes the subtitle style the way Stremio Web's own HTML5 player does, so the last change wins. */
    const setCueStyle = (video: HTMLVideoElement, property: string, value: string): void => {
        const style = Array.from(video.parentElement?.querySelectorAll("style") ?? [])
            .find((el) => el.textContent?.includes("::cue"));
        const rule = style?.sheet?.cssRules[0] as CSSStyleRule | undefined;
        if (!style || !rule?.style) return;
        rule.style.setProperty(property, value);
        style.textContent = rule.cssText;
    };

    function applySubtitleDelay(video: HTMLVideoElement): void {
        const delay = settings.get("sub-delay");
        if (typeof delay !== "number") return;
        // Cues can be added at any time while streaming, so this runs again as playback goes on.
        for (const track of getSubtitleTracks(video)) {
            for (const cue of Array.from(track.cues ?? [])) {
                let native = nativeCueTimes.get(cue);
                if (!native) {
                    native = { start: cue.startTime, end: cue.endTime };
                    nativeCueTimes.set(cue, native);
                }
                if (cue.startTime === native.start + delay) continue;
                cue.startTime = native.start + delay;
                cue.endTime = native.end + delay;
            }
        }
    }

    const applyFilters = (video: HTMLVideoElement): void => {
        const get = (name: string) => Number(settings.get(name) ?? 0);
        const isDefault = Array.from(FILTER_PROPERTIES).every((name) => get(name) === 0);
        video.style.filter = isDefault ? "" : [
            `brightness(${1 + get("brightness") / 100})`,
            `contrast(${1 + get("contrast") / 100})`,
            `saturate(${1 + get("saturation") / 100})`,
            `hue-rotate(${get("hue") * 1.8}deg)`,
        ].join(" ");
    };

    const applyLayout = (video: HTMLVideoElement): void => {
        const override = parseAspectOverride(settings.get("video-aspect-override"));
        const rotation = Number(settings.get("video-rotate")) || 0; // "no" is 0
        const zoom = 2 ** Number(settings.get("video-zoom") ?? 0);

        if (override !== null) {
            if (fitBeforeAspectOverride === null) fitBeforeAspectOverride = video.style.objectFit || "contain";
            video.style.objectFit = "fill";
        } else if (fitBeforeAspectOverride !== null) {
            video.style.objectFit = fitBeforeAspectOverride;
            fitBeforeAspectOverride = null;
        }

        const { clientWidth: boxWidth, clientHeight: boxHeight } = video;
        const aspect = override ?? video.videoWidth / video.videoHeight;
        if (!boxWidth || !boxHeight || !Number.isFinite(aspect) || aspect <= 0) return;

        const width = Math.min(boxWidth, boxHeight * aspect);
        const height = width / aspect;
        const isSideways = rotation === 90 || rotation === 270;
        const scale = zoom * (isSideways ? Math.min(boxWidth / height, boxHeight / width) : 1);
        const scaleX = scale * (override !== null ? width / boxWidth : 1);
        const scaleY = scale * (override !== null ? height / boxHeight : 1);
        video.style.transform = rotation === 0 && scaleX === 1 && scaleY === 1
            ? ""
            : `rotate(${rotation}deg) scale(${scaleX}, ${scaleY})`;
    };

    /** Puts plugin video settings back on a new stream, as mpv keeps them between files. */
    const reapplyVideoSettings = (): void => {
        const video = getHtml5Video();
        if (!video) return;
        if (Array.from(FILTER_PROPERTIES).some((name) => settings.has(name))) applyFilters(video);
        if (Array.from(LAYOUT_PROPERTIES).some((name) => settings.has(name))) applyLayout(video);
    };

    const selectSubtitleTrack = (video: HTMLVideoElement, value: MpvPrimitive): void => {
        const tracks = getSubtitleTracks(video);
        if (value === "auto" && tracks.some((track) => track.mode === "showing")) return;
        const selected = value === "auto" ? tracks[0] : tracks.find((track) => String(getTrackId(track)) === String(value));
        for (const track of tracks) track.mode = track === selected ? "showing" : "disabled";
    };

    const selectAudioTrack = (video: HTMLVideoElement, value: MpvPrimitive): void => {
        const tracks = getAudioTracks(video);
        const index = value === "auto" ? 0 : Number(value) - 1; // "no" matches nothing
        if (value !== "no" && !tracks[index]) return;
        tracks.forEach((track, i) => { track.enabled = i === index; });
    };

    const play = (video: HTMLVideoElement): void => {
        video.play().catch((err) => console.warn(`[Enhanced] Could not start playback: ${err}`));
    };

    const setProperty = (rawName: unknown, rawValue: unknown): void => {
        const validated = validateMpvSetProperty(rawName, rawValue, "");
        if (!validated.ok) {
            console.warn(`[Enhanced] Ignored mpv.set('${String(rawName)}'): ${validated.reason}`);
            return;
        }
        const { name, value } = validated;

        // These also apply to the next stream, so they don't need one to be open.
        if (FILTER_PROPERTIES.has(name) || LAYOUT_PROPERTIES.has(name) || name === "sub-delay") {
            settings.set(name, value);
            reapplyVideoSettings();
            sync();
            return;
        }

        const video = getHtml5Video();
        if (!video) return;

        switch (name) {
            case "pause":
                if (value) video.pause();
                else play(video);
                break;
            case "time-pos":
                video.currentTime = Number(value);
                break;
            case "volume":
                video.volume = Math.min(1, Number(value) / 100);
                break;
            case "mute":
                video.muted = Boolean(value);
                break;
            case "speed":
                video.playbackRate = Math.min(MAX_PLAYBACK_RATE, Math.max(MIN_PLAYBACK_RATE, Number(value)));
                break;
            case "sid":
                selectSubtitleTrack(video, value);
                break;
            case "aid":
                selectAudioTrack(video, value);
                break;
            case "panscan":
                video.style.objectFit = Number(value) >= 0.5 ? "cover" : "contain";
                break;
            case "keepaspect":
                video.style.objectFit = value ? "contain" : "fill";
                break;
            case "sub-visibility":
                setCueStyle(video, "visibility", value ? "visible" : "hidden");
                break;
            case "sub-scale":
                setCueStyle(video, "font-size", `${(Number(value) * CUE_VMIN_PER_SUB_SCALE).toFixed(2)}vmin`);
                break;
            case "sub-color":
                setCueStyle(video, "color", mpvColorToCss(String(value)));
                break;
            case "sub-back-color":
                setCueStyle(video, "background-color", mpvColorToCss(String(value)));
                break;
            case "sub-border-color": {
                const color = mpvColorToCss(String(value));
                const offsets = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
                setCueStyle(video, "text-shadow", offsets
                    .map(([x, y]) => `${x * 0.15}rem ${y * 0.15}rem 0.15rem ${color}`).join(", "));
                break;
            }
            case "sub-bold":
                setCueStyle(video, "font-weight", value ? "bold" : "normal");
                break;
            case "sub-font":
                setCueStyle(video, "font-family", formatCssFontFamily(String(value)));
                break;
            default:
                warnUnsupported(`mpv.set('${name}')`);
                return;
        }
        if (name.startsWith("sub-")) settings.set(name, value);
        sync();
    };

    const seek = (video: HTMLVideoElement, amount: number, flags: string): void => {
        const parts = flags.split("+");
        const duration = getDuration(video);
        let target: number;
        if (parts.includes("absolute")) {
            target = amount;
        } else if (parts.includes("absolute-percent") || parts.includes("relative-percent")) {
            if (duration === null) return;
            target = (amount / 100) * duration + (parts.includes("relative-percent") ? video.currentTime : 0);
        } else {
            target = video.currentTime + amount;
        }
        // mpv counts a negative absolute position from the end.
        if (parts.includes("absolute") && target < 0 && duration !== null) target += duration;
        video.currentTime = Math.max(0, duration === null ? target : Math.min(target, duration));
    };

    const removeOwnTrack = (el: HTMLTrackElement): void => {
        URL.revokeObjectURL(el.src);
        el.remove();
    };

    const addSubtitle = async (video: HTMLVideoElement, args: string[]): Promise<void> => {
        const [url, flag = "select", title = "", lang = ""] = args;
        const source = video.currentSrc;
        const cues = await mpvPlayerAPI.fetchSubtitleCues(url);
        if (cues.length === 0) {
            console.warn("[Enhanced] mpv.command('sub-add'): no subtitles found at that URL.");
            return;
        }
        if (!video.isConnected || video.currentSrc !== source) return;

        const el = document.createElement("track");
        el.kind = "subtitles";
        el.label = title || "External";
        el.srclang = lang;
        el.dataset.enhancedPlugin = "true";
        el.src = URL.createObjectURL(new Blob([toVtt(cues)], { type: "text/vtt" }));
        el.addEventListener("load", sync); // The cues are in now, so a subtitle delay can be applied
        video.appendChild(el);
        if (flag !== "auto") selectSubtitleTrack(video, getTrackId(el.track));
        sync();
    };

    const removeSubtitle = (video: HTMLVideoElement, id: string | undefined): void => {
        const el = Array.from(video.querySelectorAll<HTMLTrackElement>("track[data-enhanced-plugin]"))
            .find(({ track }) => id ? String(getTrackId(track)) === id : track.mode === "showing");
        if (el) removeOwnTrack(el);
        sync();
    };

    const runCommand = (rawName: unknown, rawArgs: unknown[]): void => {
        if (rawName === "change-list") {
            warnUnsupported("mpv.command('change-list')");
            return;
        }
        const validated = validateMpvCommand(rawName, rawArgs, "", { loadfileHasIndexArg: false });
        if (!validated.ok) {
            console.warn(`[Enhanced] Ignored mpv.command('${String(rawName)}'): ${validated.reason}`);
            return;
        }
        const { name, args } = validated;
        const video = getHtml5Video();
        if (!video) return;

        switch (name) {
            case "seek":
                seek(video, Number(args[0]), args[1] ?? "relative");
                break;
            case "frame-step":
            case "frame-back-step":
                video.pause();
                seek(video, name === "frame-step" ? FRAME_DURATION_SEC : -FRAME_DURATION_SEC, "relative");
                break;
            case "loadfile": {
                const start = Number(/^start=\+(.+)$/.exec(args[2] ?? "")?.[1] ?? 0);
                video.src = args[0];
                video.currentTime = start;
                play(video);
                break;
            }
            case "stop":
                video.pause();
                break;
            case "sub-add":
                void addSubtitle(video, args).catch((err) => console.warn(`[Enhanced] sub-add failed: ${err}`));
                break;
            case "sub-remove":
                removeSubtitle(video, args[0]);
                break;
            default:
                warnUnsupported(`mpv.command('${name}')`);
        }
    };

    const observe = (name: string): void => {
        observed.add(name);
        // Never call back before observe() returns, as with mpv.
        setTimeout(() => {
            const video = getHtml5Video();
            const file = video && hasFile(video) ? video : null;
            const data = readProperty(name, video, file);
            if (name === "time-pos" && data === null) return;
            lastSent.set(name, JSON.stringify(data));
            emit("mpv-plugin-prop-sync", { name, data });
        }, 0);
    };

    for (const event of VIDEO_EVENTS) {
        // Media events don't bubble, but they can be captured. Stremio Web can replace the <video> element.
        document.addEventListener(event, (e) => {
            if (e.target !== getHtml5Video()) return;
            if (event === "loadedmetadata" || event === "resize") reapplyVideoSettings();
            sync();
        }, true);
    }
    window.addEventListener("resize", reapplyVideoSettings);
    window.addEventListener("hashchange", sync);
    sync();

    return {
        send: ([method, data]) => {
            if (method === "mpv-set-prop" && Array.isArray(data)) setProperty(data[0], data[1]);
            else if (method === "mpv-command" && Array.isArray(data)) runCommand(data[0], data.slice(1));
            else if (method === "mpv-observe-plugin-prop" && typeof data === "string") observe(data);
        },
        getPlaybackStats: () => {
            const video = getHtml5Video();
            if (!video || !hasFile(video)) return null;
            return {
                mediaTitle: navigator.mediaSession?.metadata?.title || null,
                path: video.currentSrc,
                width: video.videoWidth || null,
                height: video.videoHeight || null,
                dwidth: video.videoWidth || null,
                dheight: video.videoHeight || null,
                outputWidth: Math.round(video.clientWidth * window.devicePixelRatio),
                outputHeight: Math.round(video.clientHeight * window.devicePixelRatio),
                droppedFrames: video.getVideoPlaybackQuality().droppedVideoFrames,
                cacheDuration: getBufferedEnd(video) - video.currentTime,
                pausedForCache: isBuffering(video),
                speed: video.playbackRate,
                volume: Math.round(video.volume * 100),
                timePos: video.currentTime,
                duration: getDuration(video),
                audioMode: "off",
                activeShaders: [],
            };
        },
    };
}
