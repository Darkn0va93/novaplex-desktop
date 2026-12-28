'use strict';
// Downloads window: live list of intercepted downloads going into the cache.
const listEl = document.getElementById('list');
const cacheDirEl = document.getElementById('cache-dir');

function render(snap) {
  if (!snap) return;
  cacheDirEl.textContent = snap.cacheDir || '';
  const items = snap.downloads || [];
  if (!items.length) {
    listEl.innerHTML = '';
    listEl.appendChild(el('div', { class: 'empty' }, [
      document.createTextNode('No downloads yet.'),
      el('br'),
      document.createTextNode('Use the download menu on any movie or episode in N0VAPlex and files land here, in your local media cache.'),
    ]));
    return;
  }
  listEl.innerHTML = '';
  for (const d of items) listEl.appendChild(row(d));
}

function row(d) {
  const p = pct(d.receivedBytes, d.totalBytes);
  const active = d.state === 'progressing' || d.state === 'paused';
  const meta = [];
  if (d.totalBytes) meta.push(fmtBytes(d.receivedBytes) + ' / ' + fmtBytes(d.totalBytes));
  else meta.push(fmtBytes(d.receivedBytes));
  if (d.state === 'progressing') {
    const sp = fmtSpeed(d.speed);
    if (sp) meta.push(sp);
    if (p != null) {
      const eta = fmtEta(d.totalBytes - d.receivedBytes, d.speed);
      if (eta) meta.push(eta);
    }
  }
  if (d.state === 'completed') meta.push('Saved to cache');
  if (d.error) meta.push(d.error);

  const actions = [];
  if (active) {
    actions.push(el('button', {
      class: 'danger',
      onclick: () => window.nvdx.downloads.cancel(d.id),
    }, [document.createTextNode('Cancel')]));
  }

  const bar = d.state === 'progressing' && p != null
    ? el('div', { class: 'bar' }, [el('i', { style: `width:${p}%` })])
    : (d.state === 'completed'
        ? el('div', { class: 'bar' }, [el('i', { style: 'width:100%;background:var(--ok)' })])
        : null);

  return el('div', { class: 'dl-row' }, [
    el('div', { class: 'top' }, [
      el('span', { class: 'name', title: d.name, text: d.name }),
      el('span', { class: 'state ' + d.state, text: d.state === 'progressing' ? (p != null ? p + '%' : 'downloading') : d.state }),
      el('span', { class: 'actions' }, actions),
    ]),
    el('div', { class: 'meta' }, meta.map((m) => el('span', { text: m }))),
    bar,
  ]);
}

window.nvdx.downloads.list().then(render);
window.nvdx.downloads.onChanged(render);
document.getElementById('btn-folder').addEventListener('click', () => window.nvdx.cache.openDir());
document.getElementById('btn-clear').addEventListener('click', () => {
  window.nvdx.downloads.clearFinished().then(render);
});