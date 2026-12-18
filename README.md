<p align="center">
	<a href="https://stremio.com/">
		<img src="https://github.com/REVENGE977/stremio-enhanced/raw/main/images/icon.ico" alt="Stremio Enhanced Icon">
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

## 📌 Table of Contents
- [📌 Table of Contents](#-table-of-contents)
- [❓ What is Stremio Enhanced?](#-what-is-stremio-enhanced)
	- [🛠 How It Works](#-how-it-works)
	- [✨ Features](#-features)
- [📥 Downloads](#-downloads)
- [⚙️ Build From Source](#️-build-from-source)
	- [🐧 Linux Desktop Entry \& Icon (Arch / System-Electron Packages)](#-linux-desktop-entry--icon-arch--system-electron-packages)
- [🎨 Themes and Plugins](#-themes-and-plugins)
	- [🖌️ Installing Themes](#️-installing-themes)
	- [🛠️ Installing Plugins](#️-installing-plugins)
	- [🌐 Community Plugins \& Themes](#-community-plugins--themes)
- [❓ What Is the Difference Between Plugins and Addons?](#-what-is-the-difference-between-plugins-and-addons)
- [🛠️ Creating your own theme/plugin](#️-creating-your-own-themeplugin)
- [🐛 Known Issues](#-known-issues)
- [📃 Todo List](#-todo-list)
- [🔗 Discord Server](#-discord-server)
- [⭐ Support the Project](#-support-the-project)
- [📊 Repository Stats](#-repository-stats)
- [🚨 Important Notice](#-important-notice)

## ❓ What is Stremio Enhanced?

Stremio Enhanced is an Electron-based [Stremio](https://www.stremio.com/) desktop client with support for plugins and themes. It enhances the default Stremio experience by adding more customization options and integrations.  

If you are interested in this project, check out my Rust forks of [stremio-linux-shell](https://github.com/REVENGE977/stremio-linux-shell), [stremio-shell-ng](https://github.com/REVENGE977/stremio-shell-ng) and [stremio-shell-ng-macos](https://github.com/REVENGE977/stremio-shell-ng-macos).

### 🛠 How It Works  
- It runs the Stremio streaming server automatically in the background.
- It loads [the web version of Stremio](https://web.stremio.com) within an Electron environment.
- Embeds mpv in place of the HTML5 player for identical or better streaming experience than the official client.

### ✨ Features  
- **Themes** – Customize the look and feel of Stremio with different themes to match your style.  
  - Example: **Modern Glass Theme** – A modern glass-like aesthetic theme
	[![modernglasstheme](./images/modernglass_preview.png)](https://github.com/Fxy6969/Stremio-Glass-Theme)
	*(This community-made theme is by Fxy6969 and can be found in [Fxy6969/Stremio-Glass-Theme](https://github.com/Fxy6969/Stremio-Glass-Theme))*

- **Plugins** – Extend Stremio’s functionality with JavaScript plugins for more features.
  - Example: **TheIntroDB Integration** – A plugin that integrates [TheIntroDB](https://theintrodb.org/) to skip segments of streams such as intros, endings, recaps, etc.
   [![theintrodb](./images/theintrodb_screenshot.png)](https://github.com/TheIntroDB/stremio-enhanced-plugin)
   *(This community-made plugin is by TheIntroDB and can be found in [TheIntroDB/stremio-enhanced-plugin](https://github.com/TheIntroDB/stremio-enhanced-plugin))*

  - Example: **Dual Subtitles** – Display two subtitle tracks simultaneously (secondary subtitles), ideal for bilingual viewing or language learning.
   [![secondary_subtitles](./images/secondary_subtitles.png)](https://github.com/REVENGE977/Stremio-Dual-Subtitles)
   *(Requires the [Stremio-Dual-Subtitles](https://github.com/REVENGE977/Stremio-Dual-Subtitles) plugin)*

- **Upscale Shaders** – Built-in GLSL shader presets including **Anime4K**, **FSRCNNX**, **ArtCNN**, and **AMD FidelityFX CAS Sharpen**. Switch shaders live during playback with <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>U</kbd>.

- **Frame Interpolation (Smooth Motion)** – Optional MPV temporal interpolation (`video-sync=display-resample`, `tscale=oversample`) for smoother playback on high-refresh displays.

- **Advanced Gamepad Support** – Full controller navigation and playback control with customizable keybinds, automatic Xbox/PlayStation/Nintendo button glyphs, and gamepad optimizations.

- **Seeking Thumbnail Previews (ThumbFast)** – Show frame preview thumbnails when hovering or scrubbing the seek bar (works best with HTTP/debrid streams).

- **Stats for Nerds Overlay** – Press <kbd>I</kbd> during playback for live codec, HDR, hardware decoding, and cache/stream telemetry.

- **Built-in Toggleable Discord Rich Presence** – Show what you're watching on Discord with an easy-to-toggle Rich Presence feature.  
  
  ![discordpresence](./images/discordrichpresence.png)   

## 📥 Downloads
You can download the latest version from [the releases tab](https://github.com/REVENGE977/stremio-enhanced/releases). 

If you're on **Windows**, you can also install via winget:
```
winget install REVENGE.StremioEnhanced
```

You can also install Stremio Service (which Stremio Enhanced can use to stream content if you choose to) via winget:
```
winget install Stremio.StremioService
```

## ⚙️ Build From Source
1. Clone the repository: `git clone https://github.com/REVENGE977/stremio-enhanced.git`
2. Navigate to the project directory: `cd stremio-enhanced`
3. Install dependencies: `npm install`
4. Build the project with electron-builder: 
    - For Windows: `npm run build:win`
    - For Linux (x64): `npm run build:linux:x64`
    - For Linux (arm64): `npm run build:linux:arm64`
    - For macOS (x86): `npm run build:mac:x64`
    - For macOS (arm64): `npm run build:mac:arm64`

### 🐧 Linux Desktop Entry & Icon (Arch / System-Electron Packages)
If you package or run Stremio Enhanced using system Electron (for example, via an Arch Linux `PKGBUILD`), install the bundled icon and Freedesktop `.desktop` file so desktop environments (GNOME, KDE Plasma, Hyprland, etc.) match the window class (`StartupWMClass=stremio-enhanced`) and display the proper icon:

```bash
sudo install -Dm644 images/icon.png /usr/share/icons/hicolor/512x512/apps/stremio-enhanced.png
sudo install -Dm644 build/stremio-enhanced.desktop /usr/share/applications/stremio-enhanced.desktop
sudo update-desktop-database -q
sudo gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor
```

For a user-local install (without root), copy them to `~/.local/share/icons/hicolor/512x512/apps/stremio-enhanced.png` and `~/.local/share/applications/stremio-enhanced.desktop`.

## 🎨 Themes and Plugins

### 🖌️ Installing Themes
1. Go to the settings and scroll down.
2. Click on the "OPEN THEMES FOLDER" button.
3. Move your theme into the opened folder.
4. Restart Stremio Enhanced.
5. You should see your theme in the settings with an option to apply it.

### 🛠️ Installing Plugins
1. Go to the settings and scroll down.
2. Click on the "OPEN PLUGINS FOLDER" button.
3. Move your plugin into the opened folder.
4. Restart Stremio Enhanced or reload using <kbd>Ctrl</kbd> + <kbd>R</kbd>
5. You should see your plugin in the settings with an option to enable it.

![settings_screenshot](./images/settings_screenshot.png)

### 🌐 Community Plugins & Themes
You can also use the new community tab.

1. Go to the settings and scroll down.
2. Click on "Community Plugins & Themes"
3. Here you can see and download the available submitted community-made themes and plugins.

![community_tab](./images/communitytab.png)

These plugins and themes are fetched from the [Stremio Enhanced Registry](https://github.com/REVENGE977/stremio-enhanced-registry) repository. If you're a developer you can submit your work there.

## ❓ What Is the Difference Between Plugins and Addons?
- **Addons** are available on the normal version of Stremio. They add catalogs and streams for Stremio.
- **Plugins** add more functionality to Stremio, like new features.

## 🛠️ Creating your own theme/plugin
[You can read the wiki for information on how to create your own plugin/theme and how to submit it to the marketplace](https://github.com/REVENGE977/stremio-enhanced/wiki)

## 🐛 Known Issues
- On macOS, you'll need to bypass Gatekeeper to run the app. This is because the app is not signed.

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

## 🚨 Important Notice
**This project is not affiliated in any way with Stremio.**

- **This project** is licensed under the MIT License.

<p align="center">💻 Developed with ❤️ by <a href="https://github.com/REVENGE977">REVENGE977</a> | 📜 Licensed under MIT</p>
