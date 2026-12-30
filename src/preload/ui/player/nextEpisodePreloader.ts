import Helpers from '../../../utils/Helpers';
import { getLogger } from '../../../utils/logger';
import { preloadAPI } from '../../api/preload';
import { addShellMessageListener } from '../mpvShellBridge';
import {
    AutoPreloadPrefs,
    CandidateStream,
    DEFAULT_AUTO_PRELOAD_PREFS,
    formatEpisodeCode,
    parseAutoPreloadPrefs,
    parseEpisodeFromVideoId,
    parsePlayerHashVideoId,
    PreloadStatusPayload,
    shouldTriggerPreload,
} from '../../../utils/NextEpisodeMatcher';
import type { PreloadTriggerPayload } from '../../../controllers/preloadController';

const logger = getLogger('NextEpisodePreloader');

interface EvaluatedPlayerContext {
    metaId: string | null;
    type: string | null;
    seriesName: string | null;
    poster: string | null;
    currentVideoId: string | null;
    currentSeason: number | null;
    currentEpisode: number | null;
    currentStream: CandidateStream | null;
    addonTransportUrl: string | null;
    fallbackAddons: string[];
    streamingServerUrl: string | null;
    nextVideo: {
        id: string;
        season: number | null;
        episode: number | null;
        title: string | null;
    } | null;
    nextStreams: CandidateStream[] | null;
}

const PROGRESS_CHECK_INTERVAL_MS = 1500;
const WATCHED_THRESHOLD_RATIO = 0.85;

let initialized = false;
let prefs: AutoPreloadPrefs = { ...DEFAULT_AUTO_PRELOAD_PREFS };
let currentStatus: PreloadStatusPayload = {
    state: 'idle',
    videoId: null,
    metaId: null,
    seriesName: null,
    season: null,
    episode: null,
    episodeTitle: null,
    mode: 'preload',
    progress: null,
    receivedBytes: 0,
    totalBytes: null,
    reason: null,
    sourceLabel: null,
};

let activePath = '';
let durationSec = 0;
let timePosSec = 0;
let lastProgressCheckAt = 0;
let activeContext: EvaluatedPlayerContext | null = null;
let contextFetchEpoch = 0;
let triggeredForVideoId: string | null = null;
let markedWatchedForVideoId: string | null = null;
let notifiedReadyVideoId: string | null = null;
let notifiedLocalVideoId: string | null = null;
let lastOsdStateKey = '';

function isPlayerRoute(): boolean {
    const hash = window.location.hash || '';
    if (hash.startsWith('#/player') || hash.includes('/player/')) return true;
    return document.querySelector('[class*="player-container"]') !== null;
}

export function getAutoPreloadPrefsState(): AutoPreloadPrefs {
    return { ...prefs };
}

export function getCurrentPreloadStatus(): PreloadStatusPayload {
    return { ...currentStatus };
}

export function syncAutoPreloadSettingsUI(): void {
    const toggle = document.getElementById('autoPreloadToggle');
    if (toggle) {
        toggle.classList.toggle('checked', prefs.enabled);
        toggle.setAttribute('aria-checked', prefs.enabled ? 'true' : 'false');
    }

    const modeSelect = document.getElementById('autoPreloadModeSelect') as HTMLSelectElement | null;
    if (modeSelect && modeSelect.value !== prefs.mode) {
        modeSelect.value = prefs.mode;
    }

    const amountSelect = document.getElementById('autoPreloadAmountSelect') as HTMLSelectElement | null;
    if (amountSelect && amountSelect.value !== prefs.amount) {
        amountSelect.value = prefs.amount;
    }
    const amountRow = document.getElementById('autoPreloadAmountRow');
    if (amountRow) {
        amountRow.style.display = prefs.enabled && prefs.mode === 'preload' ? '' : 'none';
    }

    const triggerSelect = document.getElementById('autoPreloadTriggerSelect') as HTMLSelectElement | null;
    if (triggerSelect && triggerSelect.value !== prefs.trigger) {
        triggerSelect.value = prefs.trigger;
    }

    const notifyToggle = document.getElementById('autoPreloadNotifyToggle');
    if (notifyToggle) {
        notifyToggle.classList.toggle('checked', prefs.notifyReady);
        notifyToggle.setAttribute('aria-checked', prefs.notifyReady ? 'true' : 'false');
    }

    const dependentIds = [
        'autoPreloadModeRow',
        'autoPreloadTriggerRow',
        'autoPreloadNotifyRow',
    ];
    for (const id of dependentIds) {
        const row = document.getElementById(id);
        if (row) row.style.display = prefs.enabled ? '' : 'none';
    }

    for (const id of ['autoPreloadLocationRow', 'autoPreloadCacheRow']) {
        const row = document.getElementById(id);
        if (row) row.style.display = prefs.enabled && prefs.mode === 'preload' ? '' : 'none';
    }

    const resetLocationBtn = document.getElementById('resetPreloadLocationBtn');
    if (resetLocationBtn) resetLocationBtn.style.display = prefs.location ? '' : 'none';
}

