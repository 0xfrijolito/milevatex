/**
 * Local-first Dashboard data layer for MilevaTeX:
 * - Projects metadata CRUD (`weblatex:projects-v1`) synced with `weblatex:recent-rooms`
 * - IndexedDB Yjs CRDT inspection (`fileCount`, `wordCount`, `byteSize`, `\title{...}`, snapshots)
 * - Deterministic `progressScore` for "Jump Back" ("Últimos proyectos avanzados")
 * - Exact local storage usage breakdown (`web-latex-rooms`, `web-latex-snapshots`, TeX CDN cache, `localStorage`)
 * - Guest profile & local-first connection status
 *
 * Security invariant: Room encryption keys (`!k=...`) are NEVER persisted anywhere in storage.
 */

import * as Y from 'yjs';
import {
  DEFAULT_DB_NAME,
  DEFAULT_STORE_NAME,
  deletePersistedRoom,
  listPersistedRoomIds,
} from './persistence.js';
import {
  SNAPSHOTS_DB_NAME,
  SNAPSHOTS_STORE_NAME,
  listRoomSnapshots,
  clearRoomSnapshots,
} from './snapshots.js';
import {
  TEXMF_CACHE_DB,
  TEXMF_CACHE_STORE,
  getPackageCacheStats,
} from './package-resolver.js';
import { countLatexWords } from './latex-intel.js';
import {
  openIdbDatabase,
  closeDbQuietly,
  idbGet,
  idbGetAllKeys,
  resolveIdbFactory,
} from './idb-utils.js';
import { parseRecentRooms, serializeRecentRooms } from './ui/frontpage.js';
import { safeStorageGet, safeStorageSet } from './ui/utils.js';

export const PROJECTS_STORAGE_KEY = 'weblatex:projects-v1';
export const RECENT_ROOMS_KEY = 'weblatex:recent-rooms';
export const LOCAL_STORAGE_SOFT_CAP_BYTES = 50 * 1024 * 1024; // 50 MiB local workspace reference cap
export const MAX_STORED_PROJECTS = 50;

const USER_NAME_KEY = 'weblatex:user-name';
const USER_COLOR_KEY = 'weblatex:user-color';
const COLLAB_USER_PREFS_KEY = 'web-latex:user-prefs:v1';
const DEFAULT_GUEST_NAME = 'Guest Author';
const DEFAULT_GUEST_COLOR = '#268bd2';
const DEFAULT_PROJECT_TITLE = 'Untitled Project';
const MAX_TITLE_LENGTH = 80;
const ROOM_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$/;
const FILE_TEXT_PREFIX = 'file:';

const textEncoder = new TextEncoder();

/**
 * @typedef {object} ProjectRecord
 * @property {string} roomId
 * @property {string} title
 * @property {number} createdAt
 * @property {number} updatedAt
 * @property {number} lastVisited
 * @property {boolean} favorite
 * @property {boolean} encrypted
 * @property {string | null} templateId
 * @property {string | null} templateName
 * @property {number} fileCount
 * @property {number} wordCount
 * @property {number} byteSize
 * @property {number} snapshotCount
 * @property {number} progressScore
 */

/**
 * Resolves a Storage-like object when available, or `null` when explicitly disabled.
 *
 * @param {Storage | null | undefined} [storageOverride]
 * @returns {Storage | null}
 */
function resolveStorage(storageOverride) {
  if (storageOverride === null) return null;
  if (storageOverride && typeof storageOverride === 'object') {
    return storageOverride;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted window.localStorage access
  }
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore restricted globalThis.localStorage access
  }
  return null;
}

/**
 * Reads a string value from `storageOverride` or `window.localStorage` safely.
 *
 * @param {Storage | null | undefined} storageOverride
 * @param {string} key
 * @returns {string | null}
 */
