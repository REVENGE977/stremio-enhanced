#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_ID="io.github.revenge977.StremioEnhanced"

if ! command -v flatpak >/dev/null 2>&1; then
    echo "flatpak is required to run flatpak-builder-lint." >&2
    exit 1
fi

if ! flatpak info --user org.flatpak.Builder//stable >/dev/null 2>&1; then
    echo "Installing org.flatpak.Builder..."
    flatpak remote-add --if-not-exists --user flathub https://dl.flathub.org/repo/flathub.flatpakrepo
    flatpak install --user --noninteractive -y flathub org.flatpak.Builder//stable
fi

echo "[lint-flatpak] Linting AppStream metainfo..."
flatpak run --user --command=flatpak-builder-lint org.flatpak.Builder \
    appstream "${ROOT_DIR}/flatpak/${APP_ID}.metainfo.xml"

echo "[lint-flatpak] Linting Flathub manifest..."
flatpak run --user --command=flatpak-builder-lint org.flatpak.Builder \
    manifest "${ROOT_DIR}/flatpak/${APP_ID}.yml"

if [[ -d "${ROOT_DIR}/flatpak-build" ]]; then
    echo "[lint-flatpak] Linting flatpak-build..."
    flatpak run --user --command=flatpak-builder-lint org.flatpak.Builder \
        builddir "${ROOT_DIR}/flatpak-build"
fi

if [[ -d "${ROOT_DIR}/flatpak-repo" ]]; then
    echo "[lint-flatpak] Linting flatpak-repo..."
    flatpak run --user --command=flatpak-builder-lint org.flatpak.Builder \
        repo "${ROOT_DIR}/flatpak-repo"
fi

echo "[lint-flatpak] All checks passed!"
