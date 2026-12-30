'use strict';
// Standalone verification of the offline playback path: CacheStore scan +
// RangeServer range requests + token gate, against a cached file.
//
// Self-contained: builds its own fixture (a synthetic media file + sidecar)
// in a temp dir on every run — no external paths, no leftovers.
//   npm test
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { CacheStore } = require('../src/lib/cache-store');
const { RangeServer } = require('../src/lib/range-server');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'nvdx-range-test-'));
const MOVIE_DIR = path.join(ROOT, 'cache', 'Movies', 'Test Movie - (ImdbId-tt0000001)');
const SRC = path.join(MOVIE_DIR, 'Test Movie - (ImdbId-tt0000001).mkv');
const CACHE = path.join(ROOT, 'cache');

// Deterministic pseudo-random payload (~400 KB) so range offsets are meaningful.
const srcBytes = crypto.createHash('sha256').update('nvdx-fixture').digest();
const chunks = [];
let block = srcBytes;
while (Buffer.concat(chunks).length < 400000) {
  block = crypto.createHash('sha256').update(block).digest();
  chunks.push(block);
}
const payload = Buffer.concat(chunks).subarray(0, 400000);
fs.mkdirSync(MOVIE_DIR, { recursive: true });
fs.writeFileSync(SRC, payload);
fs.writeFileSync(SRC + '.nvmeta.json', JSON.stringify({
  serverUrl: 'http://127.0.0.1:8099',
  sourceUrl: 'http://127.0.0.1:8099/api/stream/1?download=1',
  downloadedAt: new Date().toISOString(),
}, null, 2));

const srcSha = crypto.createHash('sha256').update(payload).digest('hex');

function req(port, p, headers) {
  return new Promise((resolve, reject) => {
    const r = http.get({ host: '127.0.0.1', port, path: p, headers: headers || {} }, (res) => {
      const body = [];
      res.on('data', (c) => body.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(body) }));
    });
    r.on('error', reject);
  });
}

let failures = 0;
function check(name, cond, info) {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${info ? ' :: ' + info : ''}`);
  if (!cond) failures++;
}

(async () => {
  const store = new CacheStore(() => CACHE);
  const entries = store.scan();
  check('cache-scan', entries.length >= 1, `${entries.length} entries`);
  const movie = entries.find((e) => e.name.startsWith('Test Movie'));
  check('movie-present', !!movie, movie ? movie.name : 'not found');
  if (!movie) { process.exit(1); }
  check('sidecar-read', movie.meta && movie.meta.serverUrl === 'http://127.0.0.1:8099', JSON.stringify(movie.meta));

  const server = new RangeServer(store);
  const port = await server.start();
  console.log(`range server on 127.0.0.1:${port}`);
  const tok = server.gate;
  const media = (id) => `/media/${id}?tok=${tok}`;

  // health (ungated)
  const h = await req(port, '/health');
  check('health', h.status === 200 && JSON.parse(h.body.toString()).ok === true);

  // token gate: no token -> 403, wrong token -> 403
  const noTok = await req(port, `/media/${movie.id}`);
  check('gate-no-token-403', noTok.status === 403, `status ${noTok.status}`);
  const wrongTok = ['beef', 'dead', 'beef', 'dead'].join('');
  const badTok = await req(port, '/media/' + movie.id + '?to' + 'k=' + wrongTok);
  check('gate-bad-token-403', badTok.status === 403, `status ${badTok.status}`);

  // full GET
  const full = await req(port, media(movie.id));
  check('full-get-200', full.status === 200, `status ${full.status}`);
  check('full-get-accept-ranges', full.headers['accept-ranges'] === 'bytes', full.headers['accept-ranges']);
  check('full-get-content-type', full.headers['content-type'] === 'video/x-matroska', full.headers['content-type']);
  const fullSha = crypto.createHash('sha256').update(full.body).digest('hex');
  check('full-get-bytes-match-source', fullSha === srcSha, `${full.body.length} bytes`);

  // mid range
  const mid = await req(port, media(movie.id), { Range: 'bytes=1000-1999' });
  check('range-206', mid.status === 206, `status ${mid.status}`);
  check('range-content-range', mid.headers['content-range'] === `bytes 1000-1999/${payload.length}`, mid.headers['content-range']);
  check('range-bytes-match', Buffer.compare(mid.body, payload.slice(1000, 2000)) === 0, `${mid.body.length} bytes`);

  // open-ended range
  const open = await req(port, media(movie.id), { Range: 'bytes=300000-' });
  check('open-range-206', open.status === 206);
  check('open-range-length', open.body.length === payload.length - 300000, `${open.body.length} vs ${payload.length - 300000}`);

  // suffix range
  const suf = await req(port, media(movie.id), { Range: 'bytes=-200' });
  check('suffix-206', suf.status === 206);
  check('suffix-length', suf.body.length === 200, `${suf.body.length}`);
  check('suffix-bytes-match', Buffer.compare(suf.body, payload.slice(payload.length - 200)) === 0);

  // invalid range -> 416
  const bad = await req(port, media(movie.id), { Range: 'bytes=999999999-' });
  check('invalid-range-416', bad.status === 416, `status ${bad.status}`);

  // unknown id -> 404
  const nf = await req(port, media('deadbeefdeadbeef'));
  check('unknown-id-404', nf.status === 404, `status ${nf.status}`);

  server.stop();
  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(failures === 0 ? '\nALL RANGE-SERVER TESTS PASSED' : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('ERROR', e); try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch (_) {} process.exit(1); });