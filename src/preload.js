'use strict';
/**
 * Preload for N0VAPlex Desktop.
 *
 * Two jobs:
 *  1. Frameless window chrome (user ruling 2026-12-28: the light native title
 *     bar is "gone, no trace"). Every window is created with frame:false, so
 *     this injects a slim dark custom title bar (drag region + minimize /
 *     maximize / close) into EVERY page — the remote N0VAPlex UI included.
 *     It runs in the isolated world, so it never touches page JS and is
 *     subject only to the page CSP for the <style> it adds (the server allows
 *     'unsafe-inline' styles, so this is safe).
 *  2. The nvdx bridge — exposed ONLY on our own file:// pages; the remote UI
 *     never sees it.
 */
const { contextBridge, ipcRenderer } = require('electron');

// ------------------------------------------------- frameless custom title bar
const TB_H = 32; // title-bar height in px

function injectChrome() {
  try {
    if (document.querySelector('.nvdx-tbar')) return; // idempotent
    const root = document.body || document.documentElement;
    if (!root) return;

    const style = document.createElement('style');
    style.textContent = [
      // Reserve space for the fixed bar without introducing a scrollbar:
      // border-box keeps any min-height:100vh inclusive of the padding.
      'html.nvdx-chrome, html.nvdx-chrome body { box-sizing: border-box; }',
      'html.nvdx-chrome body { padding-top: ' + TB_H + 'px !important; }',
      // The web UI's floating pill nav sits at top:14px; push it below the bar.
      '#pillnav { top: ' + (14 + TB_H) + 'px !important; }',
      '.nvdx-tbar {',
      '  position: fixed; top: 0; left: 0; right: 0; height: ' + TB_H + 'px;',
      '  box-sizing: border-box;',
      '  display: flex; align-items: center; justify-content: flex-end;',
      '  background: #0d0d12;',
      '  box-shadow: inset 0 -1px 0 #23232b; /* separator without eating layout height, so icons stay pixel-centered */',
      '  z-index: 90; -webkit-app-region: drag; user-select: none;',
      '  -webkit-user-select: none; font-family: system-ui, sans-serif;',
      '}',
      '.nvdx-tbar-title {',
      '  position: absolute; left: 12px; max-width: 60%; overflow: hidden;',
      '  white-space: nowrap; text-overflow: ellipsis;',
      '  font-size: 12px; color: #8a8a93; pointer-events: none;',
      '}',
      '.nvdx-tbar button {',
      '  -webkit-app-region: no-drag; width: 46px; height: ' + TB_H + 'px;',
      '  margin: 0; flex-shrink: 0; /* page CSS may give <button> a margin; reset it or the icons sit off-center */',
      '  display: flex; align-items: center; justify-content: center;',
      '  background: transparent; border: 0; padding: 0; cursor: pointer;',
      '  color: #c9c9d1;',
      '}',
      '.nvdx-tbar button:hover { background: rgba(255, 255, 255, 0.08); }',
      '.nvdx-tbar button.nvdx-tb-close:hover { background: #e81123; color: #fff; }',
      '.nvdx-tbar svg { width: 16px; height: 16px; display: block; }',
      // Fullscreen (F11 / title-bar button): the bar slides away, the page
      // reclaims its full height, and a mouse near the top edge reveals the
      // bar again (nvdx-tbar-hover is toggled by the mousemove listener).
      // Must come AFTER the nvdx-chrome rules: same specificity + !important.
      'html.nvdx-fs body { padding-top: 0 !important; }',
      'html.nvdx-fs #pillnav { top: 14px !important; }',
      'html.nvdx-fs .nvdx-tbar { transform: translateY(-100%); opacity: 0; transition: transform .18s ease, opacity .18s ease; }',
      'html.nvdx-fs.nvdx-tbar-hover .nvdx-tbar { transform: translateY(0); opacity: 1; }',
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
    document.documentElement.classList.add('nvdx-chrome');

    const bar = document.createElement('div');
    bar.className = 'nvdx-tbar';
    bar.setAttribute('aria-label', 'Window controls');
    bar.innerHTML =
      '<span class="nvdx-tbar-title"></span>' +
      '<button class="nvdx-tb-min" title="Minimize" aria-label="Minimize">' +
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" fill="none" stroke="currentColor" stroke-width="1.4"/></svg></button>' +
      '<button class="nvdx-tb-max" title="Maximize" aria-label="Maximize">' +
        '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.4"/></svg></button>' +
      '<button class="nvdx-tb-fs" title="Fullscreen" aria-label="Fullscreen">' +
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" fill="none" stroke="currentColor" stroke-width="1.4"/></svg></button>' +
      '<button class="nvdx-tb-close" title="Close" aria-label="Close">' +
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.4"/></svg></button>';

    // Keep the left label in sync with the page title (SPA route changes too).
    const titleSpan = bar.querySelector('.nvdx-tbar-title');
    let titleEl = document.querySelector('title');
    if (!titleEl) {
      titleEl = document.createElement('title');
      (document.head || document.documentElement).appendChild(titleEl);
    }
    const syncTitle = () => { titleSpan.textContent = titleEl.textContent || ''; };
    syncTitle();
    new MutationObserver(syncTitle).observe(titleEl, {
      childList: true, characterData: true, subtree: true,
    });

    bar.querySelector('.nvdx-tb-min').addEventListener('click', () => ipcRenderer.send('window:minimize'));
    bar.querySelector('.nvdx-tb-max').addEventListener('click', () => ipcRenderer.send('window:toggle-maximize'));
    bar.querySelector('.nvdx-tb-close').addEventListener('click', () => ipcRenderer.send('window:close'));

    // Fullscreen: the button asks main.js to toggle; main.js relays state
    // changes back so the bar can hide/reveal and the icon can swap.
    const FS_PATH_ENTER = 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10';
    const FS_PATH_EXIT = 'M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5';
    const fsBtn = bar.querySelector('.nvdx-tb-fs');
    fsBtn.addEventListener('click', () => ipcRenderer.send('window:toggle-fullscreen'));
    ipcRenderer.on('window:fullscreen-changed', (_e, fs) => {
      const de = document.documentElement;
      de.classList.toggle('nvdx-fs', !!fs);
      if (!fs) de.classList.remove('nvdx-tbar-hover');
      fsBtn.title = fs ? 'Exit Fullscreen' : 'Fullscreen';
      fsBtn.setAttribute('aria-label', fs ? 'Exit Fullscreen' : 'Fullscreen');
      const p = fsBtn.querySelector('path');
      if (p) p.setAttribute('d', fs ? FS_PATH_EXIT : FS_PATH_ENTER);
    });

    // In fullscreen the bar auto-hides; moving the mouse near the top edge
    // reveals it, leaving the top area hides it again after a short grace.
    let fsHideTimer = null;
    document.addEventListener('mousemove', (e) => {
      const de = document.documentElement;
      if (!de.classList.contains('nvdx-fs')) return;
      if (e.clientY <= 40) {
        if (fsHideTimer !== null) { clearTimeout(fsHideTimer); fsHideTimer = null; }
        de.classList.add('nvdx-tbar-hover');
      } else if (de.classList.contains('nvdx-tbar-hover') && fsHideTimer === null) {
        fsHideTimer = setTimeout(() => { fsHideTimer = null; de.classList.remove('nvdx-tbar-hover'); }, 600);
      }
    }, { passive: true });

    bar.addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return; // let the buttons handle their own clicks
      ipcRenderer.send('window:toggle-maximize');
    });

    root.appendChild(bar);
  } catch (_) { /* never break the host page over window chrome */ }
}

