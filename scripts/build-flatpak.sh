#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_ID="io.github.revenge977.stremio-enhanced"
RUNTIME_VERSION="26.08"

ARCH=""
SKIP_ELECTRON_BUILD=false
DO_INSTALL=false
DO_LINT=false

usage() {
    cat <<EOF
Usage: $0 [options]

Build a Flatpak bundle for ${APP_ID}.

Options:
  --arch <x64|arm64>     Target architecture (defaults to host architecture)
  --skip-electron-build  Reuse existing release-builds/linux*-unpacked
  --install              Install the built .flatpak for the current user
  --lint                 Run flatpak-builder-lint after building
  -h, --help             Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --arch)
            ARCH="${2:-}"
            shift 2
            ;;
        --arch=*)
            ARCH="${1#*=}"
            shift
            ;;
        --skip-electron-build)
            SKIP_ELECTRON_BUILD=true
            shift
            ;;
        --install)
            DO_INSTALL=true
            shift
            ;;
        --lint)
            DO_LINT=true
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "Unknown option: $1" >&2
            usage
            exit 1
            ;;
    esac
done

if [[ -z "${ARCH}" ]]; then
    case "$(uname -m)" in
        x86_64|amd64) ARCH="x64" ;;
        aarch64|arm64) ARCH="arm64" ;;
        *)
            echo "Unsupported host architecture: $(uname -m)" >&2
            exit 1
            ;;
    esac
fi

if [[ "${ARCH}" == "x64" ]]; then
    FLATPAK_ARCH="x86_64"
    UNPACKED_REL="release-builds/linux-unpacked"
    UNPACKED_DIR="${ROOT_DIR}/release-builds/linux-unpacked"
elif [[ "${ARCH}" == "arm64" ]]; then
    FLATPAK_ARCH="aarch64"
    UNPACKED_REL="release-builds/linux-arm64-unpacked"
    UNPACKED_DIR="${ROOT_DIR}/release-builds/linux-arm64-unpacked"
else
    echo "Unsupported --arch value: ${ARCH} (expected x64 or arm64)" >&2
    exit 1
fi

if ! command -v flatpak >/dev/null 2>&1; then
    echo "flatpak is required. Install flatpak and try again." >&2
    exit 1
fi

cd "${ROOT_DIR}"

if [[ "${SKIP_ELECTRON_BUILD}" != true ]]; then
    echo "[build-flatpak] Building Electron Linux unpacked app (${ARCH})..."
    npm run "build:linux:${ARCH}"
elif [[ ! -d "${UNPACKED_DIR}" ]]; then
    echo "Missing unpacked Electron directory: ${UNPACKED_DIR}" >&2
    echo "Run without --skip-electron-build or run: npm run build:linux:${ARCH}" >&2
    exit 1
fi

echo "[build-flatpak] Ensuring Flathub user remote..."
flatpak remote-add --if-not-exists --user flathub https://dl.flathub.org/repo/flathub.flatpakrepo

REQUIRED_REFS=(
    "org.freedesktop.Platform//${RUNTIME_VERSION}"
    "org.freedesktop.Sdk//${RUNTIME_VERSION}"
    "org.electronjs.Electron2.BaseApp//${RUNTIME_VERSION}"
)

for ref in "${REQUIRED_REFS[@]}"; do
    if ! flatpak info --user --arch="${FLATPAK_ARCH}" "${ref}" >/dev/null 2>&1; then
        echo "[build-flatpak] Installing missing Flatpak ref: ${ref} (${FLATPAK_ARCH})..."
        flatpak install --user --noninteractive --arch="${FLATPAK_ARCH}" -y flathub "${ref}"
    fi
done

if command -v flatpak-builder >/dev/null 2>&1 && flatpak-builder --help 2>&1 | grep -q -- '--compose-url-policy'; then
    BUILDER_CMD=(flatpak-builder)
