import * as Y from 'yjs';

export const DEFAULT_DB_NAME = 'web-latex-rooms';
export const DEFAULT_STORE_NAME = 'rooms';
export const DEFAULT_DEBOUNCE_MS = 500;
export const PERSISTENCE_ORIGIN = 'indexeddb';

/**
 * @typedef {object} IndexedDbPersistenceOptions
 * @property {string} [dbName]
 * @property {string} [storeName]
 * @property {number} [debounceMs]
 * @property {IDBFactory | null} [indexedDB]
 *
 * @typedef {object} IndexedDbPersistenceHandle
 * @property {boolean} isAvailable
 * @property {Promise<{ restored: boolean }>} whenSynced
 * @property {() => Promise<void>} flush
 * @property {() => Promise<void>} clear
 * @property {() => void} destroy
 */

/**
 * Extracts a Uint8Array from a stored IndexedDB record.
 * Supports `{ update: Uint8Array | ArrayBuffer, updatedAt?: number }` or raw binary payloads.
 * @param {unknown} record
 * @returns {Uint8Array | null}
 */
function extractStoredUpdate(record) {
  if (!record) return null;
  const raw =
    typeof record === 'object' && record !== null && 'update' in record ? record.update : record;
  if (raw instanceof Uint8Array) {
    return raw.byteLength > 0 ? raw : null;
  }
  if (raw instanceof ArrayBuffer) {
    return raw.byteLength > 0 ? new Uint8Array(raw) : null;
  }
  if (ArrayBuffer.isView(raw)) {
    return raw.byteLength > 0 ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : null;
  }
  return null;
}

/**
 * Opens (and upgrades if needed) the IndexedDB database.
 * @param {IDBFactory} idbFactory
 * @param {string} dbName
 * @param {string} storeName
 * @returns {Promise<IDBDatabase>}
 */
function openDatabase(idbFactory, dbName, storeName) {
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = idbFactory.open(dbName, 1);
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

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = () => {
      reject(request.error || new Error('Failed to open IndexedDB.'));
    };

    request.onblocked = () => {
      reject(new Error('IndexedDB open request was blocked.'));
    };
  });
}

/**
 * Reads a single room record from IndexedDB.
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @param {string} roomId
 * @returns {Promise<unknown>}
 */
function readRoomRecord(db, storeName, roomId) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(roomId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Failed to read room state.'));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Writes a single room record to IndexedDB.
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @param {string} roomId
 * @param {Uint8Array} update
 * @returns {Promise<void>}
 */
function writeRoomRecord(db, storeName, roomId, update) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      store.put({ update, updatedAt: Date.now() }, roomId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to write room state.'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB write transaction aborted.'));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Deletes a single room record from IndexedDB.
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @param {string} roomId
 * @returns {Promise<void>}
 */
function deleteRoomRecord(db, storeName, roomId) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      store.delete(roomId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to delete room state.'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB delete transaction aborted.'));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Reads all persisted room ID keys from the IndexedDB object store.
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @returns {Promise<string[]>}
 */
function readAllRoomKeys(db, storeName) {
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
        req.onerror = () => reject(req.error || new Error('Failed to list room keys.'));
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
      req.onerror = () => reject(req.error || new Error('Failed to iterate room keys.'));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Clears all room records from the IndexedDB object store.
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @returns {Promise<void>}
 */
function clearRoomRecords(db, storeName) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      store.clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to clear room states.'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB clear transaction aborted.'));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Lightweight, zero-dependency IndexedDB persistence for a Yjs `Y.Doc` keyed by `roomId`.
 * Restores persisted state on startup via `Y.applyUpdate`, persists subsequent updates
 * via debounced `Y.encodeStateAsUpdate` snapshots, and degrades cleanly when `indexedDB`
 * is unavailable (e.g. Node tests, private browsing restrictions, or quota errors).
 *
 * @param {string} roomId
 * @param {Y.Doc} ydoc
 * @param {IndexedDbPersistenceOptions} [options]
 * @returns {IndexedDbPersistenceHandle}
 */
