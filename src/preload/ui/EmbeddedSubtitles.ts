import Helpers from "../../utils/Helpers";
import { getLogger } from "../../utils/logger";

const logger = getLogger("EmbeddedSubtitles");

class EmbeddedSubtitles {
    private static extractedAlready = false;
    private static lastPlayerHref = "";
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
    }

    public static async checkWatching() {
        if (!location.href.includes('#/player')) {
            this.extractedAlready = false;
            this.lastPlayerHref = "";
            this.cleanupSession();
            return;
        }

        if (this.lastPlayerHref && this.lastPlayerHref !== location.href) {
            this.extractedAlready = false;
            this.cleanupSession();
        }
        this.lastPlayerHref = location.href;
        
        try {
            await Helpers.waitForElm('video');
        } catch {
            return;
        }
        const video = document.querySelector("video") as HTMLVideoElement;
        if (!video) return;

        if (video.dataset.enhancedSubsBound === "true") return;
        video.dataset.enhancedSubsBound = "true";
        
        video.addEventListener("loadedmetadata", async () => {
            if (this.extractedAlready) return;

            // If the video is being played by HLS.js (blob: url), HLS.js handles subtitle tracks natively.
            // Spawning a separate HLS converter on the server will destroy or starve the active playback converter.
            if (video.src && video.src.startsWith("blob:")) {
                logger.info("Video is using HLS.js stream. Subtitle tracks handled natively.");
                return;
            }

            // Brief wait for native player tracks to register before falling back to JIT extraction.
            const startedHref = location.href;
            await new Promise(r => setTimeout(r, 1500));
            if (this.extractedAlready || !location.href.includes('#/player') || location.href !== startedHref) return;
            this.extractedAlready = true;
            
            if (video.textTracks.length === 0) {
                logger.info("No native embedded subtitles found. Initializing JIT HLS Subtitle Fetcher...");
                
                Helpers.createToast(
                    "extractingAlertToast",
                    "Extracting subtitles...",
                    "Fetching embedded subtitles from server, please wait.",
                    "info"
                );

                try {
                    await this.initializeJITSubtitles(video);
                } catch (err) {
                    logger.error(`Failed to initialize JIT subtitles: ${err}`);
                }
            } else {
                logger.info("Embedded subtitles natively loaded. No need to use workaround.");
            }
        });
    }

    private static async initializeJITSubtitles(video: HTMLVideoElement) {
        const streamURL = await Helpers.getStreamURL();
        if (!streamURL) throw new Error("No stream URL available.");

        const urlObj = new URL(streamURL);
        let serverBase = "http://127.0.0.1:11470";
        if (urlObj.hostname === "127.0.0.1" || urlObj.hostname === "localhost") {
            serverBase = `${urlObj.protocol}//${urlObj.host}`;
        }
        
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

        const masterRes = await fetch(masterUrl);
        if (!masterRes.ok) throw new Error(`Master playlist returned ${masterRes.status}`);
        
        const masterText = await masterRes.text();
        const subLines = masterText.split('\n').filter(l => l.startsWith('#EXT-X-MEDIA:TYPE=SUBTITLES'));
        
        if (subLines.length === 0) {
            Helpers.createToast("noEmbeddedSubsToast", "No embedded subtitles", "No subtitle tracks found in stream.", "info");
            return;
        }

        this.cleanupSession();
        const abortController = new AbortController();
        this.activeAbortController = abortController;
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

        for (const data of subData) {
            if (!data) continue;

            const trackEl = document.createElement("track");
            trackEl.kind = "subtitles";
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

            const domTracks = Array.from(video.querySelectorAll('track'));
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

    private static getDefaultSubLang(): string {
        try {
            const profile = JSON.parse(localStorage.getItem("profile") ?? "{}");
            return profile?.settings?.subtitlesLanguage ?? "en";
        } catch {
            return "en";
        }
    }
}

export default EmbeddedSubtitles;