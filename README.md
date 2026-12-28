# N0VAPlex Desktop

A Linux desktop client for [N0VAPlex](https://git.example.com/novaplex), packaged as a self-contained **AppImage** or **RPM**. It wraps the N0VAPlex web UI in a native window and adds desktop-grade media handling:

- **Managed local media cache** — downloads are intercepted and stored in a configurable cache folder (default `~/Videos/N0VAPlex`) instead of a Save-As dialog.
- **Download manager** — live progress, speed, ETA, and cancel for every download.
- **Offline library** — browse cached files and play them locally through a built-in range-request server (seeking works; the N0VAPlex server isn't involved in playback of cached media).
- **Settings** — point the client at any N0VAPlex server (LAN or public route) and choose the cache folder.

## Features

| Area | What it does |
|---|---|
| Main window | Loads the configured N0VAPlex server UI (browse, play, the built-in download menu). |
| Downloads (`Ctrl+Shift+D`) | Every `?download=1` request the web UI makes is routed into the cache; live list with progress. |
| Media Cache (`Ctrl+Shift+L`) | Scan the cache folder, play cached files locally, open externally, reveal in folder, delete. |
| Local playback server | Serves cached files from `127.0.0.1` with HTTP Range support so `<video>` can seek. |
| Tray + menu | Quick access to Downloads, Cache, cache folder, and Settings. |

## Build

Requires Node.js ≥ 20 and npm. On Fedora, `fuse2`/`fuse3` must be present to *run* an AppImage (the build itself does not need FUSE).

```bash
npm install
./scripts/build-appimage.sh        # or: npm run dist
```

The artifact lands in `dist/N0VAPlex Desktop-<version>.AppImage`.

### RPM

```bash
npm run dist:rpm          # or: ./scripts/build-rpm.sh
```

The artifact lands in `dist/N0VAPlex-Desktop-<version>.<arch>.rpm`. It installs to `/opt/novaplex-desktop` with a `/usr/bin/novaplex-desktop` launcher, desktop entry, and icon. The RPM is built directly with `rpmbuild` (electron-builder's bundled fpm is incompatible with rpm ≥ 6 buildroots and Fedora ≥ 38's libcrypt).

```bash
sudo rpm -i "dist/N0VAPlex-Desktop-0.1.0.x86_64.rpm"
```

## Run

```bash
chmod +x "dist/N0VAPlex Desktop-0.1.0.AppImage"
./"dist/N0VAPlex Desktop-0.1.0.AppImage"
# If FUSE isn't available:
./"dist/N0VAPlex Desktop-0.1.0.AppImage" --appimage-extract-and-run
```

On first launch, open **Settings** (menu → Settings, or the error page's Settings button) and set the server URL and cache folder.

## Development

```bash
npm start          # run from source with the bundled Electron
```

### Layout

```
src/
  main.js            Electron main process: windows, menu/tray, IPC, smoke test
  preload.js         contextBridge for local (file://) windows only
  lib/
    config.js        persistent settings (serverUrl, cacheDir, askWhereToSave)
    cache-store.js   recursive cache scan + sidecar metadata + id resolution
    range-server.js  localhost HTTP server with Range support for cached media
    downloads.js     will-download interception + progress tracking
  ui/
    style.css        shared N0VAPlex-styled UI
    downloads.*      Downloads window
    library.*        Media Cache window
    settings.*       Settings window
    error.*          "server unreachable" page
build/icon.svg       app icon source (rasterized to build/icon.png)
scripts/build-appimage.sh
scripts/build-rpm.sh       RPM via system rpmbuild (fpm-free)
```

### Smoke test

`src/main.js` accepts `--smoke-test=<dir>` plus env overrides for headless verification (used under `xvfb-run`):

```bash
NOVAPLEX_DESKTOP_SERVER=http://127.0.0.1:8099 \
NOVAPLEX_DESKTOP_CACHE=/tmp/nvdx-cache \
NOVAPLEX_DESKTOP_SMOKE_DOWNLOAD='http://127.0.0.1:8099/api/stream/1?download=1' \
xvfb-run -a npx electron src/main.js --smoke-test=/tmp/nvdx-smoke
```

It writes screenshots (`main.png`, `library*.png`) and `smoke-result.json` to the target dir and exits non-zero if any step fails.

## Notes

- Playback of cached media uses the browser engine's decoders; formats/codecs it can't handle (e.g. DTS audio in some MKVs) can be opened with an external player via **Open externally**.
- The client never stores N0VAPlex credentials itself — login happens in the embedded web UI and the session cookie is kept by Electron's session.