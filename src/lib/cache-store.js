'use strict';
/**
 * Cache store — the local media cache.
 *
 * Recursively scans the configured cache directory for media files, assigns
 * each a stable id (sha1 of the absolute path), and pairs it with an optional
 * sidecar `<file>.nvmeta.json` written at download-completion time. The range
 * server resolves ids back to paths through the same store.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MEDIA_EXTS = new Set([
  '.mkv', '.mp4', '.m4v', '.mov', '.avi', '.webm', '.ts', '.m2ts', '.flv',
  '.wmv', '.mpg', '.mpeg', '.ogv', '.ogg', '.mp3', '.m4a', '.aac', '.flac',
  '.wav', '.opus',
]);

const SIDECAR_SUFFIX = '.nvmeta.json';

function idFor(absPath) {
  return crypto.createHash('sha1').update(absPath).digest('hex').slice(0, 16);
}

class CacheStore {
  constructor(getCacheDir) {
    this.getCacheDir = getCacheDir; // () => string
    this.byId = new Map();          // id -> entry
    this.byPath = new Map();        // absPath -> entry
  }

  _walk(dir, out) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        this._walk(full, out);
      } else if (ent.isFile()) {
        if (ent.name.endsWith(SIDECAR_SUFFIX)) continue;
        const ext = path.extname(ent.name).toLowerCase();
        if (MEDIA_EXTS.has(ext)) out.push(full);
      }
    }
  }

  /** Re-scan the cache dir; returns the list of entries (newest first). */
  scan() {
    const root = this.getCacheDir();
    const files = [];
    this._walk(root, files);

    const byId = new Map();
    const byPath = new Map();
    for (const abs of files) {
      let st;
      try {
        st = fs.statSync(abs);
      } catch (_) {
        continue;
      }
      const id = idFor(abs);
      const entry = {
        id,
        name: path.basename(abs),
        path: abs,
        size: st.size,
        mtime: st.mtimeMs,
        ext: path.extname(abs).toLowerCase(),
        meta: this._readSidecar(abs),
      };
      byId.set(id, entry);
      byPath.set(abs, entry);
    }
    this.byId = byId;
    this.byPath = byPath;
    return Array.from(byId.values()).sort((a, b) => b.mtime - a.mtime);
  }

  _readSidecar(abs) {
    try {
      return JSON.parse(fs.readFileSync(abs + SIDECAR_SUFFIX, 'utf8'));
    } catch (_) {
      return null;
    }
  }

  writeSidecar(abs, meta) {
    try {
      fs.writeFileSync(abs + SIDECAR_SUFFIX, JSON.stringify(meta, null, 2), 'utf8');
    } catch (err) {
      console.error('[cache] sidecar write failed:', err.message);
    }
  }

  resolve(id) {
    let entry = this.byId.get(id);
    if (!entry) {
      this.scan();
      entry = this.byId.get(id);
    }
    return entry || null;
  }

  totalBytes() {
    let total = 0;
    for (const e of this.byId.values()) total += e.size;
    return total;
  }

  delete(id) {
    const entry = this.resolve(id);
    if (!entry) return false;
    try {
      fs.unlinkSync(entry.path);
    } catch (_) {
      return false;
    }
    try {
      fs.unlinkSync(entry.path + SIDECAR_SUFFIX);
    } catch (_) {
      /* sidecar optional */
    }
    this.scan();
    return true;
  }
}

module.exports = { CacheStore, idFor, SIDECAR_SUFFIX, MEDIA_EXTS };