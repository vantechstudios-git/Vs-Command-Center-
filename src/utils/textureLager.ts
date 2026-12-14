import type {TextureLagerEntry} from '../shared/types';

const DB_NAME = 'vs_command_center_lager';
const STORE_NAME = 'textures';
const DB_VERSION = 1;
const FALLBACK_KEY = 'vs_texture_lager_fallback_v1';

export interface Pending3DTextureTransfer {
  targetModel: 'A' | 'B';
  name: string;
  albedoDataUrl: string;
  bumpDataUrl?: string;
  roughnessDataUrl?: string;
  emissiveDataUrl?: string;
  seamless: boolean;
}

const TRANSFER_EVENT = 'vs-send-texture-to-3d';
let queuedTransfer: Pending3DTextureTransfer | null = null;

export function queueTextureFor3DStudio(transfer: Pending3DTextureTransfer) {
  queuedTransfer = transfer;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<Pending3DTextureTransfer>(TRANSFER_EVENT, {detail: transfer}));
  }
}

export function consumeQueued3DTextureTransfer(): Pending3DTextureTransfer | null {
  const item = queuedTransfer;
  queuedTransfer = null;
  return item;
}

export function subscribe3DTextureTransfer(
  cb: (transfer: Pending3DTextureTransfer) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (ev: Event) => {
    const custom = ev as CustomEvent<Pending3DTextureTransfer>;
    if (custom.detail) cb(custom.detail);
  };
  window.addEventListener(TRANSFER_EVENT, handler);
  return () => window.removeEventListener(TRANSFER_EVENT, handler);
}

// IndexedDB storage adapter (clean swap point for future Tauri / Electron local folder Lager)
function openLagerDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, {keyPath: 'id'});
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

export function isElectronLagerActive(): boolean {
  return typeof window !== 'undefined' && Boolean(window.electronAPI?.isElectron && window.electronAPI?.lager);
}

export async function openElectronLagerFolder(): Promise<void> {
  if (typeof window !== 'undefined' && window.electronAPI?.lager) {
    await window.electronAPI.lager.openFolder();
  }
}

export async function listLagerTextures(): Promise<TextureLagerEntry[]> {
  if (typeof window !== 'undefined' && window.electronAPI?.lager) {
    try {
      return await window.electronAPI.lager.list();
    } catch {
      // fall through to browser IndexedDB if IPC fails
    }
  }
  try {
    const db = await openLagerDb();
    return await new Promise<TextureLagerEntry[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = ((req.result || []) as TextureLagerEntry[]).sort(
          (a, b) => b.createdAt - a.createdAt,
        );
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    try {
      const raw = localStorage.getItem(FALLBACK_KEY);
      return raw ? (JSON.parse(raw) as TextureLagerEntry[]) : [];
    } catch {
      return [];
    }
  }
}

export async function saveTextureToLager(entry: TextureLagerEntry): Promise<void> {
  if (typeof window !== 'undefined' && window.electronAPI?.lager) {
    await window.electronAPI.lager.save(entry);
    window.dispatchEvent(new Event('vs-lager-updated'));
    return;
  }
  try {
    const db = await openLagerDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    try {
      const current = await listLagerTextures();
      const next = [entry, ...current.filter((i) => i.id !== entry.id)].slice(0, 12);
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors on fallback
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('vs-lager-updated'));
  }
}

export async function deleteTextureFromLager(id: string): Promise<void> {
  if (typeof window !== 'undefined' && window.electronAPI?.lager) {
    await window.electronAPI.lager.remove(id);
    window.dispatchEvent(new Event('vs-lager-updated'));
    return;
  }
  try {
    const db = await openLagerDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    try {
      const current = await listLagerTextures();
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(current.filter((i) => i.id !== id)));
    } catch {
      // ignore
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('vs-lager-updated'));
  }
}
