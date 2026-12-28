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

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', injectChrome, { once: true });
} else {
  injectChrome();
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