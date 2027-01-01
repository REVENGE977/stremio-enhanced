/**
 * Centralized constants for Stremio Enhanced
 * Using constants instead of magic strings improves maintainability
 */

// CSS Selectors used to interact with Stremio's UI
// Note: These may need updating when Stremio updates their class names
export const SELECTORS = {
    // Settings page (Stremio Web 5.1+): a sidebar of link groups next to a pane showing one page
    // on wide viewports (>1000px), or a single-pane hub menu inside page-container on narrow viewports.
    // Matched by class-name prefix, because the hash suffixes change with every Stremio Web build.
    SETTINGS_CONTENT: '[class*="settings-content-"]',
    NAV_MENU: '[class*="settings-content-"] > nav',
    SETTINGS_PANE: '[class*="settings-content-"] > [class*="pane-"]',
    SETTINGS_PAGE_CONTAINER: '[class*="settings-content-"] > [class*="pane-"] > [class*="page-container-"]',
    SETTINGS_PAGE: '[class*="settings-content-"] > [class*="pane-"] > [class*="page-container-"] > [class*="page-"]',
    SETTINGS_HUB: '[class*="settings-content-"] > [class*="pane-"] > [class*="page-container-"] > [class*="hub-"]',
    SETTINGS_GROUP: '[class*="page-container-"] > [class*="page-"] > section[class*="group-"]',
    SETTINGS_SEARCH_INPUT: '[class*="search-field-"] input, input[type="search"]',
    SETTINGS_RESULTS: '[class*="results-"]',
    SETTINGS_RESULTS_GROUP: 'section[class*="group-"], [class*="group-"]',
    SETTINGS_RESULTS_COUNT: '[class*="count-"]',
    SETTINGS_RESULTS_EMPTY: '[class*="empty-"]',
    THEMES_CATEGORY: '#enhanced > [data-category="themes"]',
    PLUGINS_CATEGORY: '#enhanced > [data-category="plugins"]',
    ROUTE_CONTAINER: '.route-container:last-child .route-content',
    SEARCH_INPUT: '[class*="search-input-"]',
} as const;

// CSS Classes used for styling
export const CLASSES = {
    // Option rows, toggles, buttons, and cards use Stremio Enhanced's own stable classes
    // styled via Stremio Web CSS variables (see settingsStyles.ts and uiControlsStyles.ts).
    OPTION: 'enhanced-option',
    CONTENT: 'enhanced-option-content',
    BUTTON: 'enhanced-button',
    TOGGLE: 'enhanced-toggle',
    SELECTED: 'selected-S7SeK',
    INSTALL_BUTTON: 'is-install',
    UNINSTALL_BUTTON: 'is-uninstall',
    APPLIED_BUTTON: 'is-applied',
    CHECKED: 'checked',
} as const;

