const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('workspace', {
  command: (name, ...args) => ipcRenderer.invoke('workspace:command', name, ...args),
  noteMenu: (items, x, y) => ipcRenderer.invoke('workspace:note-menu', items, x, y),
  importDrop: (files, categoryId) => ipcRenderer.invoke('workspace:command', 'drop-files',
    files.map(file => webUtils.getPathForFile(file)).filter(Boolean), categoryId),
  onChange: listener => ipcRenderer.on('workspace:changed', (_event, state) => listener(state)),
});
