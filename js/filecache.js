// Локальный кэш скачанных файлов (IndexedDB): картинки и файлы не скачиваются заново при каждом открытии.
const DB_NAME = "km-files";
const STORE = "blobs";

let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const result = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(result && "result" in result ? result.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const fileCache = {
  async get(id) {
    try {
      const rec = await tx("readonly", (s) => s.get(id));
      return rec?.blob ? rec : null;
    } catch (e) {
      return null; // кэш недоступен (приватный режим и т.п.) — просто работаем без него
    }
  },
  async put(id, blob, meta = {}) {
    try {
      await tx("readwrite", (s) => s.put({ blob, at: Date.now(), ...meta }, id));
    } catch (e) { /* не критично */ }
  },
  async delete(id) {
    try {
      await tx("readwrite", (s) => s.delete(id));
    } catch (e) { /* не критично */ }
  },
  /** Удаляет записи старше срока хранения на сервере: заново их всё равно не получить. */
  async cleanup(maxAgeMs) {
    try {
      const db = await open();
      await new Promise((resolve) => {
        const t = db.transaction(STORE, "readwrite");
        const req = t.objectStore(STORE).openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur) return;
          if (Date.now() - (cur.value?.at || 0) > maxAgeMs) cur.delete();
          cur.continue();
        };
        t.oncomplete = resolve;
        t.onerror = resolve;
        t.onabort = resolve;
      });
    } catch (e) { /* не критично */ }
  },
};
