import { app } from 'electron';
import { existsSync } from 'fs';
import { dirname, join } from 'path';

function getPlatformLibName(): string {
    if (process.platform === 'win32') return 'libmpv-2.dll';
    if (process.platform === 'darwin') return 'libmpv.2.dylib';
    return 'libmpv.so.2';
}

function getPlatformSlug(): string {
    if (process.platform === 'win32') return 'win';
    if (process.platform === 'darwin') return 'mac';
    return 'linux';
}

/**
 * Resolves the bundled libmpv shared library path for packaged builds and local dev.
 * Returns an empty string if ELECTRON_LIBMPV_PATH is set (letting electron-libmpv honor it)
 * or if no bundled library exists (falling back to electron-libmpv's system search paths).
 */
export function resolveBundledLibmpvPath(): string {
    if (process.env.ELECTRON_LIBMPV_PATH && existsSync(process.env.ELECTRON_LIBMPV_PATH)) {
        return process.env.ELECTRON_LIBMPV_PATH;
    }

    const libName = getPlatformLibName();
    const platformArch = `${getPlatformSlug()}-${process.arch}`;
    const appPath = app.getAppPath();

    const candidates: string[] = [
        // Packaged app: extraResources -> resources/libmpv/<libName>
        join(process.resourcesPath, 'libmpv', libName),
        // Packaged Windows app: extraFiles -> <exeDir>/libmpv-2.dll
        join(dirname(process.execPath), libName),
        // Packaged app legacy/fallback resource path
        join(process.resourcesPath, libName),
        // Development mode: <repo>/resources/libmpv/<platform>-<arch>/<libName>
        join(appPath, 'resources', 'libmpv', platformArch, libName),
        // Development mode when appPath points to dist/
        join(appPath, '..', 'resources', 'libmpv', platformArch, libName),
    ];

    for (const candidate of candidates) {
        if (existsSync(candidate)) {
            return candidate;
        }
    }

    return '';
}
