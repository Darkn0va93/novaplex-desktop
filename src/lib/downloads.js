'use strict';
/**
 * Download tracker — routes every session download into the managed local
 * media cache and keeps live progress for the Downloads window.
 *
 * The N0VAPlex web UI triggers downloads with `?download=1` links (server
 * answers `Content-Disposition: attachment`); Electron surfaces those as
 * `will-download` events, which we intercept here and point at the cache
 * directory instead of a Save As dialog (unless the user opted out).
 *
 * Progress is polled off the DownloadItem (version-independent) and pushed to
 * registered windows via the onChange callback.
 */
const fs = require('fs');
const path = require('path');
const { Notification } = require('electron');

const POLL_MS = 500;
const PARTIAL_CANDIDATES = ['.crdownload', '.part', '.download'];

function sanitizeName(name) {
  let out = String(name || 'download')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_')
    .replace(/^\.+/, '_')
    .trim();
  if (!out) out = 'download';
  return out.slice(0, 200);
}

function uniquePath(dir, name) {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length) || name;
  let candidate = path.join(dir, name);
  let n = 1;
  while (fs.existsSync(candidate)) {
    n += 1;
    candidate = path.join(dir, `${stem} (${n})${ext}`);
  }
  return candidate;
}

function tryUrl(item) {
  // Electron's DownloadItem exposes getURL() and getURLChain(): string[].
  // The original probe list used names that do not exist in any Electron
  // (getDownloadURL / getOriginalUrl / getUrl — wrong case for getURL), so
  // every probe was skipped and every sidecar got sourceUrl: null.
  for (const fn of ['getURL', 'getURLChain', 'getDownloadURL', 'getOriginalUrl', 'getUrl']) {
    try {
      if (typeof item[fn] === 'function') {
        const v = item[fn]();
        if (typeof v === 'string' && v) return v;
        // getURLChain() (where present) returns the redirect hops; take the last.
        if (Array.isArray(v) && v.length) {
          const last = v[v.length - 1];
          const u = typeof last === 'string' ? last : (last && last.url);
          if (typeof u === 'string' && u) return u;
        }
      }
    } catch (_) { /* method not present in this Electron */ }
  }
  return null;
}

class DownloadTracker {
  /**
   * @param {object} opts
   * @param {() => string} opts.getCacheDir
   * @param {() => object} opts.getConfig
   * @param {import('./cache-store').CacheStore} opts.store
   * @param {(snapshot: object) => void} opts.onChange
   */
  constructor(opts) {
    this.getCacheDir = opts.getCacheDir;
    this.getConfig = opts.getConfig;
    this.store = opts.store;
    this.onChange = opts.onChange || (() => {});
    this.onComplete = opts.onComplete || (() => {});
    this.records = new Map(); // id -> record
    this.nextId = 1;
    this._timer = null;
    this._hadActive = false;
    this._finishedCount = 0;
  }

  /** Attach to an Electron session's will-download events. */
  attach(session) {
    session.on('will-download', (event, item) => {
      const cfg = this.getConfig();
      const record = {
        id: this.nextId++,
        name: sanitizeName(item.getFilename()),
        url: tryUrl(item),
        savePath: null,
        state: 'progressing',
        totalBytes: 0,
        receivedBytes: 0,
        speed: 0,
        startedAt: Date.now(),
        completedAt: null,
        error: null,
        _lastSample: { t: Date.now(), bytes: 0 },
        _item: item,
      };

      if (cfg.askWhereToSave) {
        // User opted into the normal Save As flow — still track progress.
        this.records.set(record.id, record);
        this._wire(item, record);
        this._emit();
        return;
      }

      const dir = path.join(this.getCacheDir(), 'downloads');
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch (err) {
        record.state = 'interrupted';
        record.error = `cache dir not writable: ${err.message}`;
        this.records.set(record.id, record);
        this._emit();
        return;
      }

      record.savePath = uniquePath(dir, record.name);
      try {
        item.setSavePath(record.savePath);
      } catch (err) {
        record.state = 'interrupted';
        record.error = err.message;
      }
      this.records.set(record.id, record);
      this._wire(item, record);
      this._emit();
    });

    this._timer = setInterval(() => this._poll(), POLL_MS);
    if (this._timer.unref) this._timer.unref();
  }

  _wire(item, record) {
    // Defensive: some Electron versions expose state-change/done events,
    // others not — the poller below is the source of truth either way.
    try {
      item.once('done', (_e, state) => {
        record.state = state;
        this._finalize(record);
      });
    } catch (_) { /* not available */ }
  }

