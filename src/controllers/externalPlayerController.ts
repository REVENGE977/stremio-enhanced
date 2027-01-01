import * as net from 'net';
import * as crypto from 'crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { basename, join, resolve } from 'path';
import { execFile, spawn } from 'child_process';
import { getLogger } from '../utils/logger';
import { IPC_CHANNELS } from '../constants';
import { app, dialog, ipcMain, BrowserWindow, shell } from 'electron';
import { VALID_EXTERNAL_PLAYERS, type ExternalPlayer, type SetPlayerPathResult } from '../interfaces/ExternalPlayerTypes';
import { closedTorrentController } from './closedTorrentController';
import TrustedPaths, { isNetworkPath, isPresentablePath } from '../utils/TrustedPaths';
import {
    buildVlcSubtitleArgs,
    cleanupExternalSubtitlesDir,
    downloadSubtitlesForExternalPlayer,
} from '../utils/ExternalSubtitleDownloader';

const logger = getLogger("ExternalPlayerController");

// Common socket paths per platform (scoped per PID on Unix to avoid multi-user/instance collisions)
const MPV_SOCKET = process.platform === 'win32'
    ? `\\\\.\\pipe\\stremio-enhanced-mpvsocket-${process.pid}`
    : `/tmp/stremio-enhanced-mpvsocket-${process.pid}`;
const MAX_M3U_BYTES = 64 * 1024;

type LaunchablePlayer = Exclude<ExternalPlayer, 'disabled'>;

// Common install paths per platform
const PLAYER_PATHS: Record<string, Record<LaunchablePlayer, string[]>> = {
    win32: {
        vlc: ['C:\\Program Files\\VideoLAN\\VLC\\vlc.exe', 'C:\\Program Files (x86)\\VideoLAN\\VLC\\vlc.exe'],
        mpv: ['C:\\Program Files\\mpv\\mpv.exe', 'C:\\Program Files (x86)\\mpv\\mpv.exe'],
        potplayer: [
            'C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe',
            'C:\\Program Files (x86)\\DAUM\\PotPlayer\\PotPlayerMini.exe',
            'C:\\Program Files\\DAUM\\PotPlayer\\PotPlayer64.exe',
            'C:\\Program Files (x86)\\DAUM\\PotPlayer\\PotPlayer.exe',
        ],
    },
    darwin: {
        vlc: ['/Applications/VLC.app/Contents/MacOS/VLC'],
        mpv: ['/Applications/mpv.app/Contents/MacOS/mpv', '/usr/local/bin/mpv', '/opt/homebrew/bin/mpv'],
        potplayer: [],
    },
    linux: {
        vlc: ['/usr/bin/vlc'],
        mpv: ['/usr/bin/mpv'],
        potplayer: [],
    },
};

interface PlayerStatus {
    position: number;
    duration?: number;
    state: 'playing' | 'paused' | 'stopped';
}

interface ActiveSession {
    player: LaunchablePlayer;
    streamUrl: string;
    launchedAt: number;
    watchLaterDir: string;
    subtitleTempDir: string | null;
    vlcHttpPort: number | null;
    vlcHttpPassword: string | null;
    lastPosition: number | null;
    lastDuration: number | null;
}

const M3U_DATA_URI_PREFIX = 'data:application/octet-stream;charset=utf-8;base64,';

let pollInterval: ReturnType<typeof setInterval> | null = null;
let pollStartTimer: ReturnType<typeof setTimeout> | null = null;
let activeChild: ReturnType<typeof spawn> | null = null;
let activeSession: ActiveSession | null = null;
let launchSequence = 0;

function resolveExecutablePath(rawPath: string): string {
    if (process.platform !== 'darwin') return rawPath;
    try {
        if (rawPath.toLowerCase().endsWith('.app') && existsSync(rawPath) && statSync(rawPath).isDirectory()) {
            const macOsDir = join(rawPath, 'Contents', 'MacOS');
            if (existsSync(macOsDir) && statSync(macOsDir).isDirectory()) {
                const appBase = basename(rawPath, '.app').toLowerCase();
                const entries = readdirSync(macOsDir).filter((name) => {
                    try {
                        return statSync(join(macOsDir, name)).isFile();
                    } catch {
                        return false;
                    }
                });
                const preferred = entries.find((name) => name.toLowerCase() === appBase) ?? entries[0];
                if (preferred) {
                    return join(macOsDir, preferred);
                }
            }
        }
    } catch {
        // Fall back to rawPath if inspection fails
    }
    return rawPath;
}

