const DB_NAME = 'pmerp_offline_db';
const DB_VERSION = 1;

export interface QueuedMutation {
  id: string;
  method: 'POST' | 'PUT';
  path: string;
  body: unknown;
  idempotencyKey: string;
  label: string;
  createdAt: string;
}

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('catalogs')) {
        db.createObjectStore('catalogs', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('mutation_queue')) {
        db.createObjectStore('mutation_queue', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function cacheCatalog(key: string, data: unknown): Promise<void> {
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('catalogs', 'readwrite');
      tx.objectStore('catalogs').put({ key, data, updatedAt: new Date().toISOString() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore indexedDB errors in restricted contexts
  }
}

export async function readCachedCatalog<T = unknown>(key: string): Promise<T | null> {
  try {
    const db = await openOfflineDb();
    const res = await new Promise<{ data: T } | undefined>((resolve, reject) => {
      const tx = db.transaction('catalogs', 'readonly');
      const req = tx.objectStore('catalogs').get(key);
      req.onsuccess = () => resolve(req.result as { data: T } | undefined);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return res?.data ?? null;
  } catch {
    return null;
  }
}

export async function enqueueOfflineMutation(item: QueuedMutation): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('mutation_queue', 'readwrite');
    tx.objectStore('mutation_queue').put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function getQueuedMutations(): Promise<QueuedMutation[]> {
  try {
    const db = await openOfflineDb();
    const rows = await new Promise<QueuedMutation[]>((resolve, reject) => {
      const tx = db.transaction('mutation_queue', 'readonly');
      const req = tx.objectStore('mutation_queue').getAll();
      req.onsuccess = () => resolve((req.result as QueuedMutation[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch {
    return [];
  }
}

export async function removeQueuedMutation(id: string): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('mutation_queue', 'readwrite');
    tx.objectStore('mutation_queue').delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
