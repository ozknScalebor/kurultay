// The only door between the window and Kurultay: a few named requests, nothing else.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('kurultay', {
  call: (method, params) => ipcRenderer.invoke('call', method, params),
  onChange: (fn) => {
    const listener = (_e, change) => fn(change);
    ipcRenderer.on('change', listener);
    return () => ipcRenderer.removeListener('change', listener);
  },
  // where a file is that was chosen, dropped or copied in the file manager ('': it is none on the disk, a picture from the clipboard)
  pathOf: (file) => webUtils.getPathForFile(file),
  // an SVG as a picture, drawn in a process of its own
  drawSvg: (bytes) => ipcRenderer.invoke('drawSvg', bytes),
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