// ------------------------------------------------- cache visibility (server pages)
// Ruling 2026-12-28: cached downloads must be visible inside the wrapped web
// UI, not only in the separate library window. On the configured server's
// pages the shell injects:
//   - a "Cache" pill (live count) into #pillnav, opening an overlay that
//     lists every cached video with Play (local range server) and
//     show-in-folder, plus links to the cache folder / library window;
//   - best-effort "cached" chips: on the element a download was started
//     from (click-context pairing) and on episode rows whose SxxExx + name
//     matches a cached filename.
// Isolated world, DOM only — page JS is never touched, and main.js answers
// the cache:remote-* calls only for frames of the server's own origin.
function injectCacheUi() {
  if (location.protocol === 'file:') return; // local windows ship their own library UI
  ipcRenderer.invoke('cache:remote-status').then((st) => {
    if (!st || !st.isServerPage) return;
    whenPillnav(buildCachePill);
  }).catch(() => { /* handler absent — nothing to show */ });
}

function whenPillnav(cb) {
  const nav = document.getElementById('pillnav');
  if (nav) { cb(nav); return; }
  // index.html carries #pillnav; give a slow load a chance, then give up
  // (login.html & friends never grow one).
  const mo = new MutationObserver(() => {
    const nav = document.getElementById('pillnav');
    if (nav) { mo.disconnect(); cb(nav); }
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });
  setTimeout(() => mo.disconnect(), 15000);
}

