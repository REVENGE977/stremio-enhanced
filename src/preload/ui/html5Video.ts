/** Stremio Web's own <video> on the player page, when the HTML5 player is in use. */
export function getHtml5Video(): HTMLVideoElement | null {
    if (!location.hash.startsWith("#/player")) return null;
    return document.querySelector<HTMLVideoElement>('[class*="player-container"] video')
        ?? document.querySelector("video");
}

/** True if the video is playing, or still loading and about to start by itself. */
export function isHtml5VideoPlaying(video: HTMLVideoElement): boolean {
    // "paused" stays true while loading, until autoplay kicks in.
    return !video.paused || (video.autoplay && video.played.length === 0);
}
