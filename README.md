<p align="center">
	<a href="https://stremio.com/">
		<img src="https://github.com/REVENGE977/stremio-enhanced/raw/main/images/icon.png" alt="Stremio Enhanced Icon" width="150">
	</a>
	<h1 align="center">Stremio Enhanced</h1>
	<h5 align="center">This is a community project and is <b>NOT</b> affiliated with Stremio in any way.</h5>
	<p align="center">
		<a href="https://github.com/REVENGE977/stremio-enhanced/releases/latest">
			<img alt="GitHub Downloads (all assets, all releases)" src="https://img.shields.io/github/downloads/REVENGE977/stremio-enhanced/total?style=for-the-badge&color=%237B5BF5">
		</a>
		<a href="https://github.com/REVENGE977/stremio-enhanced/stargazers">
			<img src="https://img.shields.io/github/stars/REVENGE977/stremio-enhanced.svg?style=for-the-badge&color=%237B5BF5" alt="stargazers">
		</a>
		<a href="https://github.com/REVENGE977/stremio-enhanced/releases/latest">
			<img src="https://img.shields.io/github/v/release/REVENGE977/stremio-enhanced?label=Latest%20Release&style=for-the-badge&color=%237B5BF5" alt="Latest Version">
		</a>
		<br>
		<a href="https://nodejs.org/">
			<img src="https://img.shields.io/badge/Node.js-43853D?style=for-the-badge&logo=node.js&logoColor=white" alt="NodeJS">
		</a>
		<a href="https://www.typescriptlang.org/">
			<img src="https://img.shields.io/badge/TypeScript-007ACC?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript">
		</a>
		<a href="https://www.electronjs.org/">
			<img src="https://img.shields.io/badge/Electron-191970?style=for-the-badge&logo=Electron&logoColor=white" alt="Electron">
		</a>
		<a href="https://developer.mozilla.org/en-US/docs/Web/HTML">
			<img src="https://img.shields.io/badge/HTML-239120?style=for-the-badge&logo=html5&logoColor=white" alt="HTML">
		</a>
		<a href="https://developer.mozilla.org/en-US/docs/Web/CSS">
			<img src="https://img.shields.io/badge/CSS-2965F1?&style=for-the-badge&logo=css3&logoColor=white" alt="CSS">
		</a>
	</p>
</p>

<details>
<summary><b>📌 Table of Contents</b></summary>

