export type AudioMode = 'off' | 'night' | 'dialogue';

export interface AudioModeOption {
    id: AudioMode;
    label: string;
    shortLabel: string;
    description: string;
}

export interface AudioModeFilterPlan {
    /** Complete mpv `af` filter entry prefixed with our unique label, or null when Off. */
    filterSpec: string | null;
    /** True when the filter uses a layout-specific surround-to-stereo `pan` downmix. */
    isSurroundDownmix: boolean;
    /** Short status label describing active processing (e.g. "5.1 → Stereo", "Dynamic Norm"). */
    detail: string | null;
}

export interface AudioModeChangeResult {
    mode: AudioMode;
    detail: string | null;
}

export const AUDIO_MODE_FILTER_LABEL = 'se_audio_mode';

export const AUDIO_MODE_OPTIONS: readonly AudioModeOption[] = [
    {
        id: 'off',
        label: 'Off (Default)',
        shortLabel: 'Off',
        description: 'Untouched original audio (preserves any custom mpv.conf audio filters).',
    },
    {
        id: 'night',
        label: 'Night Mode',
        shortLabel: 'Night Mode',
        description: 'Compresses dynamic range so loud explosions are quieter and whispers are easier to hear.',
    },
    {
        id: 'dialogue',
        label: 'Dialogue Boost',
        shortLabel: 'Dialogue Boost',
        description: 'Boosts center-channel speech when downmixing surround audio (5.1/7.1) to stereo, or applies gentle dynamic normalization on stereo sources.',
    },
] as const;

const AUDIO_MODE_CYCLE: readonly AudioMode[] = ['off', 'night', 'dialogue'];

// Night Mode: tame sudden loud peaks first with fast smooth compression, then lift quiet dialogue
// without amplifying near-silence (threshold=0.01 ~ -40 dBFS) or adding noticeable seek latency.
const NIGHT_MODE_GRAPH =
    'acompressor=threshold=0.08:ratio=4:attack=15:release=250:makeup=1.5,' +
    'dynaudnorm=framelen=150:gausssize=11:peak=0.75:maxgain=6:compress=5:threshold=0.01:coupling=1:correctdc=1';

// Dialogue Boost fallback for stereo/mono/non-center layouts (or while stream layout is unknown):
// subtle vocal presence lift + gentle dynamic normalization so stereo audio never breaks or drops.
const DIALOGUE_STEREO_GRAPH =
    'equalizer=f=2500:t=q:w=1.2:g=2.5,' +
    'dynaudnorm=framelen=150:gausssize=11:peak=0.8:maxgain=4:compress=3:threshold=0.01:coupling=1:correctdc=1';

// Post-pan clarity & gentle normalization for surround-to-stereo Dialogue Boost.
const DIALOGUE_SURROUND_POST_GRAPH =
    'equalizer=f=2500:t=q:w=1.2:g=1.5,' +
    'dynaudnorm=framelen=150:gausssize=11:peak=0.8:maxgain=4:compress=3:threshold=0.01:coupling=1:correctdc=1';

// Standard FFmpeg / mpv named channel layouts mapped to FFmpeg `pan` channel tokens.
const NAMED_LAYOUT_CHANNELS: Record<string, readonly string[]> = {
    'mono': ['FC'],
    'stereo': ['FL', 'FR'],
    'downmix': ['FL', 'FR'],
    '2.1': ['FL', 'FR', 'LFE'],
    '3.0': ['FL', 'FR', 'FC'],
    '3.0(back)': ['FL', 'FR', 'BC'],
    '3.1': ['FL', 'FR', 'FC', 'LFE'],
    '4.0': ['FL', 'FR', 'FC', 'BC'],
    'quad': ['FL', 'FR', 'BL', 'BR'],
    'quad(side)': ['FL', 'FR', 'SL', 'SR'],
    '4.1': ['FL', 'FR', 'FC', 'LFE', 'BC'],
    '5.0': ['FL', 'FR', 'FC', 'BL', 'BR'],
    '5.0(side)': ['FL', 'FR', 'FC', 'SL', 'SR'],
    '5.1': ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR'],
    '5.1(side)': ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR'],
    '6.0': ['FL', 'FR', 'FC', 'BC', 'SL', 'SR'],
    '6.0(front)': ['FL', 'FR', 'FLC', 'FRC', 'SL', 'SR'],
    'hexagonal': ['FL', 'FR', 'FC', 'BL', 'BR', 'BC'],
    '6.1': ['FL', 'FR', 'FC', 'LFE', 'BC', 'SL', 'SR'],
    '6.1(back)': ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'BC'],
    '6.1(front)': ['FL', 'FR', 'LFE', 'FLC', 'FRC', 'SL', 'SR'],
    '7.0': ['FL', 'FR', 'FC', 'BL', 'BR', 'SL', 'SR'],
    '7.0(front)': ['FL', 'FR', 'FC', 'FLC', 'FRC', 'SL', 'SR'],
    '7.1': ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'SL', 'SR'],
    '7.1(wide)': ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'FLC', 'FRC'],
    '7.1(wide-side)': ['FL', 'FR', 'FC', 'LFE', 'FLC', 'FRC', 'SL', 'SR'],
    '7.1(top)': ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'TFL', 'TFR'],
    'octagonal': ['FL', 'FR', 'FC', 'BL', 'BR', 'BC', 'SL', 'SR'],
};

