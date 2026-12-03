// Exposes the same KairoAPI the web shell serves over HTTP, here over IPC.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kairo', {
  listKeys: () => ipcRenderer.invoke('kairo:listKeys'),
  setKey: (provider, key) => ipcRenderer.invoke('kairo:setKey', provider, key),
});
