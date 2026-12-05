import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import https from 'https';
import http from 'http';
import * as unzipper from 'unzipper';
import { getLogger } from './logger';
import { ShaderPresetUiData } from '../interfaces/PlayerEnhancements';

const logger = getLogger('ShaderManager');

const ANIME4K_RELEASE_ZIP_URL =
    'https://github.com/bloc97/Anime4K/releases/download/v4.0.1/Anime4K_v4.0.zip';
const ANIME4K_RAW_SUBDIRS = [
    'Restore',
    'Upscale',
    'Upscale+Denoise',
    'Experimental',
    'Others',
];
const ANIME4K_RAW_BASE = 'https://raw.githubusercontent.com/bloc97/Anime4K/master/glsl';
const FSRCNNX_RELEASE_BASE = 'https://github.com/igv/FSRCNN-TensorFlow/releases/download/1.1';
const ARTCNN_RAW_BASE = 'https://raw.githubusercontent.com/Artoriuz/ArtCNN/main/GLSL';

const CAS_SHARPEN_BALANCED_GLSL = `//!DESC AMD FidelityFX CAS Sharpen (Balanced, 1:1 Native)
//!HOOK MAIN
//!BIND HOOKED

#define SHARPENING 0.55

vec4 hook() {
    vec4 center = HOOKED_tex(HOOKED_pos);
    vec3 a = HOOKED_texOff(vec2(-1.0, -1.0)).rgb;
    vec3 b = HOOKED_texOff(vec2( 0.0, -1.0)).rgb;
    vec3 c = HOOKED_texOff(vec2( 1.0, -1.0)).rgb;
    vec3 d = HOOKED_texOff(vec2(-1.0,  0.0)).rgb;
    vec3 e = center.rgb;
    vec3 f = HOOKED_texOff(vec2( 1.0,  0.0)).rgb;
    vec3 g = HOOKED_texOff(vec2(-1.0,  1.0)).rgb;
    vec3 h = HOOKED_texOff(vec2( 0.0,  1.0)).rgb;
    vec3 i = HOOKED_texOff(vec2( 1.0,  1.0)).rgb;

    vec3 mnRGB = min(min(min(d, e), min(f, b)), h);
    vec3 mnRGB2 = min(mnRGB, min(min(a, c), min(g, i)));
    mnRGB += mnRGB2;

    vec3 mxRGB = max(max(max(d, e), max(f, b)), h);
    vec3 mxRGB2 = max(mxRGB, max(max(a, c), max(g, i)));
    mxRGB += mxRGB2;

    vec3 rcpMRGB = vec3(1.0) / max(mxRGB, vec3(1e-5));
    vec3 ampRGB = clamp(min(mnRGB, 2.0 - mxRGB) * rcpMRGB, 0.0, 1.0);
    ampRGB = sqrt(ampRGB);

    float peak = 8.0 - 3.0 * SHARPENING;
    vec3 wRGB = -ampRGB / peak;
    vec3 rcpWeightRGB = vec3(1.0) / (1.0 + 4.0 * wRGB);

    vec3 sharpened = clamp(((b + d + f + h) * wRGB + e) * rcpWeightRGB, 0.0, 1.0);
    return vec4(sharpened, center.a);
}
`;

