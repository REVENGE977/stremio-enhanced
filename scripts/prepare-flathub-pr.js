#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const ROOT_DIR = path.resolve(__dirname, '..');
const FLATPAK_DIR = path.join(ROOT_DIR, 'flatpak');
const APP_ID = 'io.github.revenge977.StremioEnhanced';
const DEFAULT_REPO = 'REVENGE977/stremio-enhanced-community';
const DEFAULT_OUT_DIR = path.join(ROOT_DIR, 'release-builds', 'flathub-pr');

function printHelp() {
	console.log(`Usage: node ./scripts/prepare-flathub-pr.js [options]

Prepares the 5 plain-text files required for a Flathub PR in release-builds/flathub-pr/.

Options:
  --repo <owner/repo>    GitHub repository (default: ${DEFAULT_REPO})
  --tag <tag>            Release tag to fetch (defaults to latest release)
  --version <semver>     Override app version in metainfo.xml (e.g. 1.3.0)
  --x64-url <url>        Explicit x86_64 .tar.gz download URL
  --x64-sha256 <hash>    Explicit x86_64 .tar.gz SHA-256 checksum
  --arm64-url <url>      Explicit aarch64 .tar.gz download URL
  --arm64-sha256 <hash>  Explicit aarch64 .tar.gz SHA-256 checksum
  --out <dir>            Output directory (default: release-builds/flathub-pr)
  --write-in-place       Also update flatpak/${APP_ID}.yml in this repo
  -h, --help             Show this help message`);
}

function parseArgs(argv) {
	const args = {
		repo: DEFAULT_REPO,
		tag: '',
		version: '',
		x64Url: '',
		x64Sha256: '',
		arm64Url: '',
		arm64Sha256: '',
		out: DEFAULT_OUT_DIR,
		writeInPlace: false,
	};

	for (let i = 2; i < argv.length; i++) {
		const a = argv[i];
		const next = () => {
			if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
			return argv[++i];
		};
		if (a === '--repo') args.repo = next();
		else if (a.startsWith('--repo=')) args.repo = a.slice('--repo='.length);
		else if (a === '--tag') args.tag = next();
		else if (a.startsWith('--tag=')) args.tag = a.slice('--tag='.length);
		else if (a === '--version') args.version = next();
		else if (a.startsWith('--version=')) args.version = a.slice('--version='.length);
		else if (a === '--x64-url') args.x64Url = next();
		else if (a.startsWith('--x64-url=')) args.x64Url = a.slice('--x64-url='.length);
		else if (a === '--x64-sha256') args.x64Sha256 = next();
		else if (a.startsWith('--x64-sha256=')) args.x64Sha256 = a.slice('--x64-sha256='.length);
		else if (a === '--arm64-url') args.arm64Url = next();
		else if (a.startsWith('--arm64-url=')) args.arm64Url = a.slice('--arm64-url='.length);
		else if (a === '--arm64-sha256') args.arm64Sha256 = next();
		else if (a.startsWith('--arm64-sha256=')) args.arm64Sha256 = a.slice('--arm64-sha256='.length);
		else if (a === '--out') args.out = path.resolve(next());
		else if (a.startsWith('--out=')) args.out = path.resolve(a.slice('--out='.length));
		else if (a === '--write-in-place') args.writeInPlace = true;
		else if (a === '-h' || a === '--help') {
			printHelp();
			process.exit(0);
		} else {
			throw new Error(`Unknown option: ${a}`);
		}
	}
	return args;
}

function getHeaders(acceptJson) {
	const headers = {
		'User-Agent': 'stremio-enhanced-flathub-preparer',
	};
	if (acceptJson) {
		headers.Accept = 'application/vnd.github+json';
	}
	const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
	if (token) {
		headers.Authorization = `Bearer ${token}`;
	}
	return headers;
}