// Icons (SVG strings or paths)
export const ICONS = {
    PLUGIN: "M413.7 246.1H386c-0.53-0.01-1.03-0.23-1.4-0.6-0.37-0.37-0.59-0.87-0.6-1.4v-77.2a38.94 38.94 0 0 0-11.4-27.5 38.94 38.94 0 0 0-27.5-11.4h-77.2c-0.53-0.01-1.03-0.23-1.4-0.6-0.37-0.37-0.59-0.87-0.6-1.4v-27.7c0-27.1-21.5-49.9-48.6-50.3-6.57-0.1-13.09 1.09-19.2 3.5a49.616 49.616 0 0 0-16.4 10.7 49.823 49.823 0 0 0-11 16.2 48.894 48.894 0 0 0-3.9 19.2v28.5c-0.01 0.53-0.23 1.03-0.6 1.4-0.37 0.37-0.87 0.59-1.4 0.6h-77.2c-10.5 0-20.57 4.17-28 11.6a39.594 39.594 0 0 0-11.6 28v70.4c0.01 0.53 0.23 1.03 0.6 1.4 0.37 0.37 0.87 0.59 1.4 0.6h26.9c29.4 0 53.7 25.5 54.1 54.8 0.4 29.9-23.5 57.2-53.3 57.2H50c-0.53 0.01-1.03 0.23-1.4 0.6-0.37 0.37-0.59 0.87-0.6 1.4v70.4c0 10.5 4.17 20.57 11.6 28s17.5 11.6 28 11.6h70.4c0.53-0.01 1.03-0.23 1.4-0.6 0.37-0.37 0.59-0.87 0.6-1.4V441.2c0-30.3 24.8-56.4 55-57.1 30.1-0.7 57 20.3 57 50.3v27.7c0.01 0.53 0.23 1.03 0.6 1.4 0.37 0.37 0.87 0.59 1.4 0.6h71.1a38.94 38.94 0 0 0 27.5-11.4 38.958 38.958 0 0 0 11.4-27.5v-78c0.01-0.53 0.23-1.03 0.6-1.4 0.37-0.37 0.87-0.59 1.4-0.6h28.5c27.6 0 49.5-22.7 49.5-50.4s-23.2-48.7-50.3-48.7Z",
    THEME: "M4 3h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm2 9h6a1 1 0 0 1 1 1v3h1v6h-4v-6h1v-2H5a1 1 0 0 1-1-1v-2h2v1zm11.732 1.732l1.768-1.768 1.768 1.768a2.5 2.5 0 1 1-3.536 0z",
    MARKETPLACE: "M19 6h-2c0-2.76-2.24-5-5-5S7 3.24 7 6H5c-1.1 0-1.99.9-1.99 2L3 20c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm-7-3c1.66 0 3 1.34 3 3H9c0-1.66 1.34-3 3-3zm7 17H5V8h14v12zm-7-8c-1.66 0-3-1.34-3-3H7c0 2.76 2.24 5 5 5s5-2.24 5-5h-2c0 1.66-1.34 3-3 3z",
    PLAYER: "M10 16.5l6-4.5-6-4.5v9zM12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z",
    CONTROLLER: "M21.58 16.09l-1.09-7.66C20.21 6.46 18.52 5 16.53 5H7.47C5.48 5 3.79 6.46 3.51 8.43l-1.09 7.66C2.2 17.63 3.39 19 4.94 19c.68 0 1.32-.27 1.8-.75L9 16h6l2.25 2.25c.48.48 1.13.75 1.8.75 1.56 0 2.75-1.37 2.53-2.91zM11 11H9v2H8v-2H6v-1h2V8h1v2h2v1zm4-1c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1zm2 3c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1z",
    GENERAL: "M3 17v2h6v-2H3zM3 5v2h10V5H3zm10 16v-2h8v-2h-8v-2h-2v6h2zM7 9v2H3v2h4v2h2V9H7zm14 4v-2H11v2h10zm-6-4h2V7h4V5h-4V3h-2v6z",
    SERVER: "M20 13H4c-.55 0-1 .45-1 1v6c0 .55.45 1 1 1h16c.55 0 1-.45 1-1v-6c0-.55-.45-1-1-1zm-1 5h-2v-2h2v2zm-4 0h-2v-2h2v2zM20 3H4c-.55 0-1 .45-1 1v6c0 .55.45 1 1 1h16c.55 0 1-.45 1-1V4c0-.55-.45-1-1-1zm-1 5h-2V6h2v2zm-4 0h-2V6h2v2z",
    UPDATE: "M21 10.12h-6.78l2.74-2.82c-2.73-2.7-7.15-2.8-9.88-.1-2.73 2.71-2.73 7.08 0 9.79s7.15 2.71 9.88 0C18.32 15.65 19 14.08 19 12.1h2c0 1.98-.88 4.55-2.64 6.29-3.51 3.48-9.21 3.48-12.72 0-3.5-3.47-3.53-9.11-.02-12.58s9.14-3.47 12.65 0L21 3v7.12zM12.5 8v4.25l3.5 2.08-.72 1.21L11 13V8h1.5z",
    DOWNLOAD: "M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z",
    MAXIMIZE: "M3,3H21V21H3V3M5,5V19H19V5H5Z",
    RESTORE: "M4,8H8V4H20V16H16V20H4V8M16,8V14H18V6H10V8H16M6,12V18H14V12H6Z",
} as const;

