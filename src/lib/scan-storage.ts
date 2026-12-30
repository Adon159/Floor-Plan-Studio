import type { ScanOverlayData } from './scan-types.ts';

const DB_NAME = 'flatplan_scan_cache_v1';
const STORE_NAME = 'overlays';

// Fast in-memory layer for instant tab switches and 2D/3D toggling
const memoryCache = new Map<string, ScanOverlayData>();

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'flatId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveScanOverlay(overlay: ScanOverlayData): Promise<void> {
  memoryCache.set(overlay.flatId, overlay);
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(overlay);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadScanOverlay(flatId: string): Promise<ScanOverlayData | null> {
  const mem = memoryCache.get(flatId);
  if (mem) return mem;
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(flatId);
      req.onsuccess = () => {
        const val = req.result as ScanOverlayData | undefined;
        if (val && val.positions instanceof Float32Array) {
          memoryCache.set(flatId, val);
          resolve(val);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteScanOverlay(flatId: string): Promise<void> {
  memoryCache.delete(flatId);
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(flatId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function migrateScanOverlayKey(oldFlatId: string, newFlatId: string): Promise<void> {
  if (oldFlatId === newFlatId) return;
  const existing = await loadScanOverlay(oldFlatId);
  if (!existing) return;
  const rebound: ScanOverlayData = { ...existing, flatId: newFlatId };
  await saveScanOverlay(rebound);
  await deleteScanOverlay(oldFlatId);
}
