import { existsSync, realpathSync } from 'fs';
import { isAbsolute, relative, resolve, sep } from 'path';

export type MpvPrimitive = string | number | boolean;

export type MpvCommandValidationResult =
    | { ok: true; name: string; args: string[] }
    | { ok: false; reason: string };

export type MpvPropertyValidationResult =
    | { ok: true; name: string; value: MpvPrimitive }
    | { ok: false; reason: string };

export type ShaderListValidationResult =
    | { ok: true; paths: string[] }
    | { ok: false; reason: string };

export interface MpvCommandValidationOptions {
    loadfileHasIndexArg?: boolean;
}

const ALLOWED_MPV_COMMANDS = new Set([
    'loadfile',
    'stop',
    'seek',
    'sub-add',
    'sub-remove',
    'sub-reload',
    'frame-step',
    'frame-back-step',
    'change-list',
]);

const ALLOWED_MEDIA_PROTOCOLS = new Set([
    'http:',
    'https:',
    'rtsp:',
    'rtsps:',
    'rtmp:',
    'rtmps:',
    'rtp:',
    'udp:',
    'mms:',
    'mmsh:',
    'mmst:',
    'ftp:',
    'ftps:',
    'ipfs:',
]);

const ALLOWED_SUBTITLE_PROTOCOLS = new Set([
    'http:',
    'https:',
]);

const ALLOWED_SEEK_FLAGS = new Set([
    'relative',
    'absolute',
    'absolute-percent',
    'relative-percent',
    'keyframes',
    'exact',
]);

const ALLOWED_SUB_ADD_FLAGS = new Set([
    'select',
    'auto',
    'cached',
]);

const ALLOWED_CHANGE_LIST_OPS = new Set([
    'set',
    'append',
    'pre',
    'clr',
    'remove',
    'toggle',
]);

const BOOL_SET_PROPERTIES = new Set([
    'pause',
    'mute',
    'keepaspect',
    'osc',
    'sub-visibility',
    'secondary-sub-visibility',
    'sub-ass-force-margins',
    'sub-bold',
]);

// Security-sensitive input options that Stremio Web may explicitly disable,
// but untrusted callers must never re-enable.
const DISABLE_ONLY_BOOL_PROPERTIES = new Set([
    'input-default-bindings',
    'input-vo-keyboard',
]);

const TRACK_ID_SET_PROPERTIES = new Set([
    'aid',
    'vid',
    'sid',
    'secondary-sid',
]);

const NUMERIC_SET_BOUNDS: Record<string, { min: number; max: number }> = {
    'time-pos': { min: 0, max: Number.MAX_SAFE_INTEGER },
    'volume': { min: 0, max: 200 },
    'speed': { min: 0.01, max: 100 },
    'audio-delay': { min: -60, max: 60 },
    'sub-delay': { min: -600, max: 600 },
    'secondary-sub-delay': { min: -600, max: 600 },
    'sub-scale': { min: 0.05, max: 10 },
    'sub-pos': { min: 0, max: 150 },
    'secondary-sub-pos': { min: 0, max: 150 },
    'sub-font-size': { min: 1, max: 200 },
    'panscan': { min: 0, max: 1 },
    'brightness': { min: -100, max: 100 },
    'contrast': { min: -100, max: 100 },
    'saturation': { min: -100, max: 100 },
    'gamma': { min: -100, max: 100 },
    'hue': { min: -100, max: 100 },
    'video-zoom': { min: -5, max: 5 },
};

const COLOR_SET_PROPERTIES = new Set([
    'sub-color',
    'sub-back-color',
    'sub-border-color',
    'sub-shadow-color',
]);

const SUB_ASS_OVERRIDE_PROPERTIES = new Set([
    'sub-ass-override',
    'secondary-sub-ass-override',
]);

const ALLOWED_SUB_ASS_OVERRIDE_VALUES = new Set([
    'no',
    'yes',
    'force',
    'scale',
    'strip',
]);