const ALLOWED_STREAM_PROTOCOLS = new Set([
    'http:', 'https:', 'rtsp:', 'rtsps:', 'rtmp:', 'rtmps:', 'rtp:', 'udp:',
    'mms:', 'mmsh:', 'mmst:', 'ftp:', 'ftps:', 'ipfs:',
]);
const ALLOWED_SUBTITLE_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:', 'stremio:', 'magnet:']);
const ALLOWED_PLAYER_BINARIES = /^(vlc|mpv|potplayer(mini)?(64)?)(\.(exe|com|appimage))?$/i;

function sanitizeCustomPlayerPath(rawPath: string): string {
    const trimmed = rawPath.trim();
    if (
        trimmed.length >= 2 &&
        ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
            (trimmed.startsWith("'") && trimmed.endsWith("'")))
    ) {
        return trimmed.slice(1, -1).trim();
    }
    return trimmed;
}

function isValidUrlWithProtocols(rawUrl: unknown, protocols: Set<string>): rawUrl is string {
    if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false;
    if (/[\0\r\n]/.test(rawUrl) || rawUrl.startsWith('-')) return false;
    try {
        const parsed = new URL(rawUrl);
        return protocols.has(parsed.protocol.toLowerCase());
    } catch {
        return false;
    }
}

export function isSafeExternalUrl(rawUrl: unknown): rawUrl is string {
    if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false;
    if (rawUrl.startsWith(M3U_DATA_URI_PREFIX)) return true;
    return isValidUrlWithProtocols(rawUrl, ALLOWED_EXTERNAL_PROTOCOLS);
}

function isValidCustomPlayerPath(rawPath: string): boolean {
    if (!isPresentablePath(rawPath)) return false;
    const normalized = resolve(rawPath);
    // Checked before touching the disk: looking up a network path already contacts its server.
    if (isNetworkPath(rawPath) || isNetworkPath(normalized)) return false;
    if (!existsSync(normalized)) return false;
    if (process.platform === 'darwin' && normalized.toLowerCase().endsWith('.app')) {
        try {
            if (!statSync(normalized).isDirectory()) return false;
            const appName = basename(normalized, '.app');
            return ALLOWED_PLAYER_BINARIES.test(appName);
        } catch {
            return false;
        }
    }
    try {
        if (!statSync(normalized).isFile()) return false;
        return ALLOWED_PLAYER_BINARIES.test(basename(normalized));
    } catch {
        return false;
    }
}

/** Allocates an ephemeral loopback port for VLC's local HTTP status interface. */
function pickEphemeralLoopbackPort(): Promise<number> {
    return new Promise((resolvePort, rejectPort) => {
        const srv = net.createServer();
        srv.unref();
        srv.once('error', rejectPort);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = addr && typeof addr === 'object' ? addr.port : 0;
            srv.close(() => {
                if (port > 0) resolvePort(port);
                else rejectPort(new Error('Failed to allocate loopback port'));
            });
        });
    });
}

/**
 * Sanitizes an M3U playlist so only `#EXTM3U`, `#EXTINF:` metadata lines, and validated stream URLs
 * are written to disk. Rejects local file paths, Windows UNC paths, and player option directives
 * (such as `#EXTVLCOPT:`).
 */
export function sanitizeM3uPlaylist(rawPlaylist: string): string | null {
    if (typeof rawPlaylist !== 'string' || rawPlaylist.length === 0 || rawPlaylist.length > MAX_M3U_BYTES) {
        return null;
    }
    const lines = rawPlaylist.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0 || lines[0] !== '#EXTM3U') {
        return null;
    }

    const sanitized: string[] = ['#EXTM3U'];
    let streamCount = 0;

    for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (line.startsWith('#EXTINF:')) {
            if (/[\0\r\n]/.test(line)) return null;
            sanitized.push(line);
            continue;
        }
        if (line.startsWith('#')) {
            // Reject any other directive (e.g. #EXTVLCOPT, #EXT-X-..., etc.)
            return null;
        }
        if (!isValidUrlWithProtocols(line, ALLOWED_STREAM_PROTOCOLS)) {
            return null;
        }
        sanitized.push(line);
        streamCount += 1;
    }

    return streamCount > 0 ? `${sanitized.join('\n')}\n` : null;
}