export function createIndexedDbPersistence(roomId, ydoc, options = {}) {
  const dbName = options.dbName || DEFAULT_DB_NAME;
  const storeName = options.storeName || DEFAULT_STORE_NAME;
  const debounceMs =
    typeof options.debounceMs === 'number' && options.debounceMs >= 0
      ? options.debounceMs
      : DEFAULT_DEBOUNCE_MS;
  const idbFactory =
    options.indexedDB !== undefined
      ? options.indexedDB
      : typeof globalThis !== 'undefined'
      ? globalThis.indexedDB
      : null;

  if (!idbFactory || typeof idbFactory.open !== 'function' || !roomId || !ydoc) {
    return {
      isAvailable: false,
      whenSynced: Promise.resolve({ restored: false }),
      async flush() {},
      async clear() {},
      destroy() {},
    };
  }

  /** @type {IDBDatabase | null} */
  let db = null;
  let destroyed = false;
  let dirty = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let saveTimer = null;
  /** @type {Promise<void>} */
  let writeChain = Promise.resolve();

  const clearSaveTimer = () => {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  };

  const enqueueWrite = () => {
    if (!db || destroyed) return Promise.resolve();
    dirty = false;
    let snapshot;
    try {
      snapshot = Y.encodeStateAsUpdate(ydoc);
    } catch {
      return Promise.resolve();
    }
    const targetDb = db;
    writeChain = writeChain
      .then(() => {
        if (!targetDb) return;
        return writeRoomRecord(targetDb, storeName, roomId, snapshot);
      })
      .catch(() => {
        // Ignore quota/storage errors so offline editing never crashes
      });
    return writeChain;
  };

  const scheduleSave = () => {
    if (destroyed) return;
    dirty = true;
    if (!db) return;
    clearSaveTimer();
    if (debounceMs === 0) {
      enqueueWrite();
      return;
    }
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (!destroyed && dirty) {
        enqueueWrite();
      }
    }, debounceMs);
  };

  const onDocUpdate = (_update, origin) => {
    if (destroyed || origin === PERSISTENCE_ORIGIN) return;
    scheduleSave();
  };

  ydoc.on('update', onDocUpdate);

  const onPageHide = () => {
    if (!destroyed && dirty && db) {
      clearSaveTimer();
      enqueueWrite();
    }
  };

  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      onPageHide();
    }
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', onPageHide);
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  const whenSynced = (async () => {
    try {
      const opened = await openDatabase(idbFactory, dbName, storeName);
      if (destroyed) {
        try {
          opened.close();
        } catch {
          // Ignore close errors
        }
        return { restored: false };
      }

      db = opened;
      db.onversionchange = () => {
        try {
          db?.close();
        } catch {
          // Ignore close errors
        }
        db = null;
      };

      const record = await readRoomRecord(db, storeName, roomId);
      if (destroyed) {
        return { restored: false };
      }

      let restored = false;
      const storedUpdate = extractStoredUpdate(record);
      if (storedUpdate) {
        try {
          Y.applyUpdate(ydoc, storedUpdate, PERSISTENCE_ORIGIN);
          restored = true;
        } catch {
          restored = false;
        }
      }

      // Persist any updates that arrived while IndexedDB was opening.
      if (dirty && !destroyed) {
        scheduleSave();
      }

      return { restored };
    } catch {
      return { restored: false };
    }
  })();

  const flush = async () => {
    clearSaveTimer();
    await whenSynced;
    if (destroyed || !db) return;
    await enqueueWrite();
  };

  const clear = async () => {
    clearSaveTimer();
    dirty = false;
    await whenSynced;
    if (!db) return;
    try {
      await deleteRoomRecord(db, storeName, roomId);
    } catch {
      // Ignore storage delete errors
    }
  };

  const destroy = () => {
    if (destroyed) return;
    clearSaveTimer();
    ydoc.off('update', onDocUpdate);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pagehide', onPageHide);
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }

    // Best-effort final write before closing the database handle.
    // Per the IndexedDB spec, db.close() allows already-started transactions to complete.
    if (dirty && db) {
      dirty = false;
      try {
        const snapshot = Y.encodeStateAsUpdate(ydoc);
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put({ update: snapshot, updatedAt: Date.now() }, roomId);
      } catch {
        // Ignore final write errors
      }
    }

    destroyed = true;
    const currentDb = db;
    db = null;
    if (currentDb) {
      try {
        currentDb.close();
      } catch {
        // Ignore close errors
      }
    }
  };

  return {
    isAvailable: true,
    whenSynced,
    flush,
    clear,
    destroy,
  };
}