const ALLOWED_HWDEC_VALUES = new Set([
    'no',
    'auto',
    'auto-safe',
    'auto-copy',
    'yes',
    'vaapi',
    'vaapi-copy',
    'd3d11va',
    'd3d11va-copy',
    'nvdec',
    'nvdec-copy',
    'videotoolbox',
    'videotoolbox-copy',
    'vulkan',
    'vulkan-copy',
    'mediacodec',
    'mediacodec-copy',
    'vaapi,vaapi-copy,auto-copy',
    'vaapi,nvdec,vaapi-copy,nvdec-copy,auto-copy',
]);

const ALLOWED_VIDEO_ROTATE_VALUES = new Set(['no', '0', '90', '180', '270']);

const SPECIAL_SET_PROPERTIES = new Set([
    'hwdec',
    'sub-font',
    'video-aspect-override',
    'video-rotate',
    'glsl-shaders',
]);

const ALLOWED_SET_PROPERTIES = new Set<string>([
    ...BOOL_SET_PROPERTIES,
    ...DISABLE_ONLY_BOOL_PROPERTIES,
    ...TRACK_ID_SET_PROPERTIES,
    ...Object.keys(NUMERIC_SET_BOUNDS),
    ...COLOR_SET_PROPERTIES,
    ...SUB_ASS_OVERRIDE_PROPERTIES,
    ...SPECIAL_SET_PROPERTIES,
]);

const ALLOWED_READ_ONLY_PROPERTIES = new Set<string>([
    'path',
    'duration',
    'file-size',
    'time-remaining',
    'percent-pos',
    'buffering',
    'seeking',
    'eof-reached',
    'paused-for-cache',
    'core-idle',
    'idle-active',
    'cache-buffering-state',
    'demuxer-cache-time',
    'demuxer-cache-duration',
    'cache-speed',
    'track-list',
    'chapter-list',
    'chapter',
    'chapters',
    'video-params',
    'video-params/primaries',
    'video-params/gamma',
    'video-params/colormatrix',
    'video-params/sig-peak',
    'video-params/pixelformat',
    'video-params/w',
    'video-params/h',
    'video-params/aspect',
    'audio-params',
    'audio-params/hr-channels',
    'audio-params/channels',
    'audio-params/samplerate',
    'metadata',
    'media-title',
    'mpv-version',
    'ffmpeg-version',
    'sub-text',
    'secondary-sub-text',
    'video-codec',
    'video-format',
    'width',
    'height',
    'dwidth',
    'dheight',
    'osd-width',
    'osd-height',
    'container-fps',
    'estimated-vf-fps',
    'display-fps',
    'hwdec-current',
    'video-bitrate',
    'audio-codec-name',
    'audio-bitrate',
    'frame-drop-count',
    'decoder-frame-drop-count',
    'mistimed-frame-count',
    'avsync',
    'vo-configured',
]);

const ALLOWED_READ_PROPERTIES = new Set<string>([
    ...ALLOWED_SET_PROPERTIES,
    ...ALLOWED_READ_ONLY_PROPERTIES,
]);

const MAX_URL_LENGTH = 8192;
const MAX_ARG_LENGTH = 1024;

function hasControlChars(str: string): boolean {
    return /[\0\r\n]/.test(str);
}

function isSafeStartOption(option: string): boolean {
    if (!/^start=\+\d+(?:\.\d+)?$/.test(option)) return false;
    const num = Number(option.slice('start=+'.length));
    return Number.isFinite(num) && num >= 0;
}

function isPositiveIntegerString(value: string): boolean {
    return /^[1-9]\d*$/.test(value);
}

function isAllowedUrl(rawUrl: string, allowedProtocols: Set<string>): boolean {
    if (!rawUrl || rawUrl.length > MAX_URL_LENGTH || hasControlChars(rawUrl)) {
        return false;
    }
    try {
        const parsed = new URL(rawUrl);
        return allowedProtocols.has(parsed.protocol.toLowerCase());
    } catch {
        return false;
    }
}

function isPathStrictlyInsideDir(candidatePath: string, baseDir: string): boolean {
    const rel = relative(baseDir, candidatePath);
    if (!rel) return false;
    if (rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../') || rel.startsWith('..\\')) {
        return false;
    }
    return !isAbsolute(rel);
}