export function openExternalUrlOrPlaylist(rawUrl: string): void {
    if (rawUrl.startsWith(M3U_DATA_URI_PREFIX)) {
        try {
            const encoded = rawUrl.slice(M3U_DATA_URI_PREFIX.length);
            if (encoded.length > MAX_M3U_BYTES * 2) {
                logger.warn('Rejected oversized M3U data URI playlist.');
                return;
            }
            const playlist = Buffer.from(encoded, 'base64').toString('utf8');
            const safePlaylist = sanitizeM3uPlaylist(playlist);
            if (!safePlaylist) {
                logger.warn('Rejected invalid or unsafe M3U data URI playlist.');
                return;
            }
            closedTorrentController.keepForExternalPlayer(safePlaylist);
            const playlistPath = join(app.getPath('temp'), 'stremio-enhanced-playlist.m3u');
            writeFileSync(playlistPath, safePlaylist, 'utf8');
            shell.openPath(playlistPath).then((errMsg) => {
                if (errMsg) logger.warn(`Failed to open external playlist: ${errMsg}`);
            }).catch((err) => {
                logger.warn(`Failed to open external playlist: ${err}`);
            });
        } catch (err) {
            logger.warn(`Failed to decode external M3U playlist: ${err}`);
        }
        return;
    }

    if (!isValidUrlWithProtocols(rawUrl, ALLOWED_EXTERNAL_PROTOCOLS)) {
        logger.warn(`Rejected unsafe external URL: '${String(rawUrl).slice(0, 120)}'`);
        return;
    }

    closedTorrentController.keepForExternalPlayer(rawUrl);
    shell.openExternal(rawUrl).catch((err) => {
        logger.warn(`Failed to open external URL '${rawUrl}': ${err}`);
    });
}

function isLaunchablePlayer(player: unknown): player is LaunchablePlayer {
    return player !== 'disabled' && VALID_EXTERNAL_PLAYERS.includes(player as ExternalPlayer);
}

/** Saves a custom player path once the user confirms it in a native dialog, which page scripts can't answer. */
async function setCustomPlayerPath(player: unknown, rawPath: unknown, win: BrowserWindow | null): Promise<SetPlayerPathResult> {
    if (!isLaunchablePlayer(player)) return { status: 'invalid' };

    const cleaned = typeof rawPath === 'string' ? sanitizeCustomPlayerPath(rawPath) : '';
    if (!cleaned) {
        TrustedPaths.setPlayerPath(player, null);
        return { status: 'saved', path: null };
    }
    if (!isValidCustomPlayerPath(cleaned)) {
        logger.warn('Rejected disallowed custom external player path.');
        return { status: 'invalid' };
    }

    const path = resolve(cleaned);
    if (TrustedPaths.getPlayerPath(player) === path) return { status: 'saved', path };

    const options: Electron.MessageBoxOptions = {
        type: 'question',
        title: 'External player',
        message: `Use this program as your external player (${player})?`,
        detail: `${path}\n\nIt will run whenever you play something in the external player. Only allow this if you chose it yourself.`,
        buttons: ['Allow', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
    };
    const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    if (response !== 0) return { status: 'declined' };

    TrustedPaths.setPlayerPath(player, path);
    logger.info(`Custom ${player} path set to: ${path}`);
    return { status: 'saved', path };
}

function findPlayerPath(player: LaunchablePlayer): string | null {
    const paths = PLAYER_PATHS[process.platform]?.[player] ?? [];
    return paths.find(p => existsSync(p)) ?? null;
}

function getWatchLaterDir(): string {
    const dir = join(app.getPath('userData'), 'mpv-watch-later');
    if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
    }
    return dir;
}

function formatHms(totalSeconds: number): string {
    const sec = Math.max(0, Math.floor(totalSeconds));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function parseWatchLaterStart(content: string): number | null {
    for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line.startsWith('start=')) {
            const val = parseFloat(line.slice('start='.length));
            if (Number.isFinite(val) && val >= 0) {
                return val;
            }
        }
    }
    return null;
}

