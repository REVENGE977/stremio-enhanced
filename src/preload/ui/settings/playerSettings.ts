import Helpers from "../../../utils/Helpers";
import { CLASSES } from "../../../constants";
import { mpvPlayerAPI } from "../../api/mpvPlayer";
import { alertAPI } from "../../api/alert";
import { preloadAPI } from "../../api/preload";
import { isTrustedUserEvent } from "../../utils/trustedEvents";
import { isEmbeddedMpvEnabled } from "../mpvShellBridge";
import { isPauseOnMinimizeEnabled, setPauseOnMinimizeEnabled } from "../pauseOnMinimize";
import { isThumbnailPreviewEnabled, setThumbnailPreviewEnabledState } from "../player/thumbnailPreview";
import { isChapterMarkersEnabled, setChapterMarkersEnabledState } from "../player/chapterMarkers";
import { setShaderControlsState, syncShaderSettingsUI } from "../player/shaderControls";
import { applyAudioMode, getActiveAudioMode, setAudioModeState } from "../player/audioControls";
import { AUDIO_MODE_OPTIONS, parseAudioMode } from "../../../utils/AudioMode";
import { SUBTITLE_SIZE_STEP_PRESETS, setSubtitleSizeStepState } from "../player/subtitleSizeControl";
import {
    applySubtitleFontOverrideAss,
    getSubtitleFontOverrideAssState,
    setSubtitleFontOverrideAssState,
    setSubtitleFontState,
    syncSubtitleFontSettingsUI,
} from "../player/subtitleFontControl";
import {
    getAutoPreloadPrefsState,
    setAutoPreloadPrefsState,
    syncAutoPreloadSettingsUI,
    updateAutoPreloadPrefs,
} from "../player/nextEpisodePreloader";
import {
    DEFAULT_AUTO_PRELOAD_PREFS,
    PRELOAD_AMOUNT_OPTIONS,
    PRELOAD_TRIGGER_OPTIONS,
    parseAutoPreloadMode,
    parsePreloadAmount,
} from "../../../utils/NextEpisodeMatcher";
import {
    createButton,
    createOptionRow,
    createSelectOption,
    createSubsectionTitle,
    createToggleOption,
} from "../../../components/ui-controls/uiControls";
import { getCloseVideoAction, setCloseVideoAction } from "../player/closeVideoAction";
import { createSubtitleFontOptionRow } from "./subtitleFontOption";

