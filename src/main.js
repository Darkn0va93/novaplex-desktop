'use strict';
/**
 * N0VAPlex Desktop — Electron main process.
 *
 * Wraps the N0VAPlex web UI in a native window and adds desktop-grade media
 * handling: downloads are intercepted into a managed local cache, cached
 * files are browsable/playable offline via a local range server, and the
 * whole thing packages as an AppImage.
 */
const { app, BrowserWindow, Menu, Tray, shell, ipcMain, dialog, nativeImage, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');

const config = require('./lib/config');
const { CacheStore } = require('./lib/cache-store');
const { RangeServer } = require('./lib/range-server');
const { DownloadTracker } = require('./lib/downloads');
const externalPlayer = require('./lib/external-player');

// Page-world codec router injected into the server page by
// createMainWindow (see the file header for what/why). Read once at
// module load so it also works from inside the asar.
const CODEC_ROUTER_SOURCE = fs.readFileSync(
  path.join(__dirname, 'lib', 'codec-router-page.js'), 'utf8');

// ---------------------------------------------------------------- smoke test
// --smoke-test=<dir> runs a headless-ish verification pass (used under xvfb):
// loads the configured server, screenshots it, opens the library window, and
// optionally drives one download through the interception path.
const SMOKE = (() => {
  const arg = process.argv.find((a) => a.startsWith('--smoke-test='));
  if (!arg) return null;
  return {
    dir: arg.slice('--smoke-test='.length),
    server: process.env.NOVAPLEX_DESKTOP_SERVER || null,
    cache: process.env.NOVAPLEX_DESKTOP_CACHE || null,
    downloadUrl: process.env.NOVAPLEX_DESKTOP_SMOKE_DOWNLOAD || null,
  };
})();
if (SMOKE) {
  try { fs.mkdirSync(SMOKE.dir, { recursive: true }); } catch (_) { /* noop */ }
  app.setPath('userData', path.join(SMOKE.dir, 'userdata'));
  // Headless smoke runs (xvfb, no real GPU): the GPU process crash-loops under
  // software rendering and wedges both capturePage() and process exit. Force
  // in-process GPU/viz compositing and software rendering so the harness runs
  // and tears down cleanly. Real desktop launches are unaffected.
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('in-process-gpu');
  app.commandLine.appendSwitch('disable-gpu-compositing');
  app.commandLine.appendSwitch('disable-dev-shm-usage');
  app.commandLine.appendSwitch('no-zygote');
}

// ---------------------------------------------------------------- state
let mainWindow = null;
let downloadsWin = null;
let libraryWin = null;
let settingsWin = null;
let tray = null;
let store = null;
let rangeServer = null;
let tracker = null;
let cfg = null;

const UI = (name) => path.join(__dirname, 'ui', name);

function icon() {
  const p = path.join(__dirname, '..', 'build', 'icon.png');
  try {
    return nativeImage.createFromPath(p);
  } catch (_) {
    return nativeImage.createEmpty();
  }
}

// ---------------------------------------------------------------- windows
function baseWindowOpts(extra) {
  return Object.assign({
    width: 1280,
    height: 860,
    title: 'N0VAPlex Desktop',
    icon: icon(),
    backgroundColor: '#000000',
    // Frameless (user ruling 2026-12-28): the light native title bar is gone.
    // A dark custom title bar is injected by preload.js into every page
    // (drag region + minimize/maximize/close). Do not re-enable frame:true.
    frame: false,
    // Electron 43+ defaults frameless Linux windows to rounded corners when
    // the DE supports CSD; the custom title bar was designed square. Pinned
    // to preserve the pre-upgrade look (upgrade 2026-12-30).
    roundedCorners: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  }, extra || {});
}

function createMainWindow() {
  mainWindow = new BrowserWindow(baseWindowOpts({
    width: 1440,
    height: 920,
  }));
  attachFsEvents(mainWindow);
  // First-launch gate: no saved serverUrl → show the setup page instead of
  // dialling the placeholder default. The config:set IPC reloads this
  // window onto the server once a URL is saved.
  if (config.serverConfigured()) loadServer(mainWindow);
  else mainWindow.loadFile(UI('setup.html'));

  // Codec-aware playback router: inject into the server page only, once
  // per document load (the web UI is an SPA — hash navigation does not
  // re-fire this). Best-effort: any failure leaves the page untouched.
  mainWindow.webContents.on('did-finish-load', () => {
    try {
      if (mainWindow.isDestroyed()) return;
      const page = new URL(mainWindow.webContents.getURL());
      if (page.origin === new URL(cfg.serverUrl).origin) {
        mainWindow.webContents
          .executeJavaScript(CODEC_ROUTER_SOURCE)
          .catch(() => { /* router is best-effort */ });
      }
    } catch (_) { /* noop */ }
  });

  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    if (code === -3 || url.startsWith('file://')) return; // aborted / own page
    if (url && url.startsWith(cfg.serverUrl)) showLoadError(mainWindow, url, desc);
  });
}