const CAS_SHARPEN_STRONG_GLSL = `//!DESC AMD FidelityFX CAS Sharpen (Strong, 1:1 Native)
//!HOOK MAIN
//!BIND HOOKED

#define SHARPENING 0.90

vec4 hook() {
    vec4 center = HOOKED_tex(HOOKED_pos);
    vec3 a = HOOKED_texOff(vec2(-1.0, -1.0)).rgb;
    vec3 b = HOOKED_texOff(vec2( 0.0, -1.0)).rgb;
    vec3 c = HOOKED_texOff(vec2( 1.0, -1.0)).rgb;
    vec3 d = HOOKED_texOff(vec2(-1.0,  0.0)).rgb;
    vec3 e = center.rgb;
    vec3 f = HOOKED_texOff(vec2( 1.0,  0.0)).rgb;
    vec3 g = HOOKED_texOff(vec2(-1.0,  1.0)).rgb;
    vec3 h = HOOKED_texOff(vec2( 0.0,  1.0)).rgb;
    vec3 i = HOOKED_texOff(vec2( 1.0,  1.0)).rgb;

    vec3 mnRGB = min(min(min(d, e), min(f, b)), h);
    vec3 mnRGB2 = min(mnRGB, min(min(a, c), min(g, i)));
    mnRGB += mnRGB2;

    vec3 mxRGB = max(max(max(d, e), max(f, b)), h);
    vec3 mxRGB2 = max(mxRGB, max(max(a, c), max(g, i)));
    mxRGB += mxRGB2;

    vec3 rcpMRGB = vec3(1.0) / max(mxRGB, vec3(1e-5));
    vec3 ampRGB = clamp(min(mnRGB, 2.0 - mxRGB) * rcpMRGB, 0.0, 1.0);
    ampRGB = sqrt(ampRGB);

    float peak = 8.0 - 3.0 * SHARPENING;
    vec3 wRGB = -ampRGB / peak;
    vec3 rcpWeightRGB = vec3(1.0) / (1.0 + 4.0 * wRGB);

    vec3 sharpened = clamp(((b + d + f + h) * wRGB + e) * rcpWeightRGB, 0.0, 1.0);
    return vec4(sharpened, center.a);
}
`;

function builtinShaderSource(file: string): string | null {
    if (file === 'CAS_Sharpen_Balanced.glsl') return CAS_SHARPEN_BALANCED_GLSL;
    if (file === 'CAS_Sharpen_Strong.glsl') return CAS_SHARPEN_STRONG_GLSL;
    return null;
}

export interface ShaderPresetDef {
    id: string;
    name: string;
    category: string;
    tier: string;
    description: string;
    files: string[];
}

