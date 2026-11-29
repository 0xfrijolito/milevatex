/**
 * Local IndexedDB room snapshot history, line-by-line diffing, and CRDT restore.
 *
 * Stores up to `MAX_SNAPSHOTS_PER_ROOM` snapshots per room in `web-latex-snapshots`
 * (newest-first), degrades gracefully when `indexedDB` is unavailable, and restores
 * snapshots cleanly into an active `CollaborationHandle` using minimal Y.Text diffs.
 */

export const SNAPSHOTS_DB_NAME = 'web-latex-snapshots';
export const SNAPSHOTS_STORE_NAME = 'snapshots';
export const MAX_SNAPSHOTS_PER_ROOM = 25;

const DEFAULT_MAIN_FILE = 'main.tex';
const MAX_LCS_CELLS = 250_000;

/**
 * @typedef {object} SnapshotFileEntry
 * @property {'text' | 'binary'} type
 * @property {string | Uint8Array} content
 * @property {string} [mimeType]
 *
 * @typedef {object} SnapshotEntry
 * @property {string} id
 * @property {string} label
 * @property {boolean} auto
 * @property {number} createdAt
 * @property {number} fileCount
 * @property {string} mainTexPreview
 * @property {Record<string, SnapshotFileEntry>} files
 *
 * @typedef {object} LineDiffEntry
 * @property {'same' | 'add' | 'del'} type
 * @property {string} line
 * @property {number} [oldLine]
 * @property {number} [newLine]
 */

/**
 * Generates a unique snapshot identifier.
 * @returns {string}
 */
function generateSnapshotId() {
  const rand = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(rand);
  } else {
    for (let i = 0; i < rand.length; i++) {
      rand[i] = Math.floor(Math.random() * 256);
    }
  }
  let hex = '';
  for (let i = 0; i < rand.length; i++) {
    hex += rand[i].toString(16).padStart(2, '0');
  }
  return `snap-${Date.now().toString(36)}-${hex}`;
}

/**
 * Resolves the `IDBFactory` instance from explicit options or `globalThis.indexedDB`.
 * @param {IDBFactory | null | undefined} override
 * @returns {IDBFactory | null}
 */
function resolveIdbFactory(override) {
  const factory =
    override !== undefined
      ? override
      : typeof globalThis !== 'undefined'
      ? globalThis.indexedDB
      : null;
  return factory && typeof factory.open === 'function' ? factory : null;
}

/**
 * Opens (and upgrades if needed) the snapshots IndexedDB database.
 * @param {IDBFactory} idbFactory
 * @param {string} dbName
 * @param {string} storeName
 * @returns {Promise<IDBDatabase>}
 */
function openSnapshotsDb(idbFactory, dbName, storeName) {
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

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Failed to open snapshots IndexedDB.'));
    request.onblocked = () => reject(new Error('Snapshots IndexedDB open request was blocked.'));
  });
}

/**
 * Reads the snapshot array stored for `roomId`.
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @param {string} roomId
 * @returns {Promise<SnapshotEntry[]>}
 */
function readSnapshotsRecord(db, storeName, roomId) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(roomId);
      req.onsuccess = () => {
        resolve(Array.isArray(req.result) ? req.result : []);
      };
      req.onerror = () => reject(req.error || new Error('Failed to read room snapshots.'));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Writes the snapshot array for `roomId`.
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @param {string} roomId
 * @param {SnapshotEntry[]} snapshots
 * @returns {Promise<void>}
 */