export function setAutoPreloadPrefsState(raw: unknown): void {
    prefs = parseAutoPreloadPrefs(raw);
    syncAutoPreloadSettingsUI();
    if (prefs.enabled && isPlayerRoute() && activeContext) {
        maybeEvaluateProgress(true);
    }
}

export async function updateAutoPreloadPrefs(partial: Partial<AutoPreloadPrefs>): Promise<AutoPreloadPrefs> {
    prefs = parseAutoPreloadPrefs({ ...prefs, ...partial });
    syncAutoPreloadSettingsUI();
    try {
        const saved = await preloadAPI.setPrefs(partial);
        prefs = parseAutoPreloadPrefs(saved);
        syncAutoPreloadSettingsUI();
        if (prefs.enabled && isPlayerRoute()) {
            if (!activeContext && activePath) {
                void refreshActivePlayerContext();
            } else {
                maybeEvaluateProgress(true);
            }
        }
    } catch {
        // Keep optimistic UI state on transient IPC error
    }
    return { ...prefs };
}

function showPreloadToast(
    title: string,
    message: string,
    status: 'success' | 'fail' | 'info' = 'info',
    durationMs = 3200
): void {
    if (!isPlayerRoute()) return;
    void Helpers.createToast('next-ep-preload-status', title, message, status, durationMs);
}

