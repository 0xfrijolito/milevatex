/**
 * Phase 2 Dynamic TeX Package CDN Resolver with TeX Live `ls-R` index parsing
 * and persistent IndexedDB caching (`web-latex-texmf-cache`).
 *
 * Safe to import from main-thread UI (Settings cache controls), Web Workers
 * (`src/worker.js`), and Node unit tests.
 */

import {
  resolveIdbFactory,
  openIdbDatabase,
  closeDbQuietly,
  idbGet,
  idbPut,
  idbClear,
  idbGetAllKeys,
} from './idb-utils.js';

export const TEXMF_CACHE_DB = 'web-latex-texmf-cache';
export const TEXMF_CACHE_STORE = 'packages';

const META_KEY_PREFIX = '__meta__:';
const CDN_KEY_SEPARATOR = '::';
const TEXMF_TOP_DIRS_RE = /^(?:tex|fonts|bibtex|makeindex|metafont|dvips|web2c)\//i;
const LOW_PRIORITY_DIRS_RE = /^(?:doc|source)\//i;

/**
 * Build a CDN-scoped IndexedDB cache key for a TeX package filename so switching
 * CDN URLs never serves stale files cached from a different CDN origin/path.
 *
 * @param {string} normalizedBase
 * @param {string} safePkg
 * @returns {string}
 */
function buildScopedCacheKey(normalizedBase, safePkg) {
  return normalizedBase ? `${normalizedBase}${CDN_KEY_SEPARATOR}${safePkg}` : safePkg;
}

/**
 * Extract the clean package filename from a CDN-scoped (or legacy unscoped) cache key.
 * Uses `lastIndexOf` so IPv6 literals (e.g. `http://[::1]:8080/...`) are handled safely.
 *
 * @param {string} cacheKey
 * @returns {string}
 */
function extractPackageNameFromCacheKey(cacheKey) {
  const sepIdx = cacheKey.lastIndexOf(CDN_KEY_SEPARATOR);
  if (sepIdx !== -1) {
    return cacheKey.slice(sepIdx + CDN_KEY_SEPARATOR.length);
  }
  return cacheKey;
}

/**
 * Extract a valid `Uint8Array` from a stored IndexedDB payload.
 *
 * @param {unknown} raw
 * @returns {Uint8Array | null}
 */
function toUint8Array(raw) {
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
 * Sanitize a requested TeX package filename or relative path.
 * Rejects path traversal (`..`), null bytes, control chars, URLs, and internal metadata keys.
 *
 * @param {string} rawFilename
 * @returns {string | null}
 */
function sanitizePkgFilename(rawFilename) {
  if (typeof rawFilename !== 'string') return null;
  const trimmed = rawFilename.trim();
  if (!trimmed || trimmed.length > 256) return null;
  if (/[\0\r\n]/.test(trimmed)) return null;
  if (/^[a-zA-Z]+:/.test(trimmed)) return null;
  if (trimmed.startsWith(META_KEY_PREFIX)) return null;

  const normalized = trimmed.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
  if (!normalized) return null;

  const parts = normalized.split('/').filter((segment) => segment && segment !== '.');
  if (parts.length === 0 || parts.some((segment) => segment === '..')) {
    return null;
  }
  const safe = parts.join('/');
  if (safe.startsWith(META_KEY_PREFIX)) return null;
  return safe;
}

/**
 * Normalize a CDN base URL to a valid `http(s)://` URL ending in `/`.
 * Returns `''` when unconfigured or invalid.
 *
 * @param {string} [rawUrl]
 * @returns {string}
 */
function normalizeCdnBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.href.endsWith('/') ? parsed.href : `${parsed.href}/`;
  } catch {
    return '';
  }
}

/**
 * Compute a safe relative directory under `/texmf/texmf-dist/` for a resolved package path.
 *
 * @param {string} relPath
 * @param {boolean} fromLsR
 * @returns {string}
 */
function deriveRelDir(relPath, fromLsR) {
  const lastSlash = relPath.lastIndexOf('/');
  if (fromLsR) {
    return lastSlash > 0 ? relPath.slice(0, lastSlash) : 'tex/latex';
  }
  if (lastSlash > 0) {
    const parent = relPath.slice(0, lastSlash);
    return TEXMF_TOP_DIRS_RE.test(relPath) ? parent : `tex/latex/${parent}`;
  }
  return 'tex/latex';
}

