'use strict';
// Settings window: server URL, cache folder, save behavior.
const serverEl = document.getElementById('server');
const cacheEl = document.getElementById('cache');
const askEl = document.getElementById('ask');
const savedEl = document.getElementById('saved');

window.nvdx.config.get().then((cfg) => {
  serverEl.value = cfg.serverUrl || '';
  cacheEl.value = cfg.cacheDir || '';
  askEl.checked = !!cfg.askWhereToSave;
});

document.getElementById('btn-browse').addEventListener('click', async () => {
  const dir = await window.nvdx.config.openDirectory();
  if (dir) cacheEl.value = dir;
});

document.getElementById('btn-save').addEventListener('click', async () => {
  const serverUrl = (serverEl.value || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(serverUrl)) {
    savedEl.style.color = 'var(--danger)';
    savedEl.textContent = 'Server URL must start with http:// or https://';
    return;
  }
  await window.nvdx.config.set({
    serverUrl,
    cacheDir: (cacheEl.value || '').trim(),
    askWhereToSave: askEl.checked,
  });
  savedEl.style.color = 'var(--ok)';
  savedEl.textContent = 'Saved.';
  setTimeout(() => { savedEl.textContent = ''; }, 2500);
});