function readMpvWatchLaterPosition(watchLaterDir: string, streamUrl: string, launchedAt: number): number | null {
    if (!existsSync(watchLaterDir)) return null;

    // MPV names watch-later files as uppercase MD5 of the path/URL.
    const md5Name = crypto.createHash('md5').update(streamUrl).digest('hex').toUpperCase();
    const directPath = join(watchLaterDir, md5Name);

    const tryReadAndCleanup = (filePath: string): number | null => {
        try {
            const content = readFileSync(filePath, 'utf8');
            const pos = parseWatchLaterStart(content);
            try { unlinkSync(filePath); } catch { /* ignore */ }
            return pos;
        } catch {
            return null;
        }
    };

    if (existsSync(directPath)) {
        const pos = tryReadAndCleanup(directPath);
        if (pos !== null) {
            logger.info(`Read MPV watch-later position from ${md5Name}: ${pos.toFixed(1)}s`);
            return pos;
        }
    }

    // Fallback: scan watch-later directory for the newest file modified after launch
    try {
        const entries = readdirSync(watchLaterDir)
            .map((name) => {
                const full = join(watchLaterDir, name);
                try {
                    const st = statSync(full);
                    return st.isFile() ? { full, mtimeMs: st.mtimeMs } : null;
                } catch {
                    return null;
                }
            })
            .filter((e): e is { full: string; mtimeMs: number } => e !== null && e.mtimeMs >= launchedAt - 2000)
            .sort((a, b) => b.mtimeMs - a.mtimeMs);

        for (const entry of entries) {
            const pos = tryReadAndCleanup(entry.full);
            if (pos !== null) {
                logger.info(`Read MPV watch-later position from fallback file: ${pos.toFixed(1)}s`);
                return pos;
            }
        }
    } catch (err) {
        logger.warn(`Failed scanning MPV watch-later dir: ${err}`);
    }

    return null;
}

