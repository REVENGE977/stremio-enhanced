# Building Flatpak & Submitting to Flathub

App ID: `io.github.revenge977.StremioEnhanced`

---

## Option A: Build a `.flatpak` via GitHub Actions (Easiest from Windows/macOS)

1. Push your changes to GitHub.
2. Open **Actions → Flatpak Build & Lint → Run workflow**.
3. Download the `.flatpak` artifact (`stremio-enhanced-<version>-x86_64.flatpak` or `aarch64`) when the run completes.

---

## Option B: Build & Test Locally on Linux

```bash
# Build Electron app + Flatpak bundle, install locally, and run flatpak-builder-lint
./scripts/build-flatpak.sh --install --lint
```

Useful flags:
- `--arch x64` or `--arch arm64` — override target architecture
- `--skip-electron-build` — reuse existing `release-builds/linux-unpacked` (or `linux-arm64-unpacked`)
- `--install` — install/reinstall the built `.flatpak` for the current user
- `--lint` — run `flatpak-builder-lint` on AppStream, manifest, builddir, and repo

Run the installed Flatpak:
```bash
flatpak run io.github.revenge977.StremioEnhanced
```

---

## Submitting to Flathub

### 1. Publish a GitHub Release with `.tar.gz` assets
Run the **Build and Publish Electron App** workflow on GitHub (`workflow_dispatch`). It automatically builds and attaches both the `x64` and `arm64` `.tar.gz` archives to the GitHub Release.

### 2. Generate the Flathub PR files automatically
Run the cross-platform helper script (works on Windows, macOS, and Linux):

```bash
npm run flathub:prepare
```

This fetches the latest release `.tar.gz` assets from GitHub, computes their SHA-256 checksums, updates the manifest, and writes the exact 5 plain-text files needed by Flathub into `release-builds/flathub-pr/`:
- `io.github.revenge977.StremioEnhanced.yml`
- `io.github.revenge977.StremioEnhanced.desktop`
- `io.github.revenge977.StremioEnhanced.metainfo.xml`
- `stremio-enhanced.sh`
- `flathub.json`

*(Pass `--write-in-place` if you also want `flatpak/io.github.revenge977.StremioEnhanced.yml` updated in this repo.)*

### 3. Open the Pull Request on `flathub/flathub`
1. Fork **https://github.com/flathub/flathub** on GitHub.
2. Clone your fork and create a branch **from `new-pr`** (Flathub requires new app PRs to target `new-pr`, not `master`):
   ```bash
   git clone https://github.com/<your-username>/flathub.git
   cd flathub
   git checkout -b io.github.revenge977.StremioEnhanced origin/new-pr
   ```
3. Copy all 5 files from `release-builds/flathub-pr/` into the root of your `flathub` fork, commit, and push:
   ```bash
   cp /path/to/stremio-enhanced/release-builds/flathub-pr/* .
   git add .
   git commit -m "Add io.github.revenge977.StremioEnhanced"
   git push -u origin io.github.revenge977.StremioEnhanced
   ```
4. Open a Pull Request against **`flathub/flathub` branch `new-pr`**.

---

## Notes
- **No binary files in PR**: The 512×512 icon is copied from the release `.tar.gz` (`/app/stremio-enhanced/resources/icon.png`), so no `.png` binary is committed to the Flathub PR.
- **Automatic future updates**: `x-checker-data` + `flathub.json` (`automerge-flathubbot-prs: true`) let Flathub Bot automatically open and merge PRs whenever you publish a new GitHub Release.
- **Discord Rich Presence**: Works out of the box with Flathub Discord (`com.discordapp.Discord`). If you use a native/non-Flatpak Discord install on the host, users can run:
  ```bash
  flatpak override --user --filesystem=xdg-run/discord-ipc-0 io.github.revenge977.StremioEnhanced
  ```