function parseBoolValue(value: unknown): boolean | null {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
        if (value === 'yes' || value === 'true') return true;
        if (value === 'no' || value === 'false') return false;
    }
    return null;
}

function parseFiniteNumber(value: unknown): number | null {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return null;
        const num = Number(trimmed);
        return Number.isFinite(num) ? num : null;
    }
    return null;
}

export function isAllowedMpvCommandName(rawName: unknown): boolean {
    return typeof rawName === 'string' && ALLOWED_MPV_COMMANDS.has(rawName);
}

export function isAllowedMpvSetPropertyName(rawName: unknown): boolean {
    return typeof rawName === 'string' && ALLOWED_SET_PROPERTIES.has(rawName);
}

export function isAllowedMpvReadProperty(rawName: unknown): boolean {
    return typeof rawName === 'string' && ALLOWED_READ_PROPERTIES.has(rawName);
}

/**
 * Determines whether the loaded libmpv expects mpv 0.38+'s `index` argument
 * before `options` in `loadfile <url> [<flags> [<index> [<options>]]]`.
 *
 * Prefers inspecting libmpv's `command-list` descriptor for `loadfile` and
 * falls back to parsing `mpv-version` (defaulting to `true` if unknown).
 */
export function supportsLoadfileIndexArg(commandList: unknown, mpvVersion: unknown): boolean {
    let parsedCommands: unknown = commandList;
    if (typeof parsedCommands === 'string') {
        try {
            parsedCommands = JSON.parse(parsedCommands);
        } catch {
            parsedCommands = null;
        }
    }

    if (Array.isArray(parsedCommands)) {
        const loadfileCmd = parsedCommands.find(
            (entry): entry is { name: string; args?: unknown } =>
                Boolean(entry && typeof entry === 'object' && (entry as Record<string, unknown>).name === 'loadfile')
        );
        if (loadfileCmd && Array.isArray(loadfileCmd.args)) {
            return loadfileCmd.args.some(
                (arg) => Boolean(arg && typeof arg === 'object' && (arg as Record<string, unknown>).name === 'index')
            );
        }
    }

    if (typeof mpvVersion === 'string') {
        const match = mpvVersion.match(/\bv?(\d+)\.(\d+)(?:\.(\d+))?\b/);
        if (match) {
            const major = Number(match[1]);
            const minor = Number(match[2]);
            if (Number.isFinite(major) && Number.isFinite(minor)) {
                return major > 0 || minor >= 38;
            }
        }
    }

    return true;
}

export function validateShaderPathList(rawList: string, shadersDir: string): ShaderListValidationResult {
    if (!shadersDir) {
        return { ok: false, reason: 'shaders directory is not configured' };
    }
    if (hasControlChars(rawList)) {
        return { ok: false, reason: 'shader list contains control characters' };
    }

    const listSep = process.platform === 'win32' ? ';' : ':';
    const entries = rawList
        .split(listSep)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);

    if (entries.length === 0) {
        return { ok: false, reason: 'shader list is empty' };
    }

    const resolvedShadersDir = resolve(shadersDir);
    if (!existsSync(resolvedShadersDir)) {
        return { ok: false, reason: 'shaders directory does not exist' };
    }

    let realShadersDir: string;
    try {
        realShadersDir = realpathSync(resolvedShadersDir);
    } catch {
        return { ok: false, reason: 'failed to resolve shaders directory' };
    }

    const validatedPaths: string[] = [];
    for (const entry of entries) {
        if (entry.startsWith('~') || hasControlChars(entry)) {
            return { ok: false, reason: `invalid shader path '${entry}'` };
        }
        if (!entry.toLowerCase().endsWith('.glsl')) {
            return { ok: false, reason: `shader path must end with .glsl: '${entry}'` };
        }

        const resolvedCandidate = resolve(resolvedShadersDir, entry);
        if (!isPathStrictlyInsideDir(resolvedCandidate, resolvedShadersDir)) {
            return { ok: false, reason: `shader path escapes shaders directory: '${entry}'` };
        }
        if (!existsSync(resolvedCandidate)) {
            return { ok: false, reason: `shader file does not exist: '${entry}'` };
        }

        let realCandidate: string;
        try {
            realCandidate = realpathSync(resolvedCandidate);
        } catch {
            return { ok: false, reason: `failed to resolve shader file: '${entry}'` };
        }
        if (!isPathStrictlyInsideDir(realCandidate, realShadersDir)) {
            return { ok: false, reason: `shader symlink escapes shaders directory: '${entry}'` };
        }

        validatedPaths.push(realCandidate);
    }

    return { ok: true, paths: validatedPaths };
}