function nvdxInjectStyle() {
  if (document.getElementById('nvdx-cache-style')) return;
  const style = document.createElement('style');
  style.id = 'nvdx-cache-style';
  style.textContent = [
    '.nvdx-cache-pill { position: relative; }',
    '.nvdx-cache-count {',
    '  position: absolute; top: 1px; right: -2px;',
    '  min-width: 17px; height: 17px; padding: 0 4px; box-sizing: border-box;',
    '  border-radius: 9px;',
    '  background: var(--accent, #6d28d9); color: #fff;',
    '  font-size: 10px; font-weight: 700; line-height: 17px; text-align: center;',
    '  box-shadow: 0 0 0 2px var(--s1, #181818); pointer-events: none;',
    '}',
    '.nvdx-cache-chip {',
    '  display: inline-block; margin-left: 6px; padding: 1px 7px;',
    '  border-radius: 999px; vertical-align: middle;',
    '  background: rgba(139, 92, 246, .15);',
    '  border: 1px solid rgba(139, 92, 246, .4);',
    '  color: var(--accent-hi, #8b5cf6);',
    '  font-size: 10px; font-weight: 600; letter-spacing: .05em; text-transform: uppercase;',
    '  white-space: nowrap; pointer-events: none;',
    '}',
    '.nvdx-cache-overlay {',
    '  position: fixed; inset: 0; z-index: 200;',
    '  display: flex; align-items: center; justify-content: center;',
    '  background: rgba(0, 0, 0, .55);',
    '  font-family: var(--font, system-ui, sans-serif);',
    '}',
    '.nvdx-cache-overlay[hidden] { display: none; }',
    '.nvdx-cache-panel {',
    '  width: min(600px, calc(100vw - 40px)); max-height: min(72vh, 680px);',
    '  display: flex; flex-direction: column; overflow: hidden;',
    '  background: var(--s1, #181818); color: var(--t1, #f3f2f3);',
    '  border: 1px solid var(--s3, #2b2b34); border-radius: 14px;',
    '  box-shadow: 0 18px 60px rgba(0, 0, 0, .55);',
    '}',
    '.nvdx-cache-head {',
    '  display: flex; align-items: center; gap: 10px;',
    '  padding: 14px 16px; border-bottom: 1px solid var(--s3, #2b2b34);',
    '}',
    '.nvdx-cache-title { font-size: 15px; font-weight: 700; }',
    '.nvdx-cache-sub { color: var(--muted, #93a1ae); font-size: 12px; }',
    '.nvdx-cache-x {',
    '  margin-left: auto; width: 30px; height: 30px;',
    '  border: 0; border-radius: 8px; background: transparent;',
    '  color: var(--muted, #93a1ae); font-size: 18px; line-height: 1; cursor: pointer;',
    '}',
    '.nvdx-cache-x:hover { background: var(--s3, #2b2b34); color: var(--t1, #f3f2f3); }',
    '.nvdx-cache-body { overflow-y: auto; padding: 8px 0; }',
    '.nvdx-cache-empty { padding: 26px 18px; text-align: center; color: var(--muted, #93a1ae); font-size: 13px; }',
    '.nvdx-cache-row { display: flex; align-items: center; gap: 10px; padding: 9px 16px; }',
    '.nvdx-cache-row:hover { background: var(--s2, #242424); }',
    '.nvdx-cache-txt { flex: 1; min-width: 0; }',
    '.nvdx-cache-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 600; }',
    '.nvdx-cache-meta { margin-top: 2px; color: var(--muted, #93a1ae); font-size: 11px; }',
    '.nvdx-cache-btn {',
    '  flex: 0 0 auto; padding: 6px 12px;',
    '  border: 1px solid var(--s3, #2b2b34); border-radius: 999px;',
    '  background: transparent; color: var(--t1, #f3f2f3);',
    '  font-size: 12px; cursor: pointer;',
    '}',
    '.nvdx-cache-btn:hover { border-color: var(--accent-hi, #8b5cf6); color: var(--accent-hi, #8b5cf6); }',
    '.nvdx-cache-foot { display: flex; gap: 10px; padding: 12px 16px; border-top: 1px solid var(--s3, #2b2b34); }',
    '.nvdx-cache-player { padding: 0 16px 12px; }',
    '.nvdx-cache-player video { width: 100%; max-height: 46vh; display: block; background: #000; }',
    '.nvdx-cache-back { margin-top: 10px; }',
  ].join('\n');
  (document.head || document.documentElement).appendChild(style);
}

