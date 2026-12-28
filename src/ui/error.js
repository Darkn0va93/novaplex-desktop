'use strict';
// Error window: shown when the N0VAPlex server can't be reached.
const params = new URLSearchParams(location.search);
document.getElementById('url').textContent = params.get('url') || '';
const d = params.get('desc');
if (d) document.getElementById('desc').textContent = d;

document.getElementById('btn-retry').addEventListener('click', () => window.nvdx.server.reload());
document.getElementById('btn-settings').addEventListener('click', () => window.nvdx.ui.open('settings'));