else
    if ! flatpak info --user org.flatpak.Builder//stable >/dev/null 2>&1; then
        echo "[build-flatpak] Installing org.flatpak.Builder..."
        flatpak install --user --noninteractive -y flathub org.flatpak.Builder//stable
    fi
    BUILDER_CMD=(flatpak run --user --filesystem="${ROOT_DIR}" org.flatpak.Builder)
    if [[ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ]] && command -v dbus-run-session >/dev/null 2>&1; then
        BUILDER_CMD=(dbus-run-session -- "${BUILDER_CMD[@]}")
    fi
fi

VERSION="$(tr -d '[:space:]' < "${ROOT_DIR}/version" 2>/dev/null || echo "1.3.0")"
mkdir -p "${ROOT_DIR}/release-builds"

TMP_MANIFEST="${ROOT_DIR}/.tmp.${APP_ID}.local.yml"
trap 'rm -f "${TMP_MANIFEST}"' EXIT

sed -e "s|../release-builds/linux-unpacked|${UNPACKED_REL}|g" \
    -e "s|path: stremio-enhanced.sh|path: flatpak/stremio-enhanced.sh|g" \
    -e "s|path: io.github.revenge977.stremio-enhanced.desktop|path: flatpak/io.github.revenge977.stremio-enhanced.desktop|g" \
    -e "s|path: io.github.revenge977.stremio-enhanced.metainfo.xml|path: flatpak/io.github.revenge977.stremio-enhanced.metainfo.xml|g" \
    "${ROOT_DIR}/flatpak/io.github.revenge977.stremio-enhanced.local.yml" > "${TMP_MANIFEST}"

echo "[build-flatpak] Building Flatpak (${FLATPAK_ARCH})..."
rm -rf "${ROOT_DIR}/flatpak-repo"

BUILDER_ARGS=(
    --force-clean
    --sandbox
    --user
    --disable-rofiles-fuse
    --arch="${FLATPAK_ARCH}"
    --repo="${ROOT_DIR}/flatpak-repo"
)

BUILDER_HELP="$("${BUILDER_CMD[@]}" --help 2>&1 || true)"
if grep -q -- '--mirror-screenshots-url' <<< "${BUILDER_HELP}"; then
    BUILDER_ARGS+=(--mirror-screenshots-url=https://dl.flathub.org/media)
fi
if grep -q -- '--compose-url-policy' <<< "${BUILDER_HELP}"; then
    BUILDER_ARGS+=(--compose-url-policy=full)
fi

"${BUILDER_CMD[@]}" \
    "${BUILDER_ARGS[@]}" \
    "${ROOT_DIR}/flatpak-build" \
    "${TMP_MANIFEST}"

if command -v ostree >/dev/null 2>&1 && [[ -d "${ROOT_DIR}/flatpak-build/files/share/app-info/media" ]]; then
    echo "[build-flatpak] Committing mirrored screenshots ref (screenshots/${FLATPAK_ARCH})..."
    ostree commit \
        --repo="${ROOT_DIR}/flatpak-repo" \
        --canonical-permissions \
        --branch="screenshots/${FLATPAK_ARCH}" \
        "${ROOT_DIR}/flatpak-build/files/share/app-info/media"
fi

BUNDLE_PATH="${ROOT_DIR}/release-builds/stremio-enhanced-${VERSION}-${FLATPAK_ARCH}.flatpak"
echo "[build-flatpak] Creating bundle: ${BUNDLE_PATH}"
flatpak build-bundle \
    --arch="${FLATPAK_ARCH}" \
    "${ROOT_DIR}/flatpak-repo" \
    "${BUNDLE_PATH}" \
    "${APP_ID}"

echo "[build-flatpak] Done: ${BUNDLE_PATH}"

if [[ "${DO_INSTALL}" == true ]]; then
    echo "[build-flatpak] Installing bundle for current user..."
    flatpak install --user -y --reinstall "${BUNDLE_PATH}"
fi

if [[ "${DO_LINT}" == true ]]; then
    bash "${ROOT_DIR}/scripts/lint-flatpak.sh"
fi