function readStorageKey(storageOverride, key) {
  if (storageOverride === null) return null;
  if (storageOverride && typeof storageOverride.getItem === 'function') {
    try {
      return storageOverride.getItem(key);
    } catch {
      return null;
    }
  }
  const fromWindow = safeStorageGet(key);
  if (fromWindow !== null) {
    return fromWindow;
  }
  const fallback = resolveStorage(storageOverride);
  if (fallback && typeof fallback.getItem === 'function') {
    try {
      return fallback.getItem(key);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Writes a string value to `storageOverride` or `window.localStorage` safely.
 *
 * @param {Storage | null | undefined} storageOverride
 * @param {string} key
 * @param {string} value
 * @returns {boolean}
 */
function writeStorageKey(storageOverride, key, value) {
  if (storageOverride === null) return false;
  if (storageOverride && typeof storageOverride.setItem === 'function') {
    try {
      storageOverride.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
  if (safeStorageSet(key, value)) {
    return true;
  }
  const fallback = resolveStorage(storageOverride);
  if (fallback && typeof fallback.setItem === 'function') {
    try {
      fallback.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Removes a key from `storageOverride` or `window.localStorage` safely.
 *
 * @param {Storage | null | undefined} storageOverride
 * @param {string} key
 * @returns {void}
 */
function removeStorageKey(storageOverride, key) {
  const target = resolveStorage(storageOverride);
  if (!target) return;
  try {
    if (typeof target.removeItem === 'function') {
      target.removeItem(key);
      return;
    }
    if (typeof target.setItem === 'function') {
      target.setItem(key, '[]');
    }
  } catch {
    // Ignore storage removal errors
  }
}

/**
 * Sanitizes a room identifier, strictly stripping any `#` prefix or `!k=...` secret suffix
 * so encryption keys can NEVER leak into persisted project metadata.
 *
 * @param {unknown} rawRoomId
 * @returns {{ roomId: string | null, hadKeyFragment: boolean }}
 */
function sanitizeRoomIdWithMeta(rawRoomId) {
  if (typeof rawRoomId !== 'string') {
    return { roomId: null, hadKeyFragment: false };
  }
  let cleaned = rawRoomId.trim();
  if (!cleaned) {
    return { roomId: null, hadKeyFragment: false };
  }

  const hashIdx = cleaned.indexOf('#');
  if (hashIdx !== -1) {
    cleaned = cleaned.slice(hashIdx + 1).trim();
  }

  const bangIdx = cleaned.indexOf('!');
  const hadKeyFragment = bangIdx !== -1;
  if (bangIdx !== -1) {
    cleaned = cleaned.slice(0, bangIdx).trim();
  }

  cleaned = cleaned.replace(/^#+/, '').trim();
  if (!ROOM_ID_PATTERN.test(cleaned)) {
    return { roomId: null, hadKeyFragment: false };
  }
  return { roomId: cleaned, hadKeyFragment };
}

/**
 * Sanitizes a room ID string or returns `null` if invalid.
 *
 * @param {unknown} rawRoomId
 * @returns {string | null}
 */
function sanitizeRoomId(rawRoomId) {
  return sanitizeRoomIdWithMeta(rawRoomId).roomId;
}

/**
 * Checks whether a project title is empty or still uses a generic placeholder
 * (`Untitled Project`, `Untitled`, `#room-...`, or the raw `roomId`).
 *
 * @param {string | null | undefined} title
 * @param {string} roomId
 * @returns {boolean}
 */
function isGenericProjectTitle(title, roomId) {
  const trimmed = typeof title === 'string' ? title.trim() : '';
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (lower === 'untitled project' || lower === 'untitled') return true;
  if (roomId) {
    const lowerRoom = roomId.toLowerCase();
    if (lower === lowerRoom || lower === `#${lowerRoom}`) return true;
  }
  if (/^#?room-[a-z0-9_-]+$/i.test(trimmed)) return true;
  return false;
}

/**
 * Normalizes a project title to at most 80 characters.
 *
 * @param {unknown} rawTitle
 * @param {string} [fallback=DEFAULT_PROJECT_TITLE]
 * @returns {string}
 */
function normalizeProjectTitle(rawTitle, fallback = DEFAULT_PROJECT_TITLE) {
  if (typeof rawTitle !== 'string') return fallback;
  const collapsed = rawTitle.replace(/\s+/g, ' ').trim();
  if (!collapsed) return fallback;
  return collapsed.slice(0, MAX_TITLE_LENGTH);
}

/**
 * Normalizes a binary record value to `Uint8Array` or `null`.
 *
 * @param {unknown} raw
 * @returns {Uint8Array | null}
 */
function toUint8Array(raw) {
  if (raw instanceof Uint8Array) {
    return raw;
  }
  if (raw instanceof ArrayBuffer) {
    return new Uint8Array(raw);
  }
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return null;
}

/**
 * Strips unescaped `%` LaTeX comments from a single line.
 *
 * @param {string} line
 * @returns {string}
 */
function stripLineComment(line) {
  if (!line || !line.includes('%')) return line || '';
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '%') continue;
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) {
      backslashes++;
    }
    if (backslashes % 2 === 0) {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Extracts and cleans `\title{...}` from a LaTeX source document if present.
 *
 * @param {string} texSource
 * @returns {string | null}
 */
function extractLatexTitle(texSource) {
  if (typeof texSource !== 'string' || !texSource.includes('\\title')) {
    return null;
  }

  const uncommented = texSource
    .split(/\r?\n/)
    .map(stripLineComment)
    .join('\n');

  const titleMatch = /\\title\*?\s*(?:\[[^\]]*\])?\s*\{/.exec(uncommented);
  if (!titleMatch) return null;

  const openBraceIdx = titleMatch.index + titleMatch[0].length - 1;
  let depth = 1;
  let idx = openBraceIdx + 1;
  while (idx < uncommented.length && depth > 0) {
    const ch = uncommented[idx];
    if (ch === '\\') {
      idx += 2;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    idx++;
  }

  if (depth !== 0) return null;
  let raw = uncommented.slice(openBraceIdx + 1, idx - 1);

  // Strip \thanks{...} footnotes inside \title{...}
  raw = raw.replace(/\\thanks\s*\{[^{}]*\}/g, '');
  // Take primary line before subtitle line-break \\[0.5em] if multi-line
  raw = raw.split(/\\\\(?:\s*\[[^\]]*\])?/)[0] || raw;

  const unwrapRe =
    /\\(?:textbf|textit|emph|texttt|textsc|textrm|textsf|underline|mbox|text)\*?\s*\{([^{}]*)\}/g;
  for (let pass = 0; pass < 4; pass++) {
    const next = raw.replace(unwrapRe, '$1');
    if (next === raw) break;
    raw = next;
  }

  const cleaned = raw
    .replace(/\\LaTeX(?:\{\}|\\\s+|\b)/g, 'LaTeX ')
    .replace(/\\TeX(?:\{\}|\\\s+|\b)/g, 'TeX ')
    .replace(/\\(?:Huge|huge|LARGE|Large|large|normalsize|small|bfseries|itshape|scshape)\b/g, ' ')
    .replace(/\\([%&$#_])/g, '$1')
    .replace(/~/g, ' ')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;
  return cleaned.slice(0, MAX_TITLE_LENGTH);
}

/**
 * Computes a deterministic numeric progress score combining `wordCount`, `fileCount`
 * (multi-file bonus when `> 1`), `snapshotCount`, `byteSize`, and activity recency so
 * Jump Back ("Últimos proyectos avanzados") surfaces the richest active manuscripts.
 *
 * @param {Partial<ProjectRecord> | null | undefined} project
 * @param {number} [now=Date.now()]
 * @returns {number}
 */
export function computeProgressScore(project, now = Date.now()) {
  if (!project || typeof project !== 'object') return 0;

  const words = Math.max(0, Number(project.wordCount) || 0);
  const files = Math.max(1, Math.floor(Number(project.fileCount) || 1));
  const snapshots = Math.max(0, Math.floor(Number(project.snapshotCount) || 0));
  const bytes = Math.max(0, Number(project.byteSize) || 0);

  // Word depth: log curve + linear bonus up to ~100 pts for substantial manuscripts
  const wordScore =
    words > 0 ? Math.min(60, Math.log1p(words) * 9) + Math.min(40, words / 25) : 0;

  // Multi-file bonus: rewards modular projects with .bib, chapters/, figures/
  const multiFileBonus = files > 1 ? Math.min(30, (files - 1) * 9) : 0;

  // Saved/auto version history milestones
  const snapshotBonus = snapshots > 0 ? Math.min(20, snapshots * 4) : 0;

  // Byte substance (assets + CRDT state)
  const byteBonus = bytes > 0 ? Math.min(20, Math.log1p(bytes / 1024) * 4) : 0;

  // Smooth recency boost (14-day exponential decay, max 20 pts)
  const lastActivity = Math.max(
    Number.isFinite(project.updatedAt) ? Number(project.updatedAt) : 0,
    Number.isFinite(project.lastVisited) ? Number(project.lastVisited) : 0
  );
  let recencyBonus = 0;
  if (lastActivity > 0 && Number.isFinite(now)) {
    const ageHours = Math.max(0, (now - lastActivity) / 3_600_000);
    recencyBonus = 20 * Math.exp(-ageHours / (24 * 14));
  }

  const total = wordScore + multiFileBonus + snapshotBonus + byteBonus + recencyBonus;
  return Math.round(total * 100) / 100;
}

/**
 * Normalizes an arbitrary partial object into a clean `ProjectRecord`,
 * stripping any unrecognized or sensitive fields.
 *
 * @param {Record<string, any>} raw
 * @param {number} [now=Date.now()]
 * @returns {ProjectRecord | null}
 */
function normalizeProjectRecord(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const { roomId, hadKeyFragment } = sanitizeRoomIdWithMeta(raw.roomId);
  if (!roomId) return null;

  const lastVisited = Number.isFinite(raw.lastVisited) ? Number(raw.lastVisited) : now;
  const updatedAt = Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : lastVisited;
  const createdAt = Number.isFinite(raw.createdAt) ? Number(raw.createdAt) : updatedAt;

  const title = normalizeProjectTitle(raw.title, DEFAULT_PROJECT_TITLE);
  const favorite = Boolean(raw.favorite);
  const encrypted = Boolean(raw.encrypted || hadKeyFragment);
  const templateId =
    typeof raw.templateId === 'string' && raw.templateId.trim() ? raw.templateId.trim() : null;
  const templateName =
    typeof raw.templateName === 'string' && raw.templateName.trim()
      ? raw.templateName.trim().slice(0, 60)
      : null;

  const fileCount = Math.max(1, Math.floor(Number(raw.fileCount) || 1));
  const wordCount = Math.max(0, Math.floor(Number(raw.wordCount) || 0));
  const byteSize = Math.max(0, Math.floor(Number(raw.byteSize) || 0));
  const snapshotCount = Math.max(0, Math.floor(Number(raw.snapshotCount) || 0));

  /** @type {ProjectRecord} */
  const record = {
    roomId,
    title,
    createdAt,
    updatedAt,
    lastVisited,
    favorite,
    encrypted,
    templateId,
    templateName,
    fileCount,
    wordCount,
    byteSize,
    snapshotCount,
    progressScore: 0,
  };
  record.progressScore = computeProgressScore(record, now);
  return record;
}

/**
 * Loads all projects from `weblatex:projects-v1` AND seamlessly merges any rooms
 * present in `weblatex:recent-rooms` so existing users see all rooms immediately.
 *
 * @param {Storage | null} [storage]
 * @returns {ProjectRecord[]}
 */
export function loadProjects(storage) {
  const now = Date.now();
  const rawProjects = readStorageKey(storage, PROJECTS_STORAGE_KEY);
  const rawRecent = readStorageKey(storage, RECENT_ROOMS_KEY);

  /** @type {Map<string, ProjectRecord>} */
  const byRoomId = new Map();

  if (rawProjects) {
    try {
      const parsed = JSON.parse(rawProjects);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const normalized = normalizeProjectRecord(item, now);
          if (normalized && !byRoomId.has(normalized.roomId)) {
            byRoomId.set(normalized.roomId, normalized);
          }
        }
      }
    } catch {
      // Ignore malformed JSON in storage
    }
  }

  const recentRooms = parseRecentRooms(rawRecent);
  for (const recent of recentRooms) {
    const cleanId = sanitizeRoomId(recent.roomId);
    if (!cleanId) continue;

    const existing = byRoomId.get(cleanId);
    if (existing) {
      const mergedLastVisited = Number.isFinite(recent.lastVisited)
        ? Math.max(existing.lastVisited, recent.lastVisited)
        : existing.lastVisited;
      const mergedEncrypted = Boolean(existing.encrypted || recent.encrypted);
      if (mergedLastVisited !== existing.lastVisited || mergedEncrypted !== existing.encrypted) {
        existing.lastVisited = mergedLastVisited;
        existing.encrypted = mergedEncrypted;
        existing.progressScore = computeProgressScore(existing, now);
      }
    } else {
      const visited = Number.isFinite(recent.lastVisited) ? recent.lastVisited : now;
      const seeded = normalizeProjectRecord(
        {
          roomId: cleanId,
          title: `#${cleanId}`,
          createdAt: visited,
          updatedAt: visited,
          lastVisited: visited,
          favorite: false,
          encrypted: Boolean(recent.encrypted),
        },
        now
      );
      if (seeded) {
        byRoomId.set(cleanId, seeded);
      }
    }
  }

  return Array.from(byRoomId.values()).sort((a, b) => b.lastVisited - a.lastVisited);
}

/**
 * Persists a cleaned, deduplicated array of projects to `weblatex:projects-v1`
 * (up to `MAX_STORED_PROJECTS`) and syncs `weblatex:recent-rooms` with the top 5
 * most recently visited rooms. Never persists encryption keys.
 *
 * @param {Array<Partial<ProjectRecord>>} projects
 * @param {Storage | null} [storage]
 * @returns {ProjectRecord[]}
 */
export function saveProjects(projects, storage) {
  const now = Date.now();
  /** @type {Map<string, ProjectRecord>} */
  const deduped = new Map();

  if (Array.isArray(projects)) {
    for (const item of projects) {
      const normalized = normalizeProjectRecord(item, now);
      if (!normalized) continue;
      if (!deduped.has(normalized.roomId)) {
        deduped.set(normalized.roomId, normalized);
      }
    }
  }

  const sortedByRecent = Array.from(deduped.values()).sort(
    (a, b) => b.lastVisited - a.lastVisited
  );

  // Cap at MAX_STORED_PROJECTS while protecting favorited manuscripts from eviction
  let capped = sortedByRecent;
  if (sortedByRecent.length > MAX_STORED_PROJECTS) {
    const favorites = sortedByRecent.filter((p) => p.favorite);
    const nonFavorites = sortedByRecent.filter((p) => !p.favorite);
    capped = [...favorites, ...nonFavorites]
      .slice(0, MAX_STORED_PROJECTS)
      .sort((a, b) => b.lastVisited - a.lastVisited);
  }

  writeStorageKey(storage, PROJECTS_STORAGE_KEY, JSON.stringify(capped));
  writeStorageKey(
    storage,
    RECENT_ROOMS_KEY,
    serializeRecentRooms(
      capped.slice(0, 5).map((p) => ({
        roomId: p.roomId,
        lastVisited: p.lastVisited,
        encrypted: p.encrypted,
      }))
    )
  );

  return capped;
}

/**
 * Creates or updates a project record, preserving existing `favorite`, custom `title`,
 * and `createdAt` unless explicitly overridden, recalculating `progressScore`, and saving.
 *
 * @param {Partial<ProjectRecord> & { roomId: string }} partial
 * @param {Storage | null} [storage]
 * @returns {ProjectRecord | null}
 */
export function upsertProject(partial, storage) {
  if (!partial || typeof partial !== 'object') return null;
  const { roomId, hadKeyFragment } = sanitizeRoomIdWithMeta(partial.roomId);
  if (!roomId) return null;

  const now = Date.now();
  const current = loadProjects(storage);
  const existing = current.find((p) => p.roomId === roomId) || null;

  const hasExplicitTitle = typeof partial.title === 'string' && partial.title.trim().length > 0;
  const resolvedTitle = hasExplicitTitle
    ? normalizeProjectTitle(partial.title)
    : existing
      ? existing.title
      : DEFAULT_PROJECT_TITLE;

  const createdAt = Number.isFinite(partial.createdAt)
    ? Number(partial.createdAt)
    : existing
      ? existing.createdAt
      : now;

  const updatedAt = Number.isFinite(partial.updatedAt)
    ? Number(partial.updatedAt)
    : existing && partial.touchUpdatedAt === false
      ? existing.updatedAt
      : now;

  const lastVisited = Number.isFinite(partial.lastVisited)
    ? Number(partial.lastVisited)
    : existing && partial.touchVisited === false
      ? existing.lastVisited
      : now;

  const favorite =
    typeof partial.favorite === 'boolean' ? partial.favorite : Boolean(existing?.favorite);

  const encrypted =
    typeof partial.encrypted === 'boolean'
      ? partial.encrypted || hadKeyFragment
      : Boolean(existing?.encrypted || hadKeyFragment);

  const templateId =
    partial.templateId !== undefined
      ? typeof partial.templateId === 'string' && partial.templateId.trim()
        ? partial.templateId.trim()
        : null
      : (existing?.templateId ?? null);

  const templateName =
    partial.templateName !== undefined
      ? typeof partial.templateName === 'string' && partial.templateName.trim()
        ? partial.templateName.trim().slice(0, 60)
        : null
      : (existing?.templateName ?? null);

  const fileCount =
    partial.fileCount !== undefined && Number.isFinite(Number(partial.fileCount))
      ? Math.max(1, Math.floor(Number(partial.fileCount)))
      : (existing?.fileCount ?? 1);

  const wordCount =
    partial.wordCount !== undefined && Number.isFinite(Number(partial.wordCount))
      ? Math.max(0, Math.floor(Number(partial.wordCount)))
      : (existing?.wordCount ?? 0);

  const byteSize =
    partial.byteSize !== undefined && Number.isFinite(Number(partial.byteSize))
      ? Math.max(0, Math.floor(Number(partial.byteSize)))
      : (existing?.byteSize ?? 0);

  const snapshotCount =
    partial.snapshotCount !== undefined && Number.isFinite(Number(partial.snapshotCount))
      ? Math.max(0, Math.floor(Number(partial.snapshotCount)))
      : (existing?.snapshotCount ?? 0);

  const updatedRecord = normalizeProjectRecord(
    {
      roomId,
      title: resolvedTitle,
      createdAt,
      updatedAt,
      lastVisited,
      favorite,
      encrypted,
      templateId,
      templateName,
      fileCount,
      wordCount,
      byteSize,
      snapshotCount,
    },
    now
  );

  if (!updatedRecord) return null;

  const rest = current.filter((p) => p.roomId !== roomId);
  saveProjects([updatedRecord, ...rest], storage);
  return updatedRecord;
}

/**
 * Trims and updates a project's display title (up to 80 characters), persists, and returns it.
 *
 * @param {string} roomId
 * @param {string} newTitle
 * @param {Storage | null} [storage]
 * @returns {ProjectRecord | null}
 */
export function renameProject(roomId, newTitle, storage) {
  const cleanId = sanitizeRoomId(roomId);
  if (!cleanId) return null;

  const normalizedTitle = normalizeProjectTitle(newTitle, DEFAULT_PROJECT_TITLE);
  const current = loadProjects(storage);
  const existing = current.find((p) => p.roomId === cleanId);

  return upsertProject(
    {
      roomId: cleanId,
      title: normalizedTitle,
      updatedAt: Date.now(),
      lastVisited: existing ? existing.lastVisited : Date.now(),
    },
    storage
  );
}

/**
 * Toggles the `favorite` star flag on a project record, persists, and returns it.
 *
 * @param {string} roomId
 * @param {Storage | null} [storage]
 * @returns {ProjectRecord | null}
 */
export function toggleProjectFavorite(roomId, storage) {
  const cleanId = sanitizeRoomId(roomId);
  if (!cleanId) return null;

  const current = loadProjects(storage);
  const existing = current.find((p) => p.roomId === cleanId);
  const nextFavorite = !existing?.favorite;

  return upsertProject(
    {
      roomId: cleanId,
      favorite: nextFavorite,
      updatedAt: existing ? existing.updatedAt : Date.now(),
      lastVisited: existing ? existing.lastVisited : Date.now(),
    },
    storage
  );
}

/**
 * Removes a project from `weblatex:projects-v1`, `weblatex:recent-rooms`, and
 * deletes its persisted CRDT room state and local snapshots from IndexedDB.
 *
 * @param {string} roomId
 * @param {{
 *   storage?: Storage | null,
 *   indexedDB?: IDBFactory | null,
 *   dbName?: string,
 *   storeName?: string,
 *   snapshotsDbName?: string,
 *   snapshotsStoreName?: string
 * }} [options]
 * @returns {Promise<boolean>}
 */
export async function removeProject(roomId, options = {}) {
  const cleanId = sanitizeRoomId(roomId);
  if (!cleanId) return false;

  const isStorageLike =
    options && typeof options === 'object' && typeof options.getItem === 'function';
  const storage = isStorageLike ? /** @type {Storage} */ (options) : options?.storage;
  const idbOverride = isStorageLike ? undefined : options?.indexedDB;

  const remaining = loadProjects(storage).filter((p) => p.roomId !== cleanId);
  saveProjects(remaining, storage);

  await Promise.all([
    deletePersistedRoom(cleanId, {
      indexedDB: idbOverride,
      dbName: options?.dbName,
      storeName: options?.storeName,
    }).catch(() => false),
    clearRoomSnapshots(cleanId, {
      indexedDB: idbOverride,
      dbName: options?.snapshotsDbName,
      storeName: options?.snapshotsStoreName,
    }).catch(() => false),
  ]);

  return true;
}

/**
 * Clears all local project metadata (`weblatex:projects-v1` and `weblatex:recent-rooms`).
 *
 * @param {Storage | null} [storage]
 * @returns {void}
 */
export function clearAllProjectsMeta(storage) {
  removeStorageKey(storage, PROJECTS_STORAGE_KEY);
  removeStorageKey(storage, RECENT_ROOMS_KEY);
}

/**
 * Opens `web-latex-rooms` IndexedDB, inspects the stored Yjs CRDT update for `roomId`,
 * decodes a temporary `Y.Doc` to compute `fileCount`, `wordCount`, and `\title{...}`,
 * and counts saved snapshots via `listRoomSnapshots`.
 *
 * @param {string} roomId
 * @param {{
 *   indexedDB?: IDBFactory | null,
 *   dbName?: string,
 *   storeName?: string,
 *   snapshotsDbName?: string,
 *   snapshotsStoreName?: string
 * }} [options]
 * @returns {Promise<{
 *   exists: boolean,
 *   byteSize: number,
 *   updatedAt: number | null,
 *   fileCount: number,
 *   wordCount: number,
 *   extractedTitle: string | null,
 *   snapshotCount: number
 * }>}
 */
export async function inspectPersistedRoomStats(roomId, options = {}) {
  const cleanId = sanitizeRoomId(roomId);
  const idbFactory = resolveIdbFactory(options.indexedDB);
  const dbName = options.dbName || DEFAULT_DB_NAME;
  const storeName = options.storeName || DEFAULT_STORE_NAME;

  if (!cleanId || !idbFactory) {
    return {
      exists: false,
      byteSize: 0,
      updatedAt: null,
      fileCount: 1,
      wordCount: 0,
      extractedTitle: null,
      snapshotCount: 0,
    };
  }

  const snapshotsPromise = listRoomSnapshots(cleanId, {
    indexedDB: idbFactory,
    dbName: options.snapshotsDbName || SNAPSHOTS_DB_NAME,
    storeName: options.snapshotsStoreName || SNAPSHOTS_STORE_NAME,
  }).catch(() => []);

  /** @type {IDBDatabase | null} */
  let db = null;
  let record;
  try {
    db = await openIdbDatabase(idbFactory, dbName, storeName);
    record = await idbGet(db, storeName, cleanId);
  } catch {
    record = undefined;
  } finally {
    closeDbQuietly(db);
  }

  const snapshots = await snapshotsPromise;
  const snapshotCount = Array.isArray(snapshots) ? snapshots.length : 0;

  if (!record) {
    return {
      exists: false,
      byteSize: 0,
      updatedAt: null,
      fileCount: 1,
      wordCount: 0,
      extractedTitle: null,
      snapshotCount,
    };
  }

  const rawPayload =
    typeof record === 'object' && record !== null && 'update' in record ? record.update : record;
  const updateBytes = toUint8Array(rawPayload);
  const byteSize = updateBytes ? updateBytes.byteLength : 0;
  const updatedAt =
    typeof record === 'object' && record !== null && Number.isFinite(record.updatedAt)
      ? Number(record.updatedAt)
      : null;

  let fileCount = 1;
  let wordCount = 0;
  let extractedTitle = null;
  let decodedOk = false;

  if (updateBytes && updateBytes.byteLength > 0) {
    const tempDoc = new Y.Doc();
    try {
      Y.applyUpdate(tempDoc, updateBytes);
      decodedOk = true;
      const mainText = tempDoc.getText('main.tex').toString();
      extractedTitle = extractLatexTitle(mainText);
      wordCount += countLatexWords(mainText).words;

      const filesMap = tempDoc.getMap('files');
      filesMap.forEach((entry, name) => {
        if (!entry || name === 'main.tex') return;
        fileCount += 1;
        if (entry.type !== 'binary' && /\.tex$/i.test(name)) {
          const auxYText = tempDoc.getText(`${FILE_TEXT_PREFIX}${name}`);
          const auxText =
            entry.ytextBacked || auxYText.length > 0
              ? auxYText.toString()
              : typeof entry.content === 'string'
                ? entry.content
                : '';
          if (auxText) {
            wordCount += countLatexWords(auxText).words;
          }
        }
      });
    } catch {
      // Gracefully tolerate unreadable or partial binary updates
    } finally {
      tempDoc.destroy();
    }
  }

  return {
    exists: true,
    decodedOk,
    byteSize,
    updatedAt,
    fileCount,
    wordCount,
    extractedTitle,
    snapshotCount,
  };
}

/**
 * Synchronizes `weblatex:projects-v1` with persisted IndexedDB rooms and snapshots:
 * merges orphan IndexedDB rooms, refreshes `byteSize`, `fileCount`, `wordCount`, and
 * `snapshotCount`, auto-populates `title` from `\title{...}` only when still generic,
 * recalculates `progressScore`, saves, and returns the sorted projects array.
 *
 * @param {{
 *   storage?: Storage | null,
 *   indexedDB?: IDBFactory | null,
 *   dbName?: string,
 *   storeName?: string,
 *   snapshotsDbName?: string,
 *   snapshotsStoreName?: string
 * }} [options]
 * @returns {Promise<ProjectRecord[]>}
 */
export async function syncProjectsWithIndexedDb(options = {}) {
  const now = Date.now();
  const storage = options.storage;
  const existingProjects = loadProjects(storage);

  /** @type {Map<string, ProjectRecord>} */
  const byRoomId = new Map();
  for (const proj of existingProjects) {
    byRoomId.set(proj.roomId, proj);
  }

  const persistedIds = await listPersistedRoomIds({
    indexedDB: options.indexedDB,
    dbName: options.dbName,
    storeName: options.storeName,
  }).catch(() => []);

  for (const rawId of persistedIds) {
    const cleanId = sanitizeRoomId(rawId);
    if (cleanId && !byRoomId.has(cleanId)) {
      const orphan = normalizeProjectRecord(
        {
          roomId: cleanId,
          title: `#${cleanId}`,
          createdAt: now,
          updatedAt: now,
          lastVisited: now,
        },
        now
      );
      if (orphan) {
        byRoomId.set(cleanId, orphan);
      }
    }
  }

  const roomIds = Array.from(byRoomId.keys());
  const inspectedList = await Promise.all(
    roomIds.map((id) =>
      inspectPersistedRoomStats(id, {
        indexedDB: options.indexedDB,
        dbName: options.dbName,
        storeName: options.storeName,
        snapshotsDbName: options.snapshotsDbName,
        snapshotsStoreName: options.snapshotsStoreName,
      })
    )
  );

  /** @type {ProjectRecord[]} */
  const synced = [];
  for (let i = 0; i < roomIds.length; i++) {
    const id = roomIds[i];
    const base = byRoomId.get(id);
    const stats = inspectedList[i];
    if (!base) continue;

    const nextTitle =
      stats.extractedTitle && isGenericProjectTitle(base.title, id)
        ? stats.extractedTitle
        : base.title;

    const nextUpdatedAt =
      stats.updatedAt !== null ? Math.max(base.updatedAt, stats.updatedAt) : base.updatedAt;
    const nextCreatedAt =
      stats.updatedAt !== null ? Math.min(base.createdAt, stats.updatedAt) : base.createdAt;

    const merged = normalizeProjectRecord(
      {
        ...base,
        title: nextTitle,
        createdAt: nextCreatedAt,
        updatedAt: nextUpdatedAt,
        fileCount: stats.exists && stats.decodedOk ? stats.fileCount : base.fileCount,
        wordCount: stats.exists && stats.decodedOk ? stats.wordCount : base.wordCount,
        byteSize: stats.exists ? stats.byteSize : base.byteSize,
        snapshotCount: Math.max(base.snapshotCount || 0, stats.snapshotCount || 0),
      },
      now
    );

    if (merged) {
      synced.push(merged);
    }
  }

  return saveProjects(synced, storage);
}

/**
 * Filters and sorts Dashboard Library projects across tabs (`projects`, `recent`, `favorites`),
 * search query (`title`, `roomId`, `templateName`), and sort mode (`recent`, `name`, `size`, `progress`).
 *
 * @param {Array<Partial<ProjectRecord>>} projects
 * @param {{
 *   tab?: 'projects' | 'all' | 'recent' | 'favorites' | string,
 *   query?: string,
 *   sortBy?: 'recent' | 'name' | 'size' | 'progress' | string
 * }} [options]
 * @returns {ProjectRecord[]}
 */
export function filterLibraryProjects(
  projects,
  { tab = 'projects', query = '', sortBy = 'recent' } = {}
) {
  const now = Date.now();
  const normalized = Array.isArray(projects)
    ? projects.map((p) => normalizeProjectRecord(p, now)).filter(Boolean)
    : [];

  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  let filtered = normalized;

  if (q) {
    filtered = filtered.filter((p) => {
      const haystack = `${p.title} ${p.roomId} #${p.roomId} ${p.templateName || ''}`.toLowerCase();
      return haystack.includes(q);
    });
  }

  const cleanTab = String(tab || 'projects').toLowerCase();
  if (cleanTab === 'favorites' || cleanTab === 'library-favorites') {
    filtered = filtered.filter((p) => p.favorite === true);
  }

  if (cleanTab === 'recent' || cleanTab === 'library-recent') {
    return [...filtered].sort((a, b) => b.lastVisited - a.lastVisited).slice(0, 15);
  }

  const cleanSort = String(sortBy || 'recent').toLowerCase();
  return [...filtered].sort((a, b) => {
    if (cleanSort === 'name') {
      const cmp = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      return cmp !== 0 ? cmp : b.lastVisited - a.lastVisited;
    }
    if (cleanSort === 'size') {
      if (b.byteSize !== a.byteSize) return b.byteSize - a.byteSize;
      if (b.wordCount !== a.wordCount) return b.wordCount - a.wordCount;
      return b.lastVisited - a.lastVisited;
    }
    if (cleanSort === 'progress') {
      if (b.progressScore !== a.progressScore) return b.progressScore - a.progressScore;
      return b.lastVisited - a.lastVisited;
    }
    // Default: 'recent'
    if (b.lastVisited !== a.lastVisited) return b.lastVisited - a.lastVisited;
    return b.updatedAt - a.updatedAt;
  });
}

/**
 * Returns up to `limit` projects for the **Jump Back ("Últimos proyectos avanzados")** view,
 * sorted primarily by `progressScore` descending (surfacing manuscripts with real prose,
 * multiple files, snapshots, and recent edits ahead of empty drafts).
 *
 * @param {Array<Partial<ProjectRecord>>} projects
 * @param {number} [limit=3]
 * @returns {ProjectRecord[]}
 */
export function getJumpBackProjects(projects, limit = 3) {
  const maxItems = Math.max(0, Math.floor(Number(limit) || 0));
  if (maxItems === 0 || !Array.isArray(projects) || projects.length === 0) {
    return [];
  }

  const now = Date.now();
  const normalized = projects.map((p) => normalizeProjectRecord(p, now)).filter(Boolean);

  return normalized
    .sort((a, b) => {
      if (b.progressScore !== a.progressScore) {
        return b.progressScore - a.progressScore;
      }
      if (b.lastVisited !== a.lastVisited) {
        return b.lastVisited - a.lastVisited;
      }
      return b.updatedAt - a.updatedAt;
    })
    .slice(0, maxItems);
}

/**
 * Estimates the exact byte footprint of a single snapshot array record stored in `web-latex-snapshots`.
 *
 * @param {unknown} snapshotArray
 * @returns {{ count: number, bytes: number }}
 */
function measureSnapshotRecordBytes(snapshotArray) {
  if (!Array.isArray(snapshotArray)) {
    return { count: 0, bytes: 0 };
  }
  let count = 0;
  let bytes = 0;
  for (const snap of snapshotArray) {
    if (!snap || typeof snap !== 'object') continue;
    count += 1;
    if (typeof snap.id === 'string') bytes += textEncoder.encode(snap.id).byteLength;
    if (typeof snap.label === 'string') bytes += textEncoder.encode(snap.label).byteLength;
    const files = snap.files && typeof snap.files === 'object' ? snap.files : {};
    for (const [name, entry] of Object.entries(files)) {
      bytes += textEncoder.encode(name).byteLength;
      if (!entry) continue;
      if (typeof entry === 'string') {
        bytes += textEncoder.encode(entry).byteLength;
      } else if (entry.type === 'binary') {
        const bin = toUint8Array(entry.content);
        if (bin) bytes += bin.byteLength;
      } else if (typeof entry.content === 'string') {
        bytes += textEncoder.encode(entry.content).byteLength;
      }
    }
  }
  return { count, bytes };
}

/**
 * Calculates the user's exact local storage footprint across:
 * - `web-latex-rooms` IndexedDB (`roomsBytes`, `roomsCount`)
 * - `web-latex-snapshots` IndexedDB (`snapshotsBytes`, `snapshotsCount`)
 * - `web-latex-texmf-cache` IndexedDB (`pkgCacheBytes`, `pkgCacheCount`)
 * - `weblatex:*` keys in `localStorage` (`localStorageBytes`)
 * Plus `navigator.storage.estimate()` quota telemetry when supported by the browser.
 *
 * @param {{
 *   indexedDB?: IDBFactory | null,
 *   storage?: Storage | null,
 *   navigator?: { storage?: { estimate?: () => Promise<{ usage?: number, quota?: number }> } } | null
 * }} [options]
 * @returns {Promise<{
 *   totalBytes: number,
 *   softCapBytes: number,
 *   usagePercent: number,
 *   browserQuotaBytes: number | null,
 *   breakdown: {
 *     roomsBytes: number,
 *     roomsCount: number,
 *     snapshotsBytes: number,
 *     snapshotsCount: number,
 *     pkgCacheBytes: number,
 *     pkgCacheCount: number,
 *     localStorageBytes: number
 *   },
 *   browserEstimate: { usageBytes: number, quotaBytes: number } | null
 * }>}
 */
export async function calculateUserStorageUsage(options = {}) {
  const idbFactory = resolveIdbFactory(options.indexedDB);
  const storage = resolveStorage(options.storage);

  let roomsBytes = 0;
  let roomsCount = 0;
  let snapshotsBytes = 0;
  let snapshotsCount = 0;
  let pkgCacheBytes = 0;
  let pkgCacheCount = 0;
  let localStorageBytes = 0;

  if (idbFactory) {
    // 1. Measure web-latex-rooms
    /** @type {IDBDatabase | null} */
    let roomsDb = null;
    try {
      roomsDb = await openIdbDatabase(idbFactory, DEFAULT_DB_NAME, DEFAULT_STORE_NAME);
      const keys = await idbGetAllKeys(roomsDb, DEFAULT_STORE_NAME);
      roomsCount = keys.length;
      const records = await Promise.all(
        keys.map((k) => idbGet(roomsDb, DEFAULT_STORE_NAME, k).catch(() => undefined))
      );
      for (const rec of records) {
        if (!rec) continue;
        const raw = typeof rec === 'object' && 'update' in rec ? rec.update : rec;
        const bin = toUint8Array(raw);
        if (bin) {
          roomsBytes += bin.byteLength;
        }
      }
    } catch {
      // Ignore IndexedDB read failures
    } finally {
      closeDbQuietly(roomsDb);
    }

    // 2. Measure web-latex-snapshots
    /** @type {IDBDatabase | null} */
    let snapsDb = null;
    try {
      snapsDb = await openIdbDatabase(idbFactory, SNAPSHOTS_DB_NAME, SNAPSHOTS_STORE_NAME);
      const keys = await idbGetAllKeys(snapsDb, SNAPSHOTS_STORE_NAME);
      const records = await Promise.all(
        keys.map((k) => idbGet(snapsDb, SNAPSHOTS_STORE_NAME, k).catch(() => undefined))
      );
      for (const rec of records) {
        const measured = measureSnapshotRecordBytes(rec);
        snapshotsCount += measured.count;
        snapshotsBytes += measured.bytes;
      }
    } catch {
      // Ignore IndexedDB read failures
    } finally {
      closeDbQuietly(snapsDb);
    }

    // 3. Measure TeX package cache count + exact byte size
    try {
      const pkgStats = await getPackageCacheStats({ indexedDB: idbFactory });
      pkgCacheCount = Number(pkgStats?.count) || 0;
    } catch {
      pkgCacheCount = 0;
    }

    /** @type {IDBDatabase | null} */
    let pkgDb = null;
    try {
      pkgDb = await openIdbDatabase(idbFactory, TEXMF_CACHE_DB, TEXMF_CACHE_STORE);
      const keys = await idbGetAllKeys(pkgDb, TEXMF_CACHE_STORE);
      const records = await Promise.all(
        keys.map((k) => idbGet(pkgDb, TEXMF_CACHE_STORE, k).catch(() => undefined))
      );
      for (const rec of records) {
        if (!rec || typeof rec !== 'object') continue;
        const bin = toUint8Array(rec.bytes);
        if (bin) {
          pkgCacheBytes += bin.byteLength;
        } else if (typeof rec.text === 'string') {
          pkgCacheBytes += textEncoder.encode(rec.text).byteLength;
        }
      }
    } catch {
      // Ignore IndexedDB read failures
    } finally {
      closeDbQuietly(pkgDb);
    }
  }

  // 4. Sum UTF-8 bytes of `weblatex:` keys in localStorage
  if (storage) {
    try {
      if (typeof storage.length === 'number' && typeof storage.key === 'function') {
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i);
          if (typeof key === 'string' && key.startsWith('weblatex:')) {
            const val = storage.getItem(key) || '';
            localStorageBytes +=
              textEncoder.encode(key).byteLength + textEncoder.encode(val).byteLength;
          }
        }
      } else {
        for (const [key, val] of Object.entries(storage)) {
          if (key.startsWith('weblatex:') && typeof val === 'string') {
            localStorageBytes +=
              textEncoder.encode(key).byteLength + textEncoder.encode(val).byteLength;
          }
        }
      }
    } catch {
      // Ignore restricted storage enumeration errors
    }
  }

  const totalBytes = roomsBytes + snapshotsBytes + pkgCacheBytes + localStorageBytes;
  const usagePercent =
    Math.round(Math.min(100, (totalBytes / LOCAL_STORAGE_SOFT_CAP_BYTES) * 100) * 100) / 100;

  // 5. Check navigator.storage.estimate() safely when available
  /** @type {{ usageBytes: number, quotaBytes: number } | null} */
  let browserEstimate = null;
  const nav =
    options.navigator !== undefined
      ? options.navigator
      : typeof navigator !== 'undefined'
        ? navigator
        : null;
  if (nav?.storage && typeof nav.storage.estimate === 'function') {
    try {
      const est = await nav.storage.estimate();
      if (est && (Number.isFinite(est.usage) || Number.isFinite(est.quota))) {
        browserEstimate = {
          usageBytes: Number.isFinite(est.usage) ? Number(est.usage) : 0,
          quotaBytes: Number.isFinite(est.quota) ? Number(est.quota) : 0,
        };
      }
    } catch {
      browserEstimate = null;
    }
  }

  return {
    totalBytes,
    softCapBytes: LOCAL_STORAGE_SOFT_CAP_BYTES,
    usagePercent,
    browserQuotaBytes: browserEstimate ? browserEstimate.quotaBytes : null,
    breakdown: {
      roomsBytes,
      roomsCount,
      snapshotsBytes,
      snapshotsCount,
      pkgCacheBytes,
      pkgCacheCount,
      localStorageBytes,
    },
    browserEstimate,
  };
}

/**
 * Returns the local Guest profile and online/relay status for the Dashboard header & sidebar.
 *
 * @param {{
 *   storage?: Storage | null,
 *   online?: boolean,
 *   navigator?: { onLine?: boolean } | null
 * }} [options]
 * @returns {{
 *   authenticated: false,
 *   role: 'Guest',
 *   badge: 'GUEST',
 *   displayName: string,
 *   color: string,
 *   online: boolean,
 *   connectionLabel: string,
 *   authNote: string
 * }}
 */
export function getGuestProfile(options = {}) {
  const storage = options.storage;
  const storedName = readStorageKey(storage, USER_NAME_KEY);
  const storedColor = readStorageKey(storage, USER_COLOR_KEY);

  let prefsName = null;
  let prefsColor = null;
  if (!storedName || !storedColor) {
    const rawCollabPrefs = readStorageKey(storage, COLLAB_USER_PREFS_KEY);
    if (rawCollabPrefs) {
      try {
        const parsed = JSON.parse(rawCollabPrefs);
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.name === 'string' && parsed.name.trim()) {
            prefsName = parsed.name.trim();
          }
          if (typeof parsed.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.color.trim())) {
            prefsColor = parsed.color.trim();
          }
        }
      } catch {
        // Ignore invalid prefs JSON
      }
    }
  }

  const displayName =
    (typeof storedName === 'string' && storedName.trim().slice(0, 32)) ||
    prefsName ||
    DEFAULT_GUEST_NAME;

  const color =
    typeof storedColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(storedColor.trim())
      ? storedColor.trim()
      : prefsColor || DEFAULT_GUEST_COLOR;

  let online = true;
  if (typeof options.online === 'boolean') {
    online = options.online;
  } else {
    const nav =
      options.navigator !== undefined
        ? options.navigator
        : typeof navigator !== 'undefined'
          ? navigator
          : null;
    online = nav ? nav.onLine !== false : true;
  }

  return {
    authenticated: false,
    role: 'Guest',
    badge: 'GUEST',
    displayName,
    color,
    online,
    connectionLabel: online
      ? 'Guest · Local-First (Relay Ready)'
      : 'Guest · Offline Mode (Local Only)',
    authNote:
      'No account required — signed in locally as Guest. Cloud accounts are not enabled yet.',
  };
}
