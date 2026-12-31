'use strict';
// First-launch setup: collect the server URL before the app dials anything.
// The built-in placeholder is never used — saving here writes config.json
// and the main process reloads this window onto the server (an unreachable
// server lands on the error page, which offers Settings…).
const serverEl = document.getElementById('server');
const btnEl = document.getElementById('btn-connect');
const msgEl = document.getElementById('msg');

async function connect() {
  const serverUrl = (serverEl.value || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(serverUrl)) {
    msgEl.style.color = 'var(--danger)';
    msgEl.textContent = 'Server URL must start with http:// or https://';
    return;
  }
  btnEl.disabled = true;
  msgEl.textContent = 'Connecting…';
  await window.nvdx.config.set({ serverUrl });
  // Success: the main process reloads this window onto the server.
}

btnEl.addEventListener('click', connect);
serverEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') connect();
});
serverEl.focus();