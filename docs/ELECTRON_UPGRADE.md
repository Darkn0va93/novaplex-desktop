# Electron upgrade plan (33 → 45)

Status: planned, not started. Tracked separately from routine fixes.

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