  _poll() {
    let dirty = false;
    for (const record of this.records.values()) {
      const item = record._item;
      if (!item) continue;
      let state;
      try {
        state = item.getState();
      } catch (_) {
        continue;
      }
      let received = 0;
      let total = 0;
      try { received = item.getReceivedBytes(); } catch (_) { /* 0 */ }
      try { total = item.getTotalBytes(); } catch (_) { /* 0 */ }

      const now = Date.now();
      const dt = (now - record._lastSample.t) / 1000;
      if (dt > 0) {
        record.speed = Math.max(0, (received - record._lastSample.bytes) / dt);
        record._lastSample = { t: now, bytes: received };
      }
      record.receivedBytes = received;
      record.totalBytes = total;

      if (state !== record.state) {
        record.state = state;
        dirty = true;
        if (state === 'completed' || state === 'interrupted') this._finalize(record);
      } else if (state === 'progressing') {
        dirty = true; // progress bar moved
      }
    }
    if (dirty) this._emit();
  }

  _finalize(record) {
    if (record._finalized) return; // 'done' event + poller can both reach here
    record._finalized = true;
    const item = record._item;
    if (record.state === 'completed') {
      record.completedAt = Date.now();
      // Read byte counts fresh from the item: the 'done' event can fire
      // before the 500 ms progress poll has sampled the final values.
      let bytes = record.receivedBytes || record.totalBytes || 0;
      if (!bytes && item) {
        try { bytes = item.getReceivedBytes() || item.getTotalBytes() || 0; } catch (_) { /* 0 */ }
      }
      if (record.savePath) {
        this.store.writeSidecar(record.savePath, {
          name: record.name,
          sourceUrl: record.url,
          downloadedAt: new Date(record.completedAt).toISOString(),
          bytes: bytes || null,
          serverUrl: (this.getConfig().serverUrl || null),
        });
        this.store.scan();
        this._finishedCount += 1;
        this.onComplete(); // let open library windows re-render
      }
    } else if (record.state === 'interrupted') {
      // Best-effort removal of partial files Chromium may have left behind.
      const candidates = [record.savePath];
      if (record.savePath) {
        for (const suffix of PARTIAL_CANDIDATES) candidates.push(record.savePath + suffix);
      }
      for (const p of candidates) {
        if (!p) continue;
        try { fs.unlinkSync(p); } catch (_) { /* ENOENT etc. */ }
      }
    }
    // Queue-drained notification: one heads-up when the last active download
    // finishes (bulk episode downloads would otherwise spam notifications).
    const active = this.activeCount();
    if (this._hadActive && active === 0 && this._finishedCount > 0) {
      try {
        new Notification({
          title: 'N0VAPlex',
          body: this._finishedCount === 1
            ? 'Download finished.'
            : `${this._finishedCount} downloads finished.`,
        }).show();
      } catch (_) { /* no libnotify — fine */ }
      this._finishedCount = 0;
    }
    this._hadActive = active > 0;
  }

  activeCount() {
    let n = 0;
    for (const r of this.records.values()) {
      if (r.state === 'progressing' || r.state === 'paused') n += 1;
    }
    return n;
  }

  /** Snapshot for renderers: active first, then recently finished. */
  list() {
    const all = Array.from(this.records.values())
      .map((r) => ({
        id: r.id,
        name: r.name,
        url: r.url,
        savePath: r.savePath,
        state: r.state,
        totalBytes: r.totalBytes,
        receivedBytes: r.receivedBytes,
        speed: r.speed,
        startedAt: r.startedAt,
        completedAt: r.completedAt,
        error: r.error,
      }))
      .sort((a, b) => {
        const rank = (r) => (r.state === 'progressing' || r.state === 'paused' ? 0 : 1);
        return rank(a) - rank(b) || b.startedAt - a.startedAt;
      });
    return { downloads: all, cacheDir: this.getCacheDir() };
  }

  cancel(id) {
    const record = this.records.get(Number(id));
    if (!record || !record._item) return false;
    try {
      record._item.cancel();
      return true;
    } catch (_) {
      return false;
    }
  }

  clearFinished() {
    for (const [id, r] of this.records.entries()) {
      if (r.state === 'completed' || r.state === 'interrupted') this.records.delete(id);
    }
    this._emit();
  }

  _emit() {
    try {
      this.onChange(this.list());
    } catch (_) { /* renderer gone */ }
  }

  dispose() {
    if (this._timer) clearInterval(this._timer);
  }
}

module.exports = { DownloadTracker, sanitizeName };