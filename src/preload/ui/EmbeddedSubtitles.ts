import Helpers from "../../utils/Helpers";
import { getLogger } from "../../utils/logger";

const logger = getLogger("EmbeddedSubtitles");

class EmbeddedSubtitles {
    private static activeBlobUrl: string | null = null;
    private static activeAbortController: AbortController | null = null;

    private static cleanupSession(): void {
        if (this.activeAbortController) {
            this.activeAbortController.abort();
            this.activeAbortController = null;
        }
        if (this.activeBlobUrl) {
            URL.revokeObjectURL(this.activeBlobUrl);
            this.activeBlobUrl = null;
        }
        // Stremio Web keeps the same <video> element between episodes, so drop our tracks with the session.
        document.querySelectorAll("track[data-enhanced-embedded]").forEach((track) => track.remove());
    }

    /** Drops the current session's tracks and requests. Call when the player closes or changes stream. */
    public static reset(): void {
        this.cleanupSession();
    }

    /** Call when the player's <video> has loaded a new source. */
    public static async handleMetadata(video: HTMLVideoElement): Promise<void> {
        this.cleanupSession();

        // If the video is being played by HLS.js (blob: url), HLS.js handles subtitle tracks natively.
        // Spawning a separate HLS converter on the server will destroy or starve the active playback converter.
        const source = video.currentSrc;
        if (source.startsWith("blob:")) {
            logger.info("Video is using HLS.js stream. Subtitle tracks handled natively.");
            return;
        }

        // Brief wait for native player tracks to register before falling back to JIT extraction.
        await new Promise(r => setTimeout(r, 1500));
        if (!video.isConnected || video.currentSrc !== source) return;

        // Subtitles added by a plugin don't say anything about the ones in the stream.
        const pluginTracks = video.querySelectorAll("track[data-enhanced-plugin]").length;
        if (video.textTracks.length > pluginTracks) {
            logger.info("Embedded subtitles natively loaded. No need to use workaround.");
            return;
        }

        const serverBase = await this.getServerBase();
        if (await this.hasNoEmbeddedSubtitles(serverBase, source)) return;
        if (!video.isConnected || video.currentSrc !== source) return;

        logger.info("No native embedded subtitles found. Initializing JIT HLS Subtitle Fetcher...");
        Helpers.createToast(
            "extractingAlertToast",
            "Extracting subtitles...",
            "Fetching embedded subtitles from server, please wait.",
            "info"
        );

        try {
            await this.initializeJITSubtitles(video, serverBase);
        } catch (err) {
            if ((err as Error)?.name === "AbortError") return;
            logger.error(`Failed to initialize JIT subtitles: ${err}`);
        }
    }

