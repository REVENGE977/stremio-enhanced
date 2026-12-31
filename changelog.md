## Update v0.3
- Now relies on [Stremio Service](https://github.com/Stremio/stremio-service) to run (if stremio service isn't installed it will guide the user to install it). This is means you will get a similar streaming experience to the official app.
- Checks if the installed version is the latest version or not. Startup checking can be disabled from the settings (not tested yet).
- Made a new plugin called "BetterEpisodesList." The idea is to add a new season option in shows that says "all." When the option is chosen, the plugin will take all of the episodes available in a show (except specials) and put them in one list for you, numbered as they are in one list. This is very useful for shows like One Piece, Where in other platforms the episodes are listed as they are in one season. This plugin brings that to Stremio. The plugin also adds a search bar for the user to search episodes, which is a feature apparent in [Stremio Web](https://web.stremio.com/).
- Now shows the list of plugins/themes in more details. It will show the details provided in the meta data (the first few comment lines). You can check examples/BetterEpisodesList.plugin.js.
- The source is a bit more organized now.
- Fixed the flag for --devtools. Now if the user launches stremio-enhanced with the flag --devtools it will open the F12 devtools on launch properly.
- Added the hotkey Ctrl+Shift+I to open the devtools.
- Added the flag --no-stremio-service for users who don't want to use stremio service and override the streaming server URL from the settings.
- Now sets the background to black on startup, so you don't get flashbanged on launch.

*Note: I've only tested the update on Windows.*

## Update v0.4
- Implemented a plugin/theme update checker.
- Added hotkeys for zooming in/out Ctrl+= and Ctrl+-.

*Note: I've only tested the update on Windows.*

## Update v0.5
- Added [Discord Rich Presence](https://github.com/discordjs/RPC) (disabled by default and can be toggled from the settings).
- Now uses [winston](https://www.npmjs.com/package/winston) for logging.
- Now kills [Stremio Service](https://github.com/Stremio/stremio-service) when the app is closed.

*Note: I've only tested the update on Windows.*

## Update v0.6
- I Made it so it doesn't rely on a webserver just to load themes anymore (I don't know why I had it working that way before tbh).
- Now, instead of having to copy the default theme css and modify it, you can just make a new file and put all of your CSS changes, making it easier to make and modify themes now.

*Note: I've only tested the update on Windows.*


## Update v0.7
- Fixed an issue where options in the settings menu that are part of the regular stremio were not working.
- Codebase improvements
#### knowns issues that have not been solved here:
- Not sure if this works on macOS or not. [Although the stremio service path detection issue shouldn't be there anymore](https://github.com/REVENGE977/stremio-enhanced-community/pull/16).
- Changing audio tracks isn't supported.
  
*Note: I've only tested the update on Windows. I do not have access to a mac at the moment*

## Update v0.7.1
This should've been part of v0.7 tbh, but I rushed the previous release for no reason.
- Better DiscordRPC implementation.
  - Now supports movies as well, not just shows like before.
  - Better rich presence looks. Now if available, it will show the poster of what you're watching instead of the stremio icon.
  - Supports other navbar tabs like browse and settings etc.
- Codebase improvements. Now StremioService-related things are in their own separate class under ./utils/StremioService.ts

**I am soon planning move on from https://app.strem.io/shell-v4.4/ and use https://web.stremio.com/ instead. It will take some work but it will fix the [multiple audio tracks issue](https://github.com/REVENGE977/stremio-enhanced-community/issues/3) and make this project more in-line with the newest features added to Stremio.**

*Note: I've only tested the update on Windows. I do not have access to a mac at the moment*

## Update v0.8
#### This is so far the closest experience to the official app while still having the functionality and customizability of plugins and themes!
- **Now uses [Stremio Web v5](https://web.stremio.com/) instead of [Stremio shell-v4.4](https://app.strem.io/shell-v4.4/). This means:**
  - Support for multiple audio tracks, allowing you to switch audio tracks as you would in the official app.
  - Subtitles menu is working more often than not now.
  - Access to the latest features, like the episode search bar.
- **Way faster launch time:** The [StremioService.isProcessRunning()](https://github.com/REVENGE977/stremio-enhanced-community/blob/main/src/utils/StremioService.ts#L81) method was previously taking too long to execute, which has now been resolved.
- **More consistent Discord Rich Presence.**
- **Stremio Service can now be placed in the same directory as the app:** You can now download the [.zip archive of Stremio Service](https://github.com/Stremio/stremio-service/releases/tag/v0.1.13), extract it in the same directory as Stremio Enhanced, and it should be recognized. Previously, Stremio Service had to be installed on your system using the setup file.
- **Better codebase:** Instead of embedding HTML/JS as strings in the source code, most HTML/JS components are now separate files inside ./src/components. This makes debugging and making changes much easier.
- **Improved logging:** Class names are now displayed in log messages.


**Notes:**
- This update has only been tested on Windows. I do not currently have access to a Mac but may create a macOS Virtual Machine for testing in the near future.
- Since this project now uses [Stremio Web v5](https://web.stremio.com/), this means most, if not all, previous themes and plugins are no longer compatible and will require an update. This is because in [Stremio Web v5](https://web.stremio.com/), the UI has different structure, classes and ids are different, etc. So far I've only updated [Amoled theme](https://github.com/REVENGE977/StremioAmoledTheme) and [SlashToSearch](https://github.com/REVENGE977/SlashToSearch) to work on this version. I'll work on updating [BetterEpisodeList](https://github.com/REVENGE977/BetterEpisodeList) soon.

## Update v0.9
- **Improved Discord Rich Presence:**
  - Now works even if you launch Stremio Enhanced first then you launch Discord.
  - Now shows the watching status type instead of playing if you're watching something.
- **Custom update modal:** Now displays a custom new update dialog that shows release notes on new updates.

## Update v0.9.1
This is just a small update to fix compatibility issues in Linux/macOS. 

- Changed file paths to use path.join for cross-platform compatibility.
- Improved the StremioService class to check for Flatpak installation.
- Fixed an issue where, on Linux, Stremio Enhanced attempted to use `process.env.APPDATA` to locate AppData, which doesn't exist on Linux and returned undefined instead. Now it will use the .config folder on Linux instead.
- Now correctly opens the file explorer on the operating system the user is using. Previously, clicking "OPEN THEMES FOLDER" or "OPEN PLUGINS FOLDER" in the settings menu had no effect on non-Windows systems.

Just like the latest release, I'm providing stremio-service bundled builds but this time also for macOS (x64) and Linux.

This is what I tested:
- On Linux, I Installed Stremio Service using [Flatpak](https://flathub.org/apps/com.stremio.Service). & also tested the service bundled build.
- On macOS (x86, Intel), I installed Stremio Service using StremioService.dmg [from here](https://dl.strem.io/stremio-service/v0.1.13/StremioService.dmg).
- On Windows, I tested both the service-bundled build and the regular build.

Soon, I'll transition from using Electron Packager to Electron Builder, which will fix some cross-platform compatibility issues.

**Note:** The macOS arm build may not work (you can run directly from source until the issue is fixed). The x86 is tested and should work.

[Also, the stremio-aniskip plugin is out. Give it a try!](https://github.com/REVENGE977/stremio-aniskip)

## Update v0.9.1+repack
This is just a small update to fix compatibility issues in Linux/macOS. 

- Changed file paths to use path.join for cross-platform compatibility.
- Improved the StremioService class to check for Flatpak installation.
- Fixed an issue where, on Linux, Stremio Enhanced attempted to use `process.env.APPDATA` to locate AppData, which doesn't exist on Linux and returned undefined instead. Now it will use the .config folder on Linux instead.
- Now correctly opens the file explorer on the operating system the user is using. Previously, clicking "OPEN THEMES FOLDER" or "OPEN PLUGINS FOLDER" in the settings menu had no effect on non-Windows systems.
- Transitioned to using electron-builder instead of electron-packager.
- Implemented GitHub Actions workflow for automated project building.

This is what I tested:
- On Linux, I Installed Stremio Service using [Flatpak](https://flathub.org/apps/com.stremio.Service). & also tested the service bundled build.
- On macOS (x86, Intel), I installed Stremio Service using StremioService.dmg [from here](https://dl.strem.io/stremio-service/v0.1.13/StremioService.dmg).
- On Windows, I tested both the service-bundled build and the regular build.

[Also, the stremio-aniskip plugin is out. Give it a try!](https://github.com/REVENGE977/stremio-aniskip)

**The app isn't signed so if you're on macOS you'll have to bypass Gatekeeper.**

You should right-click the app and choose “Open” for first time you open the app (instead of double clicking) or run on terminal this command:

```sh
xattr -cr /path/to/Stremio.Enhanced.app
```

or if that doesn't work try this:
```sh
xattr -d com.apple.quarantine /path/to/Stremio.Enhanced.app
```

## Update v0.9.2
- Updated classes names to make Enhanced compatible with the latest [Stremio Web](https://web.stremio.com/) version.
- Updated Electron to 36.2.0 from 28.1.4. 
  - This fixes an issue where the right click menu in devtools doesn't show on top of the window.
  - This also sets the possibility to add support for transparent themes for future updates.

## Update v1.0
- **Stremio Service no longer needed**: 
  - Now Enhanced run a Stremio streaming server in the background without needing Stremio Service. 
  - It uses a more recent version of the streaming server which should fix some playback issues. The latest available release of Stremio Service used version 4.20.8 whereas Enhanced now use 4.20.11 built-in.
  - This should also fix issues related to needing Stremio Service, such as [Playback stops working every few episodes](https://github.com/REVENGE977/stremio-enhanced/issues/33) (at least from my testing it did, if you still encounter this issue, feel free to inform me).
  - Enhanced stores Stremio’s streaming server logs in a stremio-server.log file located in its application data directory (`~/.config/stremio-enhanced` on Linux, `~/Library/Application Support/stremio-enhanced` on macOS, and `%appdata%/stremio-enhanced` on Windows).
- **Improved Discord Rich Presence**: 
  - Now if you resume playback from the home page directly, it will also update status on Discord and show what you're watching.
- **Explore and try community-made plugins & themes from the app**: 
  - You can now go to the settings menu and click on the "Community Plugins & Themes" button to easily explore and download available themes and plugins for Stremio Enhanced (not many available right now). 
  - The themes and plugins are fetched from [Stremio Enhanced Registry](https://github.com/REVENGE977/stremio-enhanced-registry/). If you're a developer you can submit your work there.
- **Added support for transparent themes**: 
  - There is a new toggle option in the settings menu. When enabled it will use the transparent flag in Electron to allow transparent themes. 
  - Enabling this option might affect performance and a restart is required after enabling it.
- **No longer uses OpenGL on macOS**: 
  - In the previous version, Enhanced used OpenGL for all platforms (this is done to fix an issue where the audio tracks menu in the video player is unavailable). 
  - Enhanced now uses OpenGL on Windows/Linux but not macOS, since OpenGL is not well optimized on macOS and caused performance issues.
  
  *Note: I don't have a mac so I'm not sure if this will introduce more issues. Feel free to report any issues you encounter.*
- **Updated Electron to 37**:
  - [Electron 36 on Linux experienced conflicts between GTK 2/3 and GTK 4 libraries](https://github.com/REVENGE977/stremio-enhanced/issues/37). This should fix that issue.

**As always the app isn't signed so if you're on macOS you'll have to bypass Gatekeeper. Signing would cost me 99 USD per year..**

To bypass, you should right-click the app and choose “Open” for first time you open the app (instead of double clicking) or run this command in terminal:

```sh
xattr -cr /path/to/Stremio.Enhanced.app
```

or if that doesn't work try this:
```sh
xattr -d com.apple.quarantine /path/to/Stremio.Enhanced.app
```

*I've only tested this version on Windows and Linux. I don't have a mac and macOS VMs suck.*

## Update v1.0.1
- No longer bundles the Stremio streaming server. This change was made at the request of the Stremio team, as distributing server.js is not permitted.

- Now by default, it uses Stremio Service again (like versions before v1.0.0), but if you wish to use server.js directly, create a folder called "streamingserver" in the app directory and put all the necessary streaming server files there, such as server.js and ffmpeg, etc. Enhanced will recognize when you have those files and will use them instead of Stremio Service. You can download the official server.js yourself from this link: https://dl.strem.io/server/v4.20.12/desktop/server.js (replace the version in the link with the latest version available of the Stremio streaming server. It's currently v4.20.12). Another way to do this is to just go to your Stremio Service installation and grab every file there into "streamingserver" except the executables like stremio-service.exe.

- Now it will prompt the user and automatically install Stremio Service if not installed. (This has been tested only on Windows and Linux so far).

- Fixed the transparent window toggle (still experimental, but it should actually work now).

## Update v1.0.2
- **Option between using Stremio Service or server.js directly** Now if you're on Windows, you will be given a choice between using Stremio Service or running server.js directly. If you do choose to run server.js directly, you will be given instructions on how to download server.js and where to place the file (you'll have to do it manually. I'm not allowed to automate the downloading process of server.js as per Stremio's request). FFmpeg downloading is automated. You will only be asked to choose once and whatever option you choose will be saved for future app launches. 

  If you're on Linux or macOS, you'll just be asked to use server.js and follow the instructions on how to download it. Though if you wish to use Stremio Service, you can. Just launch Stremio Service before launching Stremio Enhanced.

(PR https://github.com/REVENGE977/stremio-enhanced/pull/63)

- **HEVC decoding support** Enabled HEVC hardware decoding support (PR https://github.com/REVENGE977/stremio-enhanced/pull/69) 
- **Improved codebase** Improved code quality, type safety, and maintainability (PR https://github.com/REVENGE977/stremio-enhanced/pull/67)

## Update v1.1.0
- **stremio:// protocol support** Now you install addons via links without having to copy & paste the URL.

- **Fixed embedded subtitles (mostly)** [There is an issue with Stremio Web at the moment where on Chromium-based browsers (Stremio Enhanced included, since it uses Electron) embedded subtitles sometimes don't load despite the format being supported.](https://github.com/Stremio/stremio-web/issues/1110) With this update, any embedded subtitles that browsers support should load using Stremio Enhanced's own workaround implementation of adding the subtitles by itself if the native Stremio Web implementation fails. However, unfortunately due to browser limitations, Blu-ray PGS embedded subtitles will still not load. The only way to get around this is to play streams via external players such as VLC or MPV.

- **Plugins are now more powerful**: Plugins can now register settings for their own plugins for users to configure and then plugins can get/save those settings as well as listen to whenever they get changed by the user. Additionally, plugins can now utilize Electron's showMessageBox and easily show customizable messagebox dialogs to the user and also utilize a new API to show a prompt alert that the user can input data into. There will be a documentation soon for developers on how to utilize the plugin API (possibly in the wiki tab of this repository).

- **Themes can now require specific plugins**: Developers of complex themes that need extra plugins to function properly can now require those plugins in the metadata and Stremio Enhanced will tell the user to download and enable those plugins first before applying the theme. The way to use this will also be documumented in the wiki.

- **Streaming performance improvements**: Some tweaks to the Electron flags Stremio Enhanced uses to improve media streaming experience. 
**Note: Make sure if you're on Windows that you have [HEVC Video Extensions](https://apps.microsoft.com/detail/9nmzlz57r3t7) installed. [You can get it for free from here](https://www.codecguide.com/media_foundation_codecs.htm)**

- **Choose ANGLE GPU Rendering from settings**: If you're on Windows or Linux, you can now choose the rendering engine you want to use. You can choose from Auto (Default), DirectX 11, DirectX 9, OpenGL, Vulkan, and Software rendering. macOS is locked to Metal since it's the only way to get hardware acceleration on macOS.

- **New plugin update safety alert**: Now if there is an update for a plugin but the new version of that plugin is not submitted to the Community Marketplace (in [stremio-enhanced-registry](https://github.com/REVENGE977/stremio-enhanced-registry/)), a dialog will show up to alert the user that the new version is not in the registry yet and advice the user to read the source code of the new version first before updating.

- **Fixed minor settings bug**: Fixed a bug where the Enhanced section button on the left sidebar in the settings page wasn't autoscrolling to the Enhanced section.

- **New download option in the update notice**: Now if there's a new Stremio Enhanced update, you can download the new update by clicking the new download button and it'll download and automatically download/install the update setup if you're on Windows. On macOS it should download the update and mount the dmg, and on Linux it will download and show the file in file explorer.

- **Codebase improvements**: Better seperation of frontend and backend parts of the app as well as better use of contextBridge to improve code readability and maintainability.

## Update v1.1.1
- Fixed an issue where streams sometimes wouldn't load or load slow.

## Update v1.1.2
- Added a fallback workaround for loading audio tracks in case the native Stremio Web implementation fails. (PR https://github.com/REVENGE977/stremio-enhanced/pull/89)
- Added the option in the settings to use an external player under the Enhanced section (currently supports MPV and VLC).
- Fixed a bug where if the Window Transparency option is enabled, the window title bar would not hide when the app is in fullscreen.
- The community marketplace now displays correct theme/plugin version text.

## Update v1.1.3
- Minor bug fix: Fixed community marketplace install/uninstall buttons not working
- Minor bug fix: Fixed a bug where if the user uninstalls a theme from the community marketplace, the currently active theme would get disabled regardless of whether it's the theme they uninstalled or not.

## Update v1.1.4 - hotfix
- Stremio Service installation fix: Implemented a fallback to download the .zip archive if the setup file is unavailable upstream during initial setup. ([Issue #92](https://github.com/REVENGE977/stremio-enhanced/issues/92))

## Update v1.1.5
- Fixed an issue where sometimes the subtitles loaded toast would get stuck in the UI. (https://github.com/REVENGE977/stremio-enhanced/issues/95)
  
### Important Note: Currently, the latest official Windows version of Stremio Service on GitHub includes faulty FFmpeg binaries. This can lead to issues like no audio in streams. To fix this for the time being, you can either use server.js directly or replace the ffmpeg binaries using the following steps:
- download ffmpeg from here https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip
- extract the zip archive to local appdata > programs > StremioService and select replace existing files.

## Update v1.2.0
**This update is to fix Stremio Enhanced to work with the newest Stremio Web version.**

- Fixed an issue where the Enhanced section wasn't showing in the settings tab.
- Fixed an issue where Discord Rich Presence wasn't updating status.
- Improvements to Discord Rich Presence:
  - Now works with external players 
  - Now works when autoplaying next episode
- Added update detection for server.js. If you're not using Stremio Service and you're using server.js directly, now it'll check for updates for server.js on launch and inform you if there is a newer version with a dialog to update.
  - **Note:** Due to licensing restrictions, the download of server.js cannot be automated. You will need to download the file manually, but this script will walk you through the process and automatically delete the old version for you.
  
## Update v1.2.1
**This update is to fix Stremio Enhanced to work with the newest Stremio Web version (v5.1).**
- Now shows Enhanced's options in the settings menu with the new interface correctly.
- Volume should now be persistent between sessions.
- Subtitle loading optimized.
- Now sends subtitle tracks to external players.
- Added a toggle all button for plugins.
- Added a toggle to kill Stremio Service on exit.

**Note: If you are on Windows or Linux, I recommend checking my forks of [stremio-shell-ng](https://github.com/REVENGE977/stremio-shell-ng) and [stremio-linux-shell](https://github.com/REVENGE977/stremio-linux-shell) for a better streaming experience.**

## Update v1.3.0-preview (Cross-Platform Embedded libmpv)
- Replaced the Windows-only `--wid` + cloned overlay window prototype with a cross-platform **zero-copy GPU shared-texture** `libmpv` render pipeline (ANGLE D3D11 NT Handles on Windows, CGL IOSurface on macOS, GBM/EGL DMA-BUF on Linux X11 & Wayland) with automatic software fallback.
- Wired Stremio Web 5.1's native `ShellVideo` IPC transport (`qt.webChannelTransport` / `chrome.webview`) directly to embedded `libmpv`, so all stock Stremio player controls, side drawer, subtitles, audio tracks, playback speed slider, statistics, HDR metadata, continue watching, themes, and plugins work natively on top of the video canvas.
- Supports 4K HDR playback with hardware decoding (`d3d11va` / `videotoolbox` / `vaapi`), 16-bit float (`rgbaf16`) WebGPU extended-range HDR output on HDR displays (Windows/macOS), and high-quality GPU BT.2446a HDR-to-SDR tone mapping on SDR displays.
- Merged all Stremio Web 5.1 compatibility fixes and recent improvements from `main`.

## Update v1.3.0 
- Embedded mpv implemented via [electron-libmpv](https://github.com/REVENGE977/electron-libmpv) for better performance
- Ported many features from my forks of stremio-shell-ng and stremio-linux-shell, such as:
  - Support for secondary subtitles
  - Better settings layout and customization
  - Support for upscaler shaders
  - Added Stats For Nerds overlay during playback (hotkey is 'I')
  - Added Thumbfast support for seeking thumbnails (works better if using HTTP streaming (debrid) instead of torrenting)
  
Update has been tested on Windows and Linux.

**I recommend checking my forks of [stremio-shell-ng](https://github.com/REVENGE977/stremio-shell-ng), [stremio-linux-shell](https://github.com/REVENGE977/stremio-linux-shell) and [stremio-shell-ng-macos](https://github.com/REVENGE977/stremio-shell-ng-macos) for Rust-based Stremio Enhanced clients.**

## Update v1.3.1
- Added PotPlayer external player support with playback progress syncing.
- Added system tray support (including properly minimizing/closing to tray).
- Added Frame Interpolation and aspect ratio controls for embedded MPV.
- Added enhanced gamepad/controller support and improved keyboard navigation.
- Added Flatpak build and packaging support for Linux.
- Improved Discord Rich Presence to show the playing title in the member-list status (#144).
- Improved the subtitle size setting in the subtitle menu and fixed an OpenSubtitles subtitle re-encoding issue.
- Enforced a strict allowlist for MPV commands and properties for better security.
- Fixed embedded MPV forwarding a cleared `time-pos` so Stremio detects the end of a video (#146), and allowed reading `file-size` (#148).
- Fixed Windows dual-GPU black video issues and macOS fullscreen crash, black screen, and focus issues.
- Bundled `libmpv` dependencies across builds, including MacPorts `libmpv` bundling and improved macOS x64 dependency resolution.

## Update v1.3.2
- Added a custom `mpv.conf` setting under Player settings with a file browser button so you can load your own MPV configuration (while keeping your `mpv.conf` defaults intact on startup).
- Reorganized Settings with dedicated General, Streaming Server, and Client Updates tabs, including Enhanced Settings search, full backup/restore (export and import) for app settings, player preferences, and plugin configs, plus built-in streaming server status, start/reload, and update controls.
- Restored Picture-in-Picture (PiP) support for embedded MPV with a floating, draggable, work-area-clamped, and resizable window that exits automatically when entering fullscreen.
- Added Windows ARM64 build support (including ARM64 FFmpeg setup and prebuilt SDL2 for controller support).
- Fixed Frame Interpolation by syncing the display refresh rate to embedded MPV.
- Fixed Linux and macOS system tray issues, including locating the Linux tray icon next to `app.asar` (#149).
- Fixed chapter skipping (`Alt+Left` / `Alt+Right` and controller bumpers) not seeking properly (#150).
- Fixed fullscreen, Picture-in-Picture fullscreen transitions, and remembering fullscreen state between launches on macOS (fixes #151, #154).
- Fixed embedded MPV failing to load streams with a resume/start position on older bundled libmpv versions, such as the Linux AppImage (fixes #153).
- Fixed Linux embedded MPV falling back to software rendering (causing blown-out HDR) on Intel Iris Xe / Mesa by querying renderable DMA-BUF modifiers and falling back to linear buffers per format via `electron-libmpv` 1.2.6 (fixes #155).
- Fixed the Stats for Nerds overlay and diagnostics reporting disabled `hwdec` values (`no`/`none`) as active hardware decoding instead of software.
- Fixed playback stutter when adjusting volume with keyboard Arrow Up/Down or controller D-pad Up/Down during playback.
- Improved embedded MPV playback smoothness, stream switching, thumbnail previews, Windows HDR fallback handling, and hardware decoding reliability (including better fallback handling on Linux and software decoding).
- Improved controller navigation (including closing player drawers/sidebars in fullscreen without exiting fullscreen, preventing SDL disconnect crashes, normalizing Linux trigger baselines, and fixing Board scrolling and top-row poster clipping; fixes #65) and reduced idle CPU usage.
- Improved subtitle loading (including WebVTT cue settings and episode transitions), external player launching, and Discord Rich Presence reliability.
- General security, stability, and cleanup improvements across the app, marketplace, plugins, updater, and downloads.

## Update v1.3.3-preview.1
- Added **Night Mode** and **Dialogue Boost** audio modes under Player settings to balance loud/quiet scenes or make speech clearer during playback (press `Ctrl+Shift+N` to cycle modes).
- Added **Auto-Preload Next Episode** under Player settings to automatically prepare the next episode in the background, with options to either auto-clean temporary preloads or keep episodes downloaded, plus cache controls.
- Added **One-Click Subtitle Sync** (`Ctrl+Shift+S` or from the player Subtitles menu) to pick the line you just heard and instantly sync subtitle timing.
- Added **Custom Subtitle Font** selection under Player settings with a searchable system font picker, plus an optional toggle to apply your chosen font to styled ASS/SSA subtitles without losing their colors, positioning, or effects.
- Added a finer **Interface Zoom** slider (5% steps with a Reset button) under General Settings alongside `Ctrl`/`Cmd` + `+`/`-`/`0` zoom shortcuts, fixed Stremio's built-in interface scale slider, and fixed video sizing when zoomed (#157).
- Fixed Stremio's **Pause on minimize** setting not pausing playback when the window is minimized (#157).
- Changed streaming server optimization to be on-demand via a new **Optimize Server Settings** button in Streaming Server settings instead of automatically overwriting your server settings on startup (#157).
- Clicking the system tray icon while the app is open now hides it to the tray when **Close to system tray** is enabled (and restores/focuses it when hidden, minimized, or when **Close to system tray** is disabled), with a matching tray menu option (#157).
- Fixed Windows video rendering and hardware acceleration issues.
- Unified app notifications with Stremio's native notifications and improved UI compatibility with future Stremio Web updates.
- Improved playback tracking for Discord Rich Presence, saved volume, chapters, thumbnail previews, and external player subtitles.
- Added Linux Flatpak downloads (x64 and ARM64) and clearer Windows installer and portable download names.

## v1.3.3-preview.2
- Added **Night Mode** and **Dialogue Boost** audio modes under Player settings to balance loud/quiet scenes or make speech clearer during playback (press `Ctrl+Shift+N` to cycle modes).
- Added **Auto-Preload Next Episode** under Player settings to automatically prepare the next episode in the background, with options to either auto-clean temporary preloads or keep episodes downloaded, plus cache controls.
- Added **One-Click Subtitle Sync** (`Ctrl+Shift+S` or from the player Subtitles menu) to pick the line you just heard and instantly sync subtitle timing.
- Added **Custom Subtitle Font** selection under Player settings with a searchable system font picker, plus an optional toggle to apply your chosen font to styled ASS/SSA subtitles without losing their colors, positioning, or effects.
- Added a finer **Interface Zoom** slider (5% steps with a Reset button) under General Settings alongside `Ctrl`/`Cmd` + `+`/`-`/`0` zoom shortcuts, fixed Stremio's built-in interface scale slider, and fixed video sizing when zoomed (#157).
- Fixed Stremio's **Pause on minimize** setting not pausing playback when the window is minimized (#157).
- Changed streaming server optimization to be on-demand via a new **Optimize Server Settings** button in Streaming Server settings instead of automatically overwriting your server settings on startup (#157).
- Clicking the system tray icon while the app is open now hides it to the tray when **Close to system tray** is enabled (and restores/focuses it when hidden, minimized, or when **Close to system tray** is disabled), with a matching tray menu option (#157).
- Fixed Windows video rendering and hardware acceleration issues.
- Unified app notifications with Stremio's native notifications and improved UI compatibility with future Stremio Web updates.
- Improved playback tracking for Discord Rich Presence, saved volume, chapters, thumbnail previews, and external player subtitles.
- Added Linux Flatpak downloads (x64 and ARM64) and clearer Windows installer and portable download names.

Change in preview 2:
- Fixed an issue where embedded mpv would show users with AMD GPUs on Linux a black screen.

## v1.3.3-preview.3
- Added **Night Mode** and **Dialogue Boost** audio modes under Player settings to balance loud/quiet scenes or make speech clearer during playback (press `Ctrl+Shift+N` to cycle modes).
- Added **Auto-Preload Next Episode** under Player settings to automatically prepare the next episode in the background, with options to either auto-clean temporary preloads or keep episodes downloaded, plus cache controls.
- Added **One-Click Subtitle Sync** (`Ctrl+Shift+S` or from the player Subtitles menu) to pick the line you just heard and instantly sync subtitle timing.
- Added **Custom Subtitle Font** selection under Player settings with a searchable system font picker, plus an optional toggle to apply your chosen font to styled ASS/SSA subtitles without losing their colors, positioning, or effects.
- Added a finer **Interface Zoom** slider (5% steps with a Reset button) under General Settings alongside `Ctrl`/`Cmd` + `+`/`-`/`0` zoom shortcuts, fixed Stremio's built-in interface scale slider, and fixed video sizing when zoomed (#157).
- Fixed Stremio's **Pause on minimize** setting not pausing playback when the window is minimized (#157).
- Changed streaming server optimization to be on-demand via a new **Optimize Server Settings** button in Streaming Server settings instead of automatically overwriting your server settings on startup (#157).
- Clicking the system tray icon while the app is open now hides it to the tray when **Close to system tray** is enabled (and restores/focuses it when hidden, minimized, or when **Close to system tray** is disabled), with a matching tray menu option (#157).
- Fixed Windows video rendering and hardware acceleration issues.
- Unified app notifications with Stremio's native notifications and improved UI compatibility with future Stremio Web updates.
- Improved playback tracking for Discord Rich Presence, saved volume, chapters, thumbnail previews, and external player subtitles.
- Added Linux Flatpak downloads (x64 and ARM64) and clearer Windows installer and portable download names.

Change in preview 2:
- Fixed an issue where embedded mpv would show users with AMD GPUs on Linux a black screen.

Change in preview 3:
- Fixed an issue where plugins that call `StremioEnhancedAPI.mpv.observe('path', ...)` were hitting an infinite IPC loop, causing high CPU usage and broken/empty player timeline.
No macOS builds this time because GitHub Actions sucks and refused to make a macOS build this time.

## v1.3.3-preview.4
- Added **Night Mode** and **Dialogue Boost** audio modes under Player settings to balance loud/quiet scenes or make speech clearer during playback (press `Ctrl+Shift+N` to cycle modes).
- Added **Auto-Preload Next Episode** under Player settings to automatically prepare the next episode in the background, with options to either auto-clean temporary preloads or keep episodes downloaded, plus cache controls.
- Added **One-Click Subtitle Sync** (`Ctrl+Shift+S` or from the player Subtitles menu) to pick the line you just heard and instantly sync subtitle timing.
- Added **Custom Subtitle Font** selection under Player settings with a searchable system font picker, plus an optional toggle to apply your chosen font to styled ASS/SSA subtitles without losing their colors, positioning, or effects.
- Added a finer **Interface Zoom** slider (5% steps with a Reset button) under General Settings alongside `Ctrl`/`Cmd` + `+`/`-`/`0` zoom shortcuts, fixed Stremio's built-in interface scale slider, and fixed video sizing when zoomed (#157).
- Fixed Stremio's **Pause on minimize** setting not pausing playback when the window is minimized (#157).
- Changed streaming server optimization to be on-demand via a new **Optimize Server Settings** button in Streaming Server settings instead of automatically overwriting your server settings on startup (#157).
- Clicking the system tray icon while the app is open now hides it to the tray when **Close to system tray** is enabled (and restores/focuses it when hidden, minimized, or when **Close to system tray** is disabled), with a matching tray menu option (#157).
- Fixed Windows video rendering and hardware acceleration issues.
- Unified app notifications with Stremio's native notifications and improved UI compatibility with future Stremio Web updates.
- Improved playback tracking for Discord Rich Presence, saved volume, chapters, thumbnail previews, and external player subtitles.
- Added Linux Flatpak downloads (x64 and ARM64) and clearer Windows installer and portable download names.

Change in preview 2:
- Fixed an issue where embedded mpv would show users with AMD GPUs on Linux a black screen.

Change in preview 3:
- Fixed an issue where plugins that call `StremioEnhancedAPI.mpv.observe('path', ...)` were hitting an infinite IPC loop, causing high CPU usage and broken/empty player timeline.

Change in preview 4:
- Added **in-app updates**. Stremio Enhanced can now download and install new versions, then reopen by itself on Windows (installer), macOS, and Linux (AppImage). The Windows portable version saves the new file next to the current one. Other Linux versions are still updated the way they were before.
- Added an optional **Download updates automatically** setting under Client Updates. It's off by default, and you still choose when to install.
- Added a **Video Player** option under Player settings to switch from embedded MPV to the HTML5 player if playback is slow on your PC. HTML5 plays fewer formats and turns off most other Player settings (requires restart).
- Added embedded subtitle and audio track selection for the HTML5 player.
- Added **Custom Subtitle Font** and **Pause When Minimized** support for the HTML5 player.
- Plugins that control the player now also work with the HTML5 player, except for features that need embedded MPV.
- Videos paused by **Pause when minimized** now resume when you come back to the app. If you paused the video yourself, it stays paused. On Linux with Wayland, this works with the app's own minimize button and the tray, but not when you minimize with a keyboard shortcut or the dock.
- Preview builds now show their own version number under Client Updates. You'll be offered the full release when it's out, but not newer previews.
- Update errors now tell you what went wrong and let you retry.
- Fixed missing version info on the Client Updates page.
- Fixed the app asking about a streaming server update on every launch when it couldn't tell which version you have.
- Fixed the player reporting a slightly outdated position when paused (#161).
- Fixed videos pausing on macOS when another window covered the app or you switched Spaces while **Pause when minimized** was on.
- Fixed having to click **Show / Hide** in the tray twice to bring back a minimized window on Linux with Wayland.

## v1.3.3-preview.5
- Added **Night Mode** and **Dialogue Boost** audio modes under Player settings to balance loud/quiet scenes or make speech clearer during playback (press `Ctrl+Shift+N` to cycle modes).
- Added **Auto-Preload Next Episode** under Player settings to automatically prepare the next episode in the background, with options to either auto-clean temporary preloads or keep episodes downloaded, plus cache controls.
- Added **One-Click Subtitle Sync** (`Ctrl+Shift+S` or from the player Subtitles menu) to pick the line you just heard and instantly sync subtitle timing.
- Added **Custom Subtitle Font** selection under Player settings with a searchable system font picker, plus an optional toggle to apply your chosen font to styled ASS/SSA subtitles without losing their colors, positioning, or effects.
- Added a finer **Interface Zoom** slider (5% steps with a Reset button) under General Settings alongside `Ctrl`/`Cmd` + `+`/`-`/`0` zoom shortcuts, fixed Stremio's built-in interface scale slider, and fixed video sizing when zoomed (#157).
- Fixed Stremio's **Pause on minimize** setting not pausing playback when the window is minimized (#157).
- Changed streaming server optimization to be on-demand via a new **Optimize Server Settings** button in Streaming Server settings instead of automatically overwriting your server settings on startup (#157).
- Clicking the system tray icon while the app is open now hides it to the tray when **Close to system tray** is enabled (and restores/focuses it when hidden, minimized, or when **Close to system tray** is disabled), with a matching tray menu option (#157).
- Fixed Windows video rendering and hardware acceleration issues.
- Unified app notifications with Stremio's native notifications and improved UI compatibility with future Stremio Web updates.
- Improved playback tracking for Discord Rich Presence, saved volume, chapters, thumbnail previews, and external player subtitles.
- Added Linux Flatpak downloads (x64 and ARM64) and clearer Windows installer and portable download names.

Change in preview 2:
- Fixed an issue where embedded mpv would show users with AMD GPUs on Linux a black screen.

Change in preview 3:
- Fixed an issue where plugins that call `StremioEnhancedAPI.mpv.observe('path', ...)` were hitting an infinite IPC loop, causing high CPU usage and broken/empty player timeline.

Change in preview 4:
- Added **in-app updates**. Stremio Enhanced can now download and install new versions, then reopen by itself on Windows (installer), macOS, and Linux (AppImage). The Windows portable version saves the new file next to the current one. Other Linux versions are still updated the way they were before.
- Added an optional **Download updates automatically** setting under Client Updates. It's off by default, and you still choose when to install.
- Added a **Video Player** option under Player settings to switch from embedded MPV to the HTML5 player if playback is slow on your PC. HTML5 plays fewer formats and turns off most other Player settings (requires restart).
- Added embedded subtitle and audio track selection for the HTML5 player.
- Added **Custom Subtitle Font** and **Pause When Minimized** support for the HTML5 player.
- Plugins that control the player now also work with the HTML5 player, except for features that need embedded MPV.
- Videos paused by **Pause when minimized** now resume when you come back to the app. If you paused the video yourself, it stays paused. On Linux with Wayland, this works with the app's own minimize button and the tray, but not when you minimize with a keyboard shortcut or the dock.
- Preview builds now show their own version number under Client Updates.
- Update errors now tell you what went wrong and let you retry.
- Fixed missing version info on the Client Updates page.
- Fixed the app asking about a streaming server update on every launch when it couldn't tell which version you have.
- Fixed the player reporting a slightly outdated position when paused (#161).
- Fixed videos pausing on macOS when another window covered the app or you switched Spaces while **Pause when minimized** was on.
- Fixed having to click **Show / Hide** in the tray twice to bring back a minimized window on Linux with Wayland.

Change in preview 5:
- Added a **Receive preview builds** setting under Client Updates to get new previews through in-app updates. It's on by default if you're already using a preview build and off otherwise. If you turn it off while on a preview, you'll stay on that build until the next full release is out. Not available on Flatpak.
- Fixed high CPU usage on the Board page caused by the Spotlight banner's progress bar animation. Spotlight also pauses now when you scroll past it or the app isn't focused.

**Note:** Preview 4 can't find newer previews, so you'll need to download this one manually. After that, new previews will show up in the app.

## v1.3.3-preview.6
- Added **Night Mode** and **Dialogue Boost** audio modes under Player settings to balance loud/quiet scenes or make speech clearer during playback (press `Ctrl+Shift+N` to cycle modes).
- Added **Auto-Preload Next Episode** under Player settings to automatically prepare the next episode in the background, with options to either auto-clean temporary preloads or keep episodes downloaded, plus cache controls.
- Added **One-Click Subtitle Sync** (`Ctrl+Shift+S` or from the player Subtitles menu) to pick the line you just heard and instantly sync subtitle timing.
- Added **Custom Subtitle Font** selection under Player settings with a searchable system font picker, plus an optional toggle to apply your chosen font to styled ASS/SSA subtitles without losing their colors, positioning, or effects.
- Added a finer **Interface Zoom** slider (5% steps with a Reset button) under General Settings alongside `Ctrl`/`Cmd` + `+`/`-`/`0` zoom shortcuts, fixed Stremio's built-in interface scale slider, and fixed video sizing when zoomed (#157).
- Fixed Stremio's **Pause on minimize** setting not pausing playback when the window is minimized (#157).
- Changed streaming server optimization to be on-demand via a new **Optimize Server Settings** button in Streaming Server settings instead of automatically overwriting your server settings on startup (#157).
- Clicking the system tray icon while the app is open now hides it to the tray when **Close to system tray** is enabled (and restores/focuses it when hidden, minimized, or when **Close to system tray** is disabled), with a matching tray menu option (#157).
- Fixed Windows video rendering and hardware acceleration issues.
- Unified app notifications with Stremio's native notifications and improved UI compatibility with future Stremio Web updates.
- Improved playback tracking for Discord Rich Presence, saved volume, chapters, thumbnail previews, and external player subtitles.
- Added Linux Flatpak downloads (x64 and ARM64) and clearer Windows installer and portable download names.

Change in preview 2:
- Fixed an issue where embedded mpv would show users with AMD GPUs on Linux a black screen.

Change in preview 3:
- Fixed an issue where plugins that call `StremioEnhancedAPI.mpv.observe('path', ...)` were hitting an infinite IPC loop, causing high CPU usage and broken/empty player timeline.

Change in preview 4:
- Added **in-app updates**. Stremio Enhanced can now download and install new versions, then reopen by itself on Windows (installer), macOS, and Linux (AppImage). The Windows portable version saves the new file next to the current one. Other Linux versions are still updated the way they were before.
- Added an optional **Download updates automatically** setting under Client Updates. It's off by default, and you still choose when to install.
- Added a **Video Player** option under Player settings to switch from embedded MPV to the HTML5 player if playback is slow on your PC. HTML5 plays fewer formats and turns off most other Player settings (requires restart).
- Added embedded subtitle and audio track selection for the HTML5 player.
- Added **Custom Subtitle Font** and **Pause When Minimized** support for the HTML5 player.
- Plugins that control the player now also work with the HTML5 player, except for features that need embedded MPV.
- Videos paused by **Pause when minimized** now resume when you come back to the app. If you paused the video yourself, it stays paused. On Linux with Wayland, this works with the app's own minimize button and the tray, but not when you minimize with a keyboard shortcut or the dock.
- Preview builds now show their own version number under Client Updates.
- Update errors now tell you what went wrong and let you retry.
- Fixed missing version info on the Client Updates page.
- Fixed the app asking about a streaming server update on every launch when it couldn't tell which version you have.
- Fixed the player reporting a slightly outdated position when paused (#161).
- Fixed videos pausing on macOS when another window covered the app or you switched Spaces while **Pause when minimized** was on.
- Fixed having to click **Show / Hide** in the tray twice to bring back a minimized window on Linux with Wayland.

Change in preview 5:
- Added a **Receive preview builds** setting under Client Updates to get new previews through in-app updates. It's on by default if you're already using a preview build and off otherwise. If you turn it off while on a preview, you'll stay on that build until the next full release is out. Not available on Flatpak.
- Fixed high CPU usage on the Board page caused by the Spotlight banner's progress bar animation. Spotlight also pauses now when you scroll past it or the app isn't focused.

Change in preview 6:
- Added support for **media keys and headphone buttons** (including AirPods) with the embedded MPV player, so you can play and pause even when the app is in the background (#163).
- What you're watching now shows up in your system's media controls, such as Now Playing on macOS and the media popup on Windows and Linux. You can play, pause, and seek from there, or skip to the next episode when there is one.

**Note:** If you're on preview 4 or older, you'll need to download this one manually. Preview 5 can update from inside the app.

## Update v1.4.0
This version was previewed as v1.3.3.

### New
- Added **in-app updates**. Stremio Enhanced can now download and install new versions, then reopen by itself on Windows (installer), macOS, and Linux (AppImage). The Windows portable version saves the new file next to the current one. Other Linux versions are still updated the way they were before.
  - **Download updates automatically** (under Client Updates) is off by default, and you still choose when to install.
  - **Receive preview builds** (under Client Updates) lets you get previews through in-app updates. It's off by default unless you're already using a preview build. Not available on Flatpak.
- Added **Night Mode** and **Dialogue Boost** audio modes under Player settings to balance loud/quiet scenes or make speech clearer (press `Ctrl+Shift+N` to cycle modes).
- Added **Auto-Preload Next Episode** under Player settings to prepare the next episode in the background. You can clean up preloads automatically or keep episodes downloaded, and there are cache controls too.
- Added **One-Click Subtitle Sync** (`Ctrl+Shift+S` or from the player Subtitles menu). Pick the line you just heard to instantly sync subtitle timing.
- Added **Custom Subtitle Font** under Player settings with a searchable system font picker. You can also apply your font to styled ASS/SSA subtitles without losing their colors, positioning, or effects.
- Added support for **media keys and headphone buttons** (including AirPods) with embedded MPV, so you can play and pause even when the app is in the background (#163).
- What you're watching now shows up in your system's media controls, such as Now Playing on macOS and the media popup on Windows and Linux. You can play, pause, and seek from there, or skip to the next episode when there is one.
- Added a **Video Player** option under Player settings to switch from embedded MPV to the HTML5 player if playback is slow on your PC. HTML5 plays fewer formats and turns off most other Player settings (requires restart). Embedded subtitles, audio track selection, Custom Subtitle Font, and Pause When Minimized all work with it, and so do plugins that control the player, except for features that need embedded MPV.
- Added a finer **Interface Zoom** slider (5% steps with a Reset button) under General Settings, plus `Ctrl`/`Cmd` + `+`/`-`/`0` zoom shortcuts (#157).
- Added Linux Flatpak downloads (x64 and ARM64) and clearer Windows installer and portable download names.

### Changed
- Streaming server optimization no longer overwrites your server settings on startup. Use the new **Optimize Server Settings** button in Streaming Server settings instead (#157).
- Clicking the system tray icon while the app is open now hides it to the tray when **Close to system tray** is enabled, with a matching tray menu option (#157).
- Videos paused by **Pause when minimized** now resume when you come back to the app. If you paused the video yourself, it stays paused. On Linux with Wayland, this works with the app's own minimize button and the tray, but not when you minimize with a keyboard shortcut or the dock.
- App notifications now use Stremio's native notifications.
- Improved compatibility with future Stremio Web updates.
- Improved playback tracking for Discord Rich Presence, saved volume, chapters, thumbnail previews, and external player subtitles.
- Update errors now tell you what went wrong and let you retry.

### Fixed
- Fixed a black screen with embedded MPV on Linux for some AMD GPUs.
- Fixed Windows video rendering and hardware acceleration issues.
- Fixed high CPU usage on the Board page caused by the Spotlight banner's progress bar animation. Spotlight also pauses now when you scroll past it or the app isn't focused.
- Fixed high CPU usage and a broken or empty player timeline with plugins that call `StremioEnhancedAPI.mpv.observe('path', ...)` (#158).
- Fixed Stremio's **Pause on minimize** setting not pausing playback when the window is minimized (#157).
- Fixed Stremio's built-in interface scale slider, and video sizing when zoomed (#157).
- Fixed the player reporting a slightly outdated position when paused (#161).
- Fixed the tray not bringing back a minimized window on Linux with Wayland.
- Fixed the app asking about a streaming server update on every launch when it couldn't tell which version you have.
- Fixed missing version info on the Client Updates page.

**Note:** In-app updates start with this version. If you're on v1.3.2 or older, you'll need to install this one the usual way.

## Update v1.4.1

### Security
- The app window can't be sent to other websites anymore. Links to other sites open in your browser.
- Downloads can only be saved as video or subtitle files.
- Custom download folders, external player paths, and `mpv.conf` files need your approval before they're used.

### Fixed
- Fixed HDR videos not being drawn on Windows with HDR displays.
- Embedded MPV now retries streams after temporary server errors in more cases.

### Good to know
- If you already use a custom download folder, external player path, or `mpv.conf`, the app will ask you to confirm it once.
- External players can't be started from a network path like `\\server\share` anymore.

## v1.5.0-preview.1
This preview changes how the app starts and plays videos, so feedback is very welcome, especially from **macOS**, **Linux**, and **HDR** users.

### New
- The Windows installer now lets you **choose where to install the app**, and whether to install it just for you or for everyone on the PC. In-app updates keep the folder you picked.
- Stremio's **Caching drive** setting now shows up under Settings > Streaming on Windows and macOS, so you can keep the streaming cache in any folder or on another drive. It needs the embedded MPV player and a recent version of the streaming server. When you change the folder, the server clears the old cache.
- Added a **Preload Location** setting for **Auto-Preload Next Episode** under Player settings, so preloaded episodes can be saved in another folder or on another drive. Episodes you've already preloaded stay where they are and still play.
- Added an **Amount to Preload** setting for **Auto-Preload Next Episode**. You can preload about 30 seconds, 2 minutes, or 5 minutes instead of the full episode, which uses less data and disk space. The rest loads while you watch. If you already had preloading turned on, it still preloads full episodes until you change it.
- If your streaming server still has Stremio's low torrent speed limit, the app offers once to raise it.

### Changed
- The app window now opens right away, while the player and streaming server start in the background.
- The app uses fewer resources when it's hidden in the tray, and frees video memory after you stop watching.
- Video shaders are saved between launches, so they don't have to be prepared again every time.
- The Windows installer is about 20% smaller.

### Fixed
- Closing the streaming server setup instructions with the X no longer opens the download page.
- Running the Windows installer again now brings back a missing Start Menu shortcut.

## v1.5.0-preview.2

### New
- Added a **download manager**. Right-click a stream, or open the options menu in the player, and choose **Download to folder**. It works with torrents, debrid, and direct links, but not with live or segmented (HLS) streams.
- The new **Downloads** page in the Stremio Enhanced settings shows your downloads with their progress, speed, and time left. You can choose the download folder there, and pause, resume, cancel, retry, play, or delete downloads. Unfinished downloads continue after you restart the app.
- Streams you're downloading or have downloaded are marked in the stream list. Click the icon of a running download to stop it, and click it again to resume.
- A stream you've downloaded plays from your disk when you open it. This needs the embedded MPV player.
- You can download several versions of the same movie or episode, for example in 1080p and 4K.
- Added a **picture-in-picture** button to the player, so you no longer need a plugin for it. With embedded MPV, the app itself becomes a small window that stays on top. With the HTML5 player, the video opens in its own small window.

### Changed
- If you go to the next episode before **Auto-Preload Next Episode** has finished with it, the episode now loads as usual instead of starting from the part that was preloaded.
- Plugins can no longer read files on your computer. Themes can still use images and fonts, as long as they're in the themes folder.
- Plugins can no longer delete files on your computer through the download manager API.

### Fixed
- **Auto-Preload Next Episode** now stops when you leave the episode or play something else. Before, it kept downloading, so opening a few episodes could download the next one for each of them. This also applies to **Keep downloaded**.
- Importing a backup now shows the imported Player, Controller, and list layout settings right away.
- The Player settings no longer say that embedded MPV couldn't be loaded after you switch from HTML5 to MPV. The switch only needs a restart.
- Plugins and media controls no longer miss seeks that finish right away.
- Fixed a black screen when embedded MPV has to switch to software rendering in the middle of a video, which can happen on PCs without a working graphics card. The video now keeps playing. ([#168](https://github.com/REVENGE977/stremio-enhanced/issues/168))
- Fixed missing bullets and numbers in some popups, such as the streaming server setup instructions.

### Previous previews

<details>
<summary>v1.5.0-preview.1</summary>

This preview changes how the app starts and plays videos, so feedback is very welcome, especially from **macOS**, **Linux**, and **HDR** users.

### New
- The Windows installer now lets you **choose where to install the app**, and whether to install it just for you or for everyone on the PC. In-app updates keep the folder you picked.
- Stremio's **Caching drive** setting now shows up under Settings > Streaming on Windows and macOS, so you can keep the streaming cache in any folder or on another drive. It needs the embedded MPV player and a recent version of the streaming server. When you change the folder, the server clears the old cache.
- Added a **Preload Location** setting for **Auto-Preload Next Episode** under Player settings, so preloaded episodes can be saved in another folder or on another drive. Episodes you've already preloaded stay where they are and still play.
- Added an **Amount to Preload** setting for **Auto-Preload Next Episode**. You can preload about 30 seconds, 2 minutes, or 5 minutes instead of the full episode, which uses less data and disk space. The rest loads while you watch. If you already had preloading turned on, it still preloads full episodes until you change it.
- If your streaming server still has Stremio's low torrent speed limit, the app offers once to raise it.

### Changed
- The app window now opens right away, while the player and streaming server start in the background.
- The app uses fewer resources when it's hidden in the tray, and frees video memory after you stop watching.
- Video shaders are saved between launches, so they don't have to be prepared again every time.
- The Windows installer is about 20% smaller.

### Fixed
- Closing the streaming server setup instructions with the X no longer opens the download page.
- Running the Windows installer again now brings back a missing Start Menu shortcut.

</details>

## v1.5.0-preview.3

### New
- Turning off or uninstalling a plugin now takes effect right away, without a reload. If a plugin did something that can't be undone, the Plugins settings still ask you to reload.
- The Themes and Plugins settings now update by themselves when you add, change, or remove a file in their folders. You no longer have to leave the settings and come back.

### For plugin developers
- Added `StremioEnhancedAPI.onDisable()`, which lets a plugin clean up after itself when it's turned off. Most plugins don't need it, because the app already undoes their event listeners, timers, and changes to the page.
- Added `getSettings()`, which returns all of a plugin's saved settings at once.
- Added `pauseDownload()` and `resumeDownload()`.
- The [wiki](https://github.com/REVENGE977/stremio-enhanced/wiki) now covers the whole plugin API, including the player, MPV, and downloads.

### Previous previews

<details>
<summary>v1.5.0-preview.2</summary>

### New
- Added a **download manager**. Right-click a stream, or open the options menu in the player, and choose **Download to folder**. It works with torrents, debrid, and direct links, but not with live or segmented (HLS) streams.
- The new **Downloads** page in the Stremio Enhanced settings shows your downloads with their progress, speed, and time left. You can choose the download folder there, and pause, resume, cancel, retry, play, or delete downloads. Unfinished downloads continue after you restart the app.
- Streams you're downloading or have downloaded are marked in the stream list. Click the icon of a running download to stop it, and click it again to resume.
- A stream you've downloaded plays from your disk when you open it. This needs the embedded MPV player.
- You can download several versions of the same movie or episode, for example in 1080p and 4K.
- Added a **picture-in-picture** button to the player, so you no longer need a plugin for it. With embedded MPV, the app itself becomes a small window that stays on top. With the HTML5 player, the video opens in its own small window.

### Changed
- If you go to the next episode before **Auto-Preload Next Episode** has finished with it, the episode now loads as usual instead of starting from the part that was preloaded.
- Plugins can no longer read files on your computer. Themes can still use images and fonts, as long as they're in the themes folder.
- Plugins can no longer delete files on your computer through the download manager API.

### Fixed
- **Auto-Preload Next Episode** now stops when you leave the episode or play something else. Before, it kept downloading, so opening a few episodes could download the next one for each of them. This also applies to **Keep downloaded**.
- Importing a backup now shows the imported Player, Controller, and list layout settings right away.
- The Player settings no longer say that embedded MPV couldn't be loaded after you switch from HTML5 to MPV. The switch only needs a restart.
- Plugins and media controls no longer miss seeks that finish right away.
- Fixed a black screen when embedded MPV has to switch to software rendering in the middle of a video, which can happen on PCs without a working graphics card. The video now keeps playing. ([#168](https://github.com/REVENGE977/stremio-enhanced/issues/168))
- Fixed missing bullets and numbers in some popups, such as the streaming server setup instructions.

</details>

<details>
<summary>v1.5.0-preview.1</summary>

This preview changes how the app starts and plays videos, so feedback is very welcome, especially from **macOS**, **Linux**, and **HDR** users.

### New
- The Windows installer now lets you **choose where to install the app**, and whether to install it just for you or for everyone on the PC. In-app updates keep the folder you picked.
- Stremio's **Caching drive** setting now shows up under Settings > Streaming on Windows and macOS, so you can keep the streaming cache in any folder or on another drive. It needs the embedded MPV player and a recent version of the streaming server. When you change the folder, the server clears the old cache.
- Added a **Preload Location** setting for **Auto-Preload Next Episode** under Player settings, so preloaded episodes can be saved in another folder or on another drive. Episodes you've already preloaded stay where they are and still play.
- Added an **Amount to Preload** setting for **Auto-Preload Next Episode**. You can preload about 30 seconds, 2 minutes, or 5 minutes instead of the full episode, which uses less data and disk space. The rest loads while you watch. If you already had preloading turned on, it still preloads full episodes until you change it.
- If your streaming server still has Stremio's low torrent speed limit, the app offers once to raise it.

### Changed
- The app window now opens right away, while the player and streaming server start in the background.
- The app uses fewer resources when it's hidden in the tray, and frees video memory after you stop watching.
- Video shaders are saved between launches, so they don't have to be prepared again every time.
- The Windows installer is about 20% smaller.

### Fixed
- Closing the streaming server setup instructions with the X no longer opens the download page.
- Running the Windows installer again now brings back a missing Start Menu shortcut.

</details>