function loadServer(win) {
  const url = cfg.serverUrl;
  win.loadURL(url).catch(() => { /* handled by did-fail-load */ });
  win.setTitle('N0VAPlex Desktop');
}

function showLoadError(win, url, desc) {
  win.loadFile(UI('error.html'), {
    query: { url: url || '', desc: desc || '' },
  }).catch(() => { /* noop */ });
}

function openLocalWindow(kind) {
  const creators = {
    downloads: () => {
      if (downloadsWin && !downloadsWin.isDestroyed()) {
        downloadsWin.show(); downloadsWin.focus(); return downloadsWin;
      }
      downloadsWin = new BrowserWindow(baseWindowOpts({ width: 760, height: 620, title: 'Downloads — N0VAPlex' }));
      downloadsWin.loadFile(UI('downloads.html'));
      downloadsWin.on('closed', () => { downloadsWin = null; });
      return downloadsWin;
    },
    library: () => {
      if (libraryWin && !libraryWin.isDestroyed()) {
        libraryWin.show(); libraryWin.focus(); return libraryWin;
      }
      libraryWin = new BrowserWindow(baseWindowOpts({ width: 1080, height: 720, title: 'Media Cache — N0VAPlex' }));
      libraryWin.loadFile(UI('library.html'));
      libraryWin.on('closed', () => { libraryWin = null; });
      return libraryWin;
    },
    settings: () => {
      if (settingsWin && !settingsWin.isDestroyed()) {
        settingsWin.show(); settingsWin.focus(); return settingsWin;
      }
      settingsWin = new BrowserWindow(baseWindowOpts({ width: 640, height: 560, title: 'Settings — N0VAPlex' }));
      settingsWin.loadFile(UI('settings.html'));
      settingsWin.on('closed', () => { settingsWin = null; });
      return settingsWin;
    },
  };
  const win = (creators[kind] || creators.downloads)();
  if (!win.__nvdxFs) { win.__nvdxFs = true; attachFsEvents(win); }
  return win;
}

// Fullscreen support for every window (user request 2026-12-28): F11 toggles
// (per-window via before-input-event — NOT a globalShortcut, so F11 keeps
// working for other apps), and enter/leave is relayed to the renderer so the
// injected title bar can hide/reveal itself and swap its icon.
function attachFsEvents(win) {
  win.on('enter-full-screen', () => {
    if (!win.isDestroyed()) win.webContents.send('window:fullscreen-changed', true);
  });
  win.on('leave-full-screen', () => {
    if (!win.isDestroyed()) win.webContents.send('window:fullscreen-changed', false);
  });
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11' && !win.isDestroyed()) {
      win.setFullScreen(!win.isFullScreen());
    }
  });
}

// ---------------------------------------------------------------- menu / tray
// The native menu bar is GONE for good (user ruling 2026-12-28: "gone, no
// trace"): Menu.setApplicationMenu(null) so no File/View/Help strip renders
// and Alt reveals nothing. The window shortcuts it carried live on as
// invisible global shortcuts instead; the tray (where a desktop has one)
// keeps its own menu.
function installNoMenu() {
  Menu.setApplicationMenu(null);
  const shortcuts = [
    ['CmdOrCtrl+Shift+D', () => openLocalWindow('downloads')],
    ['CmdOrCtrl+Shift+L', () => openLocalWindow('library')],
  ];
  for (const [accel, fn] of shortcuts) {
    try { globalShortcut.register(accel, fn); } catch (_) { /* taken by another app */ }
  }
}

function buildTray() {
  try {
    tray = new Tray(icon());
    tray.setToolTip('N0VAPlex Desktop');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open N0VAPlex', click: () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } else createMainWindow(); } },
      { label: 'Downloads…', click: () => openLocalWindow('downloads') },
      { label: 'Media Cache Library…', click: () => openLocalWindow('library') },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]));
  } catch (_) {
    tray = null; // no system tray on this desktop — windows open via global shortcuts instead
  }
}