function formatBytes(bytes: number): string {
    if (bytes >= 1024 ** 3) return `${(bytes / (1024 ** 3)).toFixed(2)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / (1024 ** 2)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
}

function createCloseVideoOptionRow(): HTMLElement {
    return createSelectOption({
        id: "closeVideoActionSelect",
        label: "When Closing a Video",
        description: "Choose whether a torrent stops downloading when you close its video. With Stop downloading, the player also gets a button that closes the video and saves it to your download folder in the background.",
        value: getCloseVideoAction(),
        minWidth: "190px",
        options: [
            { value: "stop", label: "Stop downloading (Default)" },
            { value: "keep", label: "Keep downloading for a while" },
        ],
        onChange: (val) => setCloseVideoAction(val === "keep" ? "keep" : "stop"),
    }).row;
}

export function buildPlayerCategoryContent(category: HTMLElement): void {
    const { row: videoPlayerOption, select: videoPlayerSelect } = createSelectOption({
        id: "videoPlayerSelect",
        label: "Video Player",
        description: "Try HTML5 if playback is slow on your PC. It plays fewer formats and turns off most other Player settings (requires restart).",
        value: "mpv",
        options: [
            { value: "mpv", label: "Embedded MPV (Default)" },
            { value: "html5", label: "HTML5" },
        ],
        onChange: async (val) => {
            await mpvPlayerAPI.setVideoPlayer(val === "html5" ? "html5" : "mpv");
            await alertAPI.showAlert(
                "info",
                "Restart Required",
                "Your video player setting has been saved. Please restart Stremio Enhanced to apply the changes.",
                ["OK"]
            );
        },
    });
    category.appendChild(videoPlayerOption);

    if (!isEmbeddedMpvEnabled()) {
        const unavailableRow = createOptionRow({
            label: "Embedded MPV Unavailable",
            description: "Embedded MPV could not be loaded, so the HTML5 player is being used. Thumbnail preview, chapter markers, audio modes, Stats for Nerds, and GLSL shaders need embedded MPV.",
        });
        category.appendChild(unavailableRow);

        // Stremio Web only shows its own toggle for this setting when embedded MPV is active.
        const pauseOnMinimizeToggle = createToggleOption({
            id: "pauseonminimizeToggle",
            label: "Pause When Minimized",
            description: "Pause playback when the window is minimized or hidden to the tray, and resume it when the window is back.",
            checked: isPauseOnMinimizeEnabled(),
            onChange: (next) => {
                setPauseOnMinimizeEnabled(next).catch(() => pauseOnMinimizeToggle.setChecked(!next));
            },
        });
        category.appendChild(pauseOnMinimizeToggle.row);
        category.appendChild(createCloseVideoOptionRow());
        category.appendChild(createSubtitleFontOptionRow());

        mpvPlayerAPI.getPlayerPrefs().then((prefs) => {
            videoPlayerSelect.value = prefs.videoPlayer;
            setSubtitleFontState(prefs.subFont ?? null);
            if (prefs.videoPlayerAtLaunch === "html5") {
                unavailableRow.replaceWith(createOptionRow({
                    label: "Using the HTML5 Player",
                    description: "Thumbnail preview, chapter markers, audio modes, Stats for Nerds, and GLSL shaders need embedded MPV.",
                }));
            }
        }).catch(() => {});
        return;
    }

    category.appendChild(createSubsectionTitle("Playback & Overlay"));
    category.appendChild(createCloseVideoOptionRow());

    // Thumbnail Preview (ThumbFast) toggle
    category.appendChild(
        createToggleOption({
            id: "thumbnailpreviewToggle",
            label: "Thumbnail Preview (ThumbFast)",
            description: "Show frame preview thumbnails when hovering or scrubbing the seek bar.",
            checked: isThumbnailPreviewEnabled(),
            onChange: (next) => {
                setThumbnailPreviewEnabledState(next);
                mpvPlayerAPI.setThumbnailPreview(next).catch(() => {});
            },
        }).row
    );

    // Chapter Markers toggle
    category.appendChild(
        createToggleOption({
            id: "chaptermarkersToggle",
            label: "Chapter Markers on Seek Bar",
            description: "Show chapter ticks on the seek bar, chapter titles in tooltips, and skip chapters with Alt+Left / Alt+Right.",
            checked: isChapterMarkersEnabled(),
            onChange: (next) => {
                setChapterMarkersEnabledState(next);
                mpvPlayerAPI.setChapterMarkers(next).catch(() => {});
            },
        }).row
    );

    // Frame Interpolation (Smooth Motion) toggle
    const interpToggle = createToggleOption({
        id: "frameinterpolationToggle",
        label: "Frame Interpolation (Smooth Motion)",
        description: "Blend intermediate frames using MPV temporal interpolation (video-sync=display-resample, tscale=oversample) for smoother high-refresh playback.",
        checked: false,
        onChange: (next) => {
            mpvPlayerAPI.setFrameInterpolation(next).catch(() => {});
        },
    });
    category.appendChild(interpToggle.row);

    // Video Aspect Ratio selector
    const { row: aspectOption, select: aspectSelect } = createSelectOption({
        id: "aspectratioSelect",
        label: "Video Aspect Ratio",
        descriptionHtml: "Override the video aspect ratio or crop to fill ultrawide screens. During playback, press <b>Shift+A</b> to cycle presets live.",
        options: [
            { value: "default", label: "Default (Auto)" },
            { value: "16:9", label: "16:9" },
            { value: "16:10", label: "16:10" },
            { value: "21:9", label: "21:9 (Ultrawide)" },
            { value: "4:3", label: "4:3" },
            { value: "fill", label: "Crop to Fill" },
        ],
        onChange: (val) => {
            mpvPlayerAPI.setAspectRatio(val).catch(() => {});
        },
    });
    category.appendChild(aspectOption);

    // Audio Mode selector
    const { row: audioModeOption } = createSelectOption({
        id: "audiomodeSelect",
        label: "Audio Mode",
        descriptionHtml: "Live audio presets for late-night viewing or clearer speech. <b>Night Mode</b> compresses loud explosions and lifts quiet dialogue; <b>Dialogue Boost</b> enhances center-channel speech when downmixing 5.1/7.1 to stereo (or applies gentle dynamic normalization on stereo). Press <b>Ctrl+Shift+N</b> during playback to cycle modes.",
        value: getActiveAudioMode(),
        options: AUDIO_MODE_OPTIONS.map((opt) => ({ value: opt.id, label: opt.label })),
        onChange: (val) => {
            void applyAudioMode(parseAudioMode(val), { showOsd: false });
        },
    });
    category.appendChild(audioModeOption);

    // Subtitle Size Increment selector
    const { row: subStepOption, select: subStepSelect } = createSelectOption({
        id: "subsizestepSelect",
        label: "Subtitle Size Increment",
        descriptionHtml: "Step amount used by the <b>-</b> / <b>+</b> buttons in the player Subtitles menu (10%–400%). Click the percentage in the menu to enter any custom size.",
        value: "5",
        options: SUBTITLE_SIZE_STEP_PRESETS.map((step) => ({
            value: String(step),
            label: `${step}%${step === 5 ? " (Default)" : ""}`,
        })),
        onChange: (val) => {
            const nextStep = Number(val);
            setSubtitleSizeStepState(nextStep);
            mpvPlayerAPI.setSubSizeStep(nextStep).catch(() => {});
        },
    });
    category.appendChild(subStepOption);

    // Subtitle Font Family selector
    category.appendChild(createSubtitleFontOptionRow());

    // Override Embedded ASS Subtitle Font toggle
    category.appendChild(
        createToggleOption({
            id: "subfontOverrideAssToggle",
            label: "Override Embedded ASS Subtitle Font",
            descriptionHtml: "Apply the selected Subtitle Font to styled ASS/SSA tracks via MPV <b>FontName</b> style override while keeping all other ASS styling (colors, outlines, shadows, positioning, and effects) intact.",
            checked: getSubtitleFontOverrideAssState(),
            onChange: (next) => {
                void applySubtitleFontOverrideAss(next);
            },
        }).row
    );

    syncSubtitleFontSettingsUI();

    // Stats for Nerds & Quick Player Shortcuts reference
    category.appendChild(
        createOptionRow({
            label: "Stats for Nerds & Quick Player Shortcuts",
            descriptionHtml: "During playback, press <b>I</b> to toggle live codec/HDR/hwdec/cache telemetry, <b>Shift+A</b> to cycle aspect ratio, <b>Ctrl+Shift+N</b> to cycle audio mode, <b>Ctrl+Shift+S</b> to sync subtitles to the line just heard, or <b>Ctrl+Shift+U</b> to switch GLSL shaders live.",
        })
    );

    // Custom MPV config path
    const mpvConfigOption = document.createElement("div");
    mpvConfigOption.id = "mpvConfigLocationRow";
    mpvConfigOption.className = CLASSES.OPTION;
    mpvConfigOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Custom MPV config</div>
            <div class="enhanced-option-description">Path to custom mpv.conf file (takes effect after restarting the application).</div>
        </div>
        <div class="enhanced-option-input-group">
            <input id="mpvConfigLocationInput" type="text" class="enhanced-text-input"
                placeholder="Path to custom mpv.conf" spellcheck="false" autocomplete="off" />
        </div>
    `;
    const mpvConfigInput = mpvConfigOption.querySelector<HTMLInputElement>("#mpvConfigLocationInput")!;
    mpvConfigInput.addEventListener("change", async (e) => {
        if (!isTrustedUserEvent(e)) return;
        const { status, location } = await mpvPlayerAPI.setMpvConfigLocation(mpvConfigInput.value);
        mpvConfigInput.value = location;
        if (status === "invalid") {
            void Helpers.createToast("mpv-config-error", "File Not Found", "Enter the full path to an existing mpv.conf file, or use Browse.", "fail", 4000);
        }
    });
    mpvConfigInput.addEventListener("keydown", (e) => {
        if (!isTrustedUserEvent(e)) return;
        if (e.key === "Enter") {
            e.preventDefault();
            mpvConfigInput.blur(); // Saves it, through the native trusted change event
        }
    });
    const mpvConfigBrowseBtn = createButton({
        id: "mpvConfigLocationBrowseBtn",
        label: "Browse",
        onClick: () => {
            mpvPlayerAPI.browseMpvConfigFile().then((selected) => {
                if (selected) mpvConfigInput.value = selected;
            }).catch(() => {});
        },
    });
    mpvConfigOption.querySelector(".enhanced-option-input-group")?.appendChild(mpvConfigBrowseBtn);
    category.appendChild(mpvConfigOption);

    // Auto-Preload Next Episode subsection
    category.appendChild(createSubsectionTitle("Auto-Preload Next Episode"));

    const initialPreload = getAutoPreloadPrefsState();

    const preloadLocationOption = createOptionRow({
        id: "autoPreloadLocationRow",
        label: "Preload Location",
        description: "Checking location...",
        hidden: !(initialPreload.enabled && initialPreload.mode === "preload"),
    });
    const preloadLocationDesc = preloadLocationOption.querySelector<HTMLElement>(".enhanced-option-description")!;
    preloadLocationDesc.style.overflowWrap = "anywhere";
    const preloadLocationContent = document.createElement("div");
    preloadLocationContent.className = CLASSES.CONTENT;
    preloadLocationContent.style.flexWrap = "wrap";
    preloadLocationContent.append(
        createButton({
            id: "choosePreloadLocationBtn",
            label: "Change Folder",
            title: "Choose where preloaded episodes are saved",
            onClick: async () => {
                const { prefs, error } = await preloadAPI.chooseLocation();
                if (error) {
                    void Helpers.createToast("preload-location-error", "Can't Use This Folder", error, "fail", 4000);
                }
                if (prefs) setAutoPreloadPrefsState(prefs);
                refreshCacheLabel();
            },
        }),
        createButton({
            id: "resetPreloadLocationBtn",
            label: "Reset to Default",
            title: "Save preloaded episodes in the app's data folder",
            onClick: async () => {
                await updateAutoPreloadPrefs({ location: "" });
                refreshCacheLabel();
            },
        })
    );
    preloadLocationOption.appendChild(preloadLocationContent);

    const preloadCacheOption = document.createElement("div");
    preloadCacheOption.id = "autoPreloadCacheRow";
    preloadCacheOption.className = CLASSES.OPTION;
    preloadCacheOption.style.display = initialPreload.enabled && initialPreload.mode === "preload" ? "" : "none";
    preloadCacheOption.innerHTML = `
        <div class="enhanced-option-heading">
            <div class="enhanced-option-label">Preload Cache</div>
            <div id="autoPreloadCacheDesc" class="enhanced-option-description">Checking cached episodes...</div>
        </div>
    `;
    const preloadCacheDesc = preloadCacheOption.querySelector<HTMLElement>("#autoPreloadCacheDesc")!;
    const refreshCacheLabel = () => {
        preloadAPI.getCacheInfo().then(({ count, totalBytes, folder, available }) => {
            preloadLocationDesc.textContent = available
                ? `Preloaded episodes are saved in ${folder}`
                : `${folder} can't be used, so episodes won't be preloaded. Connect its drive, or choose the folder again.`;
            preloadCacheDesc.textContent = count === 0
                ? "No episodes currently cached (auto-cleaned after watching)."
                : `${count} ${count === 1 ? "episode" : "episodes"} cached (${formatBytes(totalBytes)}).`;
        }).catch(() => {});
    };

    const cacheContent = document.createElement("div");
    cacheContent.className = CLASSES.CONTENT;
    cacheContent.appendChild(
        createButton({
            id: "clearPreloadCacheBtn",
            label: "Clear Cache",
            title: "Clear Preload Cache",
            onClick: () => {
                preloadAPI.clearCache().then(({ removedCount, freedBytes }) => {
                    refreshCacheLabel();
                    void Helpers.createToast(
                        "preload-cache-cleared",
                        "Preload Cache Cleared",
                        removedCount > 0
                            ? `Removed ${removedCount} cached ${removedCount === 1 ? "episode" : "episodes"} (${formatBytes(freedBytes)} freed).`
                            : "Preload cache is already empty.",
                        "info",
                        3000
                    );
                }).catch(() => {});
            },
        })
    );
    preloadCacheOption.appendChild(cacheContent);

    category.appendChild(
        createToggleOption({
            id: "autoPreloadToggle",
            label: "Auto-Preload Next Episode",
            description: "Quietly download the next series episode, or just its start, in the background so it plays right away. Automatically pauses if active playback starts buffering.",
            checked: initialPreload.enabled,
            onChange: (next) => {
                void updateAutoPreloadPrefs({ enabled: next }).then(() => refreshCacheLabel());
            },
        }).row
    );

    category.appendChild(
        createSelectOption({
            id: "autoPreloadModeSelect",
            rowId: "autoPreloadModeRow",
            label: "Preload Mode",
            descriptionHtml: "<b>Preload only</b> caches the next episode for instant playback and cleans it up after you watch it. <b>Keep downloaded</b> saves it to your normal Downloads library.",
            value: initialPreload.mode,
            minWidth: "190px",
            hidden: !initialPreload.enabled,
            options: [
                { value: "preload", label: "Preload only (Auto-clean)" },
                { value: "keep", label: "Keep downloaded" },
            ],
            onChange: (val) => {
                void updateAutoPreloadPrefs({ mode: parseAutoPreloadMode(val) }).then(() => refreshCacheLabel());
            },
        }).row
    );

    category.appendChild(
        createSelectOption({
            id: "autoPreloadAmountSelect",
            rowId: "autoPreloadAmountRow",
            label: "Amount to Preload",
            description: "Less uses less data and disk space: the episode still starts right away and the rest loads while you watch. More gives slow connections and torrents extra time. The amounts are estimates.",
            value: initialPreload.amount,
            minWidth: "190px",
            hidden: !initialPreload.enabled || initialPreload.mode !== "preload",
            options: PRELOAD_AMOUNT_OPTIONS.map((opt) => ({ value: opt.id, label: opt.label })),
            onChange: (val) => {
                void updateAutoPreloadPrefs({ amount: parsePreloadAmount(val) ?? DEFAULT_AUTO_PRELOAD_PREFS.amount });
            },
        }).row
    );

    category.appendChild(
        createSelectOption({
            id: "autoPreloadTriggerSelect",
            rowId: "autoPreloadTriggerRow",
            label: "Preload Trigger Point",
            description: "Choose when to start preloading the next episode during playback (by percentage watched or minutes remaining).",
            value: initialPreload.trigger,
            minWidth: "190px",
            hidden: !initialPreload.enabled,
            options: PRELOAD_TRIGGER_OPTIONS.map((opt) => ({ value: opt.id, label: opt.label })),
            onChange: (val) => {
                void updateAutoPreloadPrefs({ trigger: val });
            },
        }).row
    );

    category.appendChild(
        createToggleOption({
            id: "autoPreloadNotifyToggle",
            rowId: "autoPreloadNotifyRow",
            label: "Notify When Next Episode Is Ready",
            description: "Show a brief toast notification once the next episode finishes preloading for instant playback.",
            checked: initialPreload.notifyReady,
            hidden: !initialPreload.enabled,
            onChange: (next) => {
                void updateAutoPreloadPrefs({ notifyReady: next });
            },
        }).row
    );

    category.appendChild(preloadLocationOption);
    category.appendChild(preloadCacheOption);
    syncAutoPreloadSettingsUI();

    preloadAPI.getPrefs().then((loaded) => {
        setAutoPreloadPrefsState(loaded);
        syncAutoPreloadSettingsUI();
        refreshCacheLabel();
    }).catch(() => {});

    // Upscaling & GLSL Shaders subsection
    category.appendChild(createSubsectionTitle("Upscaling & GLSL Shaders"));
    const shadersGrid = document.createElement("div");
    shadersGrid.id = "enhanced-shaders-grid";
    category.appendChild(shadersGrid);

    syncShaderSettingsUI();
    mpvPlayerAPI.getPlayerPrefs().then((prefs) => {
        videoPlayerSelect.value = prefs.videoPlayer;
        setThumbnailPreviewEnabledState(prefs.thumbnailPreview);
        setChapterMarkersEnabledState(prefs.chapterMarkers);
        setShaderControlsState(prefs.shaderPreset, prefs.shaderPresets);
        interpToggle.setChecked(Boolean(prefs.frameInterpolation));
        if (prefs.aspectRatio) {
            aspectSelect.value = prefs.aspectRatio;
        }
        setAudioModeState(prefs.audioMode);
        setSubtitleFontState(prefs.subFont ?? null);
        setSubtitleFontOverrideAssState(Boolean(prefs.subFontOverrideAss));
        if (typeof prefs.mpvConfigLocation === "string") {
            mpvConfigInput.value = prefs.mpvConfigLocation;
        }
        if (typeof prefs.subSizeStep === "number") {
            setSubtitleSizeStepState(prefs.subSizeStep);
            const matched = Array.from(subStepSelect.options).find(
                (opt) => Number(opt.value) === prefs.subSizeStep
            );
            if (matched) {
                subStepSelect.value = matched.value;
            } else {
                const customOpt = document.createElement("option");
                customOpt.value = String(prefs.subSizeStep);
                customOpt.textContent = `Custom (${prefs.subSizeStep}%)`;
                subStepSelect.appendChild(customOpt);
                subStepSelect.value = customOpt.value;
            }
        }
    }).catch(() => {});
}
