import type { MenuContext, StreamContext } from "../../../interfaces/Downloads";
import Helpers from "../../../utils/Helpers";

/** Tells the menus on the page apart. */
export const MENU_ATTR = "data-enhanced-download-menu";
/** On Stremio's own download option. */
export const NATIVE_ATTR = "data-enhanced-native-download";

/**
 * Finds out which stream a menu belongs to. React keeps the props of Stremio's components on the DOM elements,
 * and the title comes from Stremio's core. Returns null for menus that aren't about a stream.
 */
export async function readMenuContext(menuId: string): Promise<MenuContext | null> {
    return readContext(`
            const menu = document.querySelector('[${MENU_ATTR}="${menuId}"]');
            if (!menu) return null;
            const findProps = (el, limit, test) => {
                const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
                for (let fiber = key ? el[key] : null, i = 0; fiber && i < limit; fiber = fiber.return, i++) {
                    if (fiber.memoizedProps && test(fiber.memoizedProps)) return fiber.memoizedProps;
                }
                return null;
            };
            const props = findProps(menu, 40, (p) => p.stream && typeof p.stream === 'object');
            if (!props) return null;
            for (const el of menu.children) {
                if (findProps(el, 5, (p) => 'onDownload' in p && 'onToggle' in p)) el.setAttribute('${NATIVE_ATTR}', '');
            }
    `);
}

/** Finds out which stream is open in the player. Returns null while that isn't known yet. */
export async function readPlayerContext(): Promise<StreamContext | null> {
    return readContext(`
            if (!location.hash.startsWith('#/player')) return null;
            const player = await Promise.resolve(core.getState('player')).catch(() => null);
            const props = { stream: player && player.selected && player.selected.stream };
            if (!props.stream) return null;
    `);
}

/** `findStream` is page code that declares `props`, with the stream in it, or returns null. */
async function readContext(findStream: string): Promise<MenuContext | null> {
    const result = await Helpers._eval(`
        (async () => {
            ${findStream}
            const get = (name) => Promise.resolve(core.getState(name)).catch(() => null);
            const inPlayer = location.hash.startsWith('#/player');
            const [state, server] = await Promise.all([get(inPlayer ? 'player' : 'meta_details'), get('streaming_server')]);
            const selected = (state && state.selected) || {};
            const rawMeta = state && state.metaItem && state.metaItem.content;
            const meta = (rawMeta && rawMeta.content && typeof rawMeta.content === 'object' ? rawMeta.content : rawMeta) || {};
            const path = (inPlayer ? selected.streamRequest && selected.streamRequest.path : selected.streamPath) || {};
            const videoId = props.videoId || path.id || null;
            const video = (Array.isArray(meta.videos) ? meta.videos : []).find((v) => v && v.id === videoId) || {};
            const info = video.seriesInfo || (inPlayer && state && state.seriesInfo) || video;

            // The player's own stream may already be resolved to a link, the selected one still says what it is
            const stream = props.stream;
            const original = (!('videoId' in props) && inPlayer && selected.stream) || stream;
            const hints = original.behaviorHints || stream.behaviorHints || {};
            const links = (stream.deepLinks && stream.deepLinks.externalPlayer) || {};
            const text = (v) => (typeof v === 'string' && v ? v : null);
            const number = (v) => (typeof v === 'number' ? v : null);
            const sources = original.sources || original.announce;
            return {
                infoHash: text(original.infoHash),
                fileIdx: number(original.fileIdx),
                sources: Array.isArray(sources) ? sources.filter((s) => typeof s === 'string') : null,
                url: text(original.url),
                filename: text(hints.filename),
                streamName: text(original.name) || text(original.title) || text(original.description),
                needsProxy: Boolean(hints.proxyHeaders),
                downloadLink: text(links.download),
                streamingLink: text(links.streaming),
                serverUrls: server ? [server.baseUrl, server.selected && server.selected.transportUrl, server.remoteUrl].map(text) : [],
                videoId: text(videoId),
                metaId: text(meta.id),
                type: text(meta.type) || text(path.type),
                name: text(meta.name),
                poster: text(meta.poster),
                season: number(info.season),
                episode: number(info.episode),
                episodeTitle: text(video.title) || text(video.name),
                playerLink: inPlayer ? location.hash : text(stream.deepLinks && stream.deepLinks.player),
                nativeDownloads: typeof props.onDownload === 'function',
            };
        })()
    `) as (MenuContext & { error?: unknown }) | null;
    return result && !result.error ? result : null;
}