function readPotPlayerPosition(streamUrl: string): Promise<number | null> {
    if (process.platform !== 'win32') return Promise.resolve(null);

    return new Promise((resolve) => {
        // Check PotPlayer's INI files first (portable or AppData)
        const appData = process.env.APPDATA || '';
        const iniCandidates = [
            join(appData, 'PotPlayerMini64', 'PotPlayerMini64.ini'),
            join(appData, 'PotPlayerMini', 'PotPlayerMini.ini'),
            join(appData, 'PotPlayer64', 'PotPlayer64.ini'),
            join(appData, 'PotPlayer', 'PotPlayer.ini'),
        ];

        for (const iniPath of iniCandidates) {
            if (!existsSync(iniPath)) continue;
            try {
                const raw = readFileSync(iniPath, 'utf16le');
                const text = raw.includes('[RememberFiles]') ? raw : readFileSync(iniPath, 'utf8');
                const sectionMatch = text.match(/\[RememberFiles\]([\s\S]*?)(\r?\n\[|$)/i);
                if (sectionMatch) {
                    const lines = sectionMatch[1].split(/\r?\n/);
                    for (const line of lines) {
                        if (line.includes(streamUrl)) {
                            // Format varies by PotPlayer version: e.g. 0=123456*<url> or <url>=123456
                            const msMatch = line.match(/=(\d+)\*/i) || line.match(/=(\d+)\s*$/);
                            if (msMatch) {
                                const ms = parseInt(msMatch[1], 10);
                                if (Number.isFinite(ms) && ms > 0) {
                                    return resolve(ms / 1000);
                                }
                            }
                        }
                    }
                }
            } catch {
                // ignore INI read failures
            }
        }

        // Fallback: check Windows Registry HKCU\Software\DAUM\PotPlayerMini64\RememberFiles
        const regKeys = [
            'HKCU\\Software\\DAUM\\PotPlayerMini64\\RememberFiles',
            'HKCU\\Software\\DAUM\\PotPlayerMini\\RememberFiles',
            'HKCU\\Software\\DAUM\\PotPlayer64\\RememberFiles',
        ];

        let idx = 0;
        const tryNext = () => {
            if (idx >= regKeys.length) return resolve(null);
            const key = regKeys[idx++];
            execFile('reg', ['query', key], { windowsHide: true }, (err, stdout) => {
                if (!err && stdout) {
                    for (const line of stdout.split(/\r?\n/)) {
                        if (line.includes(streamUrl)) {
                            const match = line.match(/REG_(?:SZ|DWORD)\s+(\d+)/i) || line.match(/(\d+)\*/);
                            if (match) {
                                const ms = parseInt(match[1], 10);
                                if (Number.isFinite(ms) && ms > 0) {
                                    return resolve(ms / 1000);
                                }
                            }
                        }
                    }
                }
                tryNext();
            });
        };
        tryNext();
    });
}

async function getMpvStatus(): Promise<PlayerStatus | null> {
    return new Promise((resolve) => {
        const socket = net.createConnection(MPV_SOCKET);
        const requests = [
            JSON.stringify({ command: ['get_property', 'time-pos'], request_id: 1 }),
            JSON.stringify({ command: ['get_property', 'pause'], request_id: 2 }),
            JSON.stringify({ command: ['get_property', 'duration'], request_id: 3 }),
        ];
        let resolved = false;
        let position: number | null = null;
        let paused: boolean | null = null;
        let duration: number | undefined = undefined;
        let gotDuration = false;
        let buffer = '';

        let timer: ReturnType<typeof setTimeout> | null = null;
        const done = (val: PlayerStatus | null) => {
            if (!resolved) {
                resolved = true;
                if (timer) {
                    clearTimeout(timer);
                    timer = null;
                }
                resolve(val);
                socket.destroy();
            }
        };

        const tryResolve = () => {
            if (position !== null && paused !== null && gotDuration) {
                done({ position, duration, state: paused ? 'paused' : 'playing' });
            }
        };

        socket.on('connect', () => requests.forEach(r => socket.write(r + '\n')));
        socket.on('data', (data) => {
            buffer += data.toString();
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
                if (!line.trim()) continue;
                try {
                    const res = JSON.parse(line);
                    if (res.request_id === 1 && typeof res.data === 'number') position = res.data;
                    if (res.request_id === 2 && typeof res.data === 'boolean') paused = res.data;
                    if (res.request_id === 3) {
                        gotDuration = true;
                        if (typeof res.data === 'number' && res.data > 0) duration = res.data;
                    }
                    tryResolve();
                } catch { /* ignore */ }
            }
        });
        socket.on('error', () => done(null));
        timer = setTimeout(() => {
            if (position !== null && paused !== null) {
                done({ position, duration, state: paused ? 'paused' : 'playing' });
            } else {
                done(null);
            }
        }, 1000);
    });
}

async function getVlcStatus(port: number | null, password: string | null): Promise<PlayerStatus | null> {
    if (!port || !password) return null;
    try {
        const auth = Buffer.from(`:${password}`).toString('base64');
        const res = await fetch(`http://127.0.0.1:${port}/requests/status.json`, {
            headers: { Authorization: `Basic ${auth}` },
            signal: AbortSignal.timeout(1500),
        });
        if (!res.ok) return null;
        const data = await res.json() as any;
        if (data.time == null || data.state == null) return null;
        const duration = typeof data.length === 'number' && data.length > 0 ? data.length : undefined;
        return { position: data.time, duration, state: data.state };
    } catch {
        return null;
    }
}

function startPolling(player: LaunchablePlayer, child: ReturnType<typeof spawn>) {
    if (activeChild !== child) return;
    if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
    }
    if (player === 'potplayer') return; // PotPlayer does not expose an HTTP/IPC status socket

    pollInterval = setInterval(async () => {
        try {
            if (activeChild !== child) {
                if (pollInterval) {
                    clearInterval(pollInterval);
                    pollInterval = null;
                }
                return;
            }

            const win = BrowserWindow.getAllWindows()[0];
            if (!win || win.isDestroyed()) return;

            const status = player === 'mpv'
                ? await getMpvStatus()
                : await getVlcStatus(activeSession?.vlcHttpPort ?? null, activeSession?.vlcHttpPassword ?? null);

            if (!status) return; // player not ready yet or temporarily unavailable, keep polling
            if (win.isDestroyed()) return;

            if (activeSession) {
                if (Number.isFinite(status.position) && status.position >= 0) {
                    activeSession.lastPosition = status.position;
                }
                if (status.duration && Number.isFinite(status.duration) && status.duration > 0) {
                    activeSession.lastDuration = status.duration;
                }
            }

            win.webContents.send(IPC_CHANNELS.EXTERNAL_PLAYER_POSITION, status);
        } catch (err) {
            logger.warn(`External player polling error: ${err}`);
        }
    }, 3000);
}

