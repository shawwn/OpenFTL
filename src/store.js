// @ts-check
// Remembers the player's data files between visits, in this browser only.
// Storage can be unavailable (private browsing, quota), so every call is
// best effort and failures just mean picking the file again.

const DB = 'openftl';
const STORE = 'files';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** @param {{name: string, blob: Blob}[]} files */
export async function saveFiles(files) {
  try {
    const db = /** @type {IDBDatabase} */ (await open());
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(files, 'data');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch {
    return false;
  }
}

/** @returns {Promise<{name: string, blob: Blob}[] | null>} */
export async function loadFiles() {
  try {
    const db = /** @type {IDBDatabase} */ (await open());
    const v = await new Promise((resolve, reject) => {
      const req = db.transaction(STORE).objectStore(STORE).get('data');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return Array.isArray(v) && v.length ? v : null;
  } catch {
    return null;
  }
}

export async function clearFiles() {
  try {
    const db = /** @type {IDBDatabase} */ (await open());
    await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete('data');
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
    db.close();
  } catch {
    // nothing stored
  }
}
