import { CLASSES } from "../../../constants";
import { mpvPlayerAPI } from "../../api/mpvPlayer";
import { isEmbeddedMpvEnabled } from "../mpvShellBridge";
import { isThumbnailPreviewEnabled, setThumbnailPreviewEnabledState } from "../player/thumbnailPreview";
import { isChapterMarkersEnabled, setChapterMarkersEnabledState } from "../player/chapterMarkers";
import { setShaderControlsState, syncShaderSettingsUI } from "../player/shaderControls";
import { SUBTITLE_SIZE_STEP_PRESETS, setSubtitleSizeStepState } from "../player/subtitleSizeControl";
import {
    createButton,
    createOptionRow,
    createSelectOption,
    createSubsectionTitle,
    createToggleOption,
} from "../../../components/ui-controls/uiControls";

export function buildPlayerCategoryContent(category: HTMLElement): void {
    if (!isEmbeddedMpvEnabled()) {
        category.appendChild(
            createOptionRow({
                label: "Embedded MPV Unavailable",
                description: "Thumbnail preview, chapter markers, Stats for Nerds, and GLSL shaders require the embedded libmpv player.",
            })
        );
        return;
    }

    category.appendChild(createSubsectionTitle("Playback & Overlay"));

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

    // Stats for Nerds & Quick Player Shortcuts reference
    category.appendChild(
        createOptionRow({
            label: "Stats for Nerds & Quick Player Shortcuts",
            descriptionHtml: "During playback, press <b>I</b> to toggle live codec/HDR/hwdec/cache telemetry, <b>Shift+A</b> to cycle aspect ratio, or <b>Ctrl+Shift+U</b> to switch GLSL shaders live.",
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
    const commitMpvConfigPath = () => {
        const value = mpvConfigInput.value.trim();
        mpvConfigInput.value = value;
        mpvPlayerAPI.setMpvConfigLocation(value).catch(() => {});
    };
    mpvConfigInput.addEventListener("change", commitMpvConfigPath);
    mpvConfigInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            commitMpvConfigPath();
            mpvConfigInput.blur();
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

    // Upscaling & GLSL Shaders subsection
    category.appendChild(createSubsectionTitle("Upscaling & GLSL Shaders"));
    const shadersGrid = document.createElement("div");
    shadersGrid.id = "enhanced-shaders-grid";
    category.appendChild(shadersGrid);

    syncShaderSettingsUI();
    mpvPlayerAPI.getPlayerPrefs().then((prefs) => {
        setThumbnailPreviewEnabledState(prefs.thumbnailPreview);
        setChapterMarkersEnabledState(prefs.chapterMarkers);
        setShaderControlsState(prefs.shaderPreset, prefs.shaderPresets);
        interpToggle.setChecked(Boolean(prefs.frameInterpolation));
        if (prefs.aspectRatio) {
            aspectSelect.value = prefs.aspectRatio;
        }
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