/**
 * Deletes a single persisted room record from IndexedDB without opening a full persistence session.
 * Returns `true` when deleted cleanly, or `false` when IndexedDB is unavailable or fails.
 *
 * @param {string} roomId
 * @param {{ dbName?: string, storeName?: string, indexedDB?: IDBFactory | null }} [options]
 * @returns {Promise<boolean>}
 */
export async function deletePersistedRoom(roomId, options = {}) {
  const dbName = options.dbName || DEFAULT_DB_NAME;
  const storeName = options.storeName || DEFAULT_STORE_NAME;
  const idbFactory =
    options.indexedDB !== undefined
      ? options.indexedDB
      : typeof globalThis !== 'undefined'
      ? globalThis.indexedDB
      : null;

  if (!idbFactory || typeof idbFactory.open !== 'function' || !roomId || typeof roomId !== 'string') {
    return false;
  }

  /** @type {IDBDatabase | null} */
  let db = null;
  try {
    db = await openDatabase(idbFactory, dbName, storeName);
    await deleteRoomRecord(db, storeName, roomId);
    return true;
  } catch {
    return false;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
    }
  }
}

/**
 * Lists all persisted room IDs stored in IndexedDB.
 * Returns `[]` cleanly when IndexedDB is unavailable or fails.
 *
 * @param {{ dbName?: string, storeName?: string, indexedDB?: IDBFactory | null }} [options]
 * @returns {Promise<string[]>}
 */
export async function listPersistedRoomIds(options = {}) {
  const dbName = options.dbName || DEFAULT_DB_NAME;
  const storeName = options.storeName || DEFAULT_STORE_NAME;
  const idbFactory =
    options.indexedDB !== undefined
      ? options.indexedDB
      : typeof globalThis !== 'undefined'
      ? globalThis.indexedDB
      : null;

  if (!idbFactory || typeof idbFactory.open !== 'function') {
    return [];
  }

  /** @type {IDBDatabase | null} */
  let db = null;
  try {
    db = await openDatabase(idbFactory, dbName, storeName);
    return await readAllRoomKeys(db, storeName);
  } catch {
    return [];
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
    }
  }
}

/**
 * Clears all persisted room records from the IndexedDB object store.
 * Returns `true` when cleared cleanly, or `false` when IndexedDB is unavailable or fails.
 *
 * @param {{ dbName?: string, storeName?: string, indexedDB?: IDBFactory | null }} [options]
 * @returns {Promise<boolean>}
 */
export async function clearAllPersistedRooms(options = {}) {
  const dbName = options.dbName || DEFAULT_DB_NAME;
  const storeName = options.storeName || DEFAULT_STORE_NAME;
  const idbFactory =
    options.indexedDB !== undefined
      ? options.indexedDB
      : typeof globalThis !== 'undefined'
      ? globalThis.indexedDB
      : null;

  if (!idbFactory || typeof idbFactory.open !== 'function') {
    return false;
  }

  /** @type {IDBDatabase | null} */
  let db = null;
  try {
    db = await openDatabase(idbFactory, dbName, storeName);
    await clearRoomRecords(db, storeName);
    return true;
  } catch {
    return false;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
    }
  }
}
