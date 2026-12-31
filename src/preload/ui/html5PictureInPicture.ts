import { webFrame } from "electron";

/**
 * Makes Stremio Web's picture-in-picture button work with the HTML5 player. Stremio Web prefers
 * Document Picture-in-Picture, which Chromium offers but Electron can't open a window for. Without it,
 * Stremio Web uses the video's own picture-in-picture window, which also shows the subtitles.
 */
export function setupHtml5PictureInPicture(): void {
    webFrame.executeJavaScript(`
        delete window.documentPictureInPicture;
        true;
    `).catch(() => {});
}