export const SHADER_PRESETS: ShaderPresetDef[] = [
    {
        id: 'off',
        name: 'Off (Default)',
        category: 'Default',
        tier: 'Off',
        description: 'Disable GLSL upscaling shaders and use standard MPV scaling.',
        files: [],
    },
    {
        id: 'cas-balanced',
        name: 'AMD CAS Sharpen (Balanced)',
        category: 'Sharpening (1:1)',
        tier: 'Fast',
        description: 'Contrast-adaptive sharpening that works at 1:1 native 1080p/4K without halos.',
        files: ['CAS_Sharpen_Balanced.glsl'],
    },
    {
        id: 'cas-strong',
        name: 'AMD CAS Sharpen (Strong)',
        category: 'Sharpening (1:1)',
        tier: 'Fast',
        description: 'Stronger contrast-adaptive sharpening at 1:1 native resolution for crisp detail.',
        files: ['CAS_Sharpen_Strong.glsl'],
    },
    {
        id: 'fsrcnnx-8-cas',
        name: 'FSRCNNX x2 + CAS Sharpen',
        category: 'Sharpening (1:1)',
        tier: 'Fast',
        description: 'Upscales low-res video (>1.3x) with FSRCNNX and sharpens native 1080p/4K with AMD CAS.',
        files: ['FSRCNNX_x2_8-0-4-1.glsl', 'CAS_Sharpen_Balanced.glsl'],
    },
    {
        id: 'anime4k-a-fast',
        name: 'Anime4K Mode A (Fast)',
        category: 'Anime4K',
        tier: 'Fast',
        description: 'Optimized for most 1080p anime with compression artifacts; light GPU load.',
        files: [
            'Anime4K_Clamp_Highlights.glsl',
            'Anime4K_Restore_CNN_M.glsl',
            'Anime4K_Upscale_CNN_x2_M.glsl',
            'Anime4K_AutoDownscalePre_x2.glsl',
            'Anime4K_AutoDownscalePre_x4.glsl',
            'Anime4K_Upscale_CNN_x2_S.glsl',
        ],
    },
    {
        id: 'anime4k-a-hq',
        name: 'Anime4K Mode A (HQ)',
        category: 'Anime4K',
        tier: 'HQ',
        description: 'High-quality Mode A restoration and upscaling for mid/high-end GPUs.',
        files: [
            'Anime4K_Clamp_Highlights.glsl',
            'Anime4K_Restore_CNN_VL.glsl',
            'Anime4K_Upscale_CNN_x2_VL.glsl',
            'Anime4K_AutoDownscalePre_x2.glsl',
            'Anime4K_AutoDownscalePre_x4.glsl',
            'Anime4K_Upscale_CNN_x2_M.glsl',
        ],
    },
    {
        id: 'anime4k-b-fast',
        name: 'Anime4K Mode B (Fast)',
        category: 'Anime4K',
        tier: 'Fast',
        description: 'Softer restoration for clean/soft anime (720p/1080p) with minimal ringing.',
        files: [
            'Anime4K_Clamp_Highlights.glsl',
            'Anime4K_Restore_CNN_Soft_M.glsl',
            'Anime4K_Upscale_CNN_x2_M.glsl',
            'Anime4K_AutoDownscalePre_x2.glsl',
            'Anime4K_AutoDownscalePre_x4.glsl',
            'Anime4K_Upscale_CNN_x2_S.glsl',
        ],
    },
    {
        id: 'anime4k-b-hq',
        name: 'Anime4K Mode B (HQ)',
        category: 'Anime4K',
        tier: 'HQ',
        description: 'High-quality soft restoration for clean anime sources.',
        files: [
            'Anime4K_Clamp_Highlights.glsl',
            'Anime4K_Restore_CNN_Soft_VL.glsl',
            'Anime4K_Upscale_CNN_x2_VL.glsl',
            'Anime4K_AutoDownscalePre_x2.glsl',
            'Anime4K_AutoDownscalePre_x4.glsl',
            'Anime4K_Upscale_CNN_x2_M.glsl',
        ],
    },
    {
        id: 'anime4k-c-fast',
        name: 'Anime4K Mode C (Fast)',
        category: 'Anime4K',
        tier: 'Fast',
        description: 'Upscale + denoise chain for noisy/low-bitrate anime; fast preset.',
        files: [
            'Anime4K_Clamp_Highlights.glsl',
            'Anime4K_Upscale_Denoise_CNN_x2_M.glsl',
            'Anime4K_AutoDownscalePre_x2.glsl',
            'Anime4K_AutoDownscalePre_x4.glsl',
            'Anime4K_Upscale_CNN_x2_S.glsl',
        ],
    },
    {
        id: 'anime4k-c-hq',
        name: 'Anime4K Mode C (HQ)',
        category: 'Anime4K',
        tier: 'HQ',
        description: 'High-quality upscale + denoise chain for noisy anime sources.',
        files: [
            'Anime4K_Clamp_Highlights.glsl',
            'Anime4K_Upscale_Denoise_CNN_x2_VL.glsl',
            'Anime4K_AutoDownscalePre_x2.glsl',
            'Anime4K_AutoDownscalePre_x4.glsl',
            'Anime4K_Upscale_CNN_x2_M.glsl',
        ],
    },
    {
        id: 'fsrcnnx-8',
        name: 'FSRCNNX x2 (Fast)',
        category: 'FSRCNNX',
        tier: 'Fast',
        description: 'General-purpose 2x luma super-resolution shader (8-0-4-1, lightweight).',
        files: ['FSRCNNX_x2_8-0-4-1.glsl'],
    },
    {
        id: 'fsrcnnx-16',
        name: 'FSRCNNX x2 (HQ)',
        category: 'FSRCNNX',
        tier: 'HQ',
        description: 'Higher-accuracy 2x luma super-resolution shader (16-0-4-1) for movies & shows.',
        files: ['FSRCNNX_x2_16-0-4-1.glsl'],
    },
    {
        id: 'artcnn-c4f16',
        name: 'ArtCNN C4F16 (Fast)',
        category: 'ArtCNN',
        tier: 'Fast',
        description: 'Lightweight CNN 2x luma doubler (~12k params) ideal for laptops and handhelds.',
        files: ['ArtCNN_C4F16.glsl'],
    },
    {
        id: 'artcnn-c4f32',
        name: 'ArtCNN C4F32 (HQ)',
        category: 'ArtCNN',
        tier: 'HQ',
        description: 'Balanced high-quality CNN 2x luma doubler (~48k params).',
        files: ['ArtCNN_C4F32.glsl'],
    },
    {
        id: 'artcnn-c4f32-ds',
        name: 'ArtCNN C4F32 DS (Denoise + Sharpen)',
        category: 'ArtCNN',
        tier: 'HQ',
        description: 'ArtCNN C4F32 variant trained to simultaneously denoise and sharpen.',
        files: ['ArtCNN_C4F32_DS.glsl'],
    },
];

