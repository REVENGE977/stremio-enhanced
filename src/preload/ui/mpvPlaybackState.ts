import { addShellMessageListener } from "./mpvShellBridge";

export type MpvPlaybackEvent =
    | "load"
    | "duration"
    | "play"
    | "pause"
    | "seeked"
    | "timeupdate"
    | "ratechange"
    | "volume"
    | "ended";

export interface MpvPlaybackSnapshot {
    path: string;
    duration: number;
    timePos: number;
    paused: boolean;
    seeking: boolean;
    ended: boolean;
    speed: number;
    volume: number | null; // 0..100
    muted: boolean | null;
}

type MpvPlaybackListener = (event: MpvPlaybackEvent, state: Readonly<MpvPlaybackSnapshot>) => void;

const state: MpvPlaybackSnapshot = {
    path: "",
    duration: 0,
    timePos: 0,
    paused: false,
    seeking: false,
    ended: false,
    speed: 1,
    volume: null,
    muted: null,
};

let initialized = false;
let wasSeeking = false;
const listeners = new Set<MpvPlaybackListener>();

function emit(event: MpvPlaybackEvent): void {
    const snapshot: Readonly<MpvPlaybackSnapshot> = { ...state };
    for (const listener of Array.from(listeners)) {
        try {
            listener(event, snapshot);
        } catch {
            // Ignore subscriber errors
        }
    }
}

export function setupMpvPlaybackState(): void {
    if (initialized) return;
    initialized = true;

    addShellMessageListener((raw, parsed) => {
        try {
            const msg = parsed ?? JSON.parse(raw);
            if (!msg || !Array.isArray(msg.args)) return;
            const [action, payload] = msg.args;

            if (action === "mpv-prop-change" && payload && typeof payload.name === "string") {
                const { name, data } = payload;

                if (name === "path") {
                    const nextPath = typeof data === "string" ? data : "";
                    if (nextPath) {
                        state.path = nextPath;
                        state.timePos = 0;
                        state.duration = 0;
                        state.seeking = false;
                        state.ended = false;
                        wasSeeking = false;
                        emit("load");
                    } else if (state.path) {
                        state.path = "";
                        state.timePos = 0;
                        state.duration = 0;
                        state.seeking = false;
                        state.paused = false;
                        wasSeeking = false;
                        emit("ended");
                    }
                } else if (name === "duration") {
                    const next = Number(data);
                    if (Number.isFinite(next) && next > 0 && state.duration !== next) {
                        state.duration = next;
                        emit("duration");
                    }
                } else if (name === "time-pos") {
                    const next = Number(data);
                    if (Number.isFinite(next) && next >= 0 && Math.abs(state.timePos - next) > 0.01) {
                        state.timePos = next;
                        emit("timeupdate");
                    }
                } else if (name === "pause") {
                    const nextPaused = Boolean(data);
                    if (state.paused !== nextPaused) {
                        state.paused = nextPaused;
                        emit(nextPaused ? "pause" : "play");
                    }
                } else if (name === "seeking") {
                    const nextSeeking = Boolean(data);
                    state.seeking = nextSeeking;
                    if (nextSeeking) {
                        wasSeeking = true;
                    } else if (wasSeeking) {
                        wasSeeking = false;
                        emit("seeked");
                    }
                } else if (name === "speed") {
                    const next = Number(data);
                    if (Number.isFinite(next) && next > 0 && state.speed !== next) {
                        state.speed = next;
                        emit("ratechange");
                    }
                } else if (name === "volume") {
                    const nextVol = Number(data);
                    if (Number.isFinite(nextVol)) {
                        const clamped = Math.max(0, Math.min(100, nextVol));
                        if (state.volume !== clamped) {
                            state.volume = clamped;
                            emit("volume");
                        }
                    }
                } else if (name === "mute") {
                    const nextMuted = data === true || data === "yes";
                    if (state.muted !== nextMuted) {
                        state.muted = nextMuted;
                        emit("volume");
                    }
                }
            } else if (action === "mpv-event-ended") {
                state.ended = true;
                state.path = "";
                state.timePos = 0;
                state.duration = 0;
                state.seeking = false;
                state.paused = false;
                wasSeeking = false;
                emit("ended");
            }
        } catch {
            // Ignore malformed messages
        }
    });
}

export function getMpvPlaybackState(): Readonly<MpvPlaybackSnapshot> {
    setupMpvPlaybackState();
    return { ...state };
}

export function subscribeMpvPlayback(listener: MpvPlaybackListener): () => void {
    setupMpvPlaybackState();
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