// Maps mpv/FFmpeg individual channel token names (lowercase) to canonical FFmpeg `pan` names.
const TOKEN_TO_FFMPEG_CHANNEL: Record<string, string> = {
    fl: 'FL',
    fr: 'FR',
    fc: 'FC',
    lfe: 'LFE',
    bl: 'BL',
    br: 'BR',
    flc: 'FLC',
    frc: 'FRC',
    bc: 'BC',
    sl: 'SL',
    sr: 'SR',
    sdl: 'SL',
    sdr: 'SR',
    tc: 'TC',
    tfl: 'TFL',
    tfc: 'TFC',
    tfr: 'TFR',
    tbl: 'TBL',
    tbc: 'TBC',
    tbr: 'TBR',
    dl: 'DL',
    dr: 'DR',
    wl: 'WL',
    wr: 'WR',
    lfe2: 'LFE2',
};

export function parseAudioMode(raw: unknown): AudioMode {
    if (typeof raw !== 'string') return 'off';
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'night' || normalized === 'dialogue' || normalized === 'off') {
        return normalized;
    }
    return 'off';
}

export function getNextAudioMode(current: AudioMode): AudioMode {
    const idx = AUDIO_MODE_CYCLE.indexOf(current);
    return AUDIO_MODE_CYCLE[(idx + 1) % AUDIO_MODE_CYCLE.length];
}

export function getAudioModeLabel(mode: AudioMode): string {
    const found = AUDIO_MODE_OPTIONS.find((opt) => opt.id === mode);
    return found ? found.label : 'Off (Default)';
}

export function getAudioModeShortLabel(mode: AudioMode): string {
    const found = AUDIO_MODE_OPTIONS.find((opt) => opt.id === mode);
    return found ? found.shortLabel : 'Off';
}

function parseLayoutString(rawLayout: unknown): string[] | null {
    if (typeof rawLayout !== 'string') return null;
    const trimmed = rawLayout.trim().toLowerCase();
    if (!trimmed) return null;

    const named = NAMED_LAYOUT_CHANNELS[trimmed];
    if (named) return [...named];

    // Handle mpv hyphen-separated channel maps (e.g. "fl-fr-fc-lfe-sl-sr") or FFmpeg "+" lists
    const sep = trimmed.includes('-') ? '-' : trimmed.includes('+') ? '+' : null;
    if (!sep) return null;

    const parts = trimmed.split(sep).map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) return null;

    const mapped: string[] = [];
    for (const part of parts) {
        const ch = TOKEN_TO_FFMPEG_CHANNEL[part];
        if (!ch) return null;
        if (!mapped.includes(ch)) {
            mapped.push(ch);
        }
    }
    return mapped.length > 0 ? mapped : null;
}

export function resolveChannelLayoutTokens(
    audioParams: Record<string, unknown> | null | undefined
): string[] | null {
    if (!audioParams || typeof audioParams !== 'object') return null;

    const fromChannels = parseLayoutString(audioParams.channels);
    if (fromChannels) return fromChannels;

    const fromHr = parseLayoutString(audioParams['hr-channels']);
    if (fromHr) return fromHr;

    return null;
}

function getLayoutDisplayName(audioParams: Record<string, unknown>): string {
    const hr = typeof audioParams['hr-channels'] === 'string' ? audioParams['hr-channels'].trim() : '';
    if (hr) return hr;
    const ch = typeof audioParams.channels === 'string' ? audioParams.channels.trim() : '';
    if (ch) return ch;
    const count = Number(audioParams['channel-count']);
    if (Number.isFinite(count) && count > 0) return `${Math.round(count)}ch`;
    return 'Surround';
}