// Address of the Enhanced settings pages (#/settings/enhanced/themes, /plugins, /marketplace, /downloads, /player, /controller, /general, /server, /updates)
export const ENHANCED_ROUTE = '#/settings/enhanced';

// LocalStorage keys
export const STORAGE_KEYS = {
    ENABLED_PLUGINS: 'enabledPlugins',
    CURRENT_THEME: 'currentTheme',
    DISCORD_RPC: 'discordrichpresence',
    CHECK_UPDATES_ON_STARTUP: 'checkForUpdatesOnStartup',
    AUTO_DOWNLOAD_UPDATES: 'autoDownloadUpdates',
    INCLUDE_PREVIEW_UPDATES: 'includePreviewUpdates',
    SKIPPED_CLIENT_VERSION: 'skippedClientVersion',
    AUTOKILL_SERVICE: 'autokillService',
    FASTER_TORRENTS_OFFERED: 'fasterTorrentsOffered',
    EXTERNAL_PLAYER: 'externalPlayer',
    EXTERNAL_PLAYER_VLC_PATH: 'externalPlayerVlcPath',
    EXTERNAL_PLAYER_MPV_PATH: 'externalPlayerMpvPath',
    EXTERNAL_PLAYER_POTPLAYER_PATH: 'externalPlayerPotPlayerPath',
    CLOSE_TO_TRAY: 'closeToTray',
    LIST_COLUMNS: 'enhanced_list_columns',
    LIST_WIDTH: 'enhanced_list_width',
    CONTROLLER_CONFIG: 'enhanced_controller_config',
    DOWNLOAD_FOLDER: 'enhanced_download_folder',
    CLOSE_VIDEO_ACTION: 'enhanced_close_video_action',
} as const;

/**
 * Maps a player name to its custom-path key in settings backups. Older versions also kept the paths in
 * localStorage under these keys; the main process stores them now (see TrustedPaths).
 */
export const PLAYER_PATH_STORAGE_KEY: Record<string, string> = {
    vlc: STORAGE_KEYS.EXTERNAL_PLAYER_VLC_PATH,
    mpv: STORAGE_KEYS.EXTERNAL_PLAYER_MPV_PATH,
    potplayer: STORAGE_KEYS.EXTERNAL_PLAYER_POTPLAYER_PATH,
} as const;

/** The error for a download that's already in the queue. */
export const ALREADY_DOWNLOADING = 'Already downloading';

