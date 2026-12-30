'use strict';
/**
 * Local media server — serves cached files over 127.0.0.1 with full HTTP
 * Range support so the cache-library <video> element can seek reliably
 * (same approach the N0VAPlex server itself uses for direct-play media).
 *
 * Routes:
 *   GET/HEAD /media/<id>        -> the cached file (200/206, Accept-Ranges)
 *   GET      /health            -> { ok: true }
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONTENT_TYPES = {
  '.mkv': 'video/x-matroska',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.webm': 'video/webm',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.flv': 'video/x-flv',
  '.wmv': 'video/x-ms-wmv',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
  '.ogv': 'video/ogg',
  '.ogg': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.opus': 'audio/opus',
};

function parseRange(header, size) {
  // Single range only: "bytes=start-end" | "bytes=start-" | "bytes=-suffix"
  const m = /^bytes=(\d*)-(\d*)$/.exec((header || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start, end;
  if (m[1] === '') {
    const suffix = parseInt(m[2], 10);
    if (!suffix) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] === '' ? size - 1 : parseInt(m[2], 10);
  }
  if (isNaN(start) || start < 0 || start >= size || end < start) return 'invalid';
  return { start, end: Math.min(end, size - 1) };
}

class RangeServer {
  constructor(store) {
    this.store = store; // CacheStore instance
    this.server = http.createServer((req, res) => this._handle(req, res));
    this.port = null;
    // Per-run gate: mediaUrl appends a query token that _handle checks;
    // them). Loopback-only binding already limits exposure to this host;
    // the gate stops other local processes from reading the cache.
    this.gate = crypto.randomBytes(24).toString('hex');
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = this.server.address().port;
        resolve(this.port);
      });
    });
  }

  stop() {
    try { this.server.close(); } catch (_) { /* noop */ }
  }

  baseUrl() {
    return `http://127.0.0.1:${this.port}`;
  }

  mediaUrl(id) {
    return `${this.baseUrl()}/media/${encodeURIComponent(id)}?tok=${this.gate}`;
  }

  _handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    const m = /^\/media\/([^/]+)$/.exec(url.pathname);
    if (!m) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    if (url.searchParams.get('tok') !== this.gate) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'forbidden' }));
      return;
    }
    let id;
    try {
      id = decodeURIComponent(m[1]);
    } catch (_) {
      res.writeHead(400).end();
      return;
    }
    const entry = this.store.resolve(id);
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'cached file not found', id }));
      return;
    }

    let size;
    try {
      size = fs.statSync(entry.path).size;
    } catch (_) {
      res.writeHead(410, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'cached file vanished' }));
      return;
    }

    const type = CONTENT_TYPES[entry.ext] || 'application/octet-stream';
    const headers = {
      'Accept-Ranges': 'bytes',
      'Content-Type': type,
      'Cache-Control': 'no-store',
    };

    const range = parseRange(req.headers.range, size);
    if (range === 'invalid') {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }

    if (range) {
      const length = range.end - range.start + 1;
      res.writeHead(206, Object.assign(headers, {
        'Content-Length': length,
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      }));
      if (req.method === 'HEAD') { res.end(); return; }
      this._pipe(res, entry.path, range.start, length);
    } else {
      res.writeHead(200, Object.assign(headers, { 'Content-Length': size }));
      if (req.method === 'HEAD') { res.end(); return; }
      this._pipe(res, entry.path, 0, size);
    }
  }

  _pipe(res, file, start, length) {
    const stream = fs.createReadStream(file, { start, end: start + length - 1 });
    stream.on('error', () => { try { res.destroy(); } catch (_) { /* noop */ } });
    res.on('close', () => { try { stream.destroy(); } catch (_) { /* noop */ } });
    stream.pipe(res);
  }
}

module.exports = { RangeServer, CONTENT_TYPES };