export function validateMpvCommand(
    rawName: unknown,
    rawArgs: unknown[],
    shadersDir: string,
    options?: MpvCommandValidationOptions
): MpvCommandValidationResult {
    const loadfileHasIndexArg = options?.loadfileHasIndexArg ?? true;
    if (typeof rawName !== 'string' || !ALLOWED_MPV_COMMANDS.has(rawName)) {
        return { ok: false, reason: `command '${String(rawName)}' is not allowlisted` };
    }

    const args: string[] = [];
    for (const arg of rawArgs) {
        if (typeof arg !== 'string' && typeof arg !== 'number' && typeof arg !== 'boolean') {
            return { ok: false, reason: `invalid argument type for command '${rawName}'` };
        }
        args.push(String(arg));
    }

    switch (rawName) {
        case 'stop': {
            if (args.length !== 0) {
                return { ok: false, reason: 'stop does not accept arguments' };
            }
            return { ok: true, name: 'stop', args: [] };
        }

        case 'frame-step':
        case 'frame-back-step': {
            if (args.length !== 0) {
                return { ok: false, reason: `${rawName} does not accept arguments` };
            }
            return { ok: true, name: rawName, args: [] };
        }

        case 'loadfile': {
            if (args.length < 1 || args.length > 4) {
                return { ok: false, reason: 'loadfile has invalid argument count' };
            }
            const url = args[0];
            if (!isAllowedUrl(url, ALLOWED_MEDIA_PROTOCOLS)) {
                return { ok: false, reason: 'loadfile URL protocol is not allowed' };
            }
            if (args.length === 1) {
                return { ok: true, name: 'loadfile', args: [url] };
            }
            if (args.length === 2 && args[1] === 'replace') {
                return { ok: true, name: 'loadfile', args: [url, 'replace'] };
            }
            // mpv 0.38+ added an optional `index` parameter before `options` in `loadfile`:
            // normalize between 3-arg `[url, 'replace', start=+X]` (mpv < 0.38)
            // and 4-arg `[url, 'replace', '-1', start=+X]` (mpv >= 0.38) based on the loaded libmpv.
            if (args.length === 3 && args[1] === 'replace' && isSafeStartOption(args[2])) {
                return {
                    ok: true,
                    name: 'loadfile',
                    args: loadfileHasIndexArg
                        ? [url, 'replace', '-1', args[2]]
                        : [url, 'replace', args[2]],
                };
            }
            if (args.length === 4 && args[1] === 'replace' && args[2] === '-1' && isSafeStartOption(args[3])) {
                return {
                    ok: true,
                    name: 'loadfile',
                    args: loadfileHasIndexArg
                        ? [url, 'replace', '-1', args[3]]
                        : [url, 'replace', args[3]],
                };
            }
            return { ok: false, reason: 'loadfile arguments or options are not allowed' };
        }

        case 'seek': {
            if (args.length < 1 || args.length > 2) {
                return { ok: false, reason: 'seek has invalid argument count' };
            }
            const target = parseFiniteNumber(args[0]);
            if (target === null) {
                return { ok: false, reason: 'seek target must be a finite number' };
            }
            if (args.length === 1) {
                return { ok: true, name: 'seek', args: [String(target)] };
            }
            const flagParts = args[1].split('+');
            if (flagParts.length === 0 || !flagParts.every((part) => ALLOWED_SEEK_FLAGS.has(part))) {
                return { ok: false, reason: `seek flags '${args[1]}' are not allowed` };
            }
            return { ok: true, name: 'seek', args: [String(target), args[1]] };
        }

        case 'sub-add': {
            if (args.length < 1 || args.length > 4) {
                return { ok: false, reason: 'sub-add has invalid argument count' };
            }
            const url = args[0];
            if (!isAllowedUrl(url, ALLOWED_SUBTITLE_PROTOCOLS)) {
                return { ok: false, reason: 'sub-add URL protocol is not allowed' };
            }
            if (args.length >= 2 && !ALLOWED_SUB_ADD_FLAGS.has(args[1])) {
                return { ok: false, reason: `sub-add flags '${args[1]}' are not allowed` };
            }
            for (let i = 2; i < args.length; i++) {
                if (args[i].length > MAX_ARG_LENGTH || hasControlChars(args[i])) {
                    return { ok: false, reason: 'sub-add metadata contains invalid characters' };
                }
            }
            return { ok: true, name: 'sub-add', args };
        }

        case 'sub-remove':
        case 'sub-reload': {
            if (args.length === 0) {
                return { ok: true, name: rawName, args: [] };
            }
            if (args.length === 1 && isPositiveIntegerString(args[0])) {
                return { ok: true, name: rawName, args: [args[0]] };
            }
            return { ok: false, reason: `${rawName} requires a positive integer track ID` };
        }

        case 'change-list': {
            if (args.length < 2 || args.length > 3) {
                return { ok: false, reason: 'change-list has invalid argument count' };
            }
            const [propName, op, value = ''] = args;
            if (propName !== 'glsl-shaders') {
                return { ok: false, reason: `change-list on '${propName}' is not allowed` };
            }
            if (!ALLOWED_CHANGE_LIST_OPS.has(op)) {
                return { ok: false, reason: `change-list operation '${op}' is not allowed` };
            }
            if (op === 'clr') {
                if (value !== '') {
                    return { ok: false, reason: 'change-list clr does not accept a non-empty value' };
                }
                return { ok: true, name: 'change-list', args: ['glsl-shaders', 'clr', ''] };
            }
            if (op === 'set' && value === '') {
                return { ok: true, name: 'change-list', args: ['glsl-shaders', 'set', ''] };
            }
            const shaderCheck = validateShaderPathList(value, shadersDir);
            if (!shaderCheck.ok) {
                return shaderCheck;
            }
            const listSep = process.platform === 'win32' ? ';' : ':';
            return {
                ok: true,
                name: 'change-list',
                args: ['glsl-shaders', op, shaderCheck.paths.join(listSep)],
            };
        }

        default:
            return { ok: false, reason: `command '${rawName}' is not allowlisted` };
    }
}