/**
 * Parse a standard TeX Live `ls-R` filename database into a `Map<filename, relativePath>`.
 * Example:
 *   `./tex/latex/siunitx:`
 *   `siunitx.sty`
 *   => `map.get('siunitx.sty') === 'tex/latex/siunitx/siunitx.sty'`
 *
 * @param {string} lsRText
 * @returns {Map<string, string>}
 */
export function parseLsRIndex(lsRText) {
  /** @type {Map<string, string>} */
  const index = new Map();
  if (typeof lsRText !== 'string' || !lsRText) {
    return index;
  }

  /** @type {string | null} */
  let currentDir = null;
  const lines = lsRText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      currentDir = null;
      continue;
    }
    if (line.startsWith('%')) {
      continue;
    }

    if (line.endsWith(':')) {
      const rawDir = line.slice(0, -1).replace(/\\/g, '/').trim();
      const parts = rawDir.split('/').filter((s) => s && s !== '.');
      if (parts.some((s) => s === '..')) {
        currentDir = null;
        continue;
      }
      currentDir = parts.join('/');
      continue;
    }

    if (currentDir === null) continue;
    if (line === '.' || line === '..' || line.includes('/') || line.includes('\\')) {
      continue;
    }

    const relPath = currentDir ? `${currentDir}/${line}` : line;
    const existing = index.get(line);
    if (!existing) {
      index.set(line, relPath);
    } else if (LOW_PRIORITY_DIRS_RE.test(existing) && !LOW_PRIORITY_DIRS_RE.test(relPath)) {
      // Prefer runtime tex/fonts paths over doc/source duplicates
      index.set(line, relPath);
    }
  }

  return index;
}

/**
 * Inspect the local IndexedDB TeX package cache.
 * Never throws; returns `{ count: 0, packages: [] }` when unavailable.
 *
 * @param {{ indexedDB?: IDBFactory | null }} [options]
 * @returns {Promise<{ count: number, packages: string[] }>}
 */
export async function getPackageCacheStats({ indexedDB } = {}) {
  const idbFactory = resolveIdbFactory(indexedDB);
  if (!idbFactory) {
    return { count: 0, packages: [] };
  }

  /** @type {IDBDatabase | null} */
  let db = null;
  try {
    db = await openIdbDatabase(idbFactory, TEXMF_CACHE_DB, TEXMF_CACHE_STORE);
    const allKeys = await idbGetAllKeys(db, TEXMF_CACHE_STORE);
    const packages = Array.from(
      new Set(
        allKeys
          .filter((k) => !k.startsWith(META_KEY_PREFIX))
          .map(extractPackageNameFromCacheKey)
          .filter(Boolean)
      )
    ).sort();
    return { count: packages.length, packages };
  } catch {
    return { count: 0, packages: [] };
  } finally {
    closeDbQuietly(db);
  }
}

/**
 * Clear all cached TeX packages (and cached `ls-R` metadata) from IndexedDB.
 * Never throws; returns `false` when IndexedDB is unavailable or fails.
 *
 * @param {{ indexedDB?: IDBFactory | null }} [options]
 * @returns {Promise<boolean>}
 */
export async function clearPackageCache({ indexedDB } = {}) {
  const idbFactory = resolveIdbFactory(indexedDB);
  if (!idbFactory) {
    return false;
  }

  /** @type {IDBDatabase | null} */
  let db = null;
  try {
    db = await openIdbDatabase(idbFactory, TEXMF_CACHE_DB, TEXMF_CACHE_STORE);
    await idbClear(db, TEXMF_CACHE_STORE);
    return true;
  } catch {
    return false;
  } finally {
    closeDbQuietly(db);
  }
}

/**
 * Create a dynamic TeX package resolver backed by IndexedDB and an optional
 * HTTP(S) TeX Live CDN (`cdnBaseUrl`, e.g. Cloudflare R2 bucket with `ls-R`).
 *
 * @param {{
 *   cdnBaseUrl?: string,
 *   fetchFn?: typeof fetch,
 *   indexedDB?: IDBFactory | null
 * }} [options]
 * @returns {{
 *   cdnBaseUrl: string,
 *   resolve: (pkgFilename: string) => Promise<{ bytes: Uint8Array, relDir: string, cached: boolean } | null>
 * }}
 */