function writeSnapshotsRecord(db, storeName, roomId, snapshots) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      store.put(snapshots, roomId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to write room snapshots.'));
      tx.onabort = () => reject(tx.error || new Error('Snapshots IndexedDB write aborted.'));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Deletes the snapshot record for `roomId`.
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @param {string} roomId
 * @returns {Promise<void>}
 */
function deleteSnapshotsRecord(db, storeName, roomId) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      store.delete(roomId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to delete room snapshots.'));
      tx.onabort = () => reject(tx.error || new Error('Snapshots IndexedDB delete aborted.'));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Clears all snapshot records from the object store.
 * @param {IDBDatabase} db
 * @param {string} storeName
 * @returns {Promise<void>}
 */
function clearAllSnapshotsRecords(db, storeName) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      store.clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to clear all room snapshots.'));
      tx.onabort = () => reject(tx.error || new Error('Snapshots IndexedDB clear aborted.'));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Normalizes and clones a `filesSnapshot` map into an IndexedDB-safe plain object.
 * @param {Record<string, SnapshotFileEntry | string> | null | undefined} filesSnapshot
 * @returns {Record<string, SnapshotFileEntry>}
 */
function normalizeFilesSnapshot(filesSnapshot) {
  /** @type {Record<string, SnapshotFileEntry>} */
  const normalized = {};
  if (!filesSnapshot || typeof filesSnapshot !== 'object') {
    return normalized;
  }

  for (const [name, entry] of Object.entries(filesSnapshot)) {
    if (!name || entry == null) continue;
    if (typeof entry === 'string') {
      normalized[name] = { type: 'text', content: entry };
      continue;
    }
    if (entry.type === 'binary') {
      let bytes;
      if (entry.content instanceof Uint8Array) {
        bytes = new Uint8Array(entry.content);
      } else if (entry.content instanceof ArrayBuffer) {
        bytes = new Uint8Array(entry.content);
      } else if (ArrayBuffer.isView(entry.content)) {
        bytes = new Uint8Array(
          entry.content.buffer,
          entry.content.byteOffset,
          entry.content.byteLength
        ).slice();
      } else {
        bytes = new Uint8Array(0);
      }
      normalized[name] = {
        type: 'binary',
        content: bytes,
        ...(typeof entry.mimeType === 'string' ? { mimeType: entry.mimeType } : {}),
      };
    } else {
      normalized[name] = {
        type: 'text',
        content: String(entry.content ?? ''),
        ...(typeof entry.mimeType === 'string' ? { mimeType: entry.mimeType } : {}),
      };
    }
  }

  return normalized;
}

/**
 * Saves a room snapshot in IndexedDB (newest-first, capped at `MAX_SNAPSHOTS_PER_ROOM`).
 * Returns the stored `SnapshotEntry`, or `null` if IndexedDB is unavailable or fails.
 *
 * @param {string} roomId
 * @param {Record<string, SnapshotFileEntry | string>} filesSnapshot
 * @param {{ label?: string, auto?: boolean, indexedDB?: IDBFactory | null, dbName?: string, storeName?: string }} [options]
 * @returns {Promise<SnapshotEntry | null>}
 */
export async function saveRoomSnapshot(roomId, filesSnapshot, options = {}) {
  const {
    label = '',
    auto = false,
    indexedDB: idbOverride,
    dbName = SNAPSHOTS_DB_NAME,
    storeName = SNAPSHOTS_STORE_NAME,
  } = options;

  const idbFactory = resolveIdbFactory(idbOverride);
  if (!idbFactory || !roomId || typeof roomId !== 'string') {
    return null;
  }

  const files = normalizeFilesSnapshot(filesSnapshot);
  const mainEntry = files[DEFAULT_MAIN_FILE];
  const mainText = mainEntry && mainEntry.type === 'text' ? String(mainEntry.content ?? '') : '';

  /** @type {SnapshotEntry} */
  const snapshot = {
    id: generateSnapshotId(),
    label: String(label || '').trim(),
    auto: Boolean(auto),
    createdAt: Date.now(),
    fileCount: Object.keys(files).length,
    mainTexPreview: mainText.slice(0, 120),
    files,
  };

  /** @type {IDBDatabase | null} */
  let db = null;
  try {
    db = await openSnapshotsDb(idbFactory, dbName, storeName);
    const existing = await readSnapshotsRecord(db, storeName, roomId);
    const next = [snapshot, ...existing].slice(0, MAX_SNAPSHOTS_PER_ROOM);
    await writeSnapshotsRecord(db, storeName, roomId, next);
    return snapshot;
  } catch {
    return null;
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
 * Lists all local snapshots saved for `roomId` (newest-first).
 * Returns `[]` cleanly when IndexedDB is unavailable or fails.
 *
 * @param {string} roomId
 * @param {{ indexedDB?: IDBFactory | null, dbName?: string, storeName?: string }} [options]
 * @returns {Promise<SnapshotEntry[]>}
 */
export async function listRoomSnapshots(roomId, options = {}) {
  const {
    indexedDB: idbOverride,
    dbName = SNAPSHOTS_DB_NAME,
    storeName = SNAPSHOTS_STORE_NAME,
  } = options;

  const idbFactory = resolveIdbFactory(idbOverride);
  if (!idbFactory || !roomId || typeof roomId !== 'string') {
    return [];
  }

  /** @type {IDBDatabase | null} */
  let db = null;
  try {
    db = await openSnapshotsDb(idbFactory, dbName, storeName);
    return await readSnapshotsRecord(db, storeName, roomId);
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
 * Deletes a single snapshot by `snapshotId` for `roomId`.
 * Returns `true` if the snapshot existed and was removed, `false` otherwise.
 *
 * @param {string} roomId
 * @param {string} snapshotId
 * @param {{ indexedDB?: IDBFactory | null, dbName?: string, storeName?: string }} [options]
 * @returns {Promise<boolean>}
 */
export async function deleteRoomSnapshot(roomId, snapshotId, options = {}) {
  const {
    indexedDB: idbOverride,
    dbName = SNAPSHOTS_DB_NAME,
    storeName = SNAPSHOTS_STORE_NAME,
  } = options;

  const idbFactory = resolveIdbFactory(idbOverride);
  if (
    !idbFactory ||
    !roomId ||
    typeof roomId !== 'string' ||
    !snapshotId ||
    typeof snapshotId !== 'string'
  ) {
    return false;
  }

  /** @type {IDBDatabase | null} */
  let db = null;
  try {
    db = await openSnapshotsDb(idbFactory, dbName, storeName);
    const existing = await readSnapshotsRecord(db, storeName, roomId);
    const next = existing.filter((entry) => entry && entry.id !== snapshotId);
    if (next.length === existing.length) {
      return false;
    }
    if (next.length === 0) {
      await deleteSnapshotsRecord(db, storeName, roomId);
    } else {
      await writeSnapshotsRecord(db, storeName, roomId, next);
    }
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
 * Clears all local snapshots for `roomId`.
 * Returns `true` when cleared cleanly, or `false` when IndexedDB is unavailable or fails.
 *
 * @param {string} roomId
 * @param {{ indexedDB?: IDBFactory | null, dbName?: string, storeName?: string }} [options]
 * @returns {Promise<boolean>}
 */
export async function clearRoomSnapshots(roomId, options = {}) {
  const {
    indexedDB: idbOverride,
    dbName = SNAPSHOTS_DB_NAME,
    storeName = SNAPSHOTS_STORE_NAME,
  } = options;

  const idbFactory = resolveIdbFactory(idbOverride);
  if (!idbFactory || !roomId || typeof roomId !== 'string') {
    return false;
  }

  /** @type {IDBDatabase | null} */
  let db = null;
  try {
    db = await openSnapshotsDb(idbFactory, dbName, storeName);
    await deleteSnapshotsRecord(db, storeName, roomId);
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
 * Clears all local snapshots across all rooms from IndexedDB.
 * Returns `true` when cleared cleanly, or `false` when IndexedDB is unavailable or fails.
 *
 * @param {{ indexedDB?: IDBFactory | null, dbName?: string, storeName?: string }} [options]
 * @returns {Promise<boolean>}
 */
export async function clearAllRoomSnapshots(options = {}) {
  const {
    indexedDB: idbOverride,
    dbName = SNAPSHOTS_DB_NAME,
    storeName = SNAPSHOTS_STORE_NAME,
  } = options;

  const idbFactory = resolveIdbFactory(idbOverride);
  if (!idbFactory) {
    return false;
  }

  /** @type {IDBDatabase | null} */
  let db = null;
  try {
    db = await openSnapshotsDb(idbFactory, dbName, storeName);
    await clearAllSnapshotsRecords(db, storeName);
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
 * Computes a clean line-by-line LCS diff between `oldText` and `newText`,
 * with common prefix/suffix trimming and a safe O(M+N) fallback guard so
 * arbitrarily large files never stall the main thread.
 *
 * @param {string} oldText
 * @param {string} newText
 * @returns {LineDiffEntry[]}
 */
export function computeLineDiff(oldText, newText) {
  const oldNorm = String(oldText ?? '').replace(/\r\n/g, '\n');
  const newNorm = String(newText ?? '').replace(/\r\n/g, '\n');

  if (oldNorm === '' && newNorm === '') {
    return [];
  }

  const oldLines = oldNorm === '' ? [] : oldNorm.split('\n');
  const newLines = newNorm === '' ? [] : newNorm.split('\n');

  const oldLen = oldLines.length;
  const newLen = newLines.length;

  let prefix = 0;
  const minLen = Math.min(oldLen, newLen);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < oldLen - prefix &&
    suffix < newLen - prefix &&
    oldLines[oldLen - 1 - suffix] === newLines[newLen - 1 - suffix]
  ) {
    suffix++;
  }

  /** @type {LineDiffEntry[]} */
  const result = [];

  for (let i = 0; i < prefix; i++) {
    result.push({
      type: 'same',
      line: oldLines[i],
      oldLine: i + 1,
      newLine: i + 1,
    });
  }

  const midOldStart = prefix;
  const midNewStart = prefix;
  const m = oldLen - prefix - suffix;
  const n = newLen - prefix - suffix;

  if (m === 0) {
    for (let j = 0; j < n; j++) {
      result.push({
        type: 'add',
        line: newLines[midNewStart + j],
        newLine: midNewStart + j + 1,
      });
    }
  } else if (n === 0) {
    for (let i = 0; i < m; i++) {
      result.push({
        type: 'del',
        line: oldLines[midOldStart + i],
        oldLine: midOldStart + i + 1,
      });
    }
  } else if (m * n > MAX_LCS_CELLS) {
    // Size guard: avoid O(m * n) DP stall on massive divergent files
    for (let i = 0; i < m; i++) {
      result.push({
        type: 'del',
        line: oldLines[midOldStart + i],
        oldLine: midOldStart + i + 1,
      });
    }
    for (let j = 0; j < n; j++) {
      result.push({
        type: 'add',
        line: newLines[midNewStart + j],
        newLine: midNewStart + j + 1,
      });
    }
  } else {
    // Bottom-up LCS table over the changed middle slice
    const cols = n + 1;
    const dp = new Int32Array((m + 1) * cols);

    for (let i = m - 1; i >= 0; i--) {
      const oldLine = oldLines[midOldStart + i];
      const rowOffset = i * cols;
      const nextRowOffset = (i + 1) * cols;
      for (let j = n - 1; j >= 0; j--) {
        if (oldLine === newLines[midNewStart + j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldLines[midOldStart + i] === newLines[midNewStart + j]) {
        result.push({
          type: 'same',
          line: oldLines[midOldStart + i],
          oldLine: midOldStart + i + 1,
          newLine: midNewStart + j + 1,
        });
        i++;
        j++;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
        result.push({
          type: 'del',
          line: oldLines[midOldStart + i],
          oldLine: midOldStart + i + 1,
        });
        i++;
      } else {
        result.push({
          type: 'add',
          line: newLines[midNewStart + j],
          newLine: midNewStart + j + 1,
        });
        j++;
      }
    }

    while (i < m) {
      result.push({
        type: 'del',
        line: oldLines[midOldStart + i],
        oldLine: midOldStart + i + 1,
      });
      i++;
    }

    while (j < n) {
      result.push({
        type: 'add',
        line: newLines[midNewStart + j],
        newLine: midNewStart + j + 1,
      });
      j++;
    }
  }

  for (let k = 0; k < suffix; k++) {
    const oldIdx = oldLen - suffix + k;
    const newIdx = newLen - suffix + k;
    result.push({
      type: 'same',
      line: oldLines[oldIdx],
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
    });
  }

  return result;
}

/**
 * Minimal prefix/suffix diff replacement on a Y.Text inside an active transaction.
 * @param {import('yjs').Text} ytext
 * @param {string} nextContent
 */
function replaceYTextMinimal(ytext, nextContent) {
  const current = ytext.toString();
  if (current === nextContent) return;

  let start = 0;
  const minLen = Math.min(current.length, nextContent.length);
  while (start < minLen && current.charCodeAt(start) === nextContent.charCodeAt(start)) {
    start++;
  }

  let curEnd = current.length;
  let nextEnd = nextContent.length;
  while (
    curEnd > start &&
    nextEnd > start &&
    current.charCodeAt(curEnd - 1) === nextContent.charCodeAt(nextEnd - 1)
  ) {
    curEnd--;
    nextEnd--;
  }

  if (curEnd > start) {
    ytext.delete(start, curEnd - start);
  }
  if (nextEnd > start) {
    ytext.insert(start, nextContent.slice(start, nextEnd));
  }
}

/**
 * Restores a saved snapshot into an active collaboration session:
 * - Applies `snapshot.files['main.tex']` via minimal diff inside `ydoc.transact(..., 'restore')`.
 * - Deletes auxiliary files not present in the snapshot.
 * - Restores all auxiliary text and binary files from the snapshot.
 *
 * @param {import('./collaboration.js').CollaborationHandle} collab
 * @param {SnapshotEntry} snapshot
 * @returns {{ fileCount: number }}
 */
export function restoreSnapshotToCollab(collab, snapshot) {
  if (!collab || !snapshot || !snapshot.files || typeof snapshot.files !== 'object') {
    throw new Error('Valid collaboration session and snapshot are required.');
  }

  const snapshotFiles = snapshot.files;
  const mainEntry = snapshotFiles[DEFAULT_MAIN_FILE];
  const mainContent =
    typeof mainEntry === 'string'
      ? mainEntry
      : mainEntry && mainEntry.type === 'text'
      ? String(mainEntry.content ?? '')
      : '';

  const snapshotNames = new Set(Object.keys(snapshotFiles));

  // Remove auxiliary files absent from the snapshot first to free room quota
  for (const existing of collab.listFiles()) {
    if (!snapshotNames.has(existing.name)) {
      collab.deleteFile(existing.name);
    }
  }

  collab.ydoc.transact(() => {
    replaceYTextMinimal(collab.mainText, mainContent);
    const metaMap = collab.ydoc.getMap('_meta');
    metaMap.set('seeded', true);
  }, 'restore');

  let fileCount = 1; // main.tex
  for (const [name, entry] of Object.entries(snapshotFiles)) {
    if (name === DEFAULT_MAIN_FILE || entry == null) continue;
    if (typeof entry === 'string') {
      collab.setFile(name, {
        type: 'text',
        content: entry,
        mimeType: 'text/plain',
      });
      fileCount += 1;
    } else if (entry.type === 'binary') {
      const bytes =
        entry.content instanceof Uint8Array
          ? new Uint8Array(entry.content)
          : entry.content instanceof ArrayBuffer
          ? new Uint8Array(entry.content)
          : ArrayBuffer.isView(entry.content)
          ? new Uint8Array(
              entry.content.buffer,
              entry.content.byteOffset,
              entry.content.byteLength
            ).slice()
          : new Uint8Array(0);
      collab.setFile(name, {
        type: 'binary',
        content: bytes,
        mimeType: entry.mimeType || 'application/octet-stream',
      });
      fileCount += 1;
    } else {
      collab.setFile(name, {
        type: 'text',
        content: String(entry.content ?? ''),
        mimeType: entry.mimeType || 'text/plain',
      });
      fileCount += 1;
    }
  }

  return { fileCount };
}
