// external-player.js — bundled-mpv playback handoff (main process).
//
// WHY: Chromium (Electron 33) cannot decode HEVC video on Linux and
// SILENTLY drops DTS/TrueHD/E-AC3/AC3 audio. v0.1.x routed those titles
// through the server's remux/transcode endpoints — that works but costs
// server CPU and needs the server reachable. mpv decodes everything
// locally (hardware-accelerated when available) and plays the ORIGINAL
// file: better quality, no transcode, works offline from the cache.
//
// WHAT: resolves the mpv binary (packaged resources -> repo resources ->
// system PATH), spawns it with sane desktop defaults, tracks the single
// child, and reports early failures so callers can fall back to the
// in-app compatibility stream. NVDX_NO_MPV=1 disables the handoff
// entirely (the E2E rig uses it to exercise the fallback path).
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const EARLY_EXIT_MS = 2500; // crash window: spawned but died fast

let current = null;  // { child, bin, target, startedAt }
let notifier = null; // (info) => void — wired by main.js to the window

function setNotifier(fn) {
  notifier = typeof fn === 'function' ? fn : null;
}

function resolveMpv() {
  if (process.env.NVDX_NO_MPV === '1') return null;
  const candidates = [];
  if (process.resourcesPath) {
    // Packaged AppImage/RPM: electron-builder extraResources -> resources/mpv
    candidates.push(path.join(process.resourcesPath, 'mpv', 'bin', 'mpv'));
  }
  // Dev checkout: <repo>/resources/mpv (populated by scripts/fetch-mpv.sh)
  candidates.push(path.resolve(__dirname, '..', '..', 'resources', 'mpv', 'bin', 'mpv'));
  for (const c of candidates) {
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch (e) { /* next */ }
  }
  // System mpv on PATH as a last resort.
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const c = path.join(dir, 'mpv');
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch (e) { /* next */ }
  }
  return null;
}

function available() {
  return !!resolveMpv();
}

function stopExternal() {
  if (!current || !current.child) return false;
  const child = current.child;
  current = null;
  try { child.kill('SIGTERM'); } catch (e) { /* already gone */ }
  const t = setTimeout(() => {
    try { child.kill('SIGKILL'); } catch (e) { /* already gone */ }
  }, 1000);
  if (t.unref) t.unref();
  return true;
}

// spec: { url?|path?, title?, startSec? } — exactly one of url/path wins.
function playExternal(spec) {
  const target = spec && (spec.path || spec.url);
  if (!target) return Promise.resolve({ ok: false, reason: 'no-target' });
  const bin = resolveMpv();
  if (!bin) return Promise.resolve({ ok: false, reason: 'no-mpv' });

  stopExternal(); // one external player at a time

  const args = [
    '--title=' + String((spec && spec.title) || 'N0VAPlex').slice(0, 120),
    '--force-window=yes',
    '--hwdec=auto-safe', // NVDEC/VAAPI when available, software otherwise
    // NOTE: no --no-video-title-show — the bundled v0.41-dev build rejects
    // it as an unknown option and exits fatally.
  ];
  const startSec = Number(spec && spec.startSec);
  if (startSec > 0) args.push('--start=' + startSec);
  if (process.env.NVDX_MPV_LOG) {
    args.push('--log-file=' + process.env.NVDX_MPV_LOG);
  }
  args.push(String(target));

  let child;
  try {
    child = spawn(bin, args, { stdio: 'ignore' });
  } catch (e) {
    return Promise.resolve({ ok: false, reason: 'spawn-failed' });
  }
  const startedAt = Date.now();
  current = { child, bin, target: String(target), startedAt };

  return new Promise((resolve) => {
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    child.once('error', (err) => {
      if (current && current.child === child) current = null;
      done({ ok: false, reason: 'spawn-error',
             error: String((err && err.message) || err) });
    });
    child.once('spawn', () => done({ ok: true, bin }));
    child.once('exit', (code, signal) => {
      const early = current && current.child === child &&
        Date.now() - startedAt < EARLY_EXIT_MS;
      if (current && current.child === child) current = null;
      if (early && code !== 0 && notifier) {
        try { notifier({ target: String(target), code, signal: signal || null }); }
        catch (e) { /* notifier must never break playback */ }
      }
    });
    const t = setTimeout(() => {
      done({ ok: false, reason: 'spawn-timeout' });
    }, 3000);
    if (t.unref) t.unref();
  });
}

function state() {
  return current && current.child
    ? { running: true, target: current.target, bin: current.bin }
    : { running: false, target: null, bin: null };
}

module.exports = {
  setNotifier, resolveMpv, available, playExternal, stopExternal, state,
};