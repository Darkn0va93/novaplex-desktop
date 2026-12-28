'use strict';
// Standalone verification of the offline playback path: CacheStore scan +
// RangeServer range requests against a cached file, compared to the source.
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { CacheStore } = require('../src/lib/cache-store');
const { RangeServer } = require('../src/lib/range-server');

const ROOT = '<home>/.hermes/cache/scratch/nvdx-e2e';
const SRC = path.join(ROOT, 'media/Movies/Test Movie - (ImdbId-tt0000001)/Test Movie - (ImdbId-tt0000001).mkv');
const CACHE = path.join(ROOT, 'cache');

const srcBytes = fs.readFileSync(SRC);
const srcSha = crypto.createHash('sha256').update(srcBytes).digest('hex');

function req(port, path, headers) {
  return new Promise((resolve, reject) => {
    const r = http.get({ host: '127.0.0.1', port, path, headers: headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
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

  // health
  const h = await req(port, '/health');
  check('health', h.status === 200 && JSON.parse(h.body.toString()).ok === true);

  // full GET
  const full = await req(port, `/media/${movie.id}`);
  check('full-get-200', full.status === 200, `status ${full.status}`);
  check('full-get-accept-ranges', full.headers['accept-ranges'] === 'bytes', full.headers['accept-ranges']);
  check('full-get-content-type', full.headers['content-type'] === 'video/x-matroska', full.headers['content-type']);
  const fullSha = crypto.createHash('sha256').update(full.body).digest('hex');
  check('full-get-bytes-match-source', fullSha === srcSha, `${full.body.length} bytes`);

  // mid range
  const mid = await req(port, `/media/${movie.id}`, { Range: 'bytes=1000-1999' });
  check('range-206', mid.status === 206, `status ${mid.status}`);
  check('range-content-range', mid.headers['content-range'] === `bytes 1000-1999/${srcBytes.length}`, mid.headers['content-range']);
  const midSlice = srcBytes.slice(1000, 2000);
  check('range-bytes-match', Buffer.compare(mid.body, midSlice) === 0, `${mid.body.length} bytes`);

  // open-ended range
  const open = await req(port, `/media/${movie.id}`, { Range: 'bytes=300000-' });
  check('open-range-206', open.status === 206);
  check('open-range-length', open.body.length === srcBytes.length - 300000, `${open.body.length} vs ${srcBytes.length - 300000}`);

  // suffix range
  const suf = await req(port, `/media/${movie.id}`, { Range: 'bytes=-200' });
  check('suffix-206', suf.status === 206);
  check('suffix-length', suf.body.length === 200, `${suf.body.length}`);
  check('suffix-bytes-match', Buffer.compare(suf.body, srcBytes.slice(srcBytes.length - 200)) === 0);

  // invalid range -> 416
  const bad = await req(port, `/media/${movie.id}`, { Range: 'bytes=999999999-' });
  check('invalid-range-416', bad.status === 416, `status ${bad.status}`);

  // unknown id -> 404
  const nf = await req(port, '/media/deadbeefdeadbeef');
  check('unknown-id-404', nf.status === 404, `status ${nf.status}`);

  server.stop();
  console.log(failures === 0 ? '\nALL RANGE-SERVER TESTS PASSED' : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });