// Lightweight IndexedDB cache for computed face descriptors.
// Allows instant re-searching of the same Drive folder or local files with a new selfie.

const DB_NAME = "driveface_descriptor_cache_v1";
const STORE_NAME = "descriptors";
const DB_VERSION = 1;

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      resolve(null);
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
  return dbPromise;
}

export async function getCachedFaces(key) {
  try {
    const db = await openDB();
    if (!db) return null;
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        if (!req.result || !Array.isArray(req.result.faces)) {
          resolve(null);
          return;
        }
        // Rehydrate plain arrays back into Float32Array descriptors
        const faces = req.result.faces.map((f) => ({
          box: f.box, // normalized { x, y, w, h }
          descriptor: new Float32Array(f.descriptor)
        }));
        resolve(faces);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function setCachedFaces(key, faces) {
  try {
    const db = await openDB();
    if (!db) return;
    const serializable = faces.map((f) => ({
      box: f.box,
      descriptor: Array.from(f.descriptor)
    }));
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put({ key, faces: serializable, updatedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore cache write errors
  }
}

export async function clearFaceCache() {
  try {
    const db = await openDB();
    if (!db) return false;
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}
