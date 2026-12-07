'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('pclink', {
  makeQr: (text) => ipcRenderer.invoke('qr', text),
  appInfo: () => ipcRenderer.invoke('app-info'),
  bootstrap: () => ipcRenderer.invoke('bootstrap'),
  restartTunnel: () => ipcRenderer.invoke('restart-tunnel'),
  onBootstrapUpdated: (cb) => {
    ipcRenderer.on('bootstrap-updated', (_event, data) => cb(data))
  }
})
