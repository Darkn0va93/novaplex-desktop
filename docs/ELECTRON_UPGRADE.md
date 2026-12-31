# Electron upgrade plan (33 → 45)

Status: DONE on branch `electron-45-upgrade` (2026-12-30) — electron 45.8.3 +
electron-builder 26.18.0; smoke test green against scratch server. Pending:
manual desktop check (step 8), then merge + tag/release. Tracked separately
from routine fixes.

## Why

- The app ships Electron 33.4.11, which is end-of-life. `npm audit` reports
  multiple high/critical advisories against the `electron` package itself
  (ASAR integrity bypass, service-worker IPC spoofing, several use-after-free
  bugs) — these affect the **runtime bundled into the AppImage/RPM**, not just
  the build toolchain.
- `electron-builder` 25.1.8 pulls a vulnerable `@electron/rebuild` /
  `tar` chain (build-time only). `npm audit fix` cannot resolve these without
  breaking major bumps.

## Target

- `electron` ^45 (latest stable at plan time: 45.8.x)
- `electron-builder` ^26 (latest: 26.18.x)

## Procedure (one work session, gated by the test rigs)

Results (2026-12-30):

1. DONE — electron ^45.8.3, electron-builder ^26.18.0. NOTE: since E42 the
   npm `postinstall` no longer downloads the binary (supply-chain hardening);
   `node_modules/electron/install.js` must be run manually (or `npx electron`
   once) before `electron-builder` can package.
2. DONE — 17/17 files pass `node --check`.
3. DONE — `npm test`: ALL RANGE-SERVER TESTS PASSED.
4. DONE — release notes 34–45 reviewed against the app's API surface.
   Findings & fixes applied:
   - E43 frameless Linux windows default to rounded corners → pinned
     `roundedCorners: false` (custom title bar was designed square).
   - E43 dialogs no longer remember the last directory (default: Downloads) →
     `dialog:openDirectory` now passes `defaultPath` = configured cache dir.
   - E45 removed Node shims/Buffer from sandboxed preloads → preload.js only
     requires `electron`; unaffected.
   - E43 default Downloads-folder behavior for `will-download` → moot: the
     app always calls `item.setSavePath()` explicitly.
   - E36 empty-`urls` filter semantics → moot (non-empty filters only).
   - E38 ozone defaults to native Wayland on Wayland sessions → flagged for
     the manual check (the dev machine runs Wayland); force X11 with
     `--ozone-platform=x11` if anything misbehaves.
   - electron-builder 26 schema: `linux.desktop` now requires the nested
     `{ entry: { ... } }` form.
5. DONE — AppImage built (164,817,103 B); `resources/mpv/bin/{mpv,ffmpeg,
   ffprobe}` bundled.
6. DONE — smoke test vs scratch N0VAPlex server (fixture DB + media root,
   127.0.0.1:8099): main-window-loaded, library-window-open,
   download-intercepted, cache-listed → ok:true.
7. N/A — no playback-path APIs changed; codec-router rig not required.
8. PENDING — manual check on the dev machine (Wayland session): inline
   playback, mpv handoff for HEVC/DTS/TrueHD, download interception, cache
   library window, tray, global shortcuts (E38/E41 changes).
9. PENDING — tag + release only after 8 is green.

1. Bump both versions in `package.json`; `npm install`.
2. `node --check` over all `src/**/*.js` and `scripts/*.js`.
3. `npm test` (range-server unit tests) must pass.
4. Review the Electron release notes for majors 34–45 against the APIs this
   app actually uses (all in `src/main.js` / `src/preload.js`):
   `BrowserWindow` frameless options, `session.webRequest.onHeadersReceived`,
   `will-download` / `DownloadItem`, `globalShortcut`, `Tray`,
   `Menu.setApplicationMenu(null)`, `capturePage`, `executeJavaScript`,
   `before-input-event`, fullscreen events, `requestSingleInstanceLock`.
5. `npm run dist` (AppImage) — verify `resources/mpv` bundling still lands.
6. `scripts/smoke-test.sh` against a scratch N0VAPlex server (fixture DB +
   media root, port 8098/8099 — never the production server).
7. E2E codec-router rig (CDP-driven) if any playback-path APIs changed.
8. Manual check: inline playback, mpv handoff for HEVC/DTS/TrueHD, download
   interception, cache library window.
9. Tag + release only after 2–8 are green.

## Rollback

Keep the `v0.3.0` tag and its AppImage artifact; reverting is
`git checkout v0.3.0 -- package.json package-lock.json && npm ci && npm run dist`.

## Interim measure (done 2026-12-30)

`npm audit fix` run; remaining advisories are dev/build-chain only until the
major bumps above land.