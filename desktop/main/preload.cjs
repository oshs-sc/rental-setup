'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rental', {
  getInfo: () => ipcRenderer.invoke('rental:info'),
  run: request => ipcRenderer.invoke('rental:run', request),
  confirm: request => ipcRenderer.invoke('rental:confirm', request),
  cancel: () => ipcRenderer.invoke('rental:cancel'),
  login: request => ipcRenderer.invoke('rental:login', request),
  chooseFile: kind => ipcRenderer.invoke('rental:choose-file', kind),
  openOfficial: key => ipcRenderer.invoke('rental:open-official', key),
  checkForUpdates: () => ipcRenderer.invoke('rental:check-update'),
  installUpdate: () => ipcRenderer.invoke('rental:install-update'),
  onEvent: callback => {
    if (typeof callback !== 'function') throw new TypeError('이벤트 처리 함수가 필요합니다.');
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('rental:event', listener);
    return () => ipcRenderer.removeListener('rental:event', listener);
  },
});