async function readStremioPlayerContext(): Promise<EvaluatedPlayerContext | null> {
    try {
        const result = await Helpers._eval(`
            (async () => {
                try {
                    const [player, ctx, ss] = await Promise.all([
                        Promise.resolve(core.getState('player')).catch(() => null),
                        Promise.resolve(core.getState('ctx')).catch(() => null),
                        Promise.resolve(core.getState('streaming_server')).catch(() => null),
                    ]);
                    if (!player || typeof player !== 'object') return null;

                    const unwrap = (v) => {
                        if (!v || typeof v !== 'object') return v;
                        if (v.type === 'Ready' && v.content !== undefined) return v.content;
                        return v;
                    };

                    const metaRaw = unwrap(player.metaItem && player.metaItem.content);
                    const meta = (metaRaw && typeof metaRaw === 'object' && metaRaw.content && typeof metaRaw.content === 'object')
                        ? metaRaw.content
                        : metaRaw;

                    const selected = player.selected || null;
                    const streamReq = selected && selected.streamRequest ? selected.streamRequest : null;
                    const metaReq = selected && selected.metaRequest ? selected.metaRequest : null;
                    const selectedStream = (selected && selected.stream)
                        || (player.stream && unwrap(player.stream.content))
                        || null;

                    const metaId = (meta && meta.id) || (metaReq && metaReq.path && metaReq.path.id) || null;
                    const type = (meta && meta.type) || (streamReq && streamReq.path && streamReq.path.type) || null;
                    const currentVideoId = (streamReq && streamReq.path && streamReq.path.id) || null;

                    const getSeason = (v) => {
                        if (!v || typeof v !== 'object') return null;
                        if (v.seriesInfo && typeof v.seriesInfo.season === 'number') return v.seriesInfo.season;
                        if (typeof v.season === 'number') return v.season;
                        return null;
                    };
                    const getEpisode = (v) => {
                        if (!v || typeof v !== 'object') return null;
                        if (v.seriesInfo && typeof v.seriesInfo.episode === 'number') return v.seriesInfo.episode;
                        if (typeof v.episode === 'number') return v.episode;
                        return null;
                    };

                    const seriesInfo = player.seriesInfo || null;
                    let currentSeason = seriesInfo && typeof seriesInfo.season === 'number' ? seriesInfo.season : null;
                    let currentEpisode = seriesInfo && typeof seriesInfo.episode === 'number' ? seriesInfo.episode : null;

                    const videos = meta && Array.isArray(meta.videos) ? meta.videos : [];
                    if ((currentSeason === null || currentEpisode === null) && currentVideoId && videos.length > 0) {
                        const curVid = videos.find((v) => v && v.id === currentVideoId);
                        if (curVid) {
                            const s = getSeason(curVid);
                            const e = getEpisode(curVid);
                            if (s !== null) currentSeason = s;
                            if (e !== null) currentEpisode = e;
                        }
                    }

                    let nextVideo = null;
                    if (player.nextVideo && (player.nextVideo.id || (player.nextVideo.deepLinks && player.nextVideo.deepLinks.metaDetailsStreams))) {
                        let nvId = player.nextVideo.id ? String(player.nextVideo.id) : null;
                        if (!nvId && player.nextVideo.deepLinks && typeof player.nextVideo.deepLinks.metaDetailsStreams === 'string') {
                            const dlParts = player.nextVideo.deepLinks.metaDetailsStreams.split('/').filter(Boolean);
                            if (dlParts.length >= 4) {
                                try { nvId = decodeURIComponent(dlParts[dlParts.length - 1]); } catch (_) {}
                            }
                        }
                        if (nvId) {
                            nextVideo = {
                                id: nvId,
                                season: getSeason(player.nextVideo),
                                episode: getEpisode(player.nextVideo),
                                title: typeof player.nextVideo.title === 'string'
                                    ? player.nextVideo.title
                                    : (typeof player.nextVideo.name === 'string' ? player.nextVideo.name : null),
                            };
                        }
                    }

                    if (!nextVideo && videos.length > 0 && currentVideoId) {
                        const numbered = videos
                            .filter((v) => v && v.id && getEpisode(v) !== null)
                            .slice()
                            .sort((a, b) => {
                                const sa = getSeason(a);
                                const sb = getSeason(b);
                                const na = sa !== null ? sa : 1;
                                const nb = sb !== null ? sb : 1;
                                if (na !== nb) return na - nb;
                                return getEpisode(a) - getEpisode(b);
                            });
                        const curIdx = numbered.findIndex((v) => v.id === currentVideoId);
                        if (curIdx >= 0 && curIdx + 1 < numbered.length) {
                            const cand = numbered[curIdx + 1];
                            if (cand && cand.id !== currentVideoId) {
                                nextVideo = {
                                    id: String(cand.id),
                                    season: getSeason(cand),
                                    episode: getEpisode(cand),
                                    title: typeof cand.title === 'string'
                                        ? cand.title
                                        : (typeof cand.name === 'string' ? cand.name : null),
                                };
                            }
                        }
                    }

                    let nextStreams = null;
                    const rawNextStreams = player.nextStreams && unwrap(player.nextStreams.content);
                    if (Array.isArray(rawNextStreams)) {
                        nextStreams = rawNextStreams.slice(0, 40);
                    } else if (rawNextStreams && Array.isArray(rawNextStreams.streams)) {
                        nextStreams = rawNextStreams.streams.slice(0, 40);
                    }

                    const fallbackAddons = [];
                    const addons = ctx && ctx.profile && Array.isArray(ctx.profile.addons) ? ctx.profile.addons : [];
                    for (const addon of addons) {
                        if (!addon || typeof addon.transportUrl !== 'string' || !addon.manifest) continue;
                        const resources = Array.isArray(addon.manifest.resources) ? addon.manifest.resources : [];
                        const supportsStream = resources.some((r) => {
                            if (r === 'stream') return true;
                            if (r && typeof r === 'object' && r.name === 'stream') {
                                const rTypes = Array.isArray(r.types) ? r.types : (addon.manifest.types || []);
                                if (type && Array.isArray(rTypes) && rTypes.length > 0 && !rTypes.includes(type)) return false;
                                const prefixes = Array.isArray(r.idPrefixes) ? r.idPrefixes : addon.manifest.idPrefixes;
                                if (nextVideo && Array.isArray(prefixes) && prefixes.length > 0) {
                                    return prefixes.some((p) => nextVideo.id.startsWith(p));
                                }
                                return true;
                            }
                            return false;
                        });
                        if (!supportsStream) continue;
                        const mTypes = addon.manifest.types;
                        if (type && Array.isArray(mTypes) && mTypes.length > 0 && !mTypes.includes(type)) continue;
                        const mPrefixes = addon.manifest.idPrefixes;
                        if (nextVideo && Array.isArray(mPrefixes) && mPrefixes.length > 0 && !mPrefixes.some((p) => nextVideo.id.startsWith(p))) {
                            continue;
                        }
                        fallbackAddons.push(addon.transportUrl);
                    }

                    const serverUrl = (ss && ss.selected && typeof ss.selected.transportUrl === 'string')
                        ? ss.selected.transportUrl
                        : null;

                    return {
                        metaId,
                        type,
                        seriesName: (meta && typeof meta.name === 'string') ? meta.name : null,
                        poster: (meta && typeof meta.poster === 'string') ? meta.poster : null,
                        currentVideoId,
                        currentSeason,
                        currentEpisode,
                        currentStream: selectedStream && typeof selectedStream === 'object' ? {
                            url: selectedStream.url || null,
                            infoHash: selectedStream.infoHash || null,
                            fileIdx: typeof selectedStream.fileIdx === 'number' ? selectedStream.fileIdx : null,
                            sources: Array.isArray(selectedStream.sources) ? selectedStream.sources : null,
                            name: selectedStream.name || null,
                            title: selectedStream.title || null,
                            description: selectedStream.description || null,
                            behaviorHints: selectedStream.behaviorHints || null,
                        } : null,
                        addonTransportUrl: (streamReq && typeof streamReq.base === 'string') ? streamReq.base : null,
                        fallbackAddons,
                        streamingServerUrl: serverUrl,
                        nextVideo,
                        nextStreams,
                    };
                } catch (e) {
                    return null;
                }
            })()
        `, 5000);

        if (!result || typeof result !== 'object' || 'error' in (result as Record<string, unknown>)) {
            return null;
        }
        const ctx = result as EvaluatedPlayerContext;
        // Fill in season/episode from videoId when Stremio Core omits seriesInfo (e.g. kitsu:id:ep)
        if (ctx.currentVideoId && (ctx.currentSeason === null || ctx.currentEpisode === null)) {
            const parsedCur = parseEpisodeFromVideoId(ctx.currentVideoId);
            if (ctx.currentSeason === null) ctx.currentSeason = parsedCur.season;
            if (ctx.currentEpisode === null) ctx.currentEpisode = parsedCur.episode;
        }
        if (ctx.nextVideo && (ctx.nextVideo.season === null || ctx.nextVideo.episode === null)) {
            const parsedNext = parseEpisodeFromVideoId(ctx.nextVideo.id);
            if (ctx.nextVideo.season === null) ctx.nextVideo.season = parsedNext.season;
            if (ctx.nextVideo.episode === null) ctx.nextVideo.episode = parsedNext.episode;
        }
        return ctx;
    } catch {
        return null;
    }
}

