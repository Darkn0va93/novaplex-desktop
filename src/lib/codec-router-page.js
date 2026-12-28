// codec-router-page.js — injected into the N0VAPlex web UI page (main
// world) by src/main.js via executeJavaScript, once per document load.
//
// WHY: Chromium (Electron 33) SILENTLY drops undecodable audio tracks
// (DTS, TrueHD, E-AC3, AC3) — video plays, no audio, NO error event —
// and cannot decode HEVC video (black screen, or error:4). The web UI's
// chooseSource() routes by CONTAINER EXTENSION only (mkv -> remux, mp4
// -> direct) and its own codec gate (browserLikelyCannotDecode) is
// canPlayType-based, which lies in this build. Result: with quality set
// to "Original" (or any path that reaches startPlayback directly),
// HEVC/TrueHD titles play silent or black.
//
// WHAT: wraps the global startPlayback() and inspects the ACTUAL stream
// codecs via the server's existing /api/playback/decision endpoint
// before playback starts:
//   - mode 'direct', bad audio (dts/truehd/eac3/ac3)  -> /api/remux/...
//       video stream-copied, audio transcoded to AAC 5.1 (fragmented mp4)
//   - mode 'direct', HEVC video this machine cannot decode
//                                                       -> /api/transcode/...
//       ?quality=1080p (h264 + aac — always playable, costs server CPU)
//   - mode 'remux' (mkv etc.), HEVC video undecodable here
//       -> upgraded to /api/transcode/... (remux would COPY the HEVC
//          video stream, leaving it unplayable)
//   - HEVC video this machine CAN decode              -> kept (remux
//       only when audio also needs fixing)
//
//   - bad codecs + bundled mpv available                -> mpv handoff
//       the ORIGINAL stream plays in the bundled mpv (native HEVC/
//       DTS/TrueHD decode, hardware-accelerated, no server CPU; offline
//       cache files go straight to mpv from the preload side); the
//       rewrites below are the fallback when mpv is unavailable
//       (NVDX_NO_MPV=1, or no binary found).
//
// Every endpoint already exists on the N0VAPlex server (routes.py);
// nothing here changes server code. Any failure (decision fetch, parse,
// MediaCapabilities) falls through to the original startPlayback() call
// — worst case we play exactly what v0.1.2 played. Resume offsets
// (?t=) and audio-track picks (?audio=) are preserved across rewrites.
// The cache-player equivalent lives in src/preload.js (routeCachedEntry)
// — keep the codec tables in sync.

