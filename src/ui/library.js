'use strict';
// Media Cache library: browse cached files, play locally, manage them.
const listEl = document.getElementById('list');
const summaryEl = document.getElementById('summary');
const videoEl = document.getElementById('video');
const nowEl = document.getElementById('now-playing');

let entries = [];
let playingId = null;

async function refresh() {
  const res = await window.nvdx.library.scan();
  entries = res.entries || [];
  summaryEl.textContent = `${entries.length} file${entries.length === 1 ? '' : 's'} · ${fmtBytes(res.totalBytes)} · ${res.cacheDir}`;
  render();
}

function render() {
  listEl.innerHTML = '';
  if (!entries.length) {
    listEl.appendChild(el('div', { class: 'empty' }, [
      document.createTextNode('Your media cache is empty.'),
      el('br'),
      document.createTextNode('Download movies or episodes from N0VAPlex and they appear here for offline playback.'),
    ]));
    return;
  }
  for (const e of entries) listEl.appendChild(card(e));
}

function card(e) {
  const facts = [fmtBytes(e.size), fmtDate(e.mtime)];
  if (e.meta && e.meta.serverUrl) facts.push('from ' + shortHost(e.meta.serverUrl));
  const btns = [
    el('button', { onclick: () => play(e) }, [document.createTextNode(playingId === e.id ? 'Playing…' : 'Play')]),
    el('button', { class: 'subtle', onclick: () => window.nvdx.library.openExternally(e.id) }, [document.createTextNode('Open externally')]),
    el('button', { class: 'subtle', onclick: () => window.nvdx.library.showInFolder(e.id) }, [document.createTextNode('Show')]),
    el('button', {
      class: 'danger',
      onclick: () => {
        if (!confirm(`Delete "${e.name}" from the cache?`)) return;
        window.nvdx.library.remove(e.id).then((ok) => { if (ok && playingId === e.id) stop(); refresh(); });
      },
    }, [document.createTextNode('Delete')]),
  ];
  return el('div', { class: 'card' + (playingId === e.id ? ' playing' : '') }, [
    el('div', { class: 'info' }, [
      el('div', { class: 'title', title: e.name, text: e.name }),
      el('div', { class: 'facts' }, facts.map((f) => el('span', { text: f }))),
    ]),
    el('div', { class: 'btns' }, btns),
  ]);
}

function shortHost(u) {
  try { return new URL(u).host; } catch (_) { return u; }
}

async function play(e) {
  playingId = e.id;
  const url = await window.nvdx.library.playUrl(e.id);
  videoEl.src = url;
  nowEl.textContent = e.name;
  videoEl.play().catch(() => { /* autoplay may need a gesture */ });
  render();
}

function stop() {
  playingId = null;
  videoEl.removeAttribute('src');
  videoEl.load();
  nowEl.textContent = 'Nothing playing';
  render();
}

videoEl.addEventListener('error', () => {
  if (playingId) nowEl.textContent += ' — playback error (try “Open externally”)';
});

document.getElementById('btn-refresh').addEventListener('click', refresh);
document.getElementById('btn-folder').addEventListener('click', () => window.nvdx.cache.openDir());
window.nvdx.library.onChanged(refresh);
refresh();