function isValidGlslShader(bytes: Buffer): boolean {
    if (bytes.length <= 64) return false;
    return bytes.toString('utf8').includes('//!HOOK');
}

function writeAtomicShader(dest: string, bytes: Buffer): void {
    if (!isValidGlslShader(bytes)) {
        throw new Error(`Downloaded file ${basename(dest)} is not a valid mpv GLSL shader (missing //!HOOK)`);
    }
    const tmp = `${dest}.tmp.${process.pid}`;
    writeFileSync(tmp, bytes);
    try {
        renameSync(tmp, dest);
    } catch (err) {
        try { unlinkSync(tmp); } catch { /* ignore */ }
        throw err;
    }
}

function downloadBuffer(url: string, timeoutMs = 60000, redirectsLeft = 6): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const client = url.startsWith('https:') ? https : http;
        const req = client.get(
            url,
            {
                headers: { 'User-Agent': 'Stremio-Enhanced' },
                timeout: timeoutMs,
            },
            (res) => {
                const status = res.statusCode ?? 0;
                if (status >= 300 && status < 400 && res.headers.location) {
                    res.resume();
                    if (redirectsLeft <= 0) {
                        reject(new Error(`Too many redirects for ${url}`));
                        return;
                    }
                    const nextUrl = new URL(res.headers.location, url).toString();
                    downloadBuffer(nextUrl, timeoutMs, redirectsLeft - 1).then(resolve, reject);
                    return;
                }
                if (status < 200 || status >= 300) {
                    res.resume();
                    reject(new Error(`HTTP ${status} downloading ${url}`));
                    return;
                }
                const chunks: Buffer[] = [];
                res.on('data', (chunk: Buffer) => chunks.push(chunk));
                res.on('end', () => resolve(Buffer.concat(chunks)));
                res.on('error', reject);
            }
        );
        req.on('timeout', () => {
            req.destroy(new Error(`Timed out downloading ${url}`));
        });
        req.on('error', reject);
    });
}

async function downloadAnime4kArchive(shadersDir: string): Promise<void> {
    logger.info(`Downloading Anime4K shader pack from ${ANIME4K_RELEASE_ZIP_URL}`);
    const zipBytes = await downloadBuffer(ANIME4K_RELEASE_ZIP_URL, 120000);
    const directory = await unzipper.Open.buffer(zipBytes);
    let installed = 0;

    for (const file of directory.files) {
        if (file.type === 'Directory') continue;
        if (!file.path.toLowerCase().endsWith('.glsl')) continue;
        const name = basename(file.path);
        if (!name) continue;
        const content = await file.buffer();
        try {
            writeAtomicShader(join(shadersDir, name), content);
            installed++;
        } catch {
            // Skip invalid/placeholder entries
        }
    }

    if (installed === 0) {
        throw new Error('Archive did not contain any valid .glsl shader files');
    }
    logger.info(`Installed ${installed} Anime4K shader file(s)`);
}