function fetchJson(url) {
	return new Promise((resolve, reject) => {
		https
			.get(url, { headers: getHeaders(true) }, (res) => {
				if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
					res.resume();
					return resolve(fetchJson(res.headers.location));
				}
				let body = '';
				res.setEncoding('utf8');
				res.on('data', (chunk) => (body += chunk));
				res.on('end', () => {
					if (res.statusCode !== 200) {
						return reject(new Error(`HTTP ${res.statusCode} for ${url}: ${body.slice(0, 300)}`));
					}
					try {
						resolve(JSON.parse(body));
					} catch (err) {
						reject(err);
					}
				});
			})
			.on('error', reject);
	});
}

function computeRemoteSha256(url) {
	return new Promise((resolve, reject) => {
		https
			.get(url, { headers: getHeaders(false) }, (res) => {
				if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
					res.resume();
					return resolve(computeRemoteSha256(res.headers.location));
				}
				if (res.statusCode !== 200) {
					res.resume();
					return reject(new Error(`Download failed with HTTP ${res.statusCode} for ${url}`));
				}
				const hash = crypto.createHash('sha256');
				res.on('data', (chunk) => hash.update(chunk));
				res.on('end', () => resolve(hash.digest('hex')));
				res.on('error', reject);
			})
			.on('error', reject);
	});
}

function toLf(text) {
	return text.replace(/\r\n/g, '\n');
}

function writeLf(filePath, content) {
	fs.writeFileSync(filePath, toLf(content), { encoding: 'utf8' });
}

function updateManifest(manifestText, { repo, x64Url, x64Sha256, arm64Url, arm64Sha256 }) {
	let out = toLf(manifestText);
	if (repo && repo !== DEFAULT_REPO) {
		out = out.replaceAll(DEFAULT_REPO, repo);
	}
	out = out.replace(
		/(only-arches:\s*\[x86_64\][\s\S]*?url:\s*)([^\n]+)([\s\S]*?sha256:\s*)([^\n]+)/,
		`$1${x64Url}$3${x64Sha256}`
	);
	out = out.replace(
		/(only-arches:\s*\[aarch64\][\s\S]*?url:\s*)([^\n]+)([\s\S]*?sha256:\s*)([^\n]+)/,
		`$1${arm64Url}$3${arm64Sha256}`
	);
	return out;
}

function updateMetainfoVersion(metainfoText, version, dateStr) {
	let out = toLf(metainfoText);
	if (!version) return out;
	const cleanVersion = version.replace(/^v/, '');
	if (out.includes(`version="${cleanVersion}"`)) {
		return out;
	}
	const releaseEntry =
		`    <release version="${cleanVersion}" date="${dateStr}">\n` +
		`      <description>\n` +
		`        <p>Release ${cleanVersion}.</p>\n` +
		`      </description>\n` +
		`    </release>\n`;
	return out.replace('<releases>\n', `<releases>\n${releaseEntry}`);
}

