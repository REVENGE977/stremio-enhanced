/** What a download is, as given by the plugin that started it. */
export interface DownloadMeta {
    videoId: string;      // stream id: "tt0903747:1:2" for an episode, "tt0111161" for a movie
    metaId: string;       // "tt0903747"
    type: string;         // "series" | "movie" | ...
    name: string;         // series or movie name
    season?: number | null;
    episode?: number | null;
    title?: string | null; // episode title
    poster?: string | null;
    version?: string | null;    // the stream's name and file name, to tell versions of a video apart
    playerLink?: string | null; // Stremio's address for playing the same stream (#/player/...)
}

export interface LibraryEntry extends DownloadMeta {
    path: string;
    size: number;
    token: string;
    completedAt: string;
    source?: StreamSource | null; // the stream it was downloaded from; missing in older entries
}

export interface LibraryItem extends LibraryEntry {
    playUrl: string;
}

/** A stream and the title it belongs to, as read from Stremio Web. */
export interface StreamContext {
    infoHash?: string | null;
    fileIdx?: number | null;
    sources?: string[] | null;
    url?: string | null;
    filename?: string | null;
    streamName?: string | null;
    /** The addon needs its own request headers, which only the streaming server can add. */
    needsProxy?: boolean;
    downloadLink?: string | null;
    streamingLink?: string | null;
    serverUrls?: (string | null | undefined)[];
    videoId?: string | null;
    metaId?: string | null;
    type?: string | null;
    name?: string | null;
    poster?: string | null;
    season?: number | null;
    episode?: number | null;
    episodeTitle?: string | null;
    /** Stremio's address for playing this stream (#/player/...). */
    playerLink?: string | null;
}

/** A torrent on a streaming server. */
export interface TorrentRef {
    infoHash: string;
    serverUrl: string;
}

/** Where a video comes from: a link, or a file in a torrent. */
export interface StreamSource {
    url?: string | null;
    infoHash?: string | null;
    fileIdx?: number | null;
}

export type DownloadState = "queued" | "preparing" | "progressing" | "paused" | "completed" | "failed" | "cancelled";

/** What to download, as given by the plugin. Torrents are fetched through Stremio's streaming server. */
export interface DownloadSource {
    url?: string | null;
    infoHash?: string | null;
    fileIdx?: number | null;
    sources?: string[] | null;
    filename?: string | null;
}

export interface DownloadRequest {
    id: string;
    name: string;
    source: DownloadSource;
    relativePath: string;        // folder/name, without extension
    folder?: string | null;      // custom base folder; default downloads folder when empty
    serverUrl?: string | null;   // streaming server, for torrents
    meta?: DownloadMeta | null;  // recorded in the library when finished
    isPreload?: boolean;
    preloadMode?: "preload" | "keep";
    skipLibraryAdd?: boolean;
    minFreeHeadroomBytes?: number;
    /** Only download about this much of the start. For preloads that aren't kept. */
    partial?: { seconds: number; durationSec: number | null } | null;
    /** Save as "name (2)" instead of replacing a file that already exists. */
    keepExisting?: boolean;
}

/** The parts of a video that are on disk. */
export interface DownloadedParts {
    fullSize: number;
    headPath: string;
    headBytes: number;
    tailPath: string | null;
    tailStart: number | null;
}

/** A download in the queue. */
export interface DownloadJob extends DownloadRequest {
    state: DownloadState;
    received: number;
    total: number | null;
    error?: string;
    userPaused?: boolean;        // paused in the download manager, so only the user can resume it
    url?: string | null;         // resolved http URL
    target?: string | null;      // resolved file path, with extension
    sessionResolved?: boolean;   // non-persisted: ensures torrent /create runs once per session after restart
    rangeRestartCount?: number;  // non-persisted: guards against infinite non-Range 200 OK restart loops
    fullSize?: number | null;    // non-persisted: size of the whole file, once the server told it
    canSeek?: boolean;           // non-persisted: whether the server can send any part of the file
    parts?: DownloadedParts;     // non-persisted: set when a partial download is finished
}

export interface DownloadProgress {
    id: string;
    name: string;
    state: DownloadState;
    received: number;
    total: number | null;
    path: string | null;
    error?: string;
    metaId: string | null;
    season: number | null;
    videoId?: string | null;
    isPreload?: boolean;
    preloadMode?: "preload" | "keep";
    sourceUrl?: string | null;
    infoHash?: string | null;
    fileIdx?: number | null;
    meta?: DownloadMeta | null;
    parts?: DownloadedParts;
}

/** What the queue file keeps about a job on top of its request. */
export type SavedJob = DownloadRequest & Pick<DownloadJob, "url" | "target" | "userPaused" | "error"> & { failed?: boolean };

export interface ImportCandidate {
    path: string;
    size: number;
    type: "series" | "movie";
    name: string;             // series or movie name, from the folder/file names
    season: number | null;
    episode: number | null;
}

/** The stream a menu belongs to, and whether Stremio's own downloads can be used for it. */
export interface MenuContext extends StreamContext {
    nativeDownloads: boolean;
}

export type DownloadMarkState = "downloading" | "paused" | "downloaded";

/** Shown next to a stream that is downloading or was downloaded. */
export interface DownloadMark {
    key: string;
    videoId: string | null;
    state: DownloadMarkState;
    percent: number;
}

/** An unfinished download on the Downloads page. */
export interface ActiveDownloadRow {
    el: HTMLElement;
    status: HTMLElement;
    bar: HTMLElement;
    fill: HTMLElement;
    actions: HTMLElement;
    state: DownloadProgress["state"] | null;
    sample: { time: number; received: number } | null;
    speed: number | null;
}

/** What the Downloads page currently shows. */
export interface DownloadsView {
    root: HTMLElement;
    active: HTMLElement;
    activeEmpty: HTMLElement;
    saved: HTMLElement;
    rows: Map<string, ActiveDownloadRow>;
}
