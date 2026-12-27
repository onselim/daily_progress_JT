import type { QueueEntry, QueueStore } from './queueCore';

const DB_NAME = 'field-offline';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('queue', { keyPath: 'id' });
      req.result.createObjectStore('snapshots', { keyPath: 'projectId' });
    };
    req.onsuccess = () => {
      req.result.onclose = () => (dbPromise = null);
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

function result<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const idbQueueStore: QueueStore = {
  async all() {
    const db = await openDb();
    return (await result(db.transaction('queue').objectStore('queue').getAll())) as QueueEntry[];
  },
  async modify(id, fn) {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('queue', 'readwrite');
      const store = tx.objectStore('queue');
      let failure: unknown = null;
      const get = store.get(id);
      get.onsuccess = () => {
        try {
          const next = fn(get.result as QueueEntry | undefined);
          if (next === null) store.delete(id);
          else if (next !== undefined) store.put(next);
        } catch (err) {
          failure = err;
          tx.abort();
        }
      };
      // "saved" is only reported once the browser has committed it to disk
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(failure ?? tx.error);
      tx.onerror = () => reject(tx.error);
    });
  },
};

export async function putSnapshot(snapshot: { projectId: string }): Promise<void> {
  const db = await openDb();
  await result(db.transaction('snapshots', 'readwrite').objectStore('snapshots').put(snapshot));
}

export async function getSnapshot<T>(projectId: string): Promise<T | null> {
  const db = await openDb();
  return ((await result(db.transaction('snapshots').objectStore('snapshots').get(projectId))) as T | undefined) ?? null;
}

export async function clearSnapshots(): Promise<void> {
  const db = await openDb();
  await result(db.transaction('snapshots', 'readwrite').objectStore('snapshots').clear());
}