(function () {
  'use strict';
  if (window.__nvdxCodecRouter) return;
  window.__nvdxCodecRouter = true;

  // Codec names are normalized (lowercased, spaces/underscores -> '-')
  // before matching; the server stores ffprobe-style names.
  var BAD_VIDEO = ['hevc', 'hvc1', 'hev1', 'h265'];
  var BAD_AUDIO = ['truehd', 'dts', 'dts-hd', 'dts-hd-ma', 'eac3', 'ac3', 'ac-3'];

  var decisionCache = Object.create(null); // url-keyed promise cache
  var hevcOk = null;                       // lazy MediaCapabilities probe

  function norm(c) {
    return String(c || '').toLowerCase().replace(/[\s_]+/g, '-');
  }

  function firstOf(streams, type) {
    for (var i = 0; i < (streams || []).length; i++) {
      if (streams[i] && streams[i].type === type) return streams[i];
    }
    return null;
  }

  // Can THIS machine decode HEVC 1080p? MediaCapabilities says yes via
  // hardware/software decode; anything else (missing API, exception,
  // false) means "transcode — it always plays".
  function hevcSupported() {
    if (hevcOk !== null) return Promise.resolve(hevcOk);
    try {
      return navigator.mediaCapabilities
        .decodingInfo({
          type: 'file',
          video: {
            contentType: 'video/mp4; codecs="hvc1.1.6.L93.B0"',
            width: 1920, height: 1080, bitrate: 12000000, framerate: 30,
          },
        })
        .then(function (r) { hevcOk = !!(r && r.supported); return hevcOk; },
              function () { hevcOk = false; return false; });
    } catch (e) {
      hevcOk = false;
      return Promise.resolve(false);
    }
  }

  function getDecision(ctx) {
    var url = null;
    if (ctx && ctx.episodeId != null) {
      url = '/api/playback/decision/episode/' + ctx.episodeId + '?device=web';
    } else if (ctx && ctx.itemId != null) {
      url = '/api/playback/decision/' + ctx.itemId + '?device=web';
    }
    if (!url) return Promise.resolve(null);
    if (!decisionCache[url]) {
      decisionCache[url] = fetch(url, { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; },
              function () { return null; });
    }
    return decisionCache[url];
  }

  var extSeq = 0;

  function startSecOf(url, offsetSec, pendingSeek) {
    var tm = /[?&]t=([\d.]+)/.exec(url);
    return tm ? parseFloat(tm[1])
      : (offsetSec > 0 ? offsetSec : (pendingSeek > 0 ? pendingSeek : 0));
  }

  // Bundled-mpv handoff: ask the desktop shell (preload bridge) to play
  // the ORIGINAL stream in mpv instead of the in-app compatibility
  // rewrite. Resolves true when mpv took the title; false (timeout /
  // no-mpv) means "fall back to the rewrite".
  function tryExternal(url, offsetSec, pendingSeek) {
    return new Promise(function (resolve) {
      var id = 'nvdx-ext-' + (++extSeq);
      var settled = false;
      var timer = null;
      function done(ok) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        window.removeEventListener('nvdx-external-play-ack', onAck);
        resolve(!!ok);
      }
      function onAck(ev) {
        var d = (ev && ev.detail) || {};
        if (String(d.id) !== id) return;
        done(d.ok);
      }
      timer = setTimeout(function () { done(false); }, 700);
      window.addEventListener('nvdx-external-play-ack', onAck);
      var title = 'N0VAPlex';
      try {
        title = (player && player.ctx &&
                 (player.ctx.title || player.ctx.itemTitle)) ||
                document.title || 'N0VAPlex';
      } catch (e) { /* cosmetic */ }
      window.dispatchEvent(new CustomEvent('nvdx-external-play', {
        detail: {
          id: id,
          url: location.origin + url,
          title: String(title).slice(0, 160),
          startSec: startSecOf(url, offsetSec, pendingSeek),
        },
      }));
    });
  }

  // Returns {url, mode, note} for a rewritten playback, or null to keep
  // the original startPlayback() call untouched.
  function compatibilityPath(decision, ctx, mode, url, offsetSec, pendingSeek) {
    var streams = (decision && decision.streams) || [];
    var v = firstOf(streams, 'video');
    var a = firstOf(streams, 'audio');
    var badVideo = !!v && BAD_VIDEO.indexOf(norm(v.codec)) >= 0;
    var badAudio = !!a && BAD_AUDIO.indexOf(norm(a.codec)) >= 0;
    if (!badVideo && !badAudio) return Promise.resolve(null);

    var sel = (decision && decision.selected) || {};
    var sid = sel.stream_id || (ctx && ctx.streamId) || null;
    var epId = (ctx && ctx.episodeId) || null;
    var isEpisode = /episode/.test(url);
    if (!sid && !epId) return Promise.resolve(null);

    // Preserve resume offset + audio-track pick from the original URL.
    var tSec = startSecOf(url, offsetSec, pendingSeek);
    var am = /[?&]audio=(\d+)/.exec(url);
    var aParam = am ? '&audio=***' : '';

    function q(withQuality) {
      var p = [];
      if (withQuality) p.push('quality=1080p');
      if (tSec > 0) p.push('t=' + tSec);
      if (aParam) p.push(aParam.slice(1));
      return p.length ? '?' + p.join('&') : '';
    }
    function remuxPath() {
      return (isEpisode ? '/api/remux/episode/' + epId
                        : '/api/remux/' + sid) + q(false);
    }
    function transcodePath() {
      return (isEpisode ? '/api/transcode/episode/' + epId
                        : '/api/transcode/' + sid) + q(true);
    }

    var REMUX_NOTE = 'N0VAPlex: compatibility stream — audio remuxed to AAC';
    var TRANSCODE_NOTE =
      'N0VAPlex: compatibility stream — transcoding HEVC to 1080p';

    if (mode === 'remux') {
      // chooseSource already picked remux (container incompatible, e.g.
      // mkv). Remux COPIES the video stream, so HEVC stays HEVC: if this
      // machine cannot decode it, the remux would still be unplayable —
      // upgrade to a transcode instead.
      if (!badVideo) return Promise.resolve(null);
      return hevcSupported().then(function (ok) {
        if (ok) return null; // decodable here: video-copy remux is fine
        return { url: transcodePath(), mode: 'transcode', note: TRANSCODE_NOTE };
      });
    }

    // mode === 'direct'
    if (!badVideo) {
      // audio-only problem: remux to AAC, keep the video stream.
      return Promise.resolve({ url: remuxPath(), mode: 'remux', note: REMUX_NOTE });
    }
    return hevcSupported().then(function (ok) {
      if (ok && !badAudio) return null; // decodable + audio fine
      if (ok) { // HEVC decodable here, audio not: remux keeps quality
        return { url: remuxPath(), mode: 'remux', note: REMUX_NOTE };
      }
      return { url: transcodePath(), mode: 'transcode', note: TRANSCODE_NOTE };
    });
  }

  function install() {
    if (typeof startPlayback !== 'function' || typeof player === 'undefined') {
      return false;
    }
    if (window.__nvdxRouterWrapped) return true;
    window.__nvdxRouterWrapped = true;
    var orig = startPlayback;

    window.startPlayback = function (url, mode, offsetSec, pendingSeek) {
      var self = this;
      var args = arguments;
      if (typeof url !== 'string') return orig.apply(self, args);

      var directish =
        mode === 'direct' &&
        /\/api\/(stream\/\d+|episodes\/\d+\/stream)(?:[?&]|$)/.test(url) &&
        url.indexOf('download=1') < 0;
      var remuxish =
        mode === 'remux' && /\/api\/remux\/(episode\/)?\d+/.test(url);
      if (!directish && !remuxish) return orig.apply(self, args);

      // IDs from the player ctx; fall back to parsing the URL itself.
      var ctx = (player && player.ctx) || {};
      if (ctx.episodeId == null) {
        var me = /\/api\/episodes\/(\d+)\/stream/.exec(url) ||
                 /\/api\/remux\/episode\/(\d+)/.exec(url);
        if (me) ctx = Object.assign({}, ctx, { episodeId: +me[1] });
      }
      if (ctx.streamId == null) {
        var ms = /\/api\/stream\/(\d+)/.exec(url) ||
                 /\/api\/remux\/(\d+)/.exec(url);
        if (ms) ctx = Object.assign({}, ctx, { streamId: +ms[1] });
      }

      var finish = function (decision) {
        if (!decision) return orig.apply(self, args);
        return compatibilityPath(
          decision, ctx, mode, url, offsetSec, pendingSeek
        ).then(function (out) {
          if (!out) return orig.apply(self, args);
          // Prefer the bundled-mpv handoff on the ORIGINAL stream; the
          // in-app compatibility rewrite is the fallback.
          return tryExternal(url, offsetSec, pendingSeek).then(
            function (handled) {
              if (handled) return;
              try {
                if (typeof toast === 'function') toast(out.note);
              } catch (e) { /* cosmetic only */ }
              return orig.call(self, out.url, out.mode, offsetSec, pendingSeek);
            },
            function () { return orig.apply(self, args); }
          );
        }, function () { return orig.apply(self, args); });
      };

      var p;
      try { p = getDecision(ctx); } catch (e) { return orig.apply(self, args); }
      return Promise.resolve(p).then(finish,
        function () { return orig.apply(self, args); });
    };
    return true;
  }

  // app.js defines startPlayback/player when it loads; poll defensively
  // and give up after ~20s on pages that will never have a player.
  var tries = 0;
  var iv = setInterval(function () {
    tries += 1;
    var done = false;
    try { done = install(); } catch (e) { done = true; }
    if (done || tries > 80) clearInterval(iv);
  }, 250);
})();