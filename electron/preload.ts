import {contextBridge, ipcRenderer} from 'electron';
import type {ElectronAppInfo, ElectronBridgeAPI, TextureLagerEntry} from '../src/shared/types';

const electronAPI: ElectronBridgeAPI = {
  isElectron: true,
  platform: process.platform,
  windowControls: {
    minimize: () => ipcRenderer.invoke('vs:window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('vs:window:toggle-maximize'),
    close: () => ipcRenderer.invoke('vs:window:close'),
    isMaximized: () => ipcRenderer.invoke('vs:window:is-maximized'),
    onMaximizedChange: (cb: (maximized: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) => {
        cb(Boolean(maximized));
      };
      ipcRenderer.on('vs:window:maximized-changed', listener);
      return () => {
        ipcRenderer.removeListener('vs:window:maximized-changed', listener);
      };
    },
  },
  app: {
    getInfo: () => ipcRenderer.invoke('vs:app:get-info') as Promise<ElectronAppInfo>,
    openExternal: (url: string) => ipcRenderer.invoke('vs:app:open-external', url),
  },
  lager: {
    list: () => ipcRenderer.invoke('vs:lager:list') as Promise<TextureLagerEntry[]>,
    save: (entry: TextureLagerEntry) => ipcRenderer.invoke('vs:lager:save', entry),
    remove: (id: string) => ipcRenderer.invoke('vs:lager:remove', id),
    openFolder: () => ipcRenderer.invoke('vs:lager:open-folder'),
  },
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