function nvdxFmtSize(n) {
  if (typeof n !== 'number' || !isFinite(n) || n < 0) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return (v >= 10 || i === 0 ? String(Math.round(v)) : v.toFixed(1)) + ' ' + u[i];
}

function nvdxSameUrl(a, b) {
  try {
    const ua = new URL(a, location.href);
    const ub = new URL(b, location.href);
    return ua.pathname === ub.pathname && ua.search === ub.search;
  } catch (_) {
    return a === b;
  }
}

function buildCachePill() {
  if (document.querySelector('.nvdx-cache-pill')) return; // idempotent
  const nav = document.getElementById('pillnav');
  if (!nav) return;
  nvdxInjectStyle();

  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'pill nvdx-cache-pill';
  pill.title = 'Media cache';
  pill.setAttribute('aria-label', 'Media cache');
  pill.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19h14"/></svg>' +
    '<span class="nvdx-cache-count" hidden></span>';
  const health = document.getElementById('nav-health');
  if (health) nav.insertBefore(pill, health);
  else nav.appendChild(pill);

  // --- overlay ------------------------------------------------------------
  const overlay = document.createElement('div');
  overlay.className = 'nvdx-cache-overlay';
  overlay.hidden = true;
  overlay.innerHTML =
    '<div class="nvdx-cache-panel" role="dialog" aria-label="Media cache">' +
      '<div class="nvdx-cache-head">' +
        '<span class="nvdx-cache-title">Media cache</span>' +
        '<span class="nvdx-cache-sub"></span>' +
        '<button type="button" class="nvdx-cache-x" title="Close" aria-label="Close">&times;</button>' +
      '</div>' +
      '<div class="nvdx-cache-body"></div>' +
      '<div class="nvdx-cache-foot">' +
        '<button type="button" class="nvdx-cache-btn" data-act="folder">Open cache folder</button>' +
        '<button type="button" class="nvdx-cache-btn" data-act="library">Open library window</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  const body = overlay.querySelector('.nvdx-cache-body');
  const sub = overlay.querySelector('.nvdx-cache-sub');

  let entries = [];
  let pendingCtx = null; // { el, url, ts } — download started from a visible element
  let dlCtx = null;      // { el, ts }      — download button pressed, menu not committed yet

  const closeOverlay = () => { overlay.hidden = true; };
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeOverlay(); });
  overlay.querySelector('.nvdx-cache-x').addEventListener('click', closeOverlay);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !overlay.hidden) closeOverlay();
  });
  overlay.querySelector('[data-act="folder"]').addEventListener('click', () => {
    ipcRenderer.invoke('cache:openDir').catch(() => {});
  });
  overlay.querySelector('[data-act="library"]').addEventListener('click', () => {
    ipcRenderer.invoke('cache:remote-open-library').catch(() => {});
    closeOverlay();
  });
  pill.addEventListener('click', () => {
    if (overlay.hidden) { overlay.hidden = false; renderList(); } else { closeOverlay(); }
  });

  // --- click-context pairing (best-effort "just downloaded" chip) ---------
  // triggerDownload() clicks a transient <a href="...?download=1">, so the
  // URL is only visible on that synthetic click; the element the user
  // started from was captured when the download button/menu was pressed.
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || typeof t.closest !== 'function') return;
    const dlBtn = t.closest('.ep-dl, #btn-download');
    if (dlBtn) {
      const host = dlBtn.closest('.ep') || dlBtn.closest('.card[data-item-id]');
      dlCtx = host ? { el: host, ts: Date.now() } : null;
      return;
    }
    if (t.tagName === 'A' && /download=1/.test(t.href || '') &&
        dlCtx && Date.now() - dlCtx.ts < 10000) {
      pendingCtx = { el: dlCtx.el, url: t.href, ts: Date.now() };
      dlCtx = null;
    }
  }, true);

  const setCount = (n) => {
    const badge = pill.querySelector('.nvdx-cache-count');
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.hidden = !(n > 0);
    pill.title = n > 0
      ? 'Media cache — ' + n + ' video' + (n === 1 ? '' : 's') + ' cached'
      : 'Media cache — empty';
  };

  const refresh = () => {
    ipcRenderer.invoke('cache:remote-list').then((list) => {
      entries = Array.isArray(list) ? list : [];
      setCount(entries.length);
      if (!overlay.hidden) renderList();
      applyChips();
    }).catch(() => { /* shell mid-restart — next event retries */ });
  };

  ipcRenderer.on('cache:changed', refresh);
  window.addEventListener('hashchange', () => { setTimeout(refresh, 400); }); // SPA re-render settle
  refresh();

  function renderList() {
    body.innerHTML = '';
    sub.textContent = entries.length ? String(entries.length) + ' cached' : '';
    if (!entries.length) {
      const p = document.createElement('div');
      p.className = 'nvdx-cache-empty';
      p.textContent = 'Nothing cached yet — use the download button on any title.';
      body.appendChild(p);
      return;
    }
    for (const en of entries) {
      const row = document.createElement('div');
      row.className = 'nvdx-cache-row';
      const txt = document.createElement('div');
      txt.className = 'nvdx-cache-txt';
      const nm = document.createElement('div');
      nm.className = 'nvdx-cache-name';
      nm.textContent = en.name || en.id;
      nm.title = en.name || '';
      const meta = document.createElement('div');
      meta.className = 'nvdx-cache-meta';
      const bits = [nvdxFmtSize(en.size)];
      if (en.downloadedAt) {
        const d = new Date(en.downloadedAt);
        if (!isNaN(d.getTime())) {
          bits.push(d.toLocaleDateString() + ' ' +
            d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
        }
      }
      if (en.server) bits.push(en.server);
      meta.textContent = bits.filter(Boolean).join(' · ');
      txt.appendChild(nm);
      txt.appendChild(meta);
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'nvdx-cache-btn';
      play.textContent = 'Play';
      play.addEventListener('click', () => playEntry(en));
      const folder = document.createElement('button');
      folder.type = 'button';
      folder.className = 'nvdx-cache-btn';
      folder.textContent = 'Show in folder';
      folder.addEventListener('click', () => {
        ipcRenderer.invoke('library:showInFolder', en.id).catch(() => {});
      });
      // Escape hatch: Chromium silently drops undecodable audio tracks
      // (DTS/TrueHD) and cannot do HEVC — this hands the file to the
      // system player without leaving the overlay.
      const ext = document.createElement('button');
      ext.type = 'button';
      ext.className = 'nvdx-cache-btn';
      ext.textContent = '↗ Player';
      ext.title = 'Open in your system player — use this if a file plays without audio (DTS/TrueHD) or uses codecs Chromium cannot decode (HEVC)';
      ext.addEventListener('click', () => {
        ipcRenderer.invoke('library:openExternally', en.id).catch(() => {});
      });
      row.appendChild(txt);
      row.appendChild(play);
      row.appendChild(folder);
      row.appendChild(ext);
      body.appendChild(row);
    }
  }

  function showNote(text) {
    body.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'nvdx-cache-player';
    const p = document.createElement('div');
    p.className = 'nvdx-cache-empty';
    p.textContent = text;
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'nvdx-cache-btn nvdx-cache-back';
    back.textContent = '← Back';
    back.addEventListener('click', () => renderList());
    wrap.appendChild(p);
    wrap.appendChild(back);
    body.appendChild(wrap);
  }

  function playEntry(en) {
    // Inline-first: Chromium demuxes mkv/mp4/webm and decodes h264/aac/
    // vp8/mp3/flac. Only genuinely unsupported codecs (hevc, dts, truehd,
    // ...) hit the <video> error event — then offer the system player.
    ipcRenderer.invoke('cache:remote-play', en.id).then((url) => {
      if (!url) { showNote('File is no longer in the cache.'); return; }
      body.innerHTML = '';
      const wrap = document.createElement('div');
      wrap.className = 'nvdx-cache-player';
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'nvdx-cache-btn nvdx-cache-back';
      back.textContent = '← Back';
      back.addEventListener('click', () => renderList());
      const v = document.createElement('video');
      v.controls = true;
      v.autoplay = true;
      v.src = url;
      v.addEventListener('error', () => {
        if (wrap.querySelector('.nvdx-cache-fallback')) return;
        const box = document.createElement('div');
        box.className = 'nvdx-cache-fallback';
        box.style.cssText = 'display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:8px 0;';
        const p = document.createElement('div');
        p.className = 'nvdx-cache-empty';
        p.textContent = (en.name || 'This file') +
          ' uses a codec Chromium cannot decode inline.';
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'nvdx-cache-btn';
        open.textContent = '▶ Open in default player';
        open.addEventListener('click', () => {
          ipcRenderer.invoke('library:openExternally', en.id).catch(() => {});
        });
        box.appendChild(p);
        box.appendChild(open);
        wrap.insertBefore(box, wrap.firstChild);
      });
      wrap.appendChild(v);
      wrap.appendChild(back);
      body.appendChild(wrap);
    }).catch(() => { /* ignore */ });
  }

  // Chips are best-effort: rebuilt from scratch on every refresh so
  // removals and SPA re-renders never leave a stale "cached" marker.
  function applyChips() {
    document.querySelectorAll('.nvdx-cache-chip').forEach((c) => c.remove());

    // 1) the element a download was started from, if it still resolves
    //    to a cached entry (sourceUrl match, lenient on origin).
    if (pendingCtx) {
      if (Date.now() - pendingCtx.ts > 120000) {
        pendingCtx = null;
      } else {
        const hit = entries.find((en) =>
          en.sourceUrl && nvdxSameUrl(en.sourceUrl, pendingCtx.url));
        if (hit) { addChip(pendingCtx.el); pendingCtx = null; }
      }
    }

    // 2) episode rows whose SxxExx + name matches a cached filename.
    const eps = document.querySelectorAll('.ep');
    if (!eps.length) return;
    for (const en of entries) {
      const m = /\bS(\d{1,2})E(\d{1,2})\b/i.exec(en.name || '');
      if (!m) continue;
      const want = 'S' + String(+m[1]).padStart(2, '0') + 'E' + String(+m[2]).padStart(2, '0');
      const fname = String(en.name || '').toLowerCase();
      for (const ep of eps) {
        if (ep.querySelector('.nvdx-cache-chip')) continue;
        const numEl = ep.querySelector('.epnum');
        if (!numEl) continue;
        if ((numEl.textContent || '').trim().toUpperCase() !== want) continue;
        const nameEl = ep.querySelector('.ename');
        const ename = nameEl ? (nameEl.textContent || '').trim().toLowerCase() : '';
        if (ename && fname.indexOf(ename) === -1) continue; // name must appear in the filename
        addChip(ep);
      }
    }
  }

  function addChip(host) {
    if (!host || !host.isConnected) return;
    if (host.querySelector('.nvdx-cache-chip')) return; // idempotent
    const chip = document.createElement('span');
    chip.className = 'nvdx-cache-chip';
    chip.textContent = 'cached';
    chip.title = 'Cached locally by N0VAPlex Desktop';
    const slot = host.querySelector('.esub') || host.querySelector('.meta') || host;
    slot.appendChild(chip);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { injectChrome(); injectCacheUi(); }, { once: true });
} else {
  injectChrome();
  injectCacheUi();
}

