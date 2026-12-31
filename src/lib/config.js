'use strict';
/**
 * Persistent configuration for N0VAPlex Desktop.
 *
 * Stored as JSON in Electron's userData dir so it survives restarts and is
 * per-user. Sensible defaults: the public cinema route + a discoverable
 * media-cache folder under ~/Videos.
 */
const path = require('path');
const fs = require('fs');

let app = null; // set via init(app) once electron 'ready'

const DEFAULTS = {
  // N0VAPlex server the desktop shell wraps. Placeholder — never dialled:
  // a fresh install (no serverUrl in config.json) shows the setup page
  // (setup.html) and asks for the real server; Settings can change it
  // later at any time.
  serverUrl: 'https://novaplex.example.com',
  // Where downloaded / cached media lives. Recursive scan for the library.
  cacheDir: null, // resolved lazily to ~/Videos/N0VAPlex
  // When false (default) every download is routed into the managed cache.
  // When true Electron shows a normal Save As dialog instead.
  askWhereToSave: false,
  // Cap on simultaneous downloads (0 = unlimited, server gates transcodes).
  maxParallelDownloads: 0,
};

function defaultCacheDir() {
  try {
    return path.join(app.getPath('home'), 'Videos', 'N0VAPlex');
  } catch (_) {
    return path.join(process.cwd(), 'N0VAPlex-cache');
  }
}

function configPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function load() {
  const cfg = Object.assign({}, DEFAULTS);
  try {
    const raw = fs.readFileSync(configPath(), 'utf8');
    Object.assign(cfg, JSON.parse(raw));
  } catch (_) {
    /* first run — use defaults */
  }
  if (!cfg.cacheDir) cfg.cacheDir = defaultCacheDir();
  return cfg;
}

/**
 * True only when the user has actually saved a server URL (config.json
 * supplies a non-empty serverUrl). The DEFAULTS placeholder does NOT
 * count — until a real URL is saved the main window shows setup.html
 * instead of dialling the placeholder (first-launch gate).
 */
function serverConfigured() {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    return typeof raw.serverUrl === 'string' && raw.serverUrl.trim() !== '';
  } catch (_) {
    return false; // first run — no config.json yet
  }
}

function save(patch) {
  const cfg = Object.assign(load(), patch || {});
  try {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), 'utf8');
  } catch (err) {
    console.error('[config] save failed:', err.message);
  }
  return cfg;
}

function init(electronApp) {
  app = electronApp;
}

module.exports = { init, load, save, serverConfigured, defaultCacheDir, configPath, DEFAULTS };