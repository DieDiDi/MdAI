const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  const token = ipcRenderer.sendSync('workspace:agent-token');
  if (typeof token === 'string' && token) {
    contextBridge.exposeInMainWorld('__newApp3CodexToken', token);
    contextBridge.exposeInMainWorld('mdaiEditorHost', {
      reportAgentVisibility: visible => ipcRenderer.send('workspace:agent-visibility', visible),
    });
  }
}
