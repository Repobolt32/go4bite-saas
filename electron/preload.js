const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  getVersion: () => ipcRenderer.invoke('get-app-version'),
  showBellWindow: (orderData) => ipcRenderer.send('show-bell-window', orderData),
  hideBellWindow: () => ipcRenderer.send('hide-bell-window'),
  updateTrayBadge: (count) => ipcRenderer.send('update-tray-badge', count),
  playNotificationSound: () => ipcRenderer.send('play-notification-sound'),
  acceptOrder: (orderData) => ipcRenderer.send('accept-order', orderData),
  reportAcceptResult: (result) => ipcRenderer.send('accept-order-result', result),
  rejectOrder: (orderData) => ipcRenderer.send('reject-order', orderData),
  reportRejectResult: (result) => ipcRenderer.send('reject-order-result', result),
  dismissOrder: (orderData) => ipcRenderer.send('dismiss-order', orderData),
  printReceipt: (kind, dto) => ipcRenderer.invoke('print-receipt', kind, dto),
  testPrint: (config) => ipcRenderer.invoke('test-print', config),
  getPrintConfig: () => ipcRenderer.invoke('get-print-config'),
  setPrintConfig: (config) => ipcRenderer.invoke('set-print-config', config),
  onNewOrder: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('new-order', handler);
    return () => ipcRenderer.removeListener('new-order', handler);
  },
  onAcceptOrderFromBell: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('accept-order-from-bell', handler);
    return () => ipcRenderer.removeListener('accept-order-from-bell', handler);
  },
  onAcceptOrderResult: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('accept-order-result-from-main', handler);
    return () => ipcRenderer.removeListener('accept-order-result-from-main', handler);
  },
  onRejectOrderFromBell: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('reject-order-from-bell', handler);
    return () => ipcRenderer.removeListener('reject-order-from-bell', handler);
  },
  onRejectOrderResult: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('reject-order-result-from-main', handler);
    return () => ipcRenderer.removeListener('reject-order-result-from-main', handler);
  },
  onDismissOrderFromBell: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('dismiss-order-from-bell', handler);
    return () => ipcRenderer.removeListener('dismiss-order-from-bell', handler);
  },
  onStopRinging: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('stop-ringing-bell', handler);
    return () => ipcRenderer.removeListener('stop-ringing-bell', handler);
  },
});