async function main() {
	const args = parseArgs(process.argv);

	let x64Url = args.x64Url;
	let x64Sha256 = args.x64Sha256;
	let arm64Url = args.arm64Url;
	let arm64Sha256 = args.arm64Sha256;
	let version = args.version;
	let releaseDate = new Date().toISOString().slice(0, 10);

	const needsReleaseLookup = !x64Url || !arm64Url;
	if (needsReleaseLookup) {
		const releaseApi = args.tag
			? `https://api.github.com/repos/${args.repo}/releases/tags/${args.tag}`
			: `https://api.github.com/repos/${args.repo}/releases/latest`;
		console.log(`[prepare-flathub-pr] Fetching release metadata from ${releaseApi}...`);
		const release = await fetchJson(releaseApi);
		const assets = Array.isArray(release.assets) ? release.assets : [];

		if (!version && release.tag_name) {
			version = String(release.tag_name).replace(/^v/, '');
		}
		if (release.published_at) {
			releaseDate = String(release.published_at).slice(0, 10);
		}

		if (!x64Url) {
			const x64Asset = assets.find((a) => /\.tar\.gz$/i.test(a.name) && !/arm64|aarch64/i.test(a.name));
			if (!x64Asset) {
				throw new Error(
					`Could not find x86_64 .tar.gz asset in ${release.tag_name || 'latest release'}. ` +
					`Available assets: ${assets.map((a) => a.name).join(', ') || '(none)'}`
				);
			}
			x64Url = x64Asset.browser_download_url;
		}

		if (!arm64Url) {
			const arm64Asset = assets.find((a) => /\.tar\.gz$/i.test(a.name) && /arm64|aarch64/i.test(a.name));
			if (!arm64Asset) {
				throw new Error(
					`Could not find aarch64 .tar.gz asset in ${release.tag_name || 'latest release'}. ` +
					`Available assets: ${assets.map((a) => a.name).join(', ') || '(none)'}`
				);
			}
			arm64Url = arm64Asset.browser_download_url;
		}
	}

	if (!x64Sha256) {
		console.log(`[prepare-flathub-pr] Hashing ${x64Url}...`);
		x64Sha256 = await computeRemoteSha256(x64Url);
	}
	if (!arm64Sha256) {
		console.log(`[prepare-flathub-pr] Hashing ${arm64Url}...`);
		arm64Sha256 = await computeRemoteSha256(arm64Url);
	}

	const manifestPath = path.join(FLATPAK_DIR, `${APP_ID}.yml`);
	const metainfoPath = path.join(FLATPAK_DIR, `${APP_ID}.metainfo.xml`);
	const desktopPath = path.join(FLATPAK_DIR, `${APP_ID}.desktop`);
	const launcherPath = path.join(FLATPAK_DIR, 'stremio-enhanced.sh');
	const flathubJsonPath = path.join(FLATPAK_DIR, 'flathub.json');

	const updatedManifest = updateManifest(fs.readFileSync(manifestPath, 'utf8'), {
		repo: args.repo,
		x64Url,
		x64Sha256,
		arm64Url,
		arm64Sha256,
	});
	const updatedMetainfo = updateMetainfoVersion(
		fs.readFileSync(metainfoPath, 'utf8'),
		version,
		releaseDate
	);

	fs.mkdirSync(args.out, { recursive: true });
	writeLf(path.join(args.out, `${APP_ID}.yml`), updatedManifest);
	writeLf(path.join(args.out, `${APP_ID}.metainfo.xml`), updatedMetainfo);
	writeLf(path.join(args.out, `${APP_ID}.desktop`), fs.readFileSync(desktopPath, 'utf8'));
	writeLf(path.join(args.out, 'stremio-enhanced.sh'), fs.readFileSync(launcherPath, 'utf8'));
	writeLf(path.join(args.out, 'flathub.json'), fs.readFileSync(flathubJsonPath, 'utf8'));

	if (args.writeInPlace) {
		writeLf(manifestPath, updatedManifest);
		writeLf(metainfoPath, updatedMetainfo);
		console.log(`[prepare-flathub-pr] Updated ${manifestPath} and ${metainfoPath} in place.`);
	}

	console.log(`\n[prepare-flathub-pr] Ready! Generated 5 Flathub PR files in:\n  ${args.out}\n`);
	console.log('Next steps to submit to Flathub:');
	console.log('  1. Fork https://github.com/flathub/flathub on GitHub');
	console.log('  2. git clone https://github.com/<your-username>/flathub.git && cd flathub');
	console.log(`  3. git checkout -b ${APP_ID} origin/new-pr`);
	console.log(`  4. Copy all files from "${args.out}" into the root of your flathub fork`);
	console.log(`  5. git add . && git commit -m "Add ${APP_ID}" && git push -u origin ${APP_ID}`);
	console.log('  6. Open a PR on GitHub targeting flathub/flathub branch "new-pr"\n');
}

main().catch((err) => {
	console.error(`[prepare-flathub-pr] ERROR: ${err.message}`);
	process.exit(1);
});
