const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('mdaiEditorHost', {
    notifyPluginContext: () => ipcRenderer.send('workspace:plugin-context'),
  });
}