async function setSelectedExternalPlayer(
    rawPlayer: unknown,
    confirm: boolean,
    win: BrowserWindow | null
): Promise<{ status: 'saved' | 'declined' | 'invalid'; player: ExternalPlayer }> {
    const current = TrustedPaths.getExternalPlayer() ?? 'disabled';
    if (typeof rawPlayer !== 'string' || !(VALID_EXTERNAL_PLAYERS as readonly string[]).includes(rawPlayer)) {
        return { status: 'invalid', player: current };
    }
    const next = rawPlayer as ExternalPlayer;
    if (next === 'disabled' || next === current) {
        TrustedPaths.setExternalPlayer(next);
        return { status: 'saved', player: next };
    }
    if (confirm) {
        const displayName = next === 'potplayer' ? 'PotPlayer' : next.toUpperCase();
        const options: Electron.MessageBoxOptions = {
            type: 'question',
            title: 'External player',
            message: `Use ${displayName} as your external player?`,
            detail: `Streams will open in ${displayName} instead of the built-in player. Only allow this if you enabled this setting yourself.`,
            buttons: ['Allow', 'Cancel'],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
        };
        const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
        if (response !== 0) {
            TrustedPaths.setExternalPlayer(current);
            return { status: 'declined', player: current };
        }
    }
    TrustedPaths.setExternalPlayer(next);
    logger.info(`External player set to: ${next}`);
    return { status: 'saved', player: next };
}