// ------------------------------------------------- nvdx bridge (file:// only)
if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('nvdx', {
    config: {
      get: () => ipcRenderer.invoke('config:get'),
      set: (patch) => ipcRenderer.invoke('config:set', patch),
      openDirectory: () => ipcRenderer.invoke('dialog:openDirectory'),
    },
    downloads: {
      list: () => ipcRenderer.invoke('downloads:list'),
      cancel: (id) => ipcRenderer.invoke('downloads:cancel', id),
      clearFinished: () => ipcRenderer.invoke('downloads:clearFinished'),
      onChanged: (cb) => ipcRenderer.on('downloads:changed', (_e, snap) => cb(snap)),
    },
    library: {
      scan: () => ipcRenderer.invoke('library:scan'),
      remove: (id) => ipcRenderer.invoke('library:remove', id),
      playUrl: (id) => ipcRenderer.invoke('library:playUrl', id),
      openExternally: (id) => ipcRenderer.invoke('library:openExternally', id),
      showInFolder: (id) => ipcRenderer.invoke('library:showInFolder', id),
      onChanged: (cb) => ipcRenderer.on('cache:changed', () => cb()),
    },
    cache: {
      openDir: () => ipcRenderer.invoke('cache:openDir'),
    },
    server: {
      reload: () => ipcRenderer.invoke('server:reload'),
    },
    ui: {
      open: (kind) => ipcRenderer.invoke('window:open', kind),
    },
  });
}