async function downloadSingleShader(category: string, file: string, dest: string): Promise<void> {
    const builtin = builtinShaderSource(file);
    if (builtin !== null) {
        writeAtomicShader(dest, Buffer.from(builtin, 'utf8'));
        return;
    }

    const resolvedCategory = file.startsWith('FSRCNNX_')
        ? 'FSRCNNX'
        : file.startsWith('ArtCNN_')
            ? 'ArtCNN'
            : file.startsWith('Anime4K_')
                ? 'Anime4K'
                : category;

    let urls: string[];
    if (resolvedCategory === 'Anime4K') {
        urls = ANIME4K_RAW_SUBDIRS.map((sub) => `${ANIME4K_RAW_BASE}/${sub}/${file}`);
    } else if (resolvedCategory === 'FSRCNNX') {
        urls = [`${FSRCNNX_RELEASE_BASE}/${file}`];
    } else if (resolvedCategory === 'ArtCNN') {
        urls = [`${ARTCNN_RAW_BASE}/${file}`];
    } else {
        throw new Error(`Unsupported shader category: ${resolvedCategory}`);
    }

    let lastErr = 'No download URLs available';
    for (const url of urls) {
        try {
            logger.info(`Downloading ${file} from ${url}`);
            const bytes = await downloadBuffer(url, 60000);
            writeAtomicShader(dest, bytes);
            return;
        } catch (err) {
            lastErr = err instanceof Error ? err.message : String(err);
        }
    }

    throw new Error(`Failed to download ${file}: ${lastErr}`);
}

export class ShaderManager {
    private static shadersDir(baseDir: string): string {
        return join(baseDir, 'shaders');
    }

    public static findPreset(id: string): ShaderPresetDef | undefined {
        return SHADER_PRESETS.find((p) => p.id === id);
    }

    public static isPresetInstalled(baseDir: string, preset: ShaderPresetDef): boolean {
        const dir = this.shadersDir(baseDir);
        return preset.files.every((file) => existsSync(join(dir, file)));
    }

    public static resolvePresetPaths(baseDir: string, presetId: string): string[] {
        if (presetId === 'off') return [];
        const preset = this.findPreset(presetId);
        if (!preset) return [];
        const dir = this.shadersDir(baseDir);
        const paths = preset.files.map((f) => join(dir, f));
        return paths.every((p) => existsSync(p)) ? paths : [];
    }

    public static getUiPresets(baseDir: string): ShaderPresetUiData[] {
        return SHADER_PRESETS.map((p) => ({
            id: p.id,
            name: p.name,
            category: p.category,
            tier: p.tier,
            description: p.description,
            installed: this.isPresetInstalled(baseDir, p),
            fileCount: p.files.length,
        }));
    }

    public static async ensurePresetDownloaded(baseDir: string, presetId: string): Promise<string[]> {
        const preset = this.findPreset(presetId);
        if (!preset) {
            throw new Error(`Unknown shader preset: ${presetId}`);
        }
        if (preset.id === 'off' || preset.files.length === 0) {
            return [];
        }

        const dir = this.shadersDir(baseDir);
        if (!existsSync(dir)) {
            mkdirSync(dir, { recursive: true });
        }

        const missing = preset.files.filter((f) => !existsSync(join(dir, f)));
        if (missing.length === 0) {
            return this.resolvePresetPaths(baseDir, preset.id);
        }

        if (preset.category === 'Anime4K') {
            try {
                await downloadAnime4kArchive(dir);
            } catch (err) {
                logger.warn(`Anime4K archive download failed, falling back to per-file fetch: ${err}`);
            }
        }

        for (const file of preset.files) {
            const dest = join(dir, file);
            if (existsSync(dest)) continue;
            await downloadSingleShader(preset.category, file, dest);
        }

        const resolved = this.resolvePresetPaths(baseDir, preset.id);
        if (resolved.length !== preset.files.length) {
            throw new Error('Some shader files failed to install cleanly');
        }
        return resolved;
    }

    /**
     * Parses mpv's `glsl-shaders` property string across Windows (`;`) and Unix (`:`)
     * into displayable file basenames.
     */
    public static parseActiveShaderList(raw: unknown): string[] {
        if (Array.isArray(raw)) {
            return raw
                .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
                .map((p) => basename(p.trim()));
        }
        if (typeof raw !== 'string') return [];
        const trimmed = raw.trim();
        if (!trimmed) return [];

        try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
                return parsed
                    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
                    .map((p) => basename(p.trim()));
            }
        } catch {
            // Plain path-list string
        }

        const sep = process.platform === 'win32' ? ';' : ':';
        return trimmed
            .split(sep)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((p) => basename(p));
    }

    public static readShaderJsonConfig(path: string): Record<string, any> {
        if (!existsSync(path)) return {};
        try {
            return JSON.parse(readFileSync(path, 'utf8'));
        } catch {
            return {};
        }
    }
}