let contextFetchInFlight = false;

async function refreshActivePlayerContext(): Promise<void> {
    if (!isPlayerRoute()) return;
    const epoch = ++contextFetchEpoch;
    contextFetchInFlight = true;

    // Immediately push hash-derived videoId hint while Stremio Core settles
    const hashInfo = parsePlayerHashVideoId(window.location.hash);
    if (hashInfo) {
        preloadAPI.sendLoadHint(hashInfo.videoId);
    }

    try {
        for (let attempt = 0; attempt < 8; attempt++) {
            if (epoch !== contextFetchEpoch || !isPlayerRoute()) return;
            const ctx = await readStremioPlayerContext();
            if (epoch !== contextFetchEpoch || !isPlayerRoute()) return;

            if (ctx && (ctx.metaId || ctx.currentVideoId)) {
                activeContext = ctx;
                preloadAPI.updateContext({
                    metaId: ctx.metaId,
                    type: ctx.type,
                    videoId: ctx.currentVideoId ?? hashInfo?.videoId ?? null,
                    seriesName: ctx.seriesName,
                    season: ctx.currentSeason,
                    episode: ctx.currentEpisode,
                    addonTransportUrl: ctx.addonTransportUrl,
                    fallbackAddons: ctx.fallbackAddons,
                    currentStream: ctx.currentStream,
                    streamingServerUrl: ctx.streamingServerUrl,
                });
                maybeEvaluateProgress(true);
                // If nextVideo is already known (or this is a movie with no episodes), stop polling
                if (ctx.nextVideo || ctx.type === 'movie') {
                    logger.info(
                        `Player context ready: ${ctx.seriesName || ctx.metaId} (${ctx.currentVideoId || '?'}) -> next=${ctx.nextVideo?.id || 'none'} (${formatEpisodeCode(ctx.nextVideo?.season, ctx.nextVideo?.episode) || 'n/a'})`
                    );
                    return;
                }
            }
            await new Promise((r) => setTimeout(r, 900));
        }
    } finally {
        if (epoch === contextFetchEpoch) {
            contextFetchInFlight = false;
        }
    }
}