    private static async initializeJITSubtitles(video: HTMLVideoElement, serverBase: string) {
        const streamURL = video.currentSrc;
        if (!/^https?:/i.test(streamURL)) throw new Error("No stream URL available.");

        const hlsId = "enhanced_subs_" + Math.random().toString(36).substring(2, 10);
        const queryParams = new URLSearchParams();
        queryParams.append("mediaURL", streamURL);
        queryParams.append("maxAudioChannels", "2");
        ['h264', 'h265', 'hevc', 'vp9', 'av1'].forEach(c => queryParams.append('videoCodecs', c));
        ['aac', 'mp3', 'opus'].forEach(c => queryParams.append('audioCodecs', c));
        ['vtt', 'srt', 'ass', 'ssa'].forEach(c => queryParams.append('subtitleCodecs', c));

        const masterUrl = streamURL.includes('.m3u8') 
            ? streamURL 
            : `${serverBase}/hlsv2/${hlsId}/master.m3u8?${queryParams.toString()}`;

        const abortController = new AbortController();
        this.activeAbortController = abortController;

        const masterRes = await fetch(masterUrl, { signal: abortController.signal });
        if (!masterRes.ok) throw new Error(`Master playlist returned ${masterRes.status}`);
        
        const masterText = await masterRes.text();
        const subLines = masterText.split('\n').filter(l => l.startsWith('#EXT-X-MEDIA:TYPE=SUBTITLES'));
        
        if (subLines.length === 0) {
            Helpers.createToast("noEmbeddedSubsToast", "No embedded subtitles", "No subtitle tracks found in stream.", "info");
            return;
        }

        let tracksAdded = 0;
        const dummyBlobUrl = URL.createObjectURL(new Blob(["WEBVTT\n\n"], { type: "text/vtt" }));
        this.activeBlobUrl = dummyBlobUrl;
        
        const fragment = document.createDocumentFragment();
        let isFullyInitialized = false;

        const subData = await Promise.all(subLines.map(async (subLine, index) => {
            const uriMatch = subLine.match(/URI="([^"]+)"/);
            const langMatch = subLine.match(/LANGUAGE="([^"]+)"/);
            const nameMatch = subLine.match(/NAME="([^"]+)"/);
            
            if (!uriMatch) return null;

            const subPlaylistUrl = new URL(uriMatch[1], masterUrl).toString();
            const subPlaylistRes = await fetch(subPlaylistUrl, { signal: abortController.signal }).catch(() => null);
            if (!subPlaylistRes || !subPlaylistRes.ok) return null;

            const lines = (await subPlaylistRes.text()).split('\n');
            const segments: { url: string, start: number, end: number, fetched: boolean }[] = [];
            let currentTime = 0;
            
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].startsWith('#EXTINF:') && i + 1 < lines.length) {
                    const duration = parseFloat(lines[i].split(':')[1].split(',')[0]);
                    const segmentUri = lines[i + 1].trim();
                    if (!segmentUri || !Number.isFinite(duration)) continue;
                    
                    segments.push({
                        url: new URL(segmentUri, subPlaylistUrl).toString(),
                        start: currentTime,
                        end: currentTime + duration,
                        fetched: false
                    });
                    currentTime += duration;
                }
            }
            return { index, langMatch, nameMatch, segments };
        }));

        if (abortController.signal.aborted) return;

        for (const data of subData) {
            if (!data) continue;

            const trackEl = document.createElement("track");
            trackEl.kind = "subtitles";
            trackEl.dataset.enhancedEmbedded = "true";
            trackEl.label = data.nameMatch ? data.nameMatch[1] : "Embedded";
            trackEl.srclang = data.langMatch ? data.langMatch[1] : "en";
            trackEl.src = dummyBlobUrl; 
            
            if (tracksAdded === 0) {
                trackEl.default = true; // Wakes up Stremio UI to add the subs to the subtitles menu
            }

            fragment.appendChild(trackEl);
            tracksAdded++;
            
            setTimeout(() => {
                const track = trackEl.track;
                if (!track) return;
                
                let isFetching = false;
                
                video.addEventListener('timeupdate', async () => {
                    if (!isFullyInitialized) return;
                    if (track.mode !== 'showing') return; 
                    if (isFetching) return; 

                    const lookaheadTime = video.currentTime + 10; 
                    const neededSegments = data.segments.filter(seg => 
                        !seg.fetched && 
                        seg.start <= lookaheadTime && 
                        seg.end >= video.currentTime - 2
                    );

                    if (neededSegments.length > 0) {
                        isFetching = true;

                        const segmentPromises = neededSegments.map(async (seg) => {
                            if (seg.start > video.currentTime + 20 || seg.end < video.currentTime - 5) return;

                            seg.fetched = true; 
                            
                            try {
                                const res = await fetch(seg.url, { signal: abortController.signal });
                                if (!res.ok) throw new Error(`Server ${res.status}`);
                                const vttText = await res.text();
                                this.injectVttCues(vttText, track);
                            } catch (err) {
                                if ((err as Error)?.name === 'AbortError') return;
                                logger.error(`Segment at ${seg.start} failed ${err}`);
                                setTimeout(() => { seg.fetched = false; }, 2000);
                            }
                        });

                        await Promise.all(segmentPromises);
                        isFetching = false;
                    }
                }, { signal: abortController.signal });
            }, 50);
        }

        video.appendChild(fragment);

        setTimeout(() => {
            let defaultSubLang = this.getDefaultSubLang();
            let targetTrack: TextTrack | null = null;

            const domTracks = Array.from(video.querySelectorAll<HTMLTrackElement>('track[data-enhanced-embedded]'));
            for (const t of domTracks) {
                if (t.track && t.srclang === defaultSubLang) {
                    targetTrack = t.track;
                    break; 
                }
            }

            if (targetTrack) {
                for (let i = 0; i < video.textTracks.length; i++) {
                    const track = video.textTracks[i];
                    
                    if (track === targetTrack) {
                        track.mode = 'showing';
                    } else {
                        track.mode = 'disabled';
                    }
                }
            } else {
                // Nothing in the preferred language: leave the tracks in the menu, but off.
                for (const t of domTracks) {
                    if (t.track) t.track.mode = 'disabled';
                }
            }

            isFullyInitialized = true; 
        }, 250);

        logger.info("Initialized JIT subtitle fetcher with " + tracksAdded + " tracks added.");

        Helpers.createToast(
            "embeddedSubsToast", 
            "Subtitles ready", 
            `Loaded ${tracksAdded} embedded subtitle tracks via workaround.`, 
            "success"
        );
    }

    private static injectVttCues(vttText: string, track: TextTrack) {
        const blocks = vttText.split(/\n\s*\n/);
        
        for (const block of blocks) {
            const lines = block.trim().split('\n');
            if (lines[0].includes('WEBVTT')) continue;

            const timeLineIndex = lines.findIndex(l => l.includes('-->'));
            if (timeLineIndex === -1) continue;

            const timeLine = lines[timeLineIndex];
            const [startStr, rawEndStr] = timeLine.split('-->');
            if (!startStr || !rawEndStr) continue;
            const endStr = rawEndStr.trim().split(/\s+/)[0];
            
            const startTime = this.parseVttTime(startStr);
            const endTime = this.parseVttTime(endStr);
            if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime) continue;
            let text = lines.slice(timeLineIndex + 1).join('\n');
            
            // Strip ASS/SSA override tags (e.g., {\an8}, {\c&H0000FF&})
            // which ffmpeg might leave in when converting ASS to VTT
            text = text.replace(/\{.*?\}/g, '');

            try {
                track.addCue(new VTTCue(startTime, endTime, text));
            } catch (e) {
                // Ignore overlap cue errors
            }
        }
    }

    private static parseVttTime(timeStr: string): number {
        const parts = timeStr.trim().split(':');
        let seconds = 0;
        if (parts.length === 3) {
            seconds = parseInt(parts[0]) * 3600 + parseInt(parts[1]) * 60 + parseFloat(parts[2]);
        } else if (parts.length === 2) {
            seconds = parseInt(parts[0]) * 60 + parseFloat(parts[1]);
        }
        return seconds;
    }

    /**
     * True only when the server read the file and found no subtitle streams, which is the usual reason
     * Stremio Web shows none. If the probe fails we can't tell, so extraction is still attempted.
     */
    private static async hasNoEmbeddedSubtitles(serverBase: string, mediaURL: string): Promise<boolean> {
        try {
            const res = await fetch(`${serverBase}/hlsv2/probe?${new URLSearchParams({ mediaURL })}`);
            if (!res.ok) return false;
            const probe = await res.json();
            return Array.isArray(probe?.streams)
                && !probe.streams.some((stream: { track?: string }) => stream?.track === "subtitle");
        } catch {
            return false;
        }
    }

    /** Streaming server chosen in Stremio's settings (not necessarily the host the video comes from). */
    private static async getServerBase(): Promise<string> {
        const url = await Helpers._eval(
            `Promise.resolve(core.getState("streaming_server")).then((s) => (s && s.selected && s.selected.transportUrl) || null)`
        );
        return typeof url === "string" ? url.replace(/\/+$/, "") : "http://127.0.0.1:11470";
    }

    /** Preferred subtitle language as an ISO 639-2 code, or null when the user turned subtitles off. */
    private static getDefaultSubLang(): string | null {
        try {
            const settings = JSON.parse(localStorage.getItem("profile") ?? "{}")?.settings;
            return settings?.subtitlesLanguage === undefined ? "eng" : settings.subtitlesLanguage;
        } catch {
            return "eng";
        }
    }
}

export default EmbeddedSubtitles;