/**
 * Builds an FFmpeg `pan=stereo|FL<...|FR<...` filter graph using ONLY channels present
 * in the decoded stream so center-channel dialogue is boosted cleanly without clipping
 * or failing on layouts that omit back/side/LFE channels.
 */
function buildDialoguePanFilter(channels: readonly string[]): string | null {
    const present = new Set(channels);
    if (present.size < 3 || !present.has('FC') || !present.has('FL') || !present.has('FR')) {
        return null;
    }

    const leftTerms: string[] = ['1.2*FC', '0.75*FL'];
    const rightTerms: string[] = ['1.2*FC', '0.75*FR'];

    if (present.has('FLC')) leftTerms.push('0.4*FLC');
    if (present.has('FRC')) rightTerms.push('0.4*FRC');

    const hasBack = present.has('BL') && present.has('BR');
    const hasSide = present.has('SL') && present.has('SR');
    if (hasBack && hasSide) {
        // 7.0 / 7.1 / octagonal: split surround weight across back + side channels
        leftTerms.push('0.3*BL', '0.3*SL');
        rightTerms.push('0.3*BR', '0.3*SR');
    } else if (hasSide) {
        leftTerms.push('0.45*SL');
        rightTerms.push('0.45*SR');
    } else if (hasBack) {
        leftTerms.push('0.45*BL');
        rightTerms.push('0.45*BR');
    }

    if (present.has('BC')) {
        leftTerms.push('0.25*BC');
        rightTerms.push('0.25*BC');
    }

    if (present.has('TFL')) leftTerms.push('0.25*TFL');
    if (present.has('TFR')) rightTerms.push('0.25*TFR');
    if (present.has('TBL')) leftTerms.push('0.2*TBL');
    if (present.has('TBR')) rightTerms.push('0.2*TBR');

    if (present.has('LFE')) {
        leftTerms.push('0.15*LFE');
        rightTerms.push('0.15*LFE');
    }

    return `pan=stereo|FL<${leftTerms.join('+')}|FR<${rightTerms.join('+')}`;
}

function wrapLabeledLavfi(graph: string): string {
    return `@${AUDIO_MODE_FILTER_LABEL}:lavfi=[${graph}]`;
}

export function buildAudioModeFilterPlan(
    mode: AudioMode,
    audioParams?: Record<string, unknown> | null
): AudioModeFilterPlan {
    if (mode === 'off') {
        return {
            filterSpec: null,
            isSurroundDownmix: false,
            detail: null,
        };
    }

    // Never force lavfi DSP filters onto compressed S/PDIF passthrough bitstreams.
    const rawFormat = audioParams && typeof audioParams.format === 'string'
        ? audioParams.format.trim().toLowerCase()
        : '';
    if (rawFormat.startsWith('spdif')) {
        return {
            filterSpec: null,
            isSurroundDownmix: false,
            detail: 'Passthrough active',
        };
    }

    if (mode === 'night') {
        return {
            filterSpec: wrapLabeledLavfi(NIGHT_MODE_GRAPH),
            isSurroundDownmix: false,
            detail: 'Dynamic Range Compression',
        };
    }

    // Dialogue Boost: downmix surround with center-channel boost when FC+FL+FR are present,
    // otherwise safely apply vocal clarity + gentle dynamic normalization.
    if (audioParams && typeof audioParams === 'object') {
        const channelCount = Number(audioParams['channel-count']);
        const tokens = resolveChannelLayoutTokens(audioParams);
        if (tokens && (!Number.isFinite(channelCount) || channelCount >= 3)) {
            const panFilter = buildDialoguePanFilter(tokens);
            if (panFilter) {
                return {
                    filterSpec: wrapLabeledLavfi(`${panFilter},${DIALOGUE_SURROUND_POST_GRAPH}`),
                    isSurroundDownmix: true,
                    detail: `${getLayoutDisplayName(audioParams)} → Stereo`,
                };
            }
        }
    }

    return {
        filterSpec: wrapLabeledLavfi(DIALOGUE_STEREO_GRAPH),
        isSurroundDownmix: false,
        detail: audioParams ? 'Dynamic Norm' : null,
    };
}