// ---------------------------------------------------------------- IPC
function registerIpc() {
  ipcMain.handle('config:get', () => cfg);
  ipcMain.handle('config:set', (_e, patch) => {
    const prev = cfg.serverUrl;
    cfg = config.save(patch || {});
    try { fs.mkdirSync(cfg.cacheDir, { recursive: true }); } catch (_) { /* reported on use */ }
    if (mainWindow && patch && patch.serverUrl && patch.serverUrl !== prev) {
      loadServer(mainWindow);
    }
    return cfg;
  });
  ipcMain.handle('dialog:openDirectory', async () => {
    const win = BrowserWindow.getFocusedWindow() || mainWindow || undefined;
    // Electron 43+ no longer lets the OS remember the last directory (dialogs
    // default to Downloads); anchor on the configured cache dir instead.
    let defaultPath;
    try { if (fs.statSync(cfg.cacheDir).isDirectory()) defaultPath = cfg.cacheDir; } catch (_) { /* fall through */ }
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('downloads:list', () => tracker.list());
  ipcMain.handle('downloads:cancel', (_e, id) => tracker.cancel(id));
  ipcMain.handle('downloads:clearFinished', () => { tracker.clearFinished(); return tracker.list(); });

  ipcMain.handle('library:scan', () => {
    const entries = store.scan();
    return { entries, cacheDir: cfg.cacheDir, totalBytes: store.totalBytes() };
  });
  ipcMain.handle('library:remove', (_e, id) => {
    const ok = store.delete(id);
    if (ok) notifyCacheChanged();
    return ok;
  });
  ipcMain.handle('library:playUrl', (_e, id) => rangeServer.mediaUrl(id));
  ipcMain.handle('library:openExternally', (_e, id) => {
    const entry = store.resolve(id);
    return entry ? shell.openPath(entry.path) : 'not found';
  });
  ipcMain.handle('library:showInFolder', (_e, id) => {
    const entry = store.resolve(id);
    if (entry) shell.showItemInFolder(entry.path);
    return !!entry;
  });
  ipcMain.handle('cache:openDir', () => shell.openPath(cfg.cacheDir));

  // ---- cache visibility inside the wrapped web UI ------------------------
  // The desktop shell injects a "Cache" pill + overlay + badges into the
  // server's own pages (see preload.js). These handlers answer ONLY for
  // frames of the configured server's origin, so no other page ever sees
  // cache data or can drive the local range server.
  ipcMain.handle('cache:remote-status', (e) => {
    if (!senderIsServerPage(e)) return { isServerPage: false, count: 0 };
    return { isServerPage: true, count: store.scan().length };
  });
  ipcMain.handle('cache:remote-list', (e) => {
    if (!senderIsServerPage(e)) return [];
    return store.scan().map((en) => ({
      id: en.id,
      name: en.name,
      path: en.path,
      size: en.size,
      mtime: en.mtime,
      ext: en.ext,
      downloadedAt: (en.meta && en.meta.downloadedAt) || null,
      server: hostOf(en.meta && en.meta.serverUrl),
      serverUrl: (en.meta && en.meta.serverUrl) || null,
      sourceUrl: (en.meta && en.meta.sourceUrl) || null,
    }));
  });
  ipcMain.handle('cache:remote-play', (e, id) => {
    if (!senderIsServerPage(e)) return null;
    return store.resolve(id) ? rangeServer.mediaUrl(id) : null;
  });
  ipcMain.handle('cache:remote-open-library', (e) => {
    if (!senderIsServerPage(e)) return false;
    openLocalWindow('library');
    return true;
  });

  // ---- bundled-mpv playback handoff (src/lib/external-player.js) ----------
  externalPlayer.setNotifier((info) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('nvdx:external-failed', info);
    }
  });
  ipcMain.handle('nvdx:play-external', (_e, spec) =>
    externalPlayer.playExternal(spec || {}));
  ipcMain.handle('nvdx:external-state', () => externalPlayer.state());
  ipcMain.handle('nvdx:stop-external', () => externalPlayer.stopExternal());
  app.on('before-quit', () => externalPlayer.stopExternal());

  ipcMain.handle('window:open', (_e, kind) => { openLocalWindow(kind); return true; });
  ipcMain.handle('server:reload', () => { if (mainWindow) loadServer(mainWindow); return true; });

  // Frameless window chrome (custom title bar injected by preload.js).
  ipcMain.on('window:minimize', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender); if (w) w.minimize();
  });
  ipcMain.on('window:toggle-maximize', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender); if (!w) return;
    if (w.isFullScreen()) return; // fullscreen owns the window; exit via F11 / the fs button
    if (w.isMaximized()) w.unmaximize(); else w.maximize();
  });
  ipcMain.on('window:toggle-fullscreen', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender); if (!w) return;
    w.setFullScreen(!w.isFullScreen());
  });
  ipcMain.on('window:close', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender); if (w) w.close();
  });
}

