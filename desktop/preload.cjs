// The only door between the window and Kurultay: a few named requests, nothing else.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kurultay', {
  call: (method, params) => ipcRenderer.invoke('call', method, params),
  onChange: (fn) => {
    const listener = (_e, change) => fn(change);
    ipcRenderer.on('change', listener);
    return () => ipcRenderer.removeListener('change', listener);
  },
  pickFolder: () => ipcRenderer.invoke('pickFolder'),
  openExternal: (url) => ipcRenderer.invoke('openExternal', url),
  openTerminal: (path) => ipcRenderer.invoke('openTerminal', path),
  openFolder: (path) => ipcRenderer.invoke('openFolder', path),
  copy: (text) => ipcRenderer.invoke('copy', text),
  confirm: (message) => ipcRenderer.invoke('confirm', message),
  theme: (t) => ipcRenderer.invoke('theme', t),
  openSettingsFile: () => ipcRenderer.invoke('openSettingsFile'),
  restartForUpdate: () => ipcRenderer.invoke('restartForUpdate'),
});
