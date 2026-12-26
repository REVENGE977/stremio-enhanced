import MetaDetails from "../interfaces/MetaDetails";
import SeriesInfo from "../interfaces/SeriesInfo";
import PlayerState from "../interfaces/PlayerState";
import { TIMEOUTS } from "../constants";
import Helpers from "./Helpers";
import { getLogger } from "./logger";

class PlaybackState {
    private static logger = getLogger("PlaybackState");

    public static async getMetaDetails(expectedId?: string): Promise<MetaDetails | null> {
        for (let attempt = 0; attempt < TIMEOUTS.CORESTATE_MAX_RETRIES; attempt++) {
            if (typeof location !== "undefined" && !location.href.includes("#/detail")) {
                return null;
            }
            try {
                const metaDetailsState = await Helpers._eval('core.getState("meta_details")') as {
                    metaItem?: {
                        content?:
                            | { type?: string; content?: MetaDetails }
                            | MetaDetails;
                    };
                } | null;

                const rawContent = metaDetailsState?.metaItem?.content;
                let meta: MetaDetails | undefined;
                if (rawContent && typeof rawContent === "object") {
                    if ("type" in rawContent && (rawContent.type === "Loading" || rawContent.type === "Err")) {
                        meta = undefined;
                    } else if ("content" in rawContent && rawContent.content && typeof rawContent.content === "object") {
                        meta = rawContent.content as MetaDetails;
                    } else if ("name" in rawContent && typeof rawContent.name === "string") {
                        meta = rawContent as MetaDetails;
                    }
                }

                if (meta?.name && (!expectedId || !meta.id || meta.id === expectedId)) {
                    return meta;
                }
            } catch (err) {
                this.logger.warn(`Attempt ${attempt + 1} failed to fetch meta details: ${err}`);
            }

            await new Promise(resolve => setTimeout(resolve, TIMEOUTS.CORESTATE_RETRY_INTERVAL));
        }

        this.logger.error('Max retries exceeded for getMetaDetails');
        return null;
    }

    public static async getPlayerState(): Promise<PlayerState | null> {
        for (let attempt = 0; attempt < TIMEOUTS.CORESTATE_MAX_RETRIES; attempt++) {
            if (typeof location !== "undefined" && !location.href.includes("#/player")) {
                return null;
            }
            try {
                const playerState = await Helpers._eval('core.getState("player")') as {
                    seriesInfo?: SeriesInfo;
                    metaItem?: { content?: MetaDetails };
                    stream?: { content: { url: string; subtitles?: { url: string; lang: string }[] } };
                    nextVideo?: { deepLinks: { metaDetailsStreams: string; metaDetailsVideos: string; player: string } };
                    subtitles?: { id?: string; lang: string; url: string; addonSubtitleId?: string; origin?: string }[];
                    selected?: unknown;
                    libraryItem?: { state?: { timeOffset?: number; duration?: number } };
                };

                if (playerState?.metaItem?.content) {
                    return {
                        seriesInfoDetails: playerState?.seriesInfo ?? null,
                        metaDetails: playerState.metaItem.content,
                        stream: playerState?.stream,
                        nextVideo: playerState?.nextVideo,
                        subtitles: playerState?.subtitles,
                        selected: playerState?.selected,
                        libraryItem: playerState?.libraryItem,
                    };
                }
            } catch (err) {
                this.logger.warn(`Attempt ${attempt + 1} failed to fetch player state: ${err}`);
            }

            await new Promise(resolve => setTimeout(resolve, TIMEOUTS.CORESTATE_RETRY_INTERVAL));
        }

        this.logger.error('Max retries exceeded for getPlayerState');
        return null;
    }
}

export default PlaybackState;
