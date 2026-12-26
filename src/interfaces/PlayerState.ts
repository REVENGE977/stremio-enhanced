import SeriesInfo from "./SeriesInfo";
import MetaDetails from "./MetaDetails";

interface PlayerState {
    seriesInfoDetails: SeriesInfo | null;
    metaDetails: MetaDetails;
    stream?: { content: { url: string; subtitles?: { url: string; lang: string }[] } };
    nextVideo?: { deepLinks: { metaDetailsStreams: string; metaDetailsVideos: string; player: string } };
    subtitles?: { id?: string; lang: string; url: string; addonSubtitleId?: string; origin?: string }[];
    selected?: unknown;
    libraryItem?: { state?: { timeOffset?: number; duration?: number } };
}

export default PlayerState;
