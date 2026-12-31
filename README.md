# N0VAPlex Desktop

# Beta Client

A Linux desktop client for N0VAPlex Media Server(Still in production), packaged as a self-contained **AppImage** or **RPM**. It wraps the N0VAPlex web UI in a frameless native window (dark custom title bar) and adds desktop-grade media handling:

- **Managed local media cache** — downloads are intercepted and stored in a configurable cache folder (default `~/Videos/N0VAPlex`) instead of a Save-As dialog.
- **Download manager** — live progress, speed, ETA, and cancel for every download.
- **Offline library** — browse cached files and play them locally through a built-in loopback range server (seeking works; the N0VAPlex server isn't involved in playback of cached media).
- **Bundled mpv handoff** — titles the browser engine can't decode (HEVC video; DTS/TrueHD/E-AC3/AC3 audio, which it would silently drop) are handed to a bundled mpv at original quality — no transcode, works offline from the cache. Set `NVDX_NO_MPV=1` to disable the handoff.
- **Server-side codec routing** — while the server is reachable, incompatible titles are routed through the server's existing remux/transcode endpoints instead of local handoff; mpv stays the quality/offline path.
- **Cache visibility in the web UI** — a "Cache" pill with a live count is injected into the wrapped web UI, cached episodes are marked, and every cached video can be played from an overlay.
- **Settings** — point the client at any N0VAPlex server (LAN address or public route) and choose the cache folder.

## Screenshots

Captured against a local demo server with a public-domain library.

<img src="docs/screenshots/desktop-home.png" width="49%" alt="Home — hero, library tiles, recently added">
<img src="docs/screenshots/desktop-browse.png" width="49%" alt="Movies library — poster grid, sort and genre filters">

<img src="docs/screenshots/desktop-detail.png" width="49%" alt="Movie detail — metadata, format chips, play">
<img src="docs/screenshots/desktop-login.png" width="49%" alt="Sign in">

<img src="docs/screenshots/desktop-setup.png" width="49%" alt="First-launch server setup">

## Features

| Area | What it does |
|---|---|
| Main window | Frameless window with a dark custom title bar (minimize / maximize / fullscreen / close; F11 toggles fullscreen). Loads the configured N0VAPlex server UI (browse, play, the built-in download menu). |
| Downloads (`Ctrl+Shift+D`) | Every `?download=1` request the web UI makes is routed into the cache; live list with progress. |
| Media Cache (`Ctrl+Shift+L`) | Scan the cache folder, play cached files locally, open externally, reveal in folder, delete. |
| Local playback server | Serves cached files from `127.0.0.1` on a random port — guarded by a per-run random access token — with HTTP Range support so `<video>` can seek. |
| Tray | Quick access to Downloads and the Media Cache where the desktop has a tray. The native menu bar is intentionally absent; the window shortcuts live on as global shortcuts. |
| Settings | Server URL + cache folder. Reachable from the error page's **Settings…** button, shown whenever the saved server can't be reached. |

## Build

Requires Node.js ≥ 20 and npm. On Fedora, `fuse2`/`fuse3` must be present to *run* an AppImage (the build itself does not need FUSE). Every build path fetches the bundled mpv runtime first (`scripts/fetch-mpv.sh` — idempotent, cached in gitignored `resources/`).

```bash
npm install
./scripts/build-appimage.sh        # or: npm run dist
```

The artifact lands in `dist/N0VAPlex Desktop-<version>.AppImage` (~160 MB including the mpv bundle).

### RPM

```bash
npm run dist:rpm          # or: ./scripts/build-rpm.sh
```

The artifact lands in `dist/N0VAPlex-Desktop-<version>.<arch>.rpm`. It installs to `/opt/novaplex-desktop` with a `/usr/bin/novaplex-desktop` launcher, desktop entry, and icon. The RPM is built directly with `rpmbuild` (electron-builder's bundled fpm is incompatible with rpm ≥ 6 buildroots and Fedora ≥ 38's libcrypt).

```bash
sudo rpm -i "dist/N0VAPlex-Desktop-0.3.0.x86_64.rpm"
```

## Run

```bash
chmod +x "dist/N0VAPlex Desktop-0.3.0.AppImage"
./"dist/N0VAPlex Desktop-0.3.0.AppImage"
# If FUSE isn't available:
./"dist/N0VAPlex Desktop-0.3.0.AppImage" --appimage-extract-and-run
```

On first launch a setup page asks for the server URL — the built-in placeholder is never dialled. After connecting, change the server URL or cache folder in **Settings** at any time.

## Development

```bash
npm start          # run from source with the bundled Electron
npm test           # range-server unit tests (self-contained, no server needed)
```

### Layout

```
src/
  main.js            Electron main process: windows, IPC, tray, smoke test
  preload.js         custom title bar injection, cache UI, contextBridge for
                     local (file://) windows only
  lib/
    config.js        persistent settings (serverUrl, cacheDir)
    cache-store.js   recursive cache scan + sidecar metadata (.nvmeta.json)
    range-server.js  loopback HTTP server with Range support + per-run gate token
    downloads.js     will-download interception + progress tracking
    codec-router-page.js  page-world router: bad codecs -> server remux/transcode
                     endpoints, else the bundled mpv
    external-player.js    mpv handoff (binary resolution, single-child tracking)
  ui/
    style.css        shared N0VAPlex-styled UI
    downloads.*      Downloads window
    library.*        Media Cache window
    settings.*       Settings window
    error.*          "server unreachable" page (Settings entry point)
build/icon.svg       app icon source (rasterized to build/icon.png)
scripts/build-appimage.sh
scripts/build-rpm.sh          RPM via system rpmbuild (fpm-free)
scripts/fetch-mpv.sh          download + trim the bundled mpv runtime
scripts/smoke-test.sh         headless smoke-test runner (xvfb)
scripts/test-range-server.js  range-server unit tests (npm test)
```

### Smoke test

`src/main.js` accepts `--smoke-test=<dir>` plus env overrides for headless verification (used under `xvfb-run`):

```bash
NOVAPLEX_DESKTOP_SERVER=http://127.0.0.1:8099 \
NOVAPLEX_DESKTOP_CACHE=/tmp/nvdx-cache \
NOVAPLEX_DESKTOP_SMOKE_DOWNLOAD='http://127.0.0.1:8099/api/stream/1?download=1' \
xvfb-run -a npx electron src/main.js --smoke-test=/tmp/nvdx-smoke
```

It writes screenshots (`main.png`, `library*.png`) and `smoke-result.json` to the target dir; the authoritative pass/fail is the JSON's `ok` field. `scripts/smoke-test.sh <server-url> <download-url> [cache] [out] [binary]` wraps this under xvfb and kills the whole process tree afterwards.

## Notes

- Playback strategy: try the browser engine's decoders first. Titles it cannot decode (HEVC) or would play with audio silently dropped (DTS/TrueHD/E-AC3/AC3) are handed to the bundled mpv at original quality; while the server is reachable, the codec router may instead route them through the server's remux/transcode endpoints. Every cached file keeps an "open externally" escape hatch.
- The client never stores N0VAPlex credentials itself — login happens in the embedded web UI and the session cookie is kept by Electron's session.
- The local range server binds to `127.0.0.1` only and every media URL carries a per-run random token, so other local processes can't read the cache through it.

## Third-Party Components

### Bundled at runtime
| Project | License | Use |
|---|---|---|
| [Electron](https://www.electronjs.org) 45.x | MIT | Application runtime; bundles [Chromium](https://www.chromium.org) (BSD-3-Clause) and [Node.js](https://nodejs.org) (MIT). |
| [mpv](https://mpv.io), via the [JJenkx/mpv-atmos-patched](https://github.com/JJenkx/mpv-atmos-patched) v0.1.8 "stock" bundle | GPL-3.0 (fork declaration; upstream mpv is GPL-2.0-or-later) | Local handoff playback of HEVC / DTS / TrueHD titles the browser engine can't decode. Shipped as a prebuilt standalone executable launched as a separate process; corresponding source is available from the fork's releases and upstream mpv. |
| FFmpeg (inside the mpv bundle) | LGPL-2.1-or-later and GPL components, per the bundle's build configuration | Media decoding within the bundled mpv. |

### Build-time only (not distributed)
| Project | License | Use |
|---|---|---|
| [electron-builder](https://www.electron.build) 26.x | MIT | AppImage / RPM artifact packaging. |

### Referenced (not bundled)
- The main window wraps the web UI of an **N0VAPlex** media server — the same author's companion project, fetched at runtime from the server address the user enters on first launch.

## Local AI-Assisted Development

This project is built with local AI tooling throughout its development:

- **Hermes Agent** (Nous Research) — the AI agent that performs the engineering work: implementation, testing, release automation, and documentation.
- **Qwen4-35B-A3B** — a local open-weights model run on the author's own hardware as the language model behind the agent. Inference stays on-premises; no cloud AI services are involved.

All AI-assisted work is directed and reviewed by the project author (Darkn0va93). Troubleshooting and testing are also done by the project author.