function maybeEvaluateProgress(force = false): void {
    if (!isPlayerRoute()) return;
    if (!activeContext) {
        if (!contextFetchInFlight && prefs.enabled && timePosSec >= 5 && durationSec >= 60) {
            void refreshActivePlayerContext();
        }
        return;
    }
    const now = Date.now();
    if (!force && now - lastProgressCheckAt < PROGRESS_CHECK_INTERVAL_MS) return;
    lastProgressCheckAt = now;

    if (!Number.isFinite(durationSec) || durationSec < 60 || !Number.isFinite(timePosSec) || timePosSec < 5) {
        return;
    }

    const currentVid = activeContext.currentVideoId || parsePlayerHashVideoId(window.location.hash)?.videoId || null;

    // Mark preloaded-only episode as watched once the user passes 85% so it cleans up after playback finishes.
    if (
        currentVid &&
        markedWatchedForVideoId !== currentVid &&
        timePosSec / durationSec >= WATCHED_THRESHOLD_RATIO
    ) {
        markedWatchedForVideoId = currentVid;
        preloadAPI.markWatched(currentVid);
    }

    if (!prefs.enabled) return;
    if (!activeContext.nextVideo || !activeContext.metaId) return;
    if (triggeredForVideoId === activeContext.nextVideo.id) return;

    if (shouldTriggerPreload(timePosSec, durationSec, prefs.trigger)) {
        triggeredForVideoId = activeContext.nextVideo.id;
        logger.info(`Preload trigger (${prefs.trigger}) reached at ${Math.round(timePosSec)}s/${Math.round(durationSec)}s -> triggering ${activeContext.nextVideo.id}`);
        const payload: PreloadTriggerPayload = {
            metaId: activeContext.metaId,
            type: activeContext.type || 'series',
            seriesName: activeContext.seriesName || 'Series',
            poster: activeContext.poster,
            currentVideoId: currentVid || '',
            currentSeason: activeContext.currentSeason,
            currentEpisode: activeContext.currentEpisode,
            currentDurationSec: durationSec,
            currentPlaybackUrl: activePath || null,
            currentStream: activeContext.currentStream,
            addonTransportUrl: activeContext.addonTransportUrl,
            fallbackAddons: activeContext.fallbackAddons,
            streamingServerUrl: activeContext.streamingServerUrl,
            nextVideo: activeContext.nextVideo,
            nextStreams: activeContext.nextStreams,
        };
        preloadAPI.triggerNext(payload).then((res) => {
            logger.info(`Preload trigger result for ${payload.nextVideo.id}: ${res?.status ?? 'unknown'}`);
            if (res?.status === 'location-unavailable') {
                showPreloadToast('Next Episode Not Preloaded', "Your preload location can't be used. Connect its drive, or choose it again in the settings.", 'fail', 5000);
            }
        }).catch(() => {});
    }
}