- [❓ What is Stremio Enhanced?](#-what-is-stremio-enhanced)
  - [🛠 How It Works](#-how-it-works)
  - [✨ Features](#-features)
    - [Playback \& Video](#playback--video)
    - [Customization](#customization)
    - [Controls \& Integrations](#controls--integrations)
- [📥 Downloads](#-downloads)
    - [Package Managers (Windows)](#package-managers-windows)
- [⚙️ Build From Source](#️-build-from-source)
- [🎨 Themes and Plugins](#-themes-and-plugins)
  - [🌐 Community Plugins \& Themes](#-community-plugins--themes)
    - [Installing Themes](#installing-themes)
    - [Installing Plugins](#installing-plugins)
- [❓ FAQ](#-faq)
- [🛠️ Creating your own theme/plugin](#️-creating-your-own-themeplugin)
- [📃 Todo List](#-todo-list)
- [🔗 Discord Server](#-discord-server)
- [⭐ Support the Project](#-support-the-project)
- [📊 Repository Stats](#-repository-stats)
- [🔗 Related Projects](#-related-projects)
- [🚨 Important Notice](#-important-notice)

</details>

## ❓ What is Stremio Enhanced?

Stremio Enhanced is an Electron-based [Stremio](https://www.stremio.com/) desktop client with support for plugins and themes. It enhances the default Stremio experience by adding more customization options and integrations.

### 🛠 How It Works  
- It runs the Stremio streaming server automatically in the background.
- It loads [the web version of Stremio](https://web.stremio.com) within an Electron environment.
- Embeds mpv in place of the HTML5 player for identical or better streaming experience than the official client.

### ✨ Features

#### Playback & Video
- **Upscale Shaders** – Built-in GLSL shader presets including **Anime4K**, **FSRCNNX**, **ArtCNN**, and **AMD FidelityFX CAS Sharpen**. Switch shaders live during playback with <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>U</kbd>.
- **Frame Interpolation (Smooth Motion)** – Optional MPV temporal interpolation (`video-sync=display-resample`, `tscale=oversample`) for smoother playback on high-refresh displays.
- **Seeking Thumbnail Previews (ThumbFast)** – Show frame preview thumbnails when hovering or scrubbing the seek bar (works best with HTTP/debrid streams).
- **Picture-in-Picture** – Keep watching in a small always-on-top window with the button in the player. Works with both the embedded mpv and HTML5 players, no plugin needed.
- **Stats for Nerds Overlay** – Press <kbd>I</kbd> during playback for live codec, HDR, hardware decoding, and cache/stream telemetry.
- **Download Manager** – Download a stream to a folder of your choice from its right-click menu or the player's options menu, and follow, pause, and resume it under **Downloads** settings. Streams that are downloading or downloaded are marked in the stream list, and play from your disk in the embedded mpv player.
- **Stop or Continue on Close** – Closing a torrent video stops its download right away. Use the button next to the back arrow to close it and download it in the background instead, or change this under **Player** settings.
- **HTML5 Player Option** – Switch from embedded mpv to Chromium's built-in player under **Player** settings, for example on PCs without working GPU acceleration. Embedded subtitles and audio tracks are still loaded when Stremio Web misses them.

#### Customization
- **Themes** – Customize the look and feel of Stremio with different themes to match your style.
- **Plugins** – Extend Stremio's functionality with JavaScript plugins for more features (e.g., **TheIntroDB** segment skipping and **Dual Subtitles**).

#### Controls & Integrations
- **Advanced Gamepad Support** – Full controller navigation and playback control with customizable keybinds, automatic Xbox/PlayStation/Nintendo button glyphs, and gamepad optimizations.
- **Built-in Toggleable Discord Rich Presence** – Show what you're watching on Discord with an easy-to-toggle Rich Presence feature.

<table>
  <tr>
    <td align="center" width="50%">
      <a href="https://github.com/Fxy6969/Stremio-Glass-Theme">
        <img src="./images/modernglass_preview.png" alt="Modern Glass theme preview" width="100%">
      </a>
      <br>
      <sub><b>Modern Glass Theme</b> — Community theme by <a href="https://github.com/Fxy6969/Stremio-Glass-Theme">Fxy6969</a>.</sub>
    </td>
    <td align="center" width="50%">
      <a href="https://github.com/TheIntroDB/stremio-enhanced-plugin">
        <img src="./images/theintrodb_screenshot.png" alt="TheIntroDB plugin screenshot" width="100%">
      </a>
      <br>
      <sub><b>TheIntroDB Integration</b> — Skip intros, endings, and recaps via <a href="https://github.com/TheIntroDB/stremio-enhanced-plugin">TheIntroDB</a>.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <a href="https://github.com/REVENGE977/Stremio-Dual-Subtitles">
        <img src="./images/secondary_subtitles.png" alt="Dual Subtitles plugin screenshot" width="100%">
      </a>
      <br>
      <sub><b>Dual Subtitles</b> — Two subtitle tracks simultaneously via <a href="https://github.com/REVENGE977/Stremio-Dual-Subtitles">Stremio-Dual-Subtitles</a>.</sub>
    </td>
    <td align="center" width="50%">
      <a href="https://github.com/t6fb3m59/stremiosync-plugin">
        <img src="./images/stremiosync_room.png" alt="StremioSync plugin screenshot" width="100%">
      </a>
      <br>
      <sub><b>StremioSync</b> — Watch together with friends, in sync, via <a href="https://github.com/t6fb3m59/stremiosync-plugin">StremioSync</a>.</sub>
    </td>
  </tr>
  <tr>
    <td align="center" colspan="2">
      <img src="./images/discordrichpresence.png" alt="Discord Rich Presence preview" width="320">
      <br>
      <sub><b>Discord Rich Presence</b> — Toggleable status showing what you're watching.</sub>
    </td>
  </tr>
</table>

## 📥 Downloads

Choose your operating system below to download the latest release (**v1.4.1**). Not sure which file to pick? Click the **highlighted button** for your platform.

<table>
  <tr>
    <th width="33%" align="center">Windows</th>
    <th width="33%" align="center">macOS</th>
    <th width="33%" align="center">Linux</th>
  </tr>
  <tr>
    <td align="center" valign="top">
      <br>
      <a href="https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.4.1/Stremio.Enhanced.Setup.1.4.1-x64.exe">
        <img src="https://img.shields.io/badge/Download-Installer-7B5BF5?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI%2BPHBhdGggZmlsbD0id2hpdGUiIGQ9Ik0yIDJoOS41djkuNUgyem0xMC41IDBIMjJ2OS41aC05LjV6TTIgMTIuNWg5LjVWMjJIMnptMTAuNSAwSDIyVjIyaC05LjV6Ii8%2BPC9zdmc%2B" alt="Download for Windows (64-bit Installer)">
      </a>
      <br>
      <sub><b>Recommended</b> — Windows 10/11 (64-bit)</sub>
      <br><br>
      <sub>
        <a href="https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.4.1/Stremio.Enhanced.1.4.1-x64.exe">Portable (x64)</a> ·
        <a href="https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.4.1/Stremio.Enhanced.Setup.arm64.1.4.1.exe">ARM64 Installer</a> ·
        <a href="https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.4.1/Stremio.Enhanced.arm64.1.4.1.exe">ARM64 Portable</a>
      </sub>
      <br><br>
    </td>
    <td align="center" valign="top">
      <br>
      <a href="https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.4.1/Stremio.Enhanced-1.4.1-arm64.dmg">
        <img src="https://img.shields.io/badge/Download-Apple_Silicon-7B5BF5?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS (Apple Silicon)">
      </a>
      <br>
      <sub><b>Recommended</b> — M-series Macs</sub>
      <br><br>
      <sub>
        <a href="https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.4.1/Stremio.Enhanced-1.4.1.dmg">Intel Mac (x64)</a> ·
        <a href="#-faq">Gatekeeper help</a>
      </sub>
      <br><br>
    </td>
    <td align="center" valign="top">
      <br>
      <a href="https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.4.1/Stremio.Enhanced-1.4.1.AppImage">
        <img src="https://img.shields.io/badge/Download-AppImage-7B5BF5?style=for-the-badge&logo=linux&logoColor=white" alt="Download for Linux (x64 AppImage)">
      </a>
      <br>
      <sub><b>Recommended</b> — Most Linux PCs (64-bit)</sub>
      <br><br>
      <sub>
        <a href="https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.4.1/Stremio.Enhanced-1.4.1-arm64.AppImage">ARM64 AppImage</a> ·
        <a href="https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.4.1/stremio-enhanced-1.4.1-x86_64.flatpak">Flatpak (x64)</a> ·
        <a href="https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.4.1/stremio-enhanced-1.4.1-aarch64.flatpak">Flatpak (ARM64)</a> ·
        <a href="https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.4.1/stremio-enhanced-1.4.1.tar.gz">.tar.gz (x64)</a> ·
        <a href="https://github.com/REVENGE977/stremio-enhanced/releases/download/v1.4.1/stremio-enhanced-1.4.1-arm64.tar.gz">.tar.gz (ARM64)</a>
      </sub>
      <br><br>
    </td>
  </tr>
</table>

<p align="center">
  <sub>Looking for unpacked builds, older versions, or changelogs? Browse <a href="https://github.com/REVENGE977/stremio-enhanced/releases">all releases</a>.</sub>
</p>

> [!TIP]
> **Not sure which build to choose?**
> - **Windows:** Pick **Installer** for most PCs. Use **Portable** if you don't want to install it, or **ARM64** if you're on a Snapdragon/ARM laptop.
> - **macOS:** Most Macs made in 2020 or later use **Apple Silicon** (M1–M4); older Macs use **Intel**. Because the app isn't notarized, see the [FAQ](#-faq) if macOS blocks it on first launch.
> - **Linux:** **AppImage** runs on most distros without installing (make it executable in file properties or with `chmod +x`). You can pick the **Flatpak** if you prefer it as well.

#### Package Managers (Windows)

If you're on **Windows**, you can also install via [WinGet](https://learn.microsoft.com/en-us/windows/package-manager/winget/):
```ps
winget install REVENGE.StremioEnhanced
```

You can also install Stremio Service (which Stremio Enhanced can use to stream content if you choose to) via WinGet:
```ps
winget install Stremio.StremioService
```

## ⚙️ Build From Source

<details>
<summary>Show build & Linux packaging instructions</summary>

1. Clone the repository: `git clone https://github.com/REVENGE977/stremio-enhanced.git`
2. Navigate to the project directory: `cd stremio-enhanced`
3. Install dependencies: `npm install`
4. Run in development mode (optional): `npm run dev`
5. Build the project with electron-builder:
    - For Windows: `npm run build:win`
    - For Linux (x64): `npm run build:linux:x64`
    - For Linux (arm64): `npm run build:linux:arm64`
    - For macOS (Intel / x64): `npm run build:mac:x64`
    - For macOS (arm64): `npm run build:mac:arm64`

<details>
<summary><b>🐧 Linux Desktop Entry &amp; Icon (Arch / System-Electron Packages)</b></summary>

If you package or run Stremio Enhanced using system Electron (for example, via an Arch Linux `PKGBUILD`), install the bundled icon and Freedesktop `.desktop` file so desktop environments (GNOME, KDE Plasma, Hyprland, etc.) match the window class (`StartupWMClass=stremio-enhanced`) and display the proper icon:

```bash
sudo install -Dm644 images/icon.png /usr/share/icons/hicolor/512x512/apps/stremio-enhanced.png
sudo install -Dm644 build/stremio-enhanced.desktop /usr/share/applications/stremio-enhanced.desktop
sudo update-desktop-database -q
sudo gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor
```

For a user-local install (without root), copy them to `~/.local/share/icons/hicolor/512x512/apps/stremio-enhanced.png` and `~/.local/share/applications/stremio-enhanced.desktop`.

</details>

</details>

## 🎨 Themes and Plugins

### 🌐 Community Plugins & Themes
The easiest way to install themes and plugins is through the in-app community tab:

1. Go to the settings and scroll down.
2. Click on "Community Plugins & Themes".
3. Browse and download available community-made themes and plugins.

These plugins and themes are fetched from the [Stremio Enhanced Registry](https://github.com/REVENGE977/stremio-enhanced-registry) repository. If you're a developer you can submit your work there.

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./images/communitytab.png" alt="Community Plugins and Themes tab" width="100%">
      <br>
      <sub><b>Community Marketplace</b> — Browse and install themes and plugins in-app.</sub>
    </td>
    <td align="center" width="50%">
      <img src="./images/settings_screenshot.png" alt="Themes and plugins settings screenshot" width="100%">
      <br>
      <sub><b>Settings</b> — Manage installed themes and plugins.</sub>
    </td>
  </tr>
</table>

<details>
<summary><b>🖌️ Manual Installation (Themes &amp; Plugins)</b></summary>

#### Installing Themes
1. Go to the settings and scroll down.
2. Click on the "OPEN THEMES FOLDER" button.
3. Move your theme into the opened folder.
4. Restart Stremio Enhanced.
5. You should see your theme in the settings with an option to apply it.

#### Installing Plugins
1. Go to the settings and scroll down.
2. Click on the "OPEN PLUGINS FOLDER" button.
3. Move your plugin into the opened folder.
4. Restart Stremio Enhanced or reload using <kbd>Ctrl</kbd> + <kbd>R</kbd>.
5. You should see your plugin in the settings with an option to enable it.

</details>

## ❓ FAQ

<details>
<summary><b>What is the difference between plugins and addons?</b></summary>

- **Addons** are available on the normal version of Stremio. They add catalogs and streams for Stremio.
- **Plugins** add more functionality to Stremio, like new features.

</details>

<details>
<summary><b>Why does macOS block the app from opening and how do I bypass it?</b></summary>

Because Stremio Enhanced is not signed/notarized with a paid Apple Developer certificate, macOS Gatekeeper may warn that Apple cannot verify the app (or say it is *"damaged and can't be opened"*). You only need to allow it once using either method below:

**Option 1 — System Settings (easiest):**
1. Open the `.dmg` file and drag **Stremio Enhanced** into your **Applications** folder.
2. Try to open **Stremio Enhanced** once, then click **Done** (or **Cancel**) on the warning popup.
3. Open **System Settings** → **Privacy & Security**.
4. Scroll down to the **Security** section, find the notice about **Stremio Enhanced**, and click **Open Anyway**.
5. Confirm with your Mac password or Touch ID, then click **Open**.

**Option 2 — Terminal (if macOS says the app is "damaged" or doesn't show "Open Anyway"):**
1. Make sure **Stremio Enhanced** is in your **Applications** folder.
2. Open the **Terminal** app, paste the command below, and press <kbd>Return</kbd>:
   ```bash
   xattr -cr "/Applications/Stremio Enhanced.app"
   ```
3. Launch **Stremio Enhanced** normally from **Applications**.

</details>

## 🛠️ Creating your own theme/plugin
[You can read the wiki for information on how to create your own plugin/theme and how to submit it to the marketplace](https://github.com/REVENGE977/stremio-enhanced/wiki)

## 📃 Todo List
You can find the current list of tasks and planned features in the [todo.md](./todo.md) file.
You can suggest ideas and give feature requests by either creating a feature request issue or by contacting me in my Discord server below.

## 🔗 Discord Server
You can contact me on my Discord server to discuss anything related to my projects, whether it'd be features you'd like to see in this project or to share ideas for themes/plugins you'd like to see made.

[![Discord Server](https://dcbadge.limes.pink/api/server/https://discord.gg/jDsgcehrp7?theme=default-inverted&style=for-the-badge)](https://discord.gg/jDsgcehrp7)


## ⭐ Support the Project
Consider giving the project a ⭐ star on GitHub! Your support helps more people discover it and keeps me motivated to improve it.

If you'd like to go the extra mile, you can also support me by sponsoring the project. Every contribution, big or small, is truly appreciated!

[![Sponsor Me](https://img.shields.io/badge/Sponsor%20Me-%E2%9D%A4-red?style=for-the-badge)](https://github.com/sponsors/REVENGE977)

## 📊 Repository Stats

![Repo Stats](https://repobeats.axiom.co/api/embed/12eac6094c2e78fdff7110d7c850d15279f1cb05.svg "Repobeats analytics image")

## 🔗 Related Projects
If you are interested in this project, check out my Rust forks of [stremio-linux-shell](https://github.com/REVENGE977/stremio-linux-shell), [stremio-shell-ng](https://github.com/REVENGE977/stremio-shell-ng) and [stremio-shell-ng-macos](https://github.com/REVENGE977/stremio-shell-ng-macos).

This project embeds mpv using [electron-libmpv](https://github.com/REVENGE977/electron-libmpv)

## 🚨 Important Notice
**This project is not affiliated in any way with Stremio.**

- **This project** is licensed under the MIT License.

<p align="center">💻 Developed with ❤️ by <a href="https://github.com/REVENGE977">REVENGE977</a> | 📜 Licensed under MIT</p>