function pushDownloads(snapshot) {
  if (downloadsWin && !downloadsWin.isDestroyed()) {
    downloadsWin.webContents.send('downloads:changed', snapshot);
  }
}

// Cache changed (download landed / entry removed): refresh both the library
// window and the cache pill injected into the wrapped web UI.
function notifyCacheChanged() {
  if (libraryWin && !libraryWin.isDestroyed()) {
    libraryWin.webContents.send('cache:changed');
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('cache:changed');
  }
}

// True only when the sender is the main window showing the configured
// server's page — the gate for the cache:remote-* handlers.
function senderIsServerPage(e) {
  try {
    if (!mainWindow || e.sender !== mainWindow.webContents) return false;
    return new URL(e.sender.getURL()).origin === new URL(cfg.serverUrl).origin;
  } catch (_) {
    return false;
  }
}

function hostOf(u) {
  try { return u ? new URL(u).host : ''; } catch (_) { return ''; }
}

// The N0VAPlex server page ships a strict CSP (media-src 'self' blob:) that
// blocks the local range server's origin, so inline <video> playback of
// cached files fails inside the wrapped UI. Rewrite the CSP header of the
// configured server origin only, adding the range server origin to
// media-src/connect-src. No server code is touched — this is a session-level
// header rewrite done by the desktop shell.
function patchServerCsp() {
  let serverOrigin = '';
  try { serverOrigin = new URL(cfg.serverUrl).origin; } catch (_) { return; }
  const { session } = require('electron');
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: [serverOrigin + '/*'] },
    (details, callback) => {
      try {
        const headers = details.responseHeaders;
        const key = Object.keys(headers).find(
          (k) => k.toLowerCase() === 'content-security-policy');
        if (key && rangeServer) {
          let csp = Array.isArray(headers[key]) ? headers[key].join('; ') : String(headers[key]);
          if (!csp.includes('nvdx-csp')) {
            const range = rangeServer.baseUrl();
            csp = csp
              .replace(/media-src([^;]*);/, (m, g) => `media-src${g} ${range}; /* nvdx-csp */`)
              .replace(/connect-src([^;]*);/, (m, g) => `connect-src${g} ${range};`);
            headers[key] = [csp];
          }
        }
        callback({ responseHeaders: headers });
      } catch (_) {
        callback({});
      }
    });
}

// ---------------------------------------------------------------- lifecycle
app.whenReady().then(async () => {
  config.init(app);
  cfg = config.load();

  if (SMOKE) {
    const patch = {};
    if (SMOKE.server) patch.serverUrl = SMOKE.server;
    if (SMOKE.cache) patch.cacheDir = SMOKE.cache;
    if (Object.keys(patch).length) cfg = config.save(patch);
  }

  try { fs.mkdirSync(cfg.cacheDir, { recursive: true }); } catch (_) { /* reported on use */ }

  store = new CacheStore(() => cfg.cacheDir);
  rangeServer = new RangeServer(store);
  await rangeServer.start();
  patchServerCsp();

  tracker = new DownloadTracker({
    getCacheDir: () => cfg.cacheDir,
    getConfig: () => cfg,
    store,
    onChange: pushDownloads,
    onComplete: () => {
      // A download landed in the cache — refresh the library window and
      // the cache pill inside the web UI.
      notifyCacheChanged();
    },
  });
  tracker.attach(session_default());

  registerIpc();
  installNoMenu();
  buildTray();
  createMainWindow();

  // First real download of a session surfaces the Downloads window once.
  const origOpen = openLocalWindow;
  let announced = false;
  tracker.onChange = (snap) => {
    pushDownloads(snap);
    if (!announced && snap.downloads.some((d) => d.state === 'progressing')) {
      announced = true;
      if (!SMOKE) openLocalWindow('downloads');
    }
  };

  if (SMOKE) runSmoke();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

function session_default() {
  const { session } = require('electron');
  return session.defaultSession;
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  globalShortcut.unregisterAll();
  if (tracker) tracker.dispose();
  if (rangeServer) rangeServer.stop();
});

// Single instance: a second launch focuses the existing window.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock && !SMOKE) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) { mainWindow.show(); mainWindow.focus(); }
  });
}