export function validateMpvSetProperty(
    rawName: unknown,
    rawValue: unknown,
    shadersDir: string
): MpvPropertyValidationResult {
    if (typeof rawName !== 'string' || !ALLOWED_SET_PROPERTIES.has(rawName)) {
        return { ok: false, reason: `property '${String(rawName)}' is not allowlisted` };
    }

    if (BOOL_SET_PROPERTIES.has(rawName)) {
        const parsed = parseBoolValue(rawValue);
        if (parsed === null) {
            return { ok: false, reason: `property '${rawName}' requires a boolean value` };
        }
        return { ok: true, name: rawName, value: parsed };
    }

    if (DISABLE_ONLY_BOOL_PROPERTIES.has(rawName)) {
        const parsed = parseBoolValue(rawValue);
        if (parsed !== false) {
            return { ok: false, reason: `property '${rawName}' may only be disabled` };
        }
        return { ok: true, name: rawName, value: false };
    }

    if (TRACK_ID_SET_PROPERTIES.has(rawName)) {
        if (rawValue === false || rawValue === 'no' || rawValue === 'auto') {
            return { ok: true, name: rawName, value: rawValue === false ? 'no' : rawValue };
        }
        if (typeof rawValue === 'number' && Number.isInteger(rawValue) && rawValue > 0) {
            return { ok: true, name: rawName, value: rawValue };
        }
        if (typeof rawValue === 'string' && isPositiveIntegerString(rawValue)) {
            return { ok: true, name: rawName, value: rawValue };
        }
        return { ok: false, reason: `property '${rawName}' requires a positive track ID, 'auto', or 'no'` };
    }

    const bounds = NUMERIC_SET_BOUNDS[rawName];
    if (bounds) {
        const num = parseFiniteNumber(rawValue);
        if (num === null || num < bounds.min || num > bounds.max) {
            return { ok: false, reason: `property '${rawName}' value out of range` };
        }
        return { ok: true, name: rawName, value: num };
    }

    if (COLOR_SET_PROPERTIES.has(rawName)) {
        if (
            typeof rawValue !== 'string' ||
            !/^(#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?|[a-zA-Z]{1,32}|[0-9.]+(\/[0-9.]+){2,3})$/.test(rawValue)
        ) {
            return { ok: false, reason: `property '${rawName}' has invalid color value` };
        }
        return { ok: true, name: rawName, value: rawValue };
    }

    if (SUB_ASS_OVERRIDE_PROPERTIES.has(rawName)) {
        if (typeof rawValue !== 'string' || !ALLOWED_SUB_ASS_OVERRIDE_VALUES.has(rawValue)) {
            return { ok: false, reason: `property '${rawName}' has invalid override mode` };
        }
        return { ok: true, name: rawName, value: rawValue };
    }

    switch (rawName) {
        case 'hwdec': {
            if (typeof rawValue !== 'string' || !ALLOWED_HWDEC_VALUES.has(rawValue)) {
                return { ok: false, reason: `hwdec value '${String(rawValue)}' is not allowed` };
            }
            return { ok: true, name: 'hwdec', value: rawValue };
        }

        case 'sub-font': {
            if (
                typeof rawValue !== 'string' ||
                rawValue.length === 0 ||
                rawValue.length > 128 ||
                !/^[a-zA-Z0-9 _\-.,+()]+$/.test(rawValue)
            ) {
                return { ok: false, reason: 'sub-font has invalid characters' };
            }
            return { ok: true, name: 'sub-font', value: rawValue };
        }

        case 'video-aspect-override': {
            const strVal = typeof rawValue === 'number' && Number.isFinite(rawValue)
                ? String(rawValue)
                : typeof rawValue === 'string'
                    ? rawValue.trim()
                    : '';
            if (strVal === '-1' || strVal === 'no' || /^\d{1,3}:\d{1,3}$/.test(strVal)) {
                return { ok: true, name: 'video-aspect-override', value: strVal };
            }
            const num = parseFiniteNumber(strVal);
            if (num !== null && num > 0 && num <= 10) {
                return { ok: true, name: 'video-aspect-override', value: strVal };
            }
            return { ok: false, reason: 'video-aspect-override has invalid value' };
        }

        case 'video-rotate': {
            const strVal = typeof rawValue === 'number' && Number.isFinite(rawValue)
                ? String(rawValue)
                : typeof rawValue === 'string'
                    ? rawValue.trim()
                    : '';
            if (!ALLOWED_VIDEO_ROTATE_VALUES.has(strVal)) {
                return { ok: false, reason: 'video-rotate must be no, 0, 90, 180, or 270' };
            }
            return { ok: true, name: 'video-rotate', value: strVal };
        }

        case 'glsl-shaders': {
            if (typeof rawValue !== 'string') {
                return { ok: false, reason: 'glsl-shaders must be a string' };
            }
            if (rawValue === '') {
                return { ok: true, name: 'glsl-shaders', value: '' };
            }
            const shaderCheck = validateShaderPathList(rawValue, shadersDir);
            if (!shaderCheck.ok) {
                return shaderCheck;
            }
            const listSep = process.platform === 'win32' ? ';' : ':';
            return { ok: true, name: 'glsl-shaders', value: shaderCheck.paths.join(listSep) };
        }

        default:
            return { ok: false, reason: `property '${rawName}' is not allowlisted` };
    }
}