export const externalPlayerController = {
    getActiveVlcHttpPort: (): number | null => activeSession?.vlcHttpPort ?? null,

    initIPC: () => {
        ipcMain.handle(
            IPC_CHANNELS.LAUNCH_EXTERNAL_PLAYER,
            async (
                _,
                player: string,
                streamUrl: string,
                subtitles?: { url: string; lang: string }[],
                startTime?: number
            ) => {
                if (!isLaunchablePlayer(player)) {
                    logger.error(`Invalid external player: ${player}`);
                    return { success: false, error: `Invalid player: ${player}` };
                }

                if (!isValidUrlWithProtocols(streamUrl, ALLOWED_STREAM_PROTOCOLS)) {
                    logger.warn(`Rejected invalid external player stream URL: '${String(streamUrl).slice(0, 120)}'`);
                    return { success: false, error: 'Invalid stream URL protocol.' };
                }

                closedTorrentController.keepForExternalPlayer(streamUrl);
                const launchPlayer: LaunchablePlayer = player;
                const customPath = TrustedPaths.getPlayerPath(launchPlayer);
                if (customPath && !isValidCustomPlayerPath(customPath)) {
                    logger.warn(`Rejected disallowed custom external player path: '${customPath}'`);
                    return { success: false, error: 'Invalid custom player executable path. Must be an existing vlc, mpv, or PotPlayer binary.' };
                }
                const configuredPlayer = TrustedPaths.getExternalPlayer();
                if (configuredPlayer !== launchPlayer) {
                    logger.warn(`Blocked external player launch for '${launchPlayer}': configured external player is '${configuredPlayer ?? 'disabled'}'.`);
                    return { success: false, error: 'External player is not enabled in settings.' };
                }
                const rawPlayerPath = customPath || findPlayerPath(launchPlayer);
                const playerPath = rawPlayerPath ? resolveExecutablePath(rawPlayerPath) : null;
                if (!playerPath) {
                    logger.error(`${player} not found at any known path.`);
                    return { success: false, error: `${player} not found. Please install it or set a custom path in settings.` };
                }

                const safeSubtitles = Array.isArray(subtitles)
                    ? subtitles.filter((sub) => sub && isValidUrlWithProtocols(sub.url, ALLOWED_SUBTITLE_PROTOCOLS))
                    : [];

                let vlcHttpPort: number | null = null;
                let vlcHttpPassword: string | null = null;
                if (launchPlayer === 'vlc') {
                    try {
                        vlcHttpPort = await pickEphemeralLoopbackPort();
                    } catch (err) {
                        logger.error(`Failed to allocate local HTTP port for VLC: ${err}`);
                        return { success: false, error: 'Failed to allocate local port for VLC.' };
                    }
                    vlcHttpPassword = crypto.randomBytes(24).toString('hex');
                }

                // kill previous player if still running
                if (pollStartTimer) {
                    clearTimeout(pollStartTimer);
                    pollStartTimer = null;
                }
                if (activeChild) {
                    try {
                        activeChild.kill();
                    } catch {
                        // Ignore kill errors if process already exited
                    }
                }
                if (activeSession?.subtitleTempDir) {
                    cleanupExternalSubtitlesDir(activeSession.subtitleTempDir);
                }
                if (pollInterval) {
                    clearInterval(pollInterval);
                    pollInterval = null;
                }

                const watchLaterDir = getWatchLaterDir();
                const resumeSec = typeof startTime === 'number' && Number.isFinite(startTime) && startTime > 5
                    ? Math.floor(startTime)
                    : 0;

                let subtitleTempDir: string | null = null;
                let args: string[];
                if (launchPlayer === 'mpv') {
                    if (process.platform !== 'win32' && existsSync(MPV_SOCKET)) {
                        try { unlinkSync(MPV_SOCKET); } catch { /* ignore stale socket */ }
                    }
                    args = [
                        `--input-ipc-server=${MPV_SOCKET}`,
                        '--save-position-on-quit=yes',
                        `--watch-later-directory=${watchLaterDir}`,
                        '--write-filename-in-watch-later-config',
                    ];
                    if (resumeSec > 0) {
                        args.push(`--start=${resumeSec}`);
                    }
                    for (const sub of safeSubtitles) {
                        args.push(`--sub-file=${sub.url}`);
                    }
                    args.push('--', streamUrl);
                } else if (launchPlayer === 'vlc') {
                    args = [
                        streamUrl,
                        '--extraintf=http',
                        '--http-host=127.0.0.1',
                        `--http-password=${vlcHttpPassword}`,
                        `--http-port=${vlcHttpPort}`,
                    ];
                    if (resumeSec > 0) {
                        args.push(`--start-time=${resumeSec}`);
                    }
                    // VLC's --sub-file only accepts local paths (passing an https:// URL causes VLC to
                    // resolve it relative to CWD and show an MRL error), so download remote subs locally.
                    if (safeSubtitles.length > 0) {
                        const subsRoot = join(app.getPath('temp'), 'stremio-enhanced-ext-subs');
                        const downloaded = await downloadSubtitlesForExternalPlayer(safeSubtitles, subsRoot);
                        subtitleTempDir = downloaded.tempDir;
                        args.push(...buildVlcSubtitleArgs(downloaded.files));
                    }
                } else {
                    // PotPlayer
                    args = [streamUrl];
                    if (resumeSec > 0) {
                        args.push(`/seek=${formatHms(resumeSec)}`);
                    }
                    if (safeSubtitles.length > 0) {
                        args.push(`/sub=${safeSubtitles[0].url}`);
                    }
                }

                logger.info(`Launching ${launchPlayer} at ${playerPath} with URL: ${streamUrl}`);

                const session: ActiveSession = {
                    player: launchPlayer,
                    streamUrl,
                    launchedAt: Date.now(),
                    watchLaterDir,
                    subtitleTempDir,
                    vlcHttpPort,
                    vlcHttpPassword,
                    lastPosition: resumeSec > 0 ? resumeSec : null,
                    lastDuration: null,
                };
                activeSession = session;
                const currentLaunchSeq = ++launchSequence;

                const child = spawn(playerPath, args, { stdio: 'ignore' });
                activeChild = child;

                return await new Promise<{ success: boolean; error?: string }>((resolveLaunch) => {
                    let settled = false;
                    const settle = (res: { success: boolean; error?: string }) => {
                        if (!settled) {
                            settled = true;
                            resolveLaunch(res);
                        }
                    };

                    child.once('spawn', () => {
                        if (activeChild === child) {
                            if (pollStartTimer) clearTimeout(pollStartTimer);
                            pollStartTimer = setTimeout(() => {
                                pollStartTimer = null;
                                startPolling(launchPlayer, child);
                            }, 2000);
                        }
                        settle({ success: true });
                    });

                    child.on('error', (err) => {
                        logger.error(`Failed to launch ${launchPlayer}: ${err.message}`);
                        cleanupExternalSubtitlesDir(subtitleTempDir);
                        if (activeChild === child) {
                            activeChild = null;
                            activeSession = null;
                            if (pollStartTimer) {
                                clearTimeout(pollStartTimer);
                                pollStartTimer = null;
                            }
                            if (pollInterval) {
                                clearInterval(pollInterval);
                                pollInterval = null;
                            }
                            const win = BrowserWindow.getAllWindows()[0];
                            if (win && !win.isDestroyed()) {
                                win.webContents.send(IPC_CHANNELS.EXTERNAL_PLAYER_CLOSED, {
                                    player: launchPlayer,
                                    position: null,
                                    duration: null,
                                });
                            }
                        }
                        settle({ success: false, error: err.message });
                    });

                    child.on('exit', async () => {
                        settle({ success: true });
                        cleanupExternalSubtitlesDir(subtitleTempDir);
                        // only handle exit if this is still the active child
                        if (activeChild !== child) return;
                        activeChild = null;
                        const finishedSession = activeSession;
                        activeSession = null;
                        if (pollStartTimer) {
                            clearTimeout(pollStartTimer);
                            pollStartTimer = null;
                        }
                        if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }

                        let finalPosition: number | null = finishedSession?.lastPosition ?? null;
                        const finalDuration: number | null = finishedSession?.lastDuration ?? null;

                        if (finishedSession) {
                            if (finishedSession.player === 'mpv') {
                                const watchLaterPos = readMpvWatchLaterPosition(
                                    finishedSession.watchLaterDir,
                                    finishedSession.streamUrl,
                                    finishedSession.launchedAt
                                );
                                if (watchLaterPos !== null) {
                                    finalPosition = watchLaterPos;
                                }
                            } else if (finishedSession.player === 'potplayer') {
                                const potPos = await readPotPlayerPosition(finishedSession.streamUrl);
                                if (potPos !== null) {
                                    finalPosition = potPos;
                                }
                            }
                        }

                        logger.info(
                            `External player (${finishedSession?.player ?? launchPlayer}) closed. ` +
                            `finalPosition=${finalPosition ?? 'unknown'}s, duration=${finalDuration ?? 'unknown'}s`
                        );

                        // If a newer external player was launched while reading PotPlayer's exit position,
                        // do not overwrite the active renderer session state.
                        if (currentLaunchSeq !== launchSequence) return;

                        const win = BrowserWindow.getAllWindows()[0];
                        if (win && !win.isDestroyed()) {
                            win.webContents.send(IPC_CHANNELS.EXTERNAL_PLAYER_CLOSED, {
                                player: finishedSession?.player ?? launchPlayer,
                                position: finalPosition,
                                duration: finalDuration,
                            });
                        }
                    });
                });
            }
        );

        ipcMain.handle(IPC_CHANNELS.GET_EXTERNAL_PLAYER, () => TrustedPaths.getExternalPlayer());

        ipcMain.handle(
            IPC_CHANNELS.SET_EXTERNAL_PLAYER,
            (event, player: unknown, options?: { confirm?: boolean }) =>
                setSelectedExternalPlayer(player, Boolean(options?.confirm), BrowserWindow.fromWebContents(event.sender))
        );

        ipcMain.handle(IPC_CHANNELS.GET_EXTERNAL_PLAYER_PATHS, () => ({
            vlc: findPlayerPath('vlc'),
            mpv: findPlayerPath('mpv'),
            potplayer: findPlayerPath('potplayer'),
        }));

        ipcMain.handle(IPC_CHANNELS.GET_CUSTOM_PLAYER_PATHS, () => ({
            vlc: TrustedPaths.getPlayerPath('vlc'),
            mpv: TrustedPaths.getPlayerPath('mpv'),
            potplayer: TrustedPaths.getPlayerPath('potplayer'),
        }));

        ipcMain.handle(IPC_CHANNELS.SET_CUSTOM_PLAYER_PATH, (event, player: unknown, path: unknown) =>
            setCustomPlayerPath(player, path, BrowserWindow.fromWebContents(event.sender)));
    }
};