// IPC Channel names for main <-> renderer communication
export const IPC_CHANNELS = {
    MINIMIZE_WINDOW: 'minimize-window',
    MAXIMIZE_WINDOW: 'maximize-window',
    WINDOW_MAXIMIZED: 'window-maximized',
    WINDOW_HIDDEN_CHANGED: 'window-hidden-changed',
    DRAG_WINDOW: 'drag-window',
    DRAG_WINDOW_START: 'drag-window-start',
    PIP_SET: 'pip-set',
    PIP_STATE_CHANGED: 'pip-state-changed',
    PIP_DRAG_START: 'pip-drag-start',
    PIP_DRAG_MOVE: 'pip-drag-move',
    PIP_DRAG_END: 'pip-drag-end',
    PIP_RESIZE_START: 'pip-resize-start',
    PIP_RESIZE_MOVE: 'pip-resize-move',
    PIP_RESIZE_END: 'pip-resize-end',
    IS_MAXIMIZED: 'is-window-maximized',
    CLOSE_WINDOW: 'close-window',
    SET_CLOSE_TO_TRAY: 'set-close-to-tray',
    GET_CLOSE_TO_TRAY: 'get-close-to-tray',
    SET_ESC_EXIT_FULLSCREEN: 'set-esc-exit-fullscreen',
    EXTERNAL_PLAYER_POSITION: 'external-player-position',
    EXTERNAL_PLAYER_CLOSED: 'external-player-closed',
    SET_TRANSPARENCY: 'set-transparency',
    GET_TRANSPARENCY_STATUS: 'get-transparency-status',
    SET_AUTOKILL_SERVICE: 'set-autokill-service',
    GET_AUTOKILL_SERVICE_STATUS: 'get-autokill-service-status',
    FULLSCREEN_CHANGED: 'fullscreen-changed',
    GET_HARDWARE_ACCELERATION: 'get-hardware-acceleration',
    SET_HARDWARE_ACCELERATION: 'set-hardware-acceleration',
    GET_INTERFACE_ZOOM: 'get-interface-zoom',
    SET_INTERFACE_ZOOM: 'set-interface-zoom',
    INTERFACE_ZOOM_CHANGED: 'interface-zoom-changed',
    PLAYING_TORRENT_CHANGED: 'playing-torrent-changed',
    PLAYER_OPENING: 'player-opening',
    LAUNCH_EXTERNAL_PLAYER: 'launch-external-player',
    GET_EXTERNAL_PLAYER: 'get-external-player',
    SET_EXTERNAL_PLAYER: 'set-external-player',
    GET_EXTERNAL_PLAYER_PATHS: 'get-external-player-paths',
    GET_CUSTOM_PLAYER_PATHS: 'get-custom-player-paths',
    SET_CUSTOM_PLAYER_PATH: 'set-custom-player-path',
    ENQUEUE_DOWNLOADS: 'enqueue-downloads',
    GET_DOWNLOADS: 'get-downloads',
    RETRY_DOWNLOAD: 'retry-download',
    PAUSE_DOWNLOAD: 'pause-download',
    RESUME_DOWNLOAD: 'resume-download',
    REMOVE_FAILED_DOWNLOAD: 'remove-failed-download',
    GET_ALL_DOWNLOADED: 'get-all-downloaded',
    SCAN_IMPORTABLE: 'scan-importable',
    IMPORT_DOWNLOADED: 'import-downloaded',
    GET_DISK_SPACE: 'get-disk-space',
    CANCEL_DOWNLOAD: 'cancel-download',
    SHOW_DOWNLOAD: 'show-download',
    GET_DOWNLOADS_PATH: 'get-downloads-path',
    CHOOSE_DOWNLOAD_FOLDER: 'choose-download-folder',
    GET_DOWNLOADED: 'get-downloaded',
    DELETE_DOWNLOADED: 'delete-downloaded',
    GET_LIBRARY_SERVER_URL: 'get-library-server-url',
    DOWNLOAD_PROGRESS: 'download-progress',
    PRELOAD_GET_PREFS: 'preload-get-prefs',
    PRELOAD_SET_PREFS: 'preload-set-prefs',
    PRELOAD_GET_STATUS: 'preload-get-status',
    PRELOAD_STATUS_CHANGED: 'preload-status-changed',
    PRELOAD_UPDATE_CONTEXT: 'preload-update-context',
    PRELOAD_LOAD_HINT: 'preload-load-hint',
    PRELOAD_TRIGGER_NEXT: 'preload-trigger-next',
    PRELOAD_MARK_WATCHED: 'preload-mark-watched',
    PRELOAD_CLEAR_CACHE: 'preload-clear-cache',
    PRELOAD_GET_CACHE_INFO: 'preload-get-cache-info',
    PRELOAD_CHOOSE_LOCATION: 'preload-choose-location',
    CONTROLLER_SET_ENABLED: 'controller-set-enabled',
    CONTROLLER_GET_CONNECTED: 'controller-get-connected',
    CONTROLLER_EVENT: 'controller-event',
    CONTROLLER_MOUSE_EVENT: 'controller-mouse-event',
    CONTROLLER_KEY_EVENT: 'controller-key-event',
    CONTROLLER_TOGGLE_FULLSCREEN: 'controller-toggle-fullscreen',
    SERVER_GET_STATUS: 'server-get-status',
    SERVER_OPEN_FOLDER: 'server-open-folder',
    SERVER_START: 'server-start',
    SERVER_CHECK_LATEST: 'server-check-latest',
    SERVER_PREPARE_UPDATE: 'server-prepare-update',
    SERVER_SKIP_VERSION: 'server-skip-version',
    SERVER_OPTIMIZE_SETTINGS: 'server-optimize-settings',
    SERVER_GET_TORRENT_LIMITS: 'server-get-torrent-limits',
    SERVER_WAIT_ONLINE: 'server-wait-online',
    SERVER_RESTARTED: 'server-restarted',
    UPDATE_CHECK: 'update-check',
    UPDATE_GET_STATE: 'update-get-state',
    UPDATE_DOWNLOAD: 'update-download',
    UPDATE_INSTALL: 'update-install',
    UPDATE_OPEN_DOWNLOADED: 'update-open-downloaded',
    UPDATE_STATE_CHANGED: 'update-state-changed',
    EXPORT_SETTINGS: 'export-settings',
    IMPORT_SETTINGS: 'import-settings',
} as const;

