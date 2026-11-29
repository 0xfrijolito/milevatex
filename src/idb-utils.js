/**
 * Shared promise-based IndexedDB helpers for offline persistence, local snapshots,
 * and dynamic TeX package caching.
 *
 * Safe to import from main-thread modules, Web Workers, and Node unit tests
 * (degrading cleanly when `indexedDB` is unavailable).
 */

/**
 * Resolves an `IDBFactory` from an explicit override or `globalThis.indexedDB`.
 * Passing `null` explicitly disables IndexedDB (useful in tests).
 *
 * @param {IDBFactory | null} [override]
 * @returns {IDBFactory | null}
 */
export function resolveIdbFactory(override) {
  const factory =
    override !== undefined
      ? override
      : typeof globalThis !== 'undefined'
        ? globalThis.indexedDB
        : null;
  return factory && typeof factory.open === 'function' ? factory : null;
}

/**
 * Opens (and creates `storeName` on upgrade if missing) an IndexedDB database.
 *
 * @param {IDBFactory} idbFactory
 * @param {string} dbName
 * @param {string} storeName
 * @param {number} [version=1]
 * @returns {Promise<IDBDatabase>}
 */
export function openIdbDatabase(idbFactory, dbName, storeName, version = 1) {
  return new Promise((resolve, reject) => {
    /** @type {IDBOpenDBRequest} */
    let request;
    try {
      request = idbFactory.open(dbName, version);
    } catch (err) {
      reject(err);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(storeName)) {
        db.createObjectStore(storeName);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error || new Error(`Failed to open IndexedDB "${dbName}".`));
    request.onblocked = () =>
      reject(new Error(`IndexedDB "${dbName}" open request was blocked.`));
  });
}

/**
 * Safely closes an `IDBDatabase` handle, swallowing any close errors.
 *
 * @param {IDBDatabase | null | undefined} db
 * @returns {void}
 */
export function closeDbQuietly(db) {
  if (!db) return;
  try {
    db.close();
  } catch {
    // Ignore close errors
  }
}

/**
 * Reads a single record by key from an IndexedDB object store.
 *
 * @template [T=unknown]
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @param {IDBValidKey} key
 * @returns {Promise<T | undefined>}
 */
export function idbGet(db, storeName, key) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () =>
        reject(req.error || new Error(`Failed to read key from "${storeName}".`));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Writes a record under an out-of-line `key` in an IndexedDB object store.
 *
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @param {IDBValidKey} key
 * @param {unknown} value
 * @returns {Promise<void>}
 */
export function idbPut(db, storeName, key, value) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error || new Error(`Failed to write key to "${storeName}".`));
      tx.onabort = () =>
        reject(tx.error || new Error(`IndexedDB write transaction aborted on "${storeName}".`));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Deletes a single record by key from an IndexedDB object store.
 *
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @param {IDBValidKey} key
 * @returns {Promise<void>}
 */
export function idbDelete(db, storeName, key) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error || new Error(`Failed to delete key from "${storeName}".`));
      tx.onabort = () =>
        reject(tx.error || new Error(`IndexedDB delete transaction aborted on "${storeName}".`));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Removes all records from an IndexedDB object store.
 *
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @returns {Promise<void>}
 */
export function idbClear(db, storeName) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      store.clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error || new Error(`Failed to clear "${storeName}".`));
      tx.onabort = () =>
        reject(tx.error || new Error(`IndexedDB clear transaction aborted on "${storeName}".`));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Lists all string keys in an IndexedDB object store, using `getAllKeys()` with
 * a cursor fallback for environments where `getAllKeys()` is unavailable.
 *
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @returns {Promise<string[]>}
 */
export function idbGetAllKeys(db, storeName) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      if (typeof store.getAllKeys === 'function') {
        const req = store.getAllKeys();
        req.onsuccess = () => {
          const keys = Array.isArray(req.result) ? req.result : [];
          resolve(keys.filter((k) => typeof k === 'string'));
        };
        req.onerror = () =>
          reject(req.error || new Error(`Failed to list keys in "${storeName}".`));
        return;
      }

      const openCursorFn =
        typeof store.openKeyCursor === 'function'
          ? store.openKeyCursor.bind(store)
          : typeof store.openCursor === 'function'
            ? store.openCursor.bind(store)
            : null;
      if (!openCursorFn) {
        resolve([]);
        return;
      }

      /** @type {string[]} */
      const keys = [];
      const req = openCursorFn();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          if (typeof cursor.key === 'string') {
            keys.push(cursor.key);
          }
          cursor.continue();
        } else {
          resolve(keys);
        }
      };
      req.onerror = () =>
        reject(req.error || new Error(`Failed to iterate keys in "${storeName}".`));
    } catch (err) {
      reject(err);
    }
  });
}
