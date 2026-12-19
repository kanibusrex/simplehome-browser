const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('browser', {
  do: (what, a) => ipcRenderer.send('do', what, a),
  on: (what, f) => ipcRenderer.on(what, (_e, ...a) => f(...a)),
});