// File extensions for mods
export const FILE_EXTENSIONS = {
    THEME: '.theme.css',
    PLUGIN: '.plugin.js',
    PLUGIN_CONFIG: '.plugin.json'
} as const;

// URLs
export const URLS = {
    STREMIO_WEB: 'https://web.stremio.com/',
    STREMIO_WEB_ADD_ADDON: 'https://web.stremio.com/#/addons?addon=',
    REGISTRY: 'https://raw.githubusercontent.com/REVENGE977/stremio-enhanced-registry/refs/heads/main/registry.json',
    VERSION_CHECK: 'https://github.com/REVENGE977/stremio-enhanced/raw/main/version',
    RELEASES_API: 'https://api.github.com/repos/REVENGE977/stremio-enhanced/releases/latest',
    RELEASES_LIST_API: 'https://api.github.com/repos/REVENGE977/stremio-enhanced/releases?per_page=20',
    RELEASES_PAGE: 'https://github.com/REVENGE977/stremio-enhanced/releases/latest',
    RELEASES_ALL_PAGE: 'https://github.com/REVENGE977/stremio-enhanced/releases',
    STREMIO_SERVICE_GITHUB_API: "https://api.github.com/repos/Stremio/stremio-service/releases/latest",
    STREMIO_SERVICE_DOWNLOAD_PAGE: "https://www.stremio.com/download-service"
} as const;

// server.js (Stremio streaming server) Download URL
// Only ever show this link or open it in the browser. Because of licensing, the app must never download
// server.js itself or include it in a build; the user has to set it up manually.
export const SERVER_JS_URL = "https://dl.strem.io/server/v4.20.17/desktop/server.js";

// FFmpeg Download URLs
export const FFMPEG_URLS = {
    win32: {
        x64: "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
        arm64: "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-winarm64-gpl.zip",
    },
    darwin: {
        x64: "https://ffmpeg.martin-riedl.de/download/macos/amd64/1766437297_8.0.1/ffmpeg.zip",
        arm64: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1766430132_8.0.1/ffmpeg.zip",
    },
    linux: {
        x64: "https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz",
        arm64: "https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-arm64-static.tar.xz",
    },
} as const;

// FFprobe Download URLs for macOS
export const MACOS_FFPROBE_URLS = {
    x64: "https://ffmpeg.martin-riedl.de/download/macos/amd64/1766437297_8.0.1/ffprobe.zip",
    arm64: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1766430132_8.0.1/ffprobe.zip",
} as const;

// Discord RPC
export const DISCORD = {
    CLIENT_ID: '1200186750727893164',
    RECONNECT_INTERVAL: 10000,
    DEFAULT_IMAGE: '1024stremio',
} as const;