export function createPackageResolver({ cdnBaseUrl = '', fetchFn, indexedDB } = {}) {
  const normalizedBase = normalizeCdnBaseUrl(cdnBaseUrl);
  const fetchImpl =
    typeof fetchFn === 'function'
      ? fetchFn
      : typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null;
  const idbFactory = resolveIdbFactory(indexedDB);

  /** @type {Promise<Map<string, string>> | null} */
  let lsRPromise = null;

  async function readCacheRecord(key) {
    if (!idbFactory) return null;
    /** @type {IDBDatabase | null} */
    let db = null;
    try {
      db = await openIdbDatabase(idbFactory, TEXMF_CACHE_DB, TEXMF_CACHE_STORE);
      return await idbGet(db, TEXMF_CACHE_STORE, key);
    } catch {
      return null;
    } finally {
      closeDbQuietly(db);
    }
  }

  async function writeCacheRecord(key, value) {
    if (!idbFactory) return;
    /** @type {IDBDatabase | null} */
    let db = null;
    try {
      db = await openIdbDatabase(idbFactory, TEXMF_CACHE_DB, TEXMF_CACHE_STORE);
      await idbPut(db, TEXMF_CACHE_STORE, key, value);
    } catch {
      // Ignore quota/storage errors so CDN fetches still succeed
    } finally {
      closeDbQuietly(db);
    }
  }

  async function fetchStrictResponse(url) {
    if (!fetchImpl) return null;
    let response;
    try {
      response = await fetchImpl(url, { mode: 'cors', credentials: 'omit' });
    } catch {
      return null;
    }
    if (!response) return null;
    if (response.type === 'opaque') return null;
    if (response.ok === false) return null;
    if (response.status !== undefined && response.status !== 200) return null;
    const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) return null;
    return response;
  }

  async function loadLsRIndexOnce() {
    if (!normalizedBase) {
      return new Map();
    }
    if (lsRPromise) {
      return lsRPromise;
    }

    lsRPromise = (async () => {
      const metaKey = `${META_KEY_PREFIX}ls-R:${normalizedBase}`;
      const cachedMeta = await readCacheRecord(metaKey);
      if (cachedMeta && typeof cachedMeta.text === 'string' && cachedMeta.text.length > 0) {
        return parseLsRIndex(cachedMeta.text);
      }

      const lsRUrl = `${normalizedBase}ls-R`;
      const response = await fetchStrictResponse(lsRUrl);
      if (!response) {
        return new Map();
      }

      try {
        const text = await response.text();
        const parsed = parseLsRIndex(text);
        if (parsed.size > 0) {
          await writeCacheRecord(metaKey, { text, updatedAt: Date.now() });
        }
        return parsed;
      } catch {
        return new Map();
      }
    })();

    return lsRPromise;
  }

  return {
    cdnBaseUrl: normalizedBase,

    async resolve(pkgFilename) {
      try {
        const safePkg = sanitizePkgFilename(pkgFilename);
        if (!safePkg) {
          return null;
        }

        // 1. Check CDN-scoped IndexedDB cache first
        const cacheKey = buildScopedCacheKey(normalizedBase, safePkg);
        const cached = await readCacheRecord(cacheKey);
        if (cached && typeof cached === 'object') {
          const bytes = toUint8Array(cached.bytes);
          if (bytes) {
            const relDir =
              typeof cached.relDir === 'string' && cached.relDir
                ? cached.relDir
                : deriveRelDir(safePkg, false);
            return { bytes, relDir, cached: true };
          }
        }

        // 2. Require a valid http(s):// CDN base URL for network fetches
        if (!normalizedBase || !fetchImpl) {
          return null;
        }

        // 3. Load ls-R once (memory + IndexedDB cached; gracefully skips if 404)
        const lsRIndex = await loadLsRIndexOnce();

        let lsRPath = lsRIndex.get(safePkg) || null;
        if (!lsRPath && safePkg.includes('/')) {
          const base = safePkg.slice(safePkg.lastIndexOf('/') + 1);
          lsRPath = lsRIndex.get(base) || null;
        }

        const targetRelPath = lsRPath || safePkg;
        const targetUrl = `${normalizedBase}${targetRelPath}`;
        const relDir = deriveRelDir(targetRelPath, Boolean(lsRPath));

        // 4. Fetch package strictly (CORS, HTTP 200, non-opaque, non-HTML)
        const response = await fetchStrictResponse(targetUrl);
        if (!response) {
          return null;
        }

        const buf = await response.arrayBuffer();
        const bytes = new Uint8Array(buf);
        if (bytes.byteLength === 0) {
          return null;
        }

        // 5. Persist in CDN-scoped IndexedDB cache
        await writeCacheRecord(cacheKey, {
          bytes,
          relDir,
          cdnBaseUrl: normalizedBase,
          packageName: safePkg,
          updatedAt: Date.now(),
        });

        return { bytes, relDir, cached: false };
      } catch {
        return null;
      }
    },
  };
}