// ---------------------------------------------------------------- smoke test
async function runSmoke() {
  const out = { ok: false, steps: [], download: null };
  const step = (name, ok, info) => {
    out.steps.push({ name, ok, info: info || null });
    console.log(`[smoke] ${ok ? 'PASS' : 'FAIL'} ${name}${info ? ' :: ' + info : ''}`);
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const capture = async (win, file) => {
    // Retry once: under headless software rendering a capture taken mid-repaint
    // (e.g. right after a cache:changed re-render) can come back empty. Each
    // attempt is race-capped so a hung capturePage() can never block the run.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const img = await Promise.race([
          win.webContents.capturePage(),
          new Promise((resolve) => setTimeout(() => resolve(null), 8000)),
        ]);
        if (img && !img.isEmpty()) {
          fs.writeFileSync(path.join(SMOKE.dir, file), img.toPNG());
          return true;
        }
      } catch (err) { /* retry below */ }
      if (attempt === 0) await wait(800);
    }
    console.log(`[smoke] capture empty (headless software rendering): ${file}`);
    return false;
  };

  try {
    // 1. main window loaded the server UI
    let loaded = false;
    for (let i = 0; i < 40 && !loaded; i++) {
      await wait(500);
      try {
        const u = mainWindow.webContents.getURL();
        loaded = u.startsWith('http');
      } catch (_) { /* window closing */ }
    }
    step('main-window-loaded', loaded, mainWindow ? mainWindow.webContents.getURL() : 'no window');
    await capture(mainWindow, 'main.png');

    // 2. library window opens and renders
    const libWin = openLocalWindow('library');
    await wait(1500);
    step('library-window-open', !libWin.isDestroyed());
    await capture(libWin, 'library.png');

    // 3. optional: drive one download through the interception path
    if (SMOKE.downloadUrl) {
      const helper = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true } });
      await helper.loadURL('data:text/html,<a id="x" href="' + SMOKE.downloadUrl + '">go</a>' +
        '<script>document.getElementById("x").click()</script>');
      let done = null;
      for (let i = 0; i < 180; i++) {
        await wait(500);
        const snap = tracker.list();
        const d = snap.downloads.find((x) => x.state === 'completed');
        if (d) { done = d; break; }
        const bad = snap.downloads.find((x) => x.state === 'interrupted');
        if (bad) { out.download = { error: bad.error || 'interrupted' }; break; }
      }
      helper.destroy();
      out.download = done
        ? { name: done.name, savePath: done.savePath, bytes: done.receivedBytes }
        : out.download || { error: 'timeout' };
      step('download-intercepted', !!done, done ? done.savePath : (out.download && out.download.error) || 'timeout');
      if (done) {
        await wait(1500); // let cache:changed -> library refresh settle
        const lib = store.scan();
        step('cache-listed', lib.some((e) => e.path === done.savePath), `${lib.length} entries in cache`);
        await capture(libWin, 'library-after-download.png');
      }
    }

    out.ok = out.steps.every((s) => s.ok);
    fs.writeFileSync(path.join(SMOKE.dir, 'smoke-result.json'), JSON.stringify(out, null, 2));
    console.log('[smoke] RESULT ' + JSON.stringify(out));
  } catch (err) {
    out.ok = false;
    out.error = err.message;
    try {
      fs.writeFileSync(path.join(SMOKE.dir, 'smoke-result.json'), JSON.stringify(out, null, 2));
    } catch (_) { /* noop */ }
    console.error('[smoke] ERROR', err);
  }
  const code = out.ok ? 0 : 1;
  // Best-effort teardown. Under headless software-GL the GPU/network-service
  // children can outlive the main process, so we stop the local server,
  // destroy windows, and exit directly. The authoritative pass/fail signal is
  // smoke-result.json (written above), not this process' exit code.
  try { if (rangeServer) rangeServer.stop(); } catch (_) { /* noop */ }
  for (const w of BrowserWindow.getAllWindows()) {
    try { w.destroy(); } catch (_) { /* noop */ }
  }
  process.exit(code);
}