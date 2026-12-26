/**
 * Portable controller/gamepad types shared between native host adapters
 * (Electron SDL2, or Rust gilrs/SDL2 in stremio-shell-ng / linux / macos)
 * and the host-agnostic webview ControllerEngine.
 */

export type CanonicalButton =
    | 'a'
    | 'b'
    | 'x'
    | 'y'
    | 'lb'
    | 'rb'
    | 'lt'
    | 'rt'
    | 'select'
    | 'start'
    | 'l3'
    | 'r3'
    | 'dpup'
    | 'dpdown'
    | 'dpleft'
    | 'dpright';

export const CANONICAL_BUTTONS: readonly CanonicalButton[] = [
    'a', 'b', 'x', 'y',
    'lb', 'rb', 'lt', 'rt',
    'select', 'start',
    'l3', 'r3',
    'dpup', 'dpdown', 'dpleft', 'dpright',
] as const;

export type GlyphStyle = 'auto' | 'xbox' | 'playstation' | 'nintendo' | 'generic';
export type ResolvedGlyphStyle = Exclude<GlyphStyle, 'auto'>;
export type VirtualCursorMode = 'off' | 'toggle' | 'always';

export type NavAction =
    | 'navUp'
    | 'navDown'
    | 'navLeft'
    | 'navRight'
    | 'confirm'
    | 'back'
    | 'prevTab'
    | 'nextTab'
    | 'pageUp'
    | 'pageDown'
    | 'focusSearch'
    | 'openSettings'
    | 'toggleCursor';

export type PlayerAction =
    | 'playPause'
    | 'exitPlayer'
    | 'focusPlayerControls'
    | 'seekBack'
    | 'seekForward'
    | 'seekBackLong'
    | 'seekForwardLong'
    | 'volumeUp'
    | 'volumeDown'
    | 'prevChapter'
    | 'nextChapter'
    | 'cycleSubtitles'
    | 'toggleFullscreen'
    | 'toggleStats'
    | 'cycleAspectRatio'
    | 'cycleAudioMode'
    | 'openSubtitleSync'
    | 'openShaderMenu';

export interface ConnectedControllerInfo {
    id: string;
    name: string;
    glyphStyle: ResolvedGlyphStyle;
    isStandardMapped: boolean;
}

export interface ControllerAxesState {
    lx: number;
    ly: number;
    rx: number;
    ry: number;
}

export type ControllerButtonsState = Record<CanonicalButton, number>;

export type HostControllerEvent =
    | {
        type: 'connected';
        controller: ConnectedControllerInfo;
    }
    | {
        type: 'disconnected';
        id: string;
    }
    | {
        type: 'state';
        id: string;
        buttons: ControllerButtonsState;
        axes: ControllerAxesState;
        focused: boolean;
    }
    | {
        type: 'error';
        message: string;
    };

export interface ControllerMouseEvent {
    type: 'enter' | 'move' | 'down' | 'up' | 'wheel';
    x: number;
    y: number;
    viewportWidth?: number;
    viewportHeight?: number;
    deltaY?: number;
}

export interface ControllerKeyEvent {
    keyCode: string;
    modifiers?: Array<'shift' | 'control' | 'alt' | 'meta'>;
}

/**
 * Thin bridge between any native host (Electron or Rust webview)
 * and the portable webview ControllerEngine.
 */
export interface ControllerHostAdapter {
    setEnabled(enabled: boolean): Promise<{ ok: boolean; error?: string }>;
    getConnectedControllers(): Promise<ConnectedControllerInfo[]>;
    onEvent(cb: (event: HostControllerEvent) => void): () => void;
    sendMouseEvent(event: ControllerMouseEvent): void;
    sendKeyEvent?(event: ControllerKeyEvent): void;
    toggleFullscreen?(): void;
}

export interface ControllerConfig {
    version: number;
    enabled: boolean;
    ignoreUnfocused: boolean;
    leftDeadzone: number;
    rightDeadzone: number;
    repeatDelayMs: number;
    repeatIntervalMs: number;
    glyphStyle: GlyphStyle;
    cursorMode: VirtualCursorMode;
    cursorSpeed: number;
    navBindings: Record<NavAction, CanonicalButton[]>;
    playerBindings: Record<PlayerAction, CanonicalButton[]>;
}
