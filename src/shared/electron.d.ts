import type {ElectronBridgeAPI} from './types';

declare global {
  interface Window {
    electronAPI?: ElectronBridgeAPI;
  }
}

export {};
