#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_ID="io.github.revenge977.stremio-enhanced"

if ! command -v flatpak >/dev/null 2>&1; then
    echo "flatpak is required to run flatpak-builder-lint." >&2
    exit 1
fi

if ! flatpak info --user org.flatpak.Builder//stable >/dev/null 2>&1; then
    echo "Installing org.flatpak.Builder..."
    flatpak remote-add --if-not-exists --user flathub https://dl.flathub.org/repo/flathub.flatpakrepo
    flatpak install --user --noninteractive -y flathub org.flatpak.Builder//stable
fi

run_lint_with_retry() {
    local max_attempts=4
    local delay=5
    local attempt=1
    local output=""
    local status=0

    while true; do
        status=0
        output="$("$@" 2>&1)" || status=$?
        printf '%s\n' "${output}"
        if [[ ${status} -eq 0 ]]; then
            return 0
        fi
        if (( attempt < max_attempts )) && grep -qE 'Unexpected status code: (429|5[0-9]{2})|timed out|Temporary failure|Could not resolve|Connection reset' <<< "${output}"; then
            echo "[lint-flatpak] Transient network error (attempt ${attempt}/${max_attempts}); retrying in ${delay}s..." >&2
            sleep "${delay}"
            attempt=$((attempt + 1))
            delay=$((delay * 2))
            continue
        fi
        return "${status}"
    done
}

echo "[lint-flatpak] Linting AppStream metainfo..."
run_lint_with_retry flatpak run --user --filesystem="${ROOT_DIR}" --command=flatpak-builder-lint org.flatpak.Builder \
    appstream "${ROOT_DIR}/flatpak/${APP_ID}.metainfo.xml"

echo "[lint-flatpak] Linting Flathub manifest..."
flatpak run --user --filesystem="${ROOT_DIR}" --command=flatpak-builder-lint org.flatpak.Builder \
    manifest "${ROOT_DIR}/flatpak/${APP_ID}.yml"

if [[ -d "${ROOT_DIR}/flatpak-build" ]]; then
    echo "[lint-flatpak] Linting flatpak-build..."
    flatpak run --user --filesystem="${ROOT_DIR}" --command=flatpak-builder-lint org.flatpak.Builder \
        builddir "${ROOT_DIR}/flatpak-build"
fi

if [[ -d "${ROOT_DIR}/flatpak-repo" ]]; then
    if command -v ostree >/dev/null 2>&1 && ostree refs --repo="${ROOT_DIR}/flatpak-repo" | grep -q '^screenshots/'; then
        echo "[lint-flatpak] Linting flatpak-repo..."
        flatpak run --user --filesystem="${ROOT_DIR}" --command=flatpak-builder-lint org.flatpak.Builder \
            repo "${ROOT_DIR}/flatpak-repo"
    else
        echo "[lint-flatpak] Skipping repo lint (no mirrored screenshots/ ref in local flatpak-repo; Flathub CI mirrors screenshots)."
    fi
fi

echo "[lint-flatpak] All checks passed!"
