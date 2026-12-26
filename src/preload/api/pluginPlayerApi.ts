import { addShellMessageListener, sendShellMessageToMain } from '../ui/mpvShellBridge';
import { applyShaderPreset } from '../ui/player/shaderControls';
import { applyAudioMode, getActiveAudioMode } from '../ui/player/audioControls';
import { applySubtitleFont, getSubtitleFontState } from '../ui/player/subtitleFontControl';
import { requestPlaybackStats } from '../ui/player/statsOverlay';
import { requestThumbnail } from '../ui/player/thumbnailPreview';
import { AudioMode, AudioModeChangeResult, PlaybackStats, ThumbnailPayload } from '../../interfaces/PlayerEnhancements';
import {
    isAllowedMpvCommandName,
    isAllowedMpvReadProperty,
    isAllowedMpvSetPropertyName,
} from '../../utils/mpvSecurity';

type MpvPropCallback = (value: any, prop: string) => void;
type PlayerEventName = 'play' | 'pause' | 'seeked' | 'timeupdate' | 'ended' | 'trackchange';
type PlayerListener = (payload: any) => void;

const propListeners = new Map<string, Set<MpvPropCallback>>();
const observedInSession = new Set<string>();
const extraObservedProps = new Set<string>();
const playerListeners = new Map<PlayerEventName, Set<PlayerListener>>();

let initialized = false;
let needsReobserve = false;

let paused = false;
let hasPauseState = false;
let time = 0;
let duration = 0;
let seeking = false;
let wasSeeking = false;
let ended = false;
let path = '';
let tracks: any[] = [];
let sid: string | number | boolean | null = null;
let aid: string | number | boolean | null = null;
let vid: string | number | boolean | null = null;
let secondarySid: string | number | boolean | null = null;

function postMpvIpc(args: any[]): void {
    sendShellMessageToMain(JSON.stringify({ type: 6, args }));
}

function ensureObservedProp(prop: string): void {
    if (typeof prop !== 'string' || !prop) return;
    extraObservedProps.add(prop);
    if (!observedInSession.has(prop)) {
        observedInSession.add(prop);
        postMpvIpc(['mpv-observe-prop', prop]);
    }
}

function reobserveActiveProps(): void {
    const toObserve = new Set<string>([...propListeners.keys(), ...extraObservedProps]);
    for (const prop of toObserve) {
        if (!observedInSession.has(prop)) {
            observedInSession.add(prop);
            postMpvIpc(['mpv-observe-prop', prop]);
        }
    }
}

function emitPlayerEvent(event: PlayerEventName, payload: any): void {
    const set = playerListeners.get(event);
    if (!set || set.size === 0) return;
    for (const cb of Array.from(set)) {
        try {
            cb(payload);
        } catch (err) {
            console.error(`[Enhanced] Error in player.on('${event}') listener:`, err);
        }
    }
}

function ensurePropsForEvent(event: PlayerEventName): void {
    switch (event) {
        case 'play':
        case 'pause':
            ensureObservedProp('pause');
            break;
        case 'seeked':
            ensureObservedProp('seeking');
            ensureObservedProp('time-pos');
            break;
        case 'timeupdate':
            ensureObservedProp('time-pos');
            ensureObservedProp('duration');
            break;
        case 'trackchange':
            ensureObservedProp('track-list');
            ensureObservedProp('sid');
            ensureObservedProp('aid');
            ensureObservedProp('vid');
            ensureObservedProp('secondary-sid');
            break;
        case 'ended':
            break;
    }
}

function parseTrackList(data: any): any[] | null {
    if (Array.isArray(data)) return data;
    if (typeof data === 'string') {
        try {
            const parsed = JSON.parse(data);
            return Array.isArray(parsed) ? parsed : null;
        } catch {
            return null;
        }
    }
    return null;
}

