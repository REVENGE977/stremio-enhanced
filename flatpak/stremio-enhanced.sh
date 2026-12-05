#!/bin/bash
set -euo pipefail

export CHROME_DESKTOP="io.github.revenge977.stremio-enhanced.desktop"
export APP_PATH="${XDG_DATA_HOME:-$HOME/.local/share}/stremio-server"

if [ -f "/app/stremio-enhanced/resources/libmpv/libmpv.so.2" ]; then
    export ELECTRON_LIBMPV_PATH="/app/stremio-enhanced/resources/libmpv/libmpv.so.2"
fi

# Bridge Discord Flatpak IPC sockets for Discord Rich Presence
if [ -n "${XDG_RUNTIME_DIR:-}" ]; then
    for i in {0..9}; do
        src="${XDG_RUNTIME_DIR}/app/com.discordapp.Discord/discord-ipc-${i}"
        dst="${XDG_RUNTIME_DIR}/discord-ipc-${i}"
        if [ -S "${src}" ] && [ ! -e "${dst}" ]; then
            ln -sf "${src}" "${dst}" 2>/dev/null || true
        fi
    done
fi

EXTRA_FLAGS=("--gtk-version=3")
if [ -n "${STREMIO_ENHANCED_OZONE_PLATFORM:-}" ]; then
    EXTRA_FLAGS+=(
        "--enable-features=UseOzonePlatform,WaylandWindowDecorations"
        "--ozone-platform=${STREMIO_ENHANCED_OZONE_PLATFORM}"
    )
elif [ -n "${WAYLAND_DISPLAY:-}" ]; then
    EXTRA_FLAGS+=(
        "--enable-features=UseOzonePlatform,WaylandWindowDecorations"
        "--ozone-platform-hint=auto"
    )
fi

exec zypak-wrapper /app/stremio-enhanced/stremio-enhanced "${EXTRA_FLAGS[@]}" "$@"