// Timeouts
export const TIMEOUTS = {
    ELEMENT_WAIT: 10000,
    INSTALL_COMPLETION: 120000,
    SERVICE_CHECK_INTERVAL: 5000,
    SERVER_STARTUP_WAIT: 10 * 60 * 1000,
    SERVER_RELOAD_WAIT: 15 * 1000,
    CORESTATE_RETRY_INTERVAL: 1000,
    CORESTATE_MAX_RETRIES: 30,
} as const;

// Enhanced Plugins API
export const ENHANCED_API = {
    GET_SETTING: 'get-plugin-setting',
    GET_SETTINGS: 'get-plugin-settings',
    SAVE_SETTING: 'save-plugin-setting',
    REGISTER_SETTINGS: 'register-plugin-settings',
    GET_REGISTERED_SETTINGS: 'get-registered-schema',
    CLEAR_REGISTERED_SETTINGS: 'clear-registered-schema',
    ON_SETTINGS_SAVED: "on-plugin-settings-saved",
    SHOW_ALERT: 'show-alert',
    SHOW_PROMPT: 'show-prompt',
    // Embedded libmpv & Stremio Native Shell IPC
    MPV: {
        SHELL_IPC_TO_MAIN: 'stremio-shell-ipc',
        SHELL_IPC_TO_RENDERER: 'stremio-shell-ipc-response',
        IS_AVAILABLE: 'mpv-is-available',
        BACKEND_INFO: 'mpv-backend-info',
        RENDERER_READY: 'mpv-renderer-ready',
        RESIZE: 'mpv-resize',
        SOFTWARE_FRAME: 'mpv-software-frame',
        SOFTWARE_FRAME_ACK: 'mpv-software-frame-ack',
        SHARED_TEXTURE_FRAME: 'mpv:shared-texture-frame',
        SHARED_TEXTURE_ACK: 'mpv:shared-texture-ack',
        SHARED_TEXTURE_ERROR: 'mpv:shared-texture-error',
        COMMAND: 'mpv-command',
        SET_PROPERTY: 'mpv-set-property',
        GET_PROPERTY: 'mpv-get-property',
        STOP: 'mpv-stop',
        GET_PLAYBACK_STATS: 'mpv-get-playback-stats',
        GET_CHAPTERS: 'mpv-get-chapters',
        CHAPTERS_UPDATED: 'mpv-chapters-updated',
        GET_PLAYER_PREFS: 'mpv-get-player-prefs',
        SET_SHADER_PRESET: 'mpv-set-shader-preset',
        SET_THUMBNAIL_PREVIEW: 'mpv-set-thumbnail-preview',
        SET_CHAPTER_MARKERS: 'mpv-set-chapter-markers',
        SET_FRAME_INTERPOLATION: 'mpv-set-frame-interpolation',
        SET_ASPECT_RATIO: 'mpv-set-aspect-ratio',
        SET_AUDIO_MODE: 'mpv-set-audio-mode',
        SET_SUB_SCALE: 'mpv-set-sub-scale',
        SET_SUB_SIZE_STEP: 'mpv-set-sub-size-step',
        SET_SUB_FONT: 'mpv-set-sub-font',
        SET_SUB_FONT_OVERRIDE_ASS: 'mpv-set-sub-font-override-ass',
        GET_SYSTEM_FONTS: 'mpv-get-system-fonts',
        GET_SUBTITLE_SYNC_DATA: 'mpv-get-subtitle-sync-data',
        APPLY_SUBTITLE_DELAY: 'mpv-apply-subtitle-delay',
        FETCH_SUBTITLE_CUES: 'mpv-fetch-subtitle-cues',
        SET_VIDEO_PLAYER: 'mpv-set-video-player',
        SET_MPV_CONFIG_LOCATION: 'mpv-set-config-location',
        BROWSE_MPV_CONFIG_FILE: 'mpv-browse-config-file',
        REQUEST_THUMBNAIL: 'mpv-request-thumbnail',
        THUMBNAIL_READY: 'mpv-thumbnail-ready',
    }
} as const;