function handleStatusUpdate(status: PreloadStatusPayload): void {
    currentStatus = status;
    if (!isPlayerRoute()) return;

    const epCode = formatEpisodeCode(status.season, status.episode);
    const epLabel = epCode || status.episodeTitle || 'Next episode';
    const stateKey = `${status.state}:${status.videoId || ''}`;

    if (status.state === 'ready' && status.videoId) {
        if (notifiedReadyVideoId !== status.videoId) {
            notifiedReadyVideoId = status.videoId;
            if (prefs.notifyReady) {
                const detail = status.seriesName && epCode
                    ? `${status.seriesName} ${epCode}`
                    : epLabel;
                const text = status.isPartial ? `${detail} will start right away` : `${detail} — instant playback`;
                showPreloadToast('Next Episode Ready', text, 'success', 4000);
            }
        }
        lastOsdStateKey = stateKey;
        return;
    }

    if (status.state === 'playing-local' && status.videoId) {
        if (notifiedLocalVideoId !== status.videoId) {
            notifiedLocalVideoId = status.videoId;
            if (status.mode === 'keep') {
                showPreloadToast('Playing From Your Downloads', 'Using the downloaded file instead of streaming', 'success', 3000);
                lastOsdStateKey = stateKey;
                return;
            }
            const detail = epCode ? `${epCode} — local cache` : 'Playing from local cache';
            showPreloadToast('Preloaded Episode', detail, 'success', 3000);
        }
        lastOsdStateKey = stateKey;
        return;
    }

    if (status.state === 'partial-skip' && stateKey !== lastOsdStateKey) {
        lastOsdStateKey = stateKey;
        const pct = typeof status.progress === 'number' && Number.isFinite(status.progress)
            ? Math.max(0, Math.min(99, Math.round(status.progress)))
            : 0;
        const text = status.mode === 'keep'
            ? `${epLabel} was ${pct}% preloaded — streaming (finishing in Downloads)`
            : `${epLabel} was ${pct}% preloaded — streaming directly`;
        showPreloadToast('Next Episode Preload', text, 'info', 4000);
        return;
    }

    if (status.state === 'paused' && stateKey !== lastOsdStateKey) {
        lastOsdStateKey = stateKey;
        showPreloadToast('Preload Paused', `Paused while buffering (${epLabel})`, 'info', 2600);
        return;
    }

    if (status.state === 'downloading' && stateKey !== lastOsdStateKey) {
        lastOsdStateKey = stateKey;
        showPreloadToast('Preloading Next Episode', `${epLabel} in background...`, 'info', 2600);
        return;
    }

    if (status.state === 'idle' || status.state === 'error') {
        lastOsdStateKey = stateKey;
    }
}

function resetEpisodeTracking(): void {
    contextFetchEpoch += 1;
    activePath = '';
    durationSec = 0;
    timePosSec = 0;
    lastProgressCheckAt = 0;
    activeContext = null;
    triggeredForVideoId = null;
    markedWatchedForVideoId = null;
}

export function setupNextEpisodePreloader(): void {
    if (initialized) return;
    initialized = true;

    preloadAPI.getPrefs().then((loaded) => {
        setAutoPreloadPrefsState(loaded);
    }).catch(() => {});

    preloadAPI.getStatus().then((st) => {
        currentStatus = st;
    }).catch(() => {});

    preloadAPI.onStatusChanged((status) => {
        handleStatusUpdate(status);
    });

    addShellMessageListener((_raw, parsed) => {
        if (!parsed || !Array.isArray(parsed.args)) return;
        const [action, payload] = parsed.args;

        if (action === 'mpv-prop-change' && payload && typeof payload.name === 'string') {
            const { name, data } = payload;
            if (name === 'path') {
                const nextPath = typeof data === 'string' ? data.trim() : '';
                if (nextPath && nextPath !== activePath) {
                    resetEpisodeTracking();
                    activePath = nextPath;
                    if (isPlayerRoute()) {
                        void refreshActivePlayerContext();
                    }
                } else if (!nextPath) {
                    resetEpisodeTracking();
                }
            } else if (name === 'duration') {
                const d = Number(data);
                if (Number.isFinite(d) && d > 0) {
                    durationSec = d;
                    maybeEvaluateProgress();
                }
            } else if (name === 'time-pos') {
                const t = Number(data);
                if (Number.isFinite(t) && t >= 0) {
                    timePosSec = t;
                    maybeEvaluateProgress();
                }
            } else if (name === 'seeking' && !data) {
                maybeEvaluateProgress(true);
            }
        } else if (action === 'mpv-event-ended') {
            resetEpisodeTracking();
        }
    });

    const onRouteChange = () => {
        if (isPlayerRoute()) {
            const hashInfo = parsePlayerHashVideoId(window.location.hash);
            if (hashInfo) {
                preloadAPI.sendLoadHint(hashInfo.videoId);
                if (activeContext && activeContext.currentVideoId !== hashInfo.videoId) {
                    triggeredForVideoId = null;
                    markedWatchedForVideoId = null;
                    void refreshActivePlayerContext();
                }
            }
        } else {
            resetEpisodeTracking();
            preloadAPI.updateContext(null);
            preloadAPI.sendLoadHint(null);
        }
    };

    window.addEventListener('hashchange', onRouteChange);
    window.addEventListener('popstate', onRouteChange);
}
