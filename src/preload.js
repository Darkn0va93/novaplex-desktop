'use strict';
/**
 * Preload bridge for N0VAPlex Desktop local windows.
 *
 * The bridge is only exposed on our own file:// pages — the main window's
 * remote N0VAPlex UI never sees it.
 */
const { contextBridge, ipcRenderer } = require('electron');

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