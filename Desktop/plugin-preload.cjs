const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('webkit', {
    messageHandlers: {
      notesPlugin: {
        async postMessage(message) {
          const result = await ipcRenderer.invoke('workspace:plugin-request', message);
          if (result.error) throw new Error(result.error);
          return result.value;
        },
      },
    },
  });
  ipcRenderer.on('workspace:plugin-context', () => {
    window.dispatchEvent(new Event('pmaster-note-context-change'));
  });
}