export function setupPluginPlayerApi(): void {
    if (initialized) return;
    initialized = true;

    addShellMessageListener((raw, parsed) => {
        try {
            const msg = parsed ?? JSON.parse(raw);
            if (!msg || !Array.isArray(msg.args)) return;
            const [action, payload] = msg.args;

            if (action === 'mpv-prop-change' && payload && typeof payload.name === 'string') {
                if (needsReobserve) {
                    needsReobserve = false;
                    reobserveActiveProps();
                }

                const { name, data } = payload;

                const listeners = propListeners.get(name);
                if (listeners && listeners.size > 0) {
                    for (const cb of Array.from(listeners)) {
                        try {
                            cb(data, name);
                        } catch (err) {
                            console.error(`[Enhanced] Error in mpv.observe('${name}') callback:`, err);
                        }
                    }
                }

                if (name === 'path') {
                    if (data) {
                        path = String(data);
                        ended = false;
                        wasSeeking = false;
                        hasPauseState = false;
                    }
                } else if (name === 'duration') {
                    const newDuration = Number(data);
                    if (Number.isFinite(newDuration) && newDuration > 0) {
                        duration = newDuration;
                    }
                } else if (name === 'time-pos') {
                    const newTime = Number(data);
                    if (Number.isFinite(newTime) && Math.abs(newTime - time) > 0.01) {
                        time = newTime;
                        emitPlayerEvent('timeupdate', { time, duration });
                    }
                } else if (name === 'pause') {
                    const newPaused = Boolean(data);
                    if (!hasPauseState || paused !== newPaused) {
                        paused = newPaused;
                        hasPauseState = true;
                        if (newPaused) {
                            emitPlayerEvent('pause', { time, duration, paused: true });
                        } else {
                            emitPlayerEvent('play', { time, duration, paused: false });
                        }
                    }
                } else if (name === 'seeking') {
                    const newSeeking = Boolean(data);
                    if (newSeeking) {
                        wasSeeking = true;
                    } else if (wasSeeking) {
                        wasSeeking = false;
                        emitPlayerEvent('seeked', { time, duration });
                    }
                    seeking = newSeeking;
                } else if (name === 'track-list') {
                    const parsedTracks = parseTrackList(data);
                    if (parsedTracks) {
                        tracks = parsedTracks;
                        emitPlayerEvent('trackchange', {
                            property: 'track-list',
                            value: tracks,
                            tracks: [...tracks],
                            sid,
                            aid,
                            vid,
                            secondarySid,
                        });
                    }
                } else if (name === 'sid' || name === 'aid' || name === 'vid' || name === 'secondary-sid') {
                    const next = data ?? null;
                    const prev =
                        name === 'sid' ? sid : name === 'aid' ? aid : name === 'vid' ? vid : secondarySid;
                    if (prev !== next) {
                        if (name === 'sid') sid = next;
                        else if (name === 'aid') aid = next;
                        else if (name === 'vid') vid = next;
                        else secondarySid = next;

                        emitPlayerEvent('trackchange', {
                            property: name,
                            value: next,
                            tracks: [...tracks],
                            sid,
                            aid,
                            vid,
                            secondarySid,
                        });
                    }
                }
            } else if (action === 'mpv-observers-reset') {
                observedInSession.clear();
                needsReobserve = false;
                reobserveActiveProps();
            } else if (action === 'mpv-event-ended') {
                observedInSession.clear();
                needsReobserve = true;
                ended = true;
                wasSeeking = false;
                hasPauseState = false;
                seeking = false;
                emitPlayerEvent('ended', {
                    reason: String(payload?.reason || 'unknown'),
                    error: payload?.error ?? null,
                });
            }
        } catch {
            // Ignore malformed messages
        }
    });
}

export const pluginPlayerAPI = {
    mpv: {
        set(prop: string, value: any): void {
            if (!isAllowedMpvSetPropertyName(prop)) {
                console.warn(`[Enhanced] Blocked disallowed mpv.set('${String(prop)}')`);
                return;
            }
            postMpvIpc(['mpv-set-prop', [prop, value]]);
        },
        command(name: string, ...args: any[]): void {
            if (!isAllowedMpvCommandName(name)) {
                console.warn(`[Enhanced] Blocked disallowed mpv.command('${String(name)}')`);
                return;
            }
            postMpvIpc(['mpv-command', [name, ...args]]);
        },
        observe(prop: string, cb: MpvPropCallback): () => void {
            if (!isAllowedMpvReadProperty(prop) || typeof cb !== 'function') {
                if (typeof prop === 'string' && prop && !isAllowedMpvReadProperty(prop)) {
                    console.warn(`[Enhanced] Blocked disallowed mpv.observe('${prop}')`);
                }
                return () => {};
            }
            let set = propListeners.get(prop);
            if (!set) {
                set = new Set<MpvPropCallback>();
                propListeners.set(prop, set);
            }
            set.add(cb);

            if (!observedInSession.has(prop)) {
                observedInSession.add(prop);
                postMpvIpc(['mpv-observe-prop', prop]);
            }

            return () => {
                const current = propListeners.get(prop);
                if (!current) return;
                current.delete(cb);
                if (current.size === 0) {
                    propListeners.delete(prop);
                }
            };
        },
    },
    shell: {
        setShaderPreset(id: string): Promise<boolean> {
            return applyShaderPreset(id);
        },
        setAudioMode(mode: AudioMode): Promise<AudioModeChangeResult | null> {
            return applyAudioMode(mode, { showOsd: true });
        },
        getAudioMode(): AudioMode {
            return getActiveAudioMode();
        },
        setSubtitleFont(font: string | null): Promise<string | null> {
            return applySubtitleFont(font);
        },
        getSubtitleFont(): string | null {
            return getSubtitleFontState();
        },
        getPlaybackStats(): Promise<PlaybackStats | null> {
            return requestPlaybackStats();
        },
        requestThumbnail(reqTime: number, maxWidth?: number): Promise<ThumbnailPayload | null> {
            return requestThumbnail(reqTime, maxWidth);
        },
    },
    player: {
        on(event: PlayerEventName, cb: PlayerListener): () => void {
            if (typeof event !== 'string' || typeof cb !== 'function') {
                return () => {};
            }
            let set = playerListeners.get(event);
            if (!set) {
                set = new Set<PlayerListener>();
                playerListeners.set(event, set);
            }
            set.add(cb);
            ensurePropsForEvent(event);
            return () => {
                const current = playerListeners.get(event);
                if (!current) return;
                current.delete(cb);
                if (current.size === 0) {
                    playerListeners.delete(event);
                }
            };
        },
        once(event: PlayerEventName, cb: PlayerListener): () => void {
            if (typeof event !== 'string' || typeof cb !== 'function') {
                return () => {};
            }
            let unsub: () => void = () => {};
            const wrapper: PlayerListener = (payload) => {
                unsub();
                cb(payload);
            };
            unsub = pluginPlayerAPI.player.on(event, wrapper);
            return unsub;
        },
        off(event: PlayerEventName, cb: PlayerListener): void {
            const set = playerListeners.get(event);
            if (!set) return;
            set.delete(cb);
            if (set.size === 0) {
                playerListeners.delete(event);
            }
        },
        getState() {
            return {
                paused,
                time,
                duration,
                seeking,
                ended,
                path,
                tracks: [...tracks],
                sid,
                aid,
                vid,
                secondarySid,
            };
        },
    },
};
