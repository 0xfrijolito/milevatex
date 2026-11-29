/**
 * Isolated ES Module Web Worker for client-side WASM pdflatex compilation.
 * Powered by precompiled BusyTeX (busytex.wasm + busytex.js) and a local
 * self-contained TeX Live base bundle (texlive-basic.js + texlive-basic.data)
 * served exclusively from /wasm/* (zero external compilation or TeX Live servers).
 *
 * Message Protocol:
 *   Incoming:
 *     - { type: 'INIT', wasmBaseUrl?: string, texmfCdnUrl?: string }
 *     - { type: 'CLEAR_PKG_CACHE' }
 *     - {
 *         type: 'COMPILE',
 *         requestId: string,
 *         mainFile?: string,
 *         files: Record<string, { type: 'text' | 'binary', content: string | Uint8Array }>,
 *         draft?: boolean,
 *         allowPartialPdf?: boolean,
 *         synctex?: boolean,
 *         texmfCdnUrl?: string
 *       }
 *   Outgoing:
 *     - { type: 'STATUS', stage: 'loading' | 'ready' | 'compiling' | 'error', cached?: boolean, progress?: number, loadedBytes?: number, totalBytes?: number, message?: string }
 *     - {
 *         type: 'RESULT',
 *         requestId: string,
 *         ok: boolean,
 *         partialPdf: boolean,
 *         pdfBytes: Uint8Array | null,       // transferred via [pdfBytes.buffer] when non-null
 *         pageCount: number | null,
 *         synctex: { byFile: Record<string, Array<{ line: number, page: number }>>, byPage: Record<number, { file: string, line: number }> } | null,
 *         log: string,
 *         diagnostics: Array<{ severity: 'error' | 'warning' | 'info', file: string, line: number | null, message: string, raw?: string }>,
 *         durationMs: number,
 *         missingPackages: string[],
 *         errorType: null | 'USER_SYNTAX' | 'SYSTEM_WASM' | 'NETWORK'
 *       }
 */

import { normalizeWasmBaseUrl as normalizeWasmBaseUrlShared } from './wasm-utils.js';
import { parseSynctex } from './synctex.js';
import { createPackageResolver } from './package-resolver.js';

const PROJECT_DIR = '/project';
const DYNAMIC_PKG_ROOT = '/texmf/texmf-dist/tex/latex';
const PDFLATEX_FMT = '/texlive/texmf-dist/texmf-var/web2c/pdftex/pdflatex.fmt';
const BUSYTEX_MEM_HEADER_SIZE = 2 ** 26; // 64 MiB static data segment snapshot
const MAX_RERUN_PASSES = 3;
const PROGRESS_THROTTLE_MS = 100;

const FALLBACK_ASSET_BYTES = Object.freeze({
  texliveExtraTar: 1_355_306, // ~1.3 MB
  busytexWasm: 30_363_063, // ~29 MB
  texliveData: 104_576_512, // ~100 MB
});

const TEX_ENV = Object.freeze({
  TEXMFDIST: '/texlive/texmf-dist:/texmf/texmf-dist',
  TEXMFVAR: '/texlive/texmf-dist/texmf-var',
  TEXMFCNF: '/texlive/texmf-dist/web2c',
  TEXMFLOG: '/tmp/texmf.log',
  TEXFONTMAPS:
    '.:/texmf/texmf-dist/texmf-var/fonts/map//:/texlive/texmf-dist/texmf-var/fonts/map//:/texlive/texmf-dist/fonts/map//',
  FONTCONFIG_PATH: '/texlive',
});

const WASM_ASSETS = Object.freeze({
  busytexJs: 'busytex.js',
  busytexWasm: 'busytex.wasm',
  texliveJs: 'texlive-basic.js',
  texliveData: 'texlive-basic.data',
  texliveExtraTar: 'texlive-extra.tar.gz',
});

/**
 * Cached dynamic TeX package CDN resolver state inside the worker.
 */
let configuredTexmfCdnUrl = '';
/** @type {ReturnType<typeof createPackageResolver> | null} */
let cachedPackageResolver = null;
let cachedPackageResolverUrl = '';

/**
 * Clear the worker's in-memory dynamic TeX package resolver instance so cached
 * `ls-R` index promises are discarded when the user clears the package cache.
 */
export function resetPackageResolverCache() {
  cachedPackageResolver = null;
  cachedPackageResolverUrl = '';
}

/**
 * Retrieve (or lazily build) a `createPackageResolver` for the active `texmfCdnUrl`.
 * Returns `null` when no CDN URL is configured.
 *
 * @param {string} [overrideUrl]
 * @returns {ReturnType<typeof createPackageResolver> | null}
 */
function getActivePackageResolver(overrideUrl) {
  const url = typeof overrideUrl === 'string' ? overrideUrl.trim() : configuredTexmfCdnUrl;
  if (!url) return null;
  if (cachedPackageResolver && cachedPackageResolverUrl === url) {
    return cachedPackageResolver;
  }
  cachedPackageResolver = createPackageResolver({ cdnBaseUrl: url });
  cachedPackageResolverUrl = url;
  return cachedPackageResolver;
}

/**
 * Phase 2 Architectural Hook: Dynamic TeX Package CDN Resolution.
 *
 * When MEMFS/pdflatex encounters ENOENT for a missing `.sty`/`.cls`/TeX asset
 * (not satisfied by any directory in TEXMFDIST), compilation routes missing
 * package lookups through this resolver.
 *
 * When `texmfCdnUrl` is configured (or a `packageResolver` is supplied on `context`),
 * resolves via Cloudflare R2 / TeX Live `ls-R` index + IndexedDB cache and returns
 * the file bytes (`Uint8Array`) so the worker can mount it into `/texmf/texmf-dist/`
 * and retry compilation transparently. Falls back cleanly to recording the missing
 * package and returning `null` when unconfigured or not found.
 *
 * @param {string} filename
 * @param {{
 *   missingPackages?: Set<string>,
 *   missingLookupPaths?: Set<string>,
 *   texmfCdnUrl?: string,
 *   packageResolver?: ReturnType<typeof createPackageResolver> | null,
 *   resolvedRelDir?: string,
 *   resolvedFromCache?: boolean
 * }} [context]
 * @returns {Promise<Uint8Array | null>}
 */
export async function resolveMissingPackageHook(filename, context) {
  const resolver =
    context && 'packageResolver' in context
      ? context.packageResolver
      : getActivePackageResolver(context?.texmfCdnUrl);

  if (filename && resolver && typeof resolver.resolve === 'function') {
    try {
      const resolved = await resolver.resolve(filename);
      if (resolved && resolved.bytes instanceof Uint8Array && resolved.bytes.byteLength > 0) {
        if (context && typeof context === 'object') {
          context.resolvedRelDir = resolved.relDir || 'tex/latex';
          context.resolvedFromCache = Boolean(resolved.cached);
        }
        return resolved.bytes;
      }
    } catch {
      // Fall through to missing-package recording
    }
  }

  if (filename && context?.missingPackages) {
    context.missingPackages.add(filename);
  }
  return null;
}

/**
 * Resolve the base URL for `/wasm/*` assets so it works in Vite dev (`/src/worker.js`),
 * Vite production build (`/assets/worker-*.js`), Node fixture tests, and sub-path deployments.
 *
 * @param {string} [wasmBaseUrl]
 * @returns {string}
 */
function normalizeWasmBaseUrl(wasmBaseUrl) {
  const workerLoc =
    typeof self !== 'undefined' && self.location?.href ? self.location.href : 'http://localhost/';
  return normalizeWasmBaseUrlShared(wasmBaseUrl, workerLoc);
}

/**
 * Determine whether `url` is cross-origin relative to the worker's current origin.
 *
 * @param {string} url
 * @returns {boolean}
 */
function isCrossOriginUrl(url) {
  try {
    if (typeof self === 'undefined' || !self.location?.origin || self.location.origin === 'null') {
      return false;
    }
    return new URL(url, self.location.href).origin !== self.location.origin;
  } catch {
    return false;
  }
}

/**
 * Check whether the core WASM/data assets are already present in CacheStorage
 * (populated by `public/sw.js`). Uses `{ ignoreVary: true }` so cross-origin
 * CDN responses with `Vary: Origin` still match reliably.
 *
 * @param {string[]} urls
 * @returns {Promise<boolean>}
 */
async function areAssetsInCacheStorage(urls) {
  if (typeof self === 'undefined' || !('caches' in self)) {
    return false;
  }
  try {
    const matches = await Promise.all(urls.map((u) => self.caches.match(u, { ignoreVary: true })));
    return matches.every(Boolean);
  } catch {
    return false;
  }
}

/**
 * Fetch a required WASM asset and tag network/HTTP errors distinctly.
 * Explicitly requests CORS mode for cross-origin hosts (e.g. Cloudflare R2).
 *
 * @param {string} url
 * @returns {Promise<Response>}
 */
async function fetchAsset(url) {
  const doFetch = async (bypassCache = false) => {
    let response;
    try {
      const fetchOpts = isCrossOriginUrl(url)
        ? { mode: 'cors', credentials: 'omit', ...(bypassCache ? { cache: 'reload' } : {}) }
        : bypassCache
          ? { cache: 'reload' }
          : undefined;
      response = fetchOpts ? await fetch(url, fetchOpts) : await fetch(url);
    } catch (err) {
      const netErr = new Error(`Network error fetching ${url}: ${err?.message || err}`);
      netErr.errorType = 'NETWORK';
      throw netErr;
    }
    if (response.type === 'opaque') {
      const corsErr = new Error(
        `Opaque CORS response fetching ${url}. Ensure CORS headers are enabled on the WASM host.`
      );
      corsErr.errorType = 'NETWORK';
      throw corsErr;
    }
    if (!response.ok) {
      const httpErr = new Error(`Failed to fetch ${url} (HTTP ${response.status})`);
      httpErr.errorType = 'NETWORK';
      throw httpErr;
    }
    return response;
  };

  let response = await doFetch(false);
  let contentType = (response.headers.get('content-type') || '').toLowerCase();

  // If a stale Service Worker or HTTP cache returned an HTML SPA fallback, evict and retry once
  if (contentType.includes('text/html')) {
    if (typeof self !== 'undefined' && 'caches' in self) {
      try {
        const keys = await self.caches.keys();
        await Promise.all(
          keys.map(async (k) => {
            const c = await self.caches.open(k);
            await c.delete(url, { ignoreVary: true });
          })
        );
      } catch {
        // Ignore cache eviction errors
      }
    }
    response = await doFetch(true);
    contentType = (response.headers.get('content-type') || '').toLowerCase();
  }

  if (contentType.includes('text/html')) {
    const htmlErr = new Error(
      `WASM asset not found at ${url} (server returned HTML fallback). Place the 5 BusyTeX files in public/wasm/ or set VITE_WASM_BASE_URL in .env.local.`
    );
    htmlErr.errorType = 'NETWORK';
    throw htmlErr;
  }
  return response;
}

/**
 * Cached compiled engine state inside the worker.
 */
let configuredWasmBaseUrl = './wasm/';
let loadedFromCache = false;
/** @type {Promise<EngineState> | null} */
let initPromise = null;
/** @type {EngineState | null} */
let engineState = null;
/** @type {Promise<void>} */
let compileQueue = Promise.resolve();

/**
 * @typedef {object} TarFileEntry
 * @property {string} path
 * @property {Uint8Array} data
 *
 * @typedef {object} EngineState
 * @property {any} Module
 * @property {Uint8Array} memHeader
 * @property {boolean} cached
 */

/**
 * Read a `Response` body into a tightly-sized `Uint8Array` while reporting incremental
 * byte progress via `response.body.getReader()` when available (falling back cleanly to
 * `.arrayBuffer()` if `body` is absent). Pre-allocates when `Content-Length` is known
 * to avoid double-buffering large WASM/data payloads, spilling safely to chunks if
 * decoded bytes exceed `Content-Length`.
 *
 * @param {Response} response
 * @param {(loaded: number, contentLength: number | null, done: boolean) => void} [onProgress]
 * @returns {Promise<Uint8Array>}
 */
async function readResponseBytesWithProgress(response, onProgress) {
  const rawLength = response.headers?.get?.('content-length');
  const parsedLength = rawLength ? Number.parseInt(rawLength, 10) : NaN;
  const contentLength = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : null;

  if (!response.body || typeof response.body.getReader !== 'function') {
    const buf = await response.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (typeof onProgress === 'function') {
      onProgress(bytes.byteLength, bytes.byteLength, true);
    }
    return bytes;
  }

  const reader = response.body.getReader();
  /** @type {Uint8Array | null} */
  let prealloc = contentLength !== null ? new Uint8Array(contentLength) : null;
  /** @type {Uint8Array[]} */
  let chunks = [];
  let received = 0;

  if (typeof onProgress === 'function') {
    onProgress(0, contentLength, false);
  }

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (prealloc !== null) {
        if (received + value.byteLength <= prealloc.byteLength) {
          prealloc.set(value, received);
        } else {
          // Response expanded beyond Content-Length (e.g. compressed transfer); spill to chunks
          chunks = received > 0 ? [prealloc.slice(0, received), value] : [value];
          prealloc = null;
        }
      } else {
        chunks.push(value);
      }

      received += value.byteLength;
      if (typeof onProgress === 'function') {
        onProgress(received, contentLength, false);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors
    }
  }

  let result;
  if (prealloc !== null) {
    result = received === prealloc.byteLength ? prealloc : prealloc.slice(0, received);
    prealloc = null;
  } else if (chunks.length === 1) {
    result = chunks[0];
    chunks.length = 0;
  } else {
    result = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    chunks.length = 0;
  }

  if (typeof onProgress === 'function') {
    onProgress(result.byteLength, result.byteLength, true);
  }
  return result;
}

/**
 * Decompress a gzip-compressed buffer if gzip magic bytes (0x1f 0x8b) are present.
 * Transparently passes through already-decompressed tar bytes (e.g. if an HTTP server
 * served the asset with `Content-Encoding: gzip`).
 *
 * @param {ArrayBuffer | Uint8Array} buffer
 * @returns {Promise<Uint8Array>}
 */
async function decompressGzipIfNeeded(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream !== 'function') {
      const err = new Error('Browser does not support DecompressionStream("gzip") for TeX Live extra packages.');
      err.errorType = 'SYSTEM_WASM';
      throw err;
    }
    const stream = new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'));
    const decompressed = await new Response(stream).arrayBuffer();
    return new Uint8Array(decompressed);
  }
  return bytes;
}

/**
 * Parse a POSIX ustar tar archive into relative path + Uint8Array byte views.
 *
 * @param {Uint8Array} tarBytes
 * @returns {TarFileEntry[]}
 */
function parseUstarTar(tarBytes) {
  /** @type {TarFileEntry[]} */
  const entries = [];
  const decoder = new TextDecoder('utf-8');

  const readString = (start, length) => {
    let end = start;
    const limit = start + length;
    while (end < limit && tarBytes[end] !== 0) {
      end++;
    }
    return decoder.decode(tarBytes.subarray(start, end));
  };

  let offset = 0;
  const total = tarBytes.byteLength;

  while (offset + 512 <= total) {
    // End-of-archive marker is two consecutive 512-byte zero blocks
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (tarBytes[offset + i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const name = readString(offset, 100);
    const sizeOctal = readString(offset + 124, 12).trim();
    const typeFlag = tarBytes[offset + 156];
    const prefix = readString(offset + 345, 155);
    const size = sizeOctal ? Number.parseInt(sizeOctal, 8) : 0;

    if (!Number.isFinite(size) || size < 0) {
      break;
    }

    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > total) {
      break;
    }

    const isRegularFile = typeFlag === 0 || typeFlag === 0x30; // '\0' or '0'
    if (isRegularFile && name) {
      const rawPath = prefix ? `${prefix}/${name}` : name;
      const safeRel = sanitizeProjectPath(rawPath);
      if (safeRel) {
        entries.push({
          path: safeRel,
          data: tarBytes.subarray(dataStart, dataEnd),
        });
      }
    }

    const paddedSize = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedSize;
  }

  return entries;
}

/**
 * Unpack the local TeX Live extra overlay pack into `/texmf/texmf-dist`.
 *
 * @param {any} FS
 * @param {TarFileEntry[]} entries
 */
function mountTexliveExtraOverlay(FS, entries) {
  if (!Array.isArray(entries) || entries.length === 0) return;

  const baseRoot = '/texmf/texmf-dist';
  const createdDirs = new Set(['/', '/texmf', baseRoot]);
  mkdirRecursive(FS, baseRoot);

  const ensureDir = (dirPath) => {
    if (createdDirs.has(dirPath)) return;
    const parts = dirPath.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current += `/${part}`;
      if (!createdDirs.has(current)) {
        if (!FS.analyzePath(current).exists) {
          FS.mkdir(current);
        }
        createdDirs.add(current);
      }
    }
  };

  for (const entry of entries) {
    const fullPath = `${baseRoot}/${entry.path}`;
    const lastSlash = fullPath.lastIndexOf('/');
    if (lastSlash > 0) {
      ensureDir(fullPath.slice(0, lastSlash));
    }
    FS.writeFile(fullPath, entry.data);
  }
}

function postStatus(stage, extra = {}) {
  if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
    self.postMessage({
      type: 'STATUS',
      stage,
      ...extra,
    });
  }
}

/**
 * Instantiate a fresh BusyTeX Emscripten module from pre-fetched/compiled assets.
 *
 * @param {{ busytexFactory: Function, wasmModule: WebAssembly.Module, texliveJsSource: string, texliveDataBuffer: ArrayBuffer, texliveExtraEntries?: TarFileEntry[] }} bundle
 * @returns {Promise<{ Module: any, memHeader: Uint8Array }>}
 */
async function instantiateBusytexModule(bundle) {
  const { busytexFactory, wasmModule, texliveJsSource, texliveExtraEntries = [] } = bundle;
  let pendingDataBuffer = bundle.texliveDataBuffer;
  bundle.texliveDataBuffer = null;

  // Bind texlive-basic.js to a local package host instead of global BusytexPipeline,
  // and deliver the already-fetched ArrayBuffer via a lightweight XHR shim so all
  // caching goes cleanly through Service Worker CacheStorage (avoiding Emscripten's
  // chunked IndexedDB race on >64MB .data files).
  const resolvedBaseUrl = normalizeWasmBaseUrl(configuredWasmBaseUrl);
  const locateAssetUrl = (file) => new URL(file || WASM_ASSETS.texliveData, resolvedBaseUrl).href;

  const packageHost = {
    preRun: [],
    calledRun: false,
    locateFile: (file) => locateAssetUrl(file || WASM_ASSETS.texliveData),
  };

  class PreloadedDataXHR {
    open(_method, url) {
      this.url = url;
      this.responseURL = url;
    }
    send() {
      this.status = 200;
      this.statusText = 'OK';
      this.response = pendingDataBuffer;
      pendingDataBuffer = null;
      Promise.resolve().then(() => {
        try {
          if (typeof this.onload === 'function') {
            this.onload({});
          }
        } finally {
          this.response = null;
        }
      });
    }
  }

  const fakeLocation = { pathname: '/wasm/' };
  const silentConsole = {
    ...console,
    error: () => {},
  };

  const runDataPackageLoader = new Function(
    'BusytexPipeline',
    'XMLHttpRequest',
    'self',
    'window',
    'location',
    'process',
    'console',
    texliveJsSource
  );
  runDataPackageLoader(
    packageHost,
    PreloadedDataXHR,
    { indexedDB: undefined, location: fakeLocation },
    undefined,
    fakeLocation,
    undefined,
    silentConsole
  );

  const Module = {
    thisProgram: '/bin/busytex',
    noInitialRun: true,
    outputStdout: '',
    outputStderr: '',
    locateFile(path) {
      return locateAssetUrl(path);
    },
    preRun: [
      () => {
        Object.assign(Module.ENV, TEX_ENV);
        if (!Module.FS.analyzePath(PROJECT_DIR).exists) {
          Module.FS.mkdir(PROJECT_DIR);
        }
        if (!Module.FS.analyzePath('/texmf').exists) {
          Module.FS.mkdir('/texmf');
          Module.FS.mkdir('/texmf/texmf-dist');
          Module.FS.mkdir('/texmf/texmf-dist/tex');
          Module.FS.mkdir('/texmf/texmf-dist/tex/latex');
        }
        globalThis.LZ4 = Module.LZ4;
      },
      () => {
        Object.setPrototypeOf(packageHost, Module);
        for (const fn of packageHost.preRun) {
          fn();
        }
      },
    ],
    instantiateWasm(imports, successCallback) {
      WebAssembly.instantiate(wasmModule, imports)
        .then((instance) => successCallback(instance))
        .catch((err) => {
          throw new Error(`BusyTeX WebAssembly instantiation failed: ${err?.message || err}`);
        });
      return {};
    },
    print(text) {
      const line = arguments.length > 1 ? Array.prototype.slice.call(arguments).join(' ') : String(text ?? '');
      Module.outputStdout += `${line}\n`;
    },
    printErr(text) {
      const line = arguments.length > 1 ? Array.prototype.slice.call(arguments).join(' ') : String(text ?? '');
      Module.outputStderr += `${line}\n`;
    },
  };

  const initializedModule = await busytexFactory(Module);
  delete initializedModule.instantiateWasm;
  mountTexliveExtraOverlay(initializedModule.FS, texliveExtraEntries);
  installLatinModernFontMapFallbacks(initializedModule.FS);
  const memHeader = initializedModule.HEAPU8.slice(0, BUSYTEX_MEM_HEADER_SIZE);
  return { Module: initializedModule, memHeader };
}

/**
 * Augment `pdftex.map` in writable `/texmf` so EC (`T1`) and TC (`TS1`, e.g. `\textbullet`
 * used by `\begin{itemize}`) TFMs resolve directly to bundled Latin Modern Type1 `.pfb` fonts
 * instead of invoking `mktexpk` (which cannot fork in WASM).
 *
 * @param {any} FS
 */
function installLatinModernFontMapFallbacks(FS) {
  const baseMapPath = '/texlive/texmf-dist/texmf-var/fonts/map/pdftex/updmap/pdftex.map';
  const ecTfmDir = '/texlive/texmf-dist/fonts/tfm/jknappen/ec';
  if (!FS.analyzePath(baseMapPath).exists || !FS.analyzePath(ecTfmDir).exists) {
    return;
  }

  const baseMap = FS.readFile(baseMapPath, { encoding: 'utf8' });
  const lmEntries = new Map();
  const existingFonts = new Set();

  for (const rawLine of baseMap.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%')) continue;
    const spaceIdx = line.indexOf(' ');
    if (spaceIdx === -1) continue;
    const fontName = line.slice(0, spaceIdx);
    const rest = line.slice(spaceIdx + 1);
    existingFonts.add(fontName);
    if (fontName.startsWith('ec-lm') || fontName.startsWith('ts1-lm')) {
      lmEntries.set(fontName, rest);
    }
  }

  const familyMap = {
    rm: 'r',
    bx: 'bx',
    ti: 'ri',
    bi: 'bxi',
    sl: 'ro',
    bl: 'bxo',
    cc: 'csc',
    xc: 'csc',
    sc: 'csco',
    ss: 'ss',
    sx: 'ssbx',
    si: 'sso',
    so: 'ssbo',
    tt: 'tt',
    it: 'tti',
    st: 'tto',
    tc: 'tcsc',
    rb: 'b',
    dh: 'dunh',
  };

  const pickClosestSize = (prefix, lmFam, targetPt) => {
    const candidates = [5, 6, 7, 8, 9, 10, 12, 17];
    let bestRest = null;
    let bestDist = Infinity;
    for (const pt of candidates) {
      const rest = lmEntries.get(`${prefix}-lm${lmFam}${pt}`);
      if (rest) {
        const dist = Math.abs(pt - targetPt);
        if (dist < bestDist) {
          bestDist = dist;
          bestRest = rest;
        }
      }
    }
    return bestRest || lmEntries.get(`${prefix}-lmr10`) || null;
  };

  const extraLines = [];
  for (const file of FS.readdir(ecTfmDir)) {
    if (!file.endsWith('.tfm')) continue;
    const tfmName = file.slice(0, -4);
    if (existingFonts.has(tfmName)) continue;

    const match = tfmName.match(/^(ec|tc)([a-z]{2})(\d{4})$/);
    if (!match) continue;
    const [, enc, fam, sizeDigits] = match;
    const prefix = enc === 'tc' ? 'ts1' : 'ec';
    const lmFam = familyMap[fam] || 'r';
    const pt = Number.parseInt(sizeDigits, 10) / 100;
    const rest = pickClosestSize(prefix, lmFam, pt);
    if (rest) {
      extraLines.push(`${tfmName} ${rest}`);
    }
  }

  if (extraLines.length === 0) return;

  const outDir = '/texmf/texmf-dist/texmf-var/fonts/map/pdftex/updmap';
  mkdirRecursive(FS, outDir);
  FS.writeFile(`${outDir}/pdftex.map`, `${baseMap.trimEnd()}\n${extraLines.join('\n')}\n`);
  appendLsREntry(FS, 'texmf-var/fonts/map/pdftex/updmap', 'pdftex.map');
}

/**
 * Append a newly created file under `/texmf/texmf-dist/` to `/texmf/texmf-dist/ls-R`
 * if an `ls-R` index is present, so kpathsea resolves it without a full tree rescan.
 *
 * @param {any} FS
 * @param {string} relDir
 * @param {string} filename
 */
function appendLsREntry(FS, relDir, filename) {
  const lsrPath = '/texmf/texmf-dist/ls-R';
  if (!FS.analyzePath(lsrPath).exists) return;
  try {
    const existing = FS.readFile(lsrPath, { encoding: 'utf8' });
    const cleanDir = relDir.replace(/^\/+|\/+$/g, '');
    const sectionHeader = cleanDir ? `./${cleanDir}:` : './:';
    const addition = `\n${sectionHeader}\n${filename}\n`;
    FS.writeFile(lsrPath, `${existing.trimEnd()}\n${addition}`);
  } catch {
    // Ignore ls-R update errors
  }
}

/**
 * Load WASM assets from `/wasm/*` and initialize BusyTeX once per worker lifecycle.
 *
 * @param {string} [wasmBaseUrl]
 * @returns {Promise<EngineState>}
 */
async function ensureEngineInitialized(wasmBaseUrl) {
  if (engineState) {
    return engineState;
  }
  if (initPromise) {
    return initPromise;
  }

  const baseUrl = normalizeWasmBaseUrl(wasmBaseUrl || configuredWasmBaseUrl);
  configuredWasmBaseUrl = baseUrl;

  const assetUrls = {
    busytexJs: new URL(WASM_ASSETS.busytexJs, baseUrl).href,
    busytexWasm: new URL(WASM_ASSETS.busytexWasm, baseUrl).href,
    texliveJs: new URL(WASM_ASSETS.texliveJs, baseUrl).href,
    texliveData: new URL(WASM_ASSETS.texliveData, baseUrl).href,
    texliveExtraTar: new URL(WASM_ASSETS.texliveExtraTar, baseUrl).href,
  };

  initPromise = (async () => {
    const cachedBeforeFetch = await areAssetsInCacheStorage(Object.values(assetUrls));
    loadedFromCache = cachedBeforeFetch;

    const expectedSizes = {
      texliveExtraTar: FALLBACK_ASSET_BYTES.texliveExtraTar,
      busytexWasm: FALLBACK_ASSET_BYTES.busytexWasm,
      texliveData: FALLBACK_ASSET_BYTES.texliveData,
    };
    const loadedSizes = {
      texliveExtraTar: 0,
      busytexWasm: 0,
      texliveData: 0,
    };
    let lastEmitAt = 0;
    let lastEmittedProgress = -1;
    let lastEmittedLoaded = -1;

    const emitLoadingProgress = (force = false, overrideMessage = null) => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const loadedBytes =
        loadedSizes.texliveExtraTar + loadedSizes.busytexWasm + loadedSizes.texliveData;
      const totalBytes = Math.max(
        loadedBytes,
        expectedSizes.texliveExtraTar + expectedSizes.busytexWasm + expectedSizes.texliveData
      );
      const progress = totalBytes > 0 ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : 0;

      if (
        !overrideMessage &&
        progress === lastEmittedProgress &&
        loadedBytes === lastEmittedLoaded
      ) {
        return;
      }
      if (
        !force &&
        now - lastEmitAt < PROGRESS_THROTTLE_MS &&
        progress < 100
      ) {
        return;
      }

      lastEmitAt = now;
      lastEmittedProgress = progress;
      lastEmittedLoaded = loadedBytes;

      const message =
        overrideMessage ||
        (cachedBeforeFetch
          ? progress > 0 && progress < 100
            ? `Loading WASM pdflatex from cache (${progress}%)...`
            : 'Loading WASM pdflatex from cache...'
          : progress > 0 && progress < 100
            ? `Downloading WASM pdflatex & TeX Live bundle (${progress}%)...`
            : 'Downloading WASM pdflatex & TeX Live bundle...');

      postStatus('loading', {
        cached: cachedBeforeFetch,
        progress,
        loadedBytes,
        totalBytes,
        message,
      });
    };

    const makeAssetProgressCallback = (assetKey) => (loaded, contentLength, done) => {
      if (typeof contentLength === 'number' && contentLength > 0) {
        expectedSizes[assetKey] = contentLength;
      }
      loadedSizes[assetKey] = loaded;
      if (done) {
        expectedSizes[assetKey] = loaded;
      } else if (loaded > expectedSizes[assetKey]) {
        expectedSizes[assetKey] = loaded;
      }
      emitLoadingProgress(done);
    };

    emitLoadingProgress(true);

    // Stage 1: Fetch and process the small assets in parallel first so large binary
    // payloads (busytex.wasm + texlive-basic.data) are not held in RAM simultaneously
    // across the Service Worker and Web Worker.
    const [busytexJsResp, texliveJsResp, texliveExtraResp] = await Promise.all([
      fetchAsset(assetUrls.busytexJs),
      fetchAsset(assetUrls.texliveJs),
      fetchAsset(assetUrls.texliveExtraTar),
    ]);

    const [busytexJsSource, texliveJsSource, texliveExtraEntries] = await Promise.all([
      busytexJsResp.text(),
      texliveJsResp.text(),
      readResponseBytesWithProgress(texliveExtraResp, makeAssetProgressCallback('texliveExtraTar'))
        .then((bytes) => decompressGzipIfNeeded(bytes))
        .then((tarBytes) => parseUstarTar(tarBytes)),
    ]);

    // Stage 2: Fetch and compile busytex.wasm (~29 MB) with stream progress tracking,
    // then immediately release the raw bytes before fetching the 100 MB data bundle.
    let wasmModule;
    {
      const wasmResp = await fetchAsset(assetUrls.busytexWasm);
      let wasmBytes = await readResponseBytesWithProgress(
        wasmResp,
        makeAssetProgressCallback('busytexWasm')
      );
      wasmModule = await WebAssembly.compile(wasmBytes);
      wasmBytes = null;
    }

    // Stage 3: Fetch and read texlive-basic.data (~100 MB) with stream progress tracking
    const texliveDataResp = await fetchAsset(assetUrls.texliveData);
    let texliveDataBytes = await readResponseBytesWithProgress(
      texliveDataResp,
      makeAssetProgressCallback('texliveData')
    );
    let texliveDataBuffer =
      texliveDataBytes.byteOffset === 0 &&
      texliveDataBytes.byteLength === texliveDataBytes.buffer.byteLength
        ? texliveDataBytes.buffer
        : texliveDataBytes.slice().buffer;
    texliveDataBytes = null;

    emitLoadingProgress(true, 'Initializing WASM pdflatex engine...');

    let busytexFactory;
    try {
      // Force Emscripten worker environment even in ES module workers where
      // `importScripts` may be absent and ensure Node's `process` is shadowed.
      const importScriptsShim = typeof importScripts === 'function' ? importScripts : () => {};
      busytexFactory = new Function(
        'module',
        'exports',
        'define',
        'process',
        'importScripts',
        `${busytexJsSource}\nreturn busytex;`
      )(undefined, undefined, undefined, undefined, importScriptsShim);
    } catch (err) {
      const sysErr = new Error(`Failed to evaluate busytex.js loader: ${err?.message || err}`);
      sysErr.errorType = 'SYSTEM_WASM';
      throw sysErr;
    }

    const { Module, memHeader } = await instantiateBusytexModule({
      busytexFactory,
      wasmModule,
      texliveJsSource,
      texliveDataBuffer,
      texliveExtraEntries,
    });
    // Release the 100 MB .data buffer once mounted into Emscripten MEMFS so GC can reclaim it
    texliveDataBuffer = null;

    const state = {
      Module,
      memHeader,
      cached: cachedBeforeFetch,
    };
    engineState = state;

    postStatus('ready', {
      cached: cachedBeforeFetch,
      message: cachedBeforeFetch ? 'WASM pdflatex ready (cached)' : 'WASM pdflatex ready',
    });

    return state;
  })().catch((err) => {
    initPromise = null;
    engineState = null;
    postStatus('error', {
      cached: false,
      message: err?.message || 'Failed to initialize WASM LaTeX compiler',
      errorType: err?.errorType === 'NETWORK' ? 'NETWORK' : 'SYSTEM_WASM',
    });
    throw err;
  });

  return initPromise;
}

/**
 * Sanitize a relative project file path to stay strictly inside `/project`.
 *
 * @param {string} rawPath
 * @returns {string | null}
 */
function sanitizeProjectPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const normalized = rawPath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^\.\//, '')
    .trim();
  if (!normalized) return null;
  const parts = normalized.split('/').filter((segment) => segment && segment !== '.');
  if (parts.length === 0 || parts.some((segment) => segment === '..')) {
    return null;
  }
  return parts.join('/');
}

/**
 * Ensure directory hierarchy exists in Emscripten MEMFS.
 *
 * @param {any} FS
 * @param {string} dirPath
 */
function mkdirRecursive(FS, dirPath) {
  const parts = dirPath.split('/').filter(Boolean);
  let current = '';
  for (const part of parts) {
    current += `/${part}`;
    if (!FS.analyzePath(current).exists) {
      FS.mkdir(current);
    }
  }
}

/**
 * Reset `/project` to a completely empty MEMFS mount and write all snapshot files.
 *
 * @param {any} FS
 * @param {Record<string, { type: 'text' | 'binary', content: string | Uint8Array }>} files
 */
function resetProjectAndWriteFiles(FS, files) {
  FS.chdir('/');
  try {
    const info = FS.analyzePath(PROJECT_DIR);
    if (info.exists && info.object?.mount?.mountpoint === PROJECT_DIR) {
      FS.unmount(PROJECT_DIR);
    }
  } catch {
    // Ignore if not yet mounted
  }
  if (!FS.analyzePath(PROJECT_DIR).exists) {
    FS.mkdir(PROJECT_DIR);
  }
  FS.mount(FS.filesystems.MEMFS, {}, PROJECT_DIR);

  const entries = Object.entries(files || {}).sort(([a], [b]) => a.localeCompare(b));
  for (const [rawName, entry] of entries) {
    const safeRel = sanitizeProjectPath(rawName);
    if (!safeRel || !entry || typeof entry !== 'object') continue;

    const fullPath = `${PROJECT_DIR}/${safeRel}`;
    const lastSlash = fullPath.lastIndexOf('/');
    const parentDir = fullPath.slice(0, lastSlash);
    if (parentDir && parentDir !== PROJECT_DIR) {
      mkdirRecursive(FS, parentDir);
    }

    if (entry.type === 'binary') {
      let bytes;
      if (entry.content instanceof Uint8Array) {
        bytes = entry.content;
      } else if (entry.content instanceof ArrayBuffer) {
        bytes = new Uint8Array(entry.content);
      } else if (ArrayBuffer.isView(entry.content)) {
        bytes = new Uint8Array(entry.content.buffer, entry.content.byteOffset, entry.content.byteLength);
      } else if (typeof entry.content === 'string') {
        bytes = new TextEncoder().encode(entry.content);
      } else {
        continue;
      }
      FS.writeFile(fullPath, bytes);
    } else {
      const text = typeof entry.content === 'string' ? entry.content : String(entry.content ?? '');
      FS.writeFile(fullPath, text);
    }
  }
}

/**
 * Execute a single BusyTeX `pdflatex` pass with FD cleanup and heap reset.
 *
 * @param {EngineState} state
 * @param {string[]} args
 * @returns {{ exitCode: number, stdout: string, stderr: string, enoentTexAssets: Set<string> }}
 */
function runSinglePdflatexPass(state, args) {
  const { Module, memHeader } = state;
  const { FS } = Module;

  Module.outputStdout = '';
  Module.outputStderr = '';

  // Phase 2 ENOENT observer: track TeX package basenames that hit ENOENT and were
  // never successfully resolved anywhere in TEXMFDIST during this pass.
  const enoentCandidates = new Set();
  const resolvedBasenames = new Set();
  const origLookupPath = FS.lookupPath;
  FS.lookupPath = function patchedLookupPath(path, opts) {
    try {
      const result = origLookupPath.call(this, path, opts);
      if (typeof path === 'string') {
        const base = path.slice(path.lastIndexOf('/') + 1);
        if (/\.(sty|cls|def|clo|fd)$/i.test(base)) {
          resolvedBasenames.add(base);
        }
      }
      return result;
    } catch (err) {
      if (err && (err.errno === 44 || err.code === 'ENOENT') && typeof path === 'string') {
        const base = path.slice(path.lastIndexOf('/') + 1);
        if (/\.(sty|cls)$/i.test(base)) {
          enoentCandidates.add(base);
        }
      }
      throw err;
    }
  };

  const openBefore = new Set(FS.streams.filter(Boolean).map((stream) => stream.fd));
  let exitCode = 1;
  try {
    // Pass a fresh copy because Emscripten's callMain mutates args via unshift(thisProgram)
    exitCode = Module.callMain([...args]);
    if (typeof Module._flush_streams === 'function') {
      Module._flush_streams();
    }
  } finally {
    FS.lookupPath = origLookupPath;
    for (const stream of FS.streams) {
      if (stream && !openBefore.has(stream.fd)) {
        try {
          FS.close(stream);
        } catch {
          // Stream may already be closed
        }
      }
    }
    // Restore static C data segment so subsequent compiles start with clean TeX globals
    Module.HEAPU8.fill(0);
    Module.HEAPU8.set(memHeader);
  }

  const enoentTexAssets = new Set();
  for (const candidate of enoentCandidates) {
    if (!resolvedBasenames.has(candidate)) {
      enoentTexAssets.add(candidate);
    }
  }

  return {
    exitCode,
    stdout: Module.outputStdout,
    stderr: Module.outputStderr,
    enoentTexAssets,
  };
}

/**
 * Parse a `pdflatex` `.log` file into structured diagnostics, missing package names,
 * and output page count.
 *
 * @param {string} logText
 * @param {string} [defaultFile='main.tex']
 * @returns {{
 *   diagnostics: Array<{ severity: 'error' | 'warning' | 'info', file: string, line: number | null, message: string, raw?: string }>,
 *   missingPackages: string[],
 *   hasErrors: boolean,
 *   needsRerun: boolean,
 *   pageCount: number | null
 * }}
 */
export function parseLatexLog(logText, defaultFile = 'main.tex') {
  const diagnostics = [];
  const missingPackages = new Set();
  let needsRerun = false;
  let pageCount = null;

  if (!logText || typeof logText !== 'string') {
    return { diagnostics, missingPackages: [], hasErrors: false, needsRerun: false, pageCount: null };
  }

  const pageCountMatch = logText.match(/Output written on [\s\S]{0,200}?\((\d+)\s+pages?(?:,|\s|\))/i);
  if (pageCountMatch) {
    const parsedCount = Number.parseInt(pageCountMatch[1], 10);
    if (Number.isFinite(parsedCount) && parsedCount >= 0) {
      pageCount = parsedCount;
    }
  }

  const lines = logText.replace(/\r\n/g, '\n').split('\n');
  /** @type {Array<string | null>} */
  const fileStack = [defaultFile];

  const TEX_FILE_EXT_RE =
    /\.(?:tex|sty|cls|bib|bbl|aux|toc|lof|lot|out|def|clo|cfg|fd|enc|ldf|nav|snm|vrb|idx|ind|ilg|glo|gls|blg)$/i;
  const GENERATED_AUX_EXT_RE = /\.(?:aux|toc|lof|lot|out|nav|snm|vrb|idx|ilg|glo|blg)$/i;

  const normalizeLogFilePath = (rawPath) => {
    let cleaned = rawPath.trim();
    if (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) {
      cleaned = cleaned.slice(1, -1);
    }
    cleaned = cleaned.replace(/\\/g, '/');
    if (cleaned.startsWith(`${PROJECT_DIR}/`)) {
      cleaned = cleaned.slice(PROJECT_DIR.length + 1);
    }
    cleaned = cleaned.replace(/^\.\//, '');
    return cleaned;
  };

  const isSystemTexPath = (p) => p.startsWith('/texlive/') || p.startsWith('/texmf/');

  const getCurrentProjectFile = () => {
    // Prefer editable user source files (.tex, .bib, .sty, .cls, .bbl) over generated aux files
    for (let idx = fileStack.length - 1; idx >= 0; idx--) {
      const f = fileStack[idx];
      if (f && !isSystemTexPath(f) && !GENERATED_AUX_EXT_RE.test(f)) {
        return f;
      }
    }
    for (let idx = fileStack.length - 1; idx >= 0; idx--) {
      const f = fileStack[idx];
      if (f && !isSystemTexPath(f)) {
        return f;
      }
    }
    return defaultFile;
  };

  const updateFileStack = (line, nextLine = '') => {
    // Track TeX parenthesized file opens like `(./main.tex`, `(./sections/ch1.tex`,
    // `("/project/sections/my chapter.tex"`, and balanced non-file parentheses `(Font)` / `Label(s)`
    // so ordinary parenthesized text never pops an active project file off the stack.
    let pos = 0;
    while (pos < line.length) {
      const ch = line[pos];
      if (ch === '(') {
        const rest = line.slice(pos + 1);

        // 1. Double-quoted path (handles spaces in filenames)
        const quotedMatch = rest.match(/^"([^"\r\n]+)"/);
        if (quotedMatch) {
          const candidate = normalizeLogFilePath(quotedMatch[1]);
          if (TEX_FILE_EXT_RE.test(candidate) || isSystemTexPath(candidate)) {
            fileStack.push(candidate);
            pos += 1 + quotedMatch[0].length;
            continue;
          }
        }

        // 2. Standard unquoted TeX file path
        const unquotedMatch = rest.match(
          /^(\.?\/?[^\s()<>"]+\.(?:tex|sty|cls|bib|bbl|aux|toc|lof|lot|out|def|clo|cfg|fd|enc|ldf|nav|snm|vrb|idx|ind|ilg|glo|gls|blg))(?=$|[\s()[\]<>"])/i
        );
        if (unquotedMatch) {
          fileStack.push(normalizeLogFilePath(unquotedMatch[1]));
          pos += 1 + unquotedMatch[1].length;
          continue;
        }

        // 3. TeX 79-column line-wrapped path continuation onto the next line
        if (
          line.length >= 79 &&
          nextLine &&
          rest.length > 0 &&
          !/[\s()<>"]/.test(rest) &&
          (rest.startsWith('./') || rest.startsWith('/') || rest.includes('/'))
        ) {
          const contMatch = nextLine.match(/^([^\s()<>"]+)/);
          if (contMatch) {
            const joined = normalizeLogFilePath(`${rest}${contMatch[1]}`);
            if (TEX_FILE_EXT_RE.test(joined)) {
              fileStack.push(joined);
              pos = line.length;
              continue;
            }
          }
        }

        // 4. Non-file parenthesis — push null marker so its matching `)` pops this marker, not a file
        fileStack.push(null);
      } else if (ch === ')' && fileStack.length > 1) {
        fileStack.pop();
      }
      pos++;
    }
  };

  const extractMissingFile = (text) => {
    const patterns = [
      /File [`']([^'`\s]+)[`'] not found/i,
      /I can't find file [`']([^'`\s]+)[`']/i,
    ];
    for (const pattern of patterns) {
      const m = text.match(pattern);
      if (m && m[1]) {
        missingPackages.add(m[1]);
      }
    }
  };

  let primaryErrorsCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (
      /Rerun to get (?:cross-references|outlines|citations) right|Rerun to get \/PageLabels|Label\(s\) may have changed|Table widths have changed|Rerun LaTeX/i.test(
        line
      )
    ) {
      needsRerun = true;
    }

    // 1. TeX / LaTeX / pdfTeX error blocks starting with `! ` or `!pdfTeX`
    if (line.startsWith('! ') || /^!pdfTeX\b/i.test(line)) {
      const messageFirst = line.startsWith('! ') ? line.slice(2).trim() : line.slice(1).trim();
      const rawLines = [line];
      let lineNumber = null;

      const inlineLineMatch = messageFirst.match(/on input line (\d+)/i);
      if (inlineLineMatch) {
        lineNumber = Number.parseInt(inlineLineMatch[1], 10);
      }

      // Scan ahead up to 12 lines for `l.<number>` or continuation details
      let detailSuffix = '';
      let j = i + 1;
      const maxLookahead = Math.min(lines.length, i + 14);
      while (j < maxLookahead) {
        const nextLine = lines[j];
        if (nextLine.startsWith('! ')) break;
        if (nextLine.trim() === '' && rawLines.length > 2 && lineNumber !== null) break;

        rawLines.push(nextLine);

        const lMatch = nextLine.match(/^l\.(\d+)\s*(.*)$/);
        if (lMatch) {
          lineNumber = Number.parseInt(lMatch[1], 10);
          const snippet = lMatch[2].trim();
          if (snippet) {
            detailSuffix = ` (near \`${snippet}\`)`;
          }
          j++;
          // Include immediate context line if present
          if (j < maxLookahead && lines[j] && /^\s+\S/.test(lines[j])) {
            rawLines.push(lines[j]);
            j++;
          }
          break;
        }

        const inputLineMatch = nextLine.match(/on input line (\d+)/i);
        if (inputLineMatch && lineNumber === null) {
          lineNumber = Number.parseInt(inputLineMatch[1], 10);
        }

        j++;
      }

      const rawBlock = rawLines.join('\n').trim();
      extractMissingFile(rawBlock);

      const isSecondaryFatal =
        primaryErrorsCount > 0 &&
        (/^(Emergency stop\.?|==>\s*Fatal error occurred)/i.test(messageFirst));

      if (!isSecondaryFatal) {
        primaryErrorsCount++;
        diagnostics.push({
          severity: 'error',
          file: getCurrentProjectFile(),
          line: lineNumber,
          message: `${messageFirst}${detailSuffix}`,
          raw: rawBlock,
        });
      }

      i = Math.max(i, j - 1);
      continue;
    }

    // 2. File-line-error style (`./main.tex:12: Undefined control sequence.`)
    const fleMatch = line.match(
      /^(?:\.\/)?([^:\s()<>"]+\.(?:tex|sty|cls|bib|def|clo|ltx)):(\d+):\s*(.+)$/i
    );
    if (fleMatch && !/^https?:\/\//i.test(fleMatch[1])) {
      const file = normalizeLogFilePath(fleMatch[1]);
      const lineNum = Number.parseInt(fleMatch[2], 10);
      const messageFirst = fleMatch[3].trim();
      const rawLines = [line];

      // Capture optional immediate `l.<number>` context emitted by `pdflatex -file-line-error`
      let detailSuffix = '';
      let j = i + 1;
      const maxLookahead = Math.min(lines.length, i + 10);
      while (j < maxLookahead) {
        const nextLine = lines[j];
        if (!nextLine || nextLine.startsWith('! ') || /^!pdfTeX\b/i.test(nextLine)) break;
        if (/^(?:\.\/)?([^:\s()<>"]+\.(?:tex|sty|cls|bib|def|clo|ltx)):(\d+):\s*/i.test(nextLine)) {
          break;
        }
        const lMatch = nextLine.match(/^l\.(\d+)\s*(.*)$/);
        if (lMatch) {
          rawLines.push(nextLine);
          const snippet = lMatch[2].trim();
          if (snippet) {
            detailSuffix = ` (near \`${snippet}\`)`;
          }
          j++;
          if (j < maxLookahead && lines[j] && /^\s+\S/.test(lines[j])) {
            rawLines.push(lines[j]);
            j++;
          }
          break;
        }
        // Only consume short continuation lines that belong to the error block (not warnings/page output)
        if (/^(?:LaTeX|Package|Class|pdfTeX|Overfull|Underfull|\[|\()/.test(nextLine)) {
          break;
        }
        rawLines.push(nextLine);
        j++;
      }

      const rawBlock = rawLines.join('\n').trim();
      extractMissingFile(rawBlock);

      const isSecondaryFatal =
        primaryErrorsCount > 0 &&
        /^(Emergency stop\.?|==>\s*Fatal error occurred)/i.test(messageFirst);

      if (!isSecondaryFatal) {
        primaryErrorsCount++;
        diagnostics.push({
          severity: 'error',
          file,
          line: lineNum,
          message: `${messageFirst}${detailSuffix}`,
          raw: rawBlock,
        });
      }

      i = Math.max(i, j - 1);
      continue;
    }

    // 3. LaTeX / Package / Class / pdfTeX warnings
    const warnMatch = line.match(
      /^(LaTeX(?:\s+Font)?\s+Warning|Package\s+[^\s]+\s+Warning|Class\s+[^\s]+\s+Warning|pdfTeX\s+warning[^:]*):\s*(.*)$/
    );
    if (warnMatch) {
      const rawLines = [line];
      let combined = line.trim();
      let j = i + 1;
      while (j < lines.length && j < i + 6) {
        const cont = lines[j];
        if (!cont) break;
        const prevEndedIncomplete = /\bon input line$/i.test(combined) || lines[j - 1].length >= 78;
        const isContinuation =
          cont.startsWith('(') ||
          /^\s+/.test(cont) ||
          (prevEndedIncomplete && !/^(!|LaTeX|Package|Class|pdfTeX|Overfull|Underfull|\[)/.test(cont));
        if (!isContinuation) break;
        if (/^\(\.?\/?[^\s()]+\.tex/.test(cont)) break;
        rawLines.push(cont);
        combined += ` ${cont.trim().replace(/^\([^)]+\)\s*/, '')}`;
        j++;
        if (/\bon input line \d+\.?$/i.test(combined)) break;
      }

      const lineMatch = combined.match(/on input line (\d+)/i);
      const lineNum = lineMatch ? Number.parseInt(lineMatch[1], 10) : null;

      diagnostics.push({
        severity: 'warning',
        file: getCurrentProjectFile(),
        line: lineNum,
        message: combined.replace(/\s+/g, ' ').trim(),
        raw: rawLines.join('\n'),
      });
      i = Math.max(i, j - 1);
      continue;
    }

    // 4. Overfull / Underfull hbox/vbox warnings
    const boxMatch = line.match(/^((?:Overfull|Underfull)\s+\\[hv]box\s+\([^)]+\).*?)(?:at lines? (\d+)(?:--\d+)?)?$/);
    if (boxMatch) {
      const lineNum = boxMatch[2] ? Number.parseInt(boxMatch[2], 10) : null;
      diagnostics.push({
        severity: 'warning',
        file: getCurrentProjectFile(),
        line: lineNum,
        message: line.trim(),
        raw: line,
      });
      continue;
    }

    updateFileStack(line, lines[i + 1] || '');
  }

  const hasErrors = diagnostics.some((d) => d.severity === 'error');
  return {
    diagnostics,
    missingPackages: Array.from(missingPackages),
    hasErrors,
    needsRerun,
    pageCount,
  };
}

const SYSTEM_COMPILE_ERROR_RE =
  /!pdfTeX\s+error|\bpdfTeX\s+error\b|I can't find the format file|Fatal format file error|mktexpk.*failed|cannot open Type 1 font file|cannot open .*font.*for reading|RuntimeError|memory access out of bounds|Aborted\(/i;

/**
 * Classify a failed compilation (`!ok`) into `'SYSTEM_WASM'` vs `'USER_SYNTAX'`.
 * Detects `!pdfTeX error` and fatal WASM/font/format errors when no user syntax
 * or missing-package errors are present, while preserving `'USER_SYNTAX'` for
 * normal TeX/LaTeX syntax and missing-package failures.
 *
 * @param {{
 *   diagnostics: Array<{ severity: string, message?: string, raw?: string }>,
 *   missingPackages: Iterable<string>,
 *   logText: string,
 *   stderr: string
 * }} info
 * @returns {'USER_SYNTAX' | 'SYSTEM_WASM'}
 */
export function classifyCompileError({ diagnostics, missingPackages, logText, stderr }) {
  const errorDiags = (diagnostics || []).filter((d) => d && d.severity === 'error');
  const missingList = Array.from(missingPackages || []);
  const hasUserMissingPackage = missingList.some((pkg) => !/\.fmt$/i.test(String(pkg)));

  const hasSystemError =
    SYSTEM_COMPILE_ERROR_RE.test(logText || '') ||
    SYSTEM_COMPILE_ERROR_RE.test(stderr || '') ||
    errorDiags.some(
      (d) =>
        SYSTEM_COMPILE_ERROR_RE.test(String(d.message || '')) ||
        SYSTEM_COMPILE_ERROR_RE.test(String(d.raw || ''))
    );

  const hasUserSyntaxError =
    hasUserMissingPackage ||
    errorDiags.some(
      (d) =>
        !SYSTEM_COMPILE_ERROR_RE.test(String(d.message || '')) &&
        !SYSTEM_COMPILE_ERROR_RE.test(String(d.raw || ''))
    );

  if (hasSystemError && !hasUserSyntaxError) {
    return 'SYSTEM_WASM';
  }
  return 'USER_SYNTAX';
}

/**
 * Compile a project file snapshot using BusyTeX `pdflatex` inside MEMFS.
 *
 * @param {Record<string, { type: 'text' | 'binary', content: string | Uint8Array }>} files
 * @param {string} [mainFile='main.tex']
 * @param {{ draft?: boolean, allowPartialPdf?: boolean, synctex?: boolean, texmfCdnUrl?: string }} [options]
 * @returns {Promise<{
 *   ok: boolean,
 *   partialPdf: boolean,
 *   pdfBytes: Uint8Array | null,
 *   pageCount: number | null,
 *   synctex: { byFile: Record<string, Array<{ line: number, page: number }>>, byPage: Record<number, { file: string, line: number }> } | null,
 *   log: string,
 *   diagnostics: Array<{ severity: 'error' | 'warning' | 'info', file: string, line: number | null, message: string, raw?: string }>,
 *   durationMs: number,
 *   missingPackages: string[],
 *   errorType: null | 'USER_SYNTAX' | 'SYSTEM_WASM' | 'NETWORK'
 * }>}
 */
async function executeCompile(files, mainFile = 'main.tex', options = {}) {
  const start = performance.now();
  const missingPackagesSet = new Set();
  const draft = Boolean(options?.draft);
  const allowPartialPdf = Boolean(options?.allowPartialPdf);
  const enableSynctex = options?.synctex !== false && !draft;
  const texmfCdnUrl =
    typeof options?.texmfCdnUrl === 'string' ? options.texmfCdnUrl.trim() : configuredTexmfCdnUrl;

  let state;
  try {
    state = await ensureEngineInitialized(configuredWasmBaseUrl);
  } catch (err) {
    const durationMs = Math.round(performance.now() - start);
    const errorType = err?.errorType === 'NETWORK' ? 'NETWORK' : 'SYSTEM_WASM';
    const message = err?.message || 'Failed to initialize WASM compiler';
    return {
      ok: false,
      partialPdf: false,
      pdfBytes: null,
      pageCount: null,
      synctex: null,
      log: message,
      diagnostics: [
        {
          severity: 'error',
          file: mainFile || 'main.tex',
          line: null,
          message,
          raw: message,
        },
      ],
      durationMs,
      missingPackages: [],
      errorType,
    };
  }

  const safeMainRel = sanitizeProjectPath(mainFile) || 'main.tex';
  const lastSlash = safeMainRel.lastIndexOf('/');
  const mainSubdir = lastSlash >= 0 ? safeMainRel.slice(0, lastSlash) : '';
  const mainBasename = lastSlash >= 0 ? safeMainRel.slice(lastSlash + 1) : safeMainRel;
  const stem = mainBasename.replace(/\.tex$/i, '');
  const workDir = mainSubdir ? `${PROJECT_DIR}/${mainSubdir}` : PROJECT_DIR;
  const pdfPath = `${workDir}/${stem}.pdf`;
  const logPath = `${workDir}/${stem}.log`;
  const auxPath = `${workDir}/${stem}.aux`;
  const bblPath = `${workDir}/${stem}.bbl`;
  const blgPath = `${workDir}/${stem}.blg`;
  const bcfPath = `${workDir}/${stem}.bcf`;
  const synctexPath = `${workDir}/${stem}.synctex`;

  const hasBibFile = Object.keys(files || {}).some((name) => {
    const safe = sanitizeProjectPath(name);
    return Boolean(safe && /\.bib$/i.test(safe));
  });

  postStatus('compiling', {
    cached: state.cached,
    message: `Compiling ${safeMainRel}...`,
  });

  try {
    const { FS } = state.Module;
    resetProjectAndWriteFiles(FS, files);

    if (!FS.analyzePath(`${PROJECT_DIR}/${safeMainRel}`).exists) {
      const durationMs = Math.round(performance.now() - start);
      const msg = `Main TeX file "${safeMainRel}" not found in project snapshot.`;
      postStatus('ready', { cached: state.cached, message: 'Ready' });
      return {
        ok: false,
        partialPdf: false,
        pdfBytes: null,
        pageCount: null,
        synctex: null,
        log: msg,
        diagnostics: [{ severity: 'error', file: safeMainRel, line: null, message: msg, raw: msg }],
        durationMs,
        missingPackages: [],
        errorType: 'USER_SYNTAX',
      };
    }

    FS.chdir(workDir);

    const pdflatexArgs = [
      'pdflatex',
      '--no-shell-escape',
      '-interaction=nonstopmode',
      '-file-line-error',
      '--output-format=pdf',
      ...(enableSynctex ? ['-synctex=-1'] : []),
      '--fmt',
      PDFLATEX_FMT,
      mainBasename,
    ];

    let passResult = runSinglePdflatexPass(state, pdflatexArgs);

    const readTextIfExists = (p) => {
      try {
        return FS.analyzePath(p).exists ? FS.readFile(p, { encoding: 'utf8' }) : '';
      } catch {
        return '';
      }
    };

    let logText = readTextIfExists(logPath) || passResult.stdout || passResult.stderr || '';
    let parsed = parseLatexLog(logText, safeMainRel);

    // Phase 2 ENOENT resolver hook: invoke for missing packages detected via log or FS ENOENT.
    // Supports up to 3 rounds when a dynamically fetched package pulls in transitive `.sty`/`.def` deps.
    const attemptedDynamicPackages = new Set();
    const maxDynamicRounds = texmfCdnUrl ? 3 : 1;
    for (let round = 0; round < maxDynamicRounds; round++) {
      const missingCandidates = new Set(parsed.missingPackages);
      if (passResult.exitCode !== 0 || parsed.hasErrors) {
        for (const enoentFile of passResult.enoentTexAssets) {
          // Only surface ENOENT files that actually appeared in the log or caused an error
          if (logText.includes(enoentFile)) {
            missingCandidates.add(enoentFile);
          }
        }
      }

      let resolvedAnyDynamicPackage = false;
      for (const pkgFile of missingCandidates) {
        if (attemptedDynamicPackages.has(pkgFile)) continue;
        attemptedDynamicPackages.add(pkgFile);

        const hookContext = {
          missingPackages: missingPackagesSet,
          missingLookupPaths: passResult.enoentTexAssets,
          texmfCdnUrl,
        };
        const fetchedBytes = await resolveMissingPackageHook(pkgFile, hookContext);
        if (fetchedBytes instanceof Uint8Array && fetchedBytes.byteLength > 0) {
          const safePkgRel = sanitizeProjectPath(pkgFile);
          if (!safePkgRel) continue;
          const pkgBasename = safePkgRel.slice(safePkgRel.lastIndexOf('/') + 1);
          if (!pkgBasename) continue;

          const safeRelDir = hookContext.resolvedRelDir
            ? sanitizeProjectPath(hookContext.resolvedRelDir)
            : null;
          let targetPath;
          if (safeRelDir) {
            targetPath = `/texmf/texmf-dist/${safeRelDir}/${pkgBasename}`;
          } else {
            targetPath = `${DYNAMIC_PKG_ROOT}/${safePkgRel}`;
          }
          if (!targetPath.startsWith('/texmf/texmf-dist/')) continue;

          const pkgLastSlash = targetPath.lastIndexOf('/');
          const parentDir = targetPath.slice(0, pkgLastSlash);
          const pkgFilename = targetPath.slice(pkgLastSlash + 1);
          if (!pkgFilename) continue;
          mkdirRecursive(FS, parentDir);
          FS.writeFile(targetPath, fetchedBytes);
          const relDir = parentDir.slice('/texmf/texmf-dist/'.length);
          appendLsREntry(FS, relDir, pkgFilename);
          resolvedAnyDynamicPackage = true;
        }
      }

      if (!resolvedAnyDynamicPackage) {
        break;
      }

      // If Phase 2 hook supplied missing packages, re-run pdflatex automatically
      FS.chdir(workDir);
      passResult = runSinglePdflatexPass(state, pdflatexArgs);
      logText = readTextIfExists(logPath) || passResult.stdout || passResult.stderr || '';
      parsed = parseLatexLog(logText, safeMainRel);
    }

    // Safe BibTeX pass when the project includes .bib files and .aux references \bibdata{...}
    // Skipped in fast draft mode.
    /** @type {Array<{ severity: 'error' | 'warning' | 'info', file: string, line: number | null, message: string, raw?: string }>} */
    const bibDiagnostics = [];
    let ranBibtex = false;
    if (!draft && passResult.exitCode === 0 && !parsed.hasErrors && hasBibFile) {
      const auxText = readTextIfExists(auxPath);
      if (auxText.includes('\\bibdata{')) {
        try {
          FS.chdir(workDir);
          // BusyTeX compiles the `bibtex8` applet (not `bibtex`); `--8bit` skips
          // external .csf files (not bundled) while preserving UTF-8, and `--wolfgang`
          // raises the string capacity for larger bibliographies.
          const bibResult = runSinglePdflatexPass(state, ['bibtex8', '--8bit', '--wolfgang', stem]);
          const bibLog = readTextIfExists(blgPath) || bibResult.stdout || bibResult.stderr || '';
          const bblText = readTextIfExists(bblPath);
          if (bibResult.exitCode === 0) {
            ranBibtex = true;
          } else {
            if (bibResult.exitCode === 1 && bblText.trim().length > 0) {
              // Exit code 1 indicates BibTeX warnings only (e.g. an undefined key) while still producing a usable .bbl
              ranBibtex = true;
            }
            const cleanStderr = bibResult.stderr
              .split('\n')
              .map((l) => l.trim())
              .filter((l) => l && !/^program exited \(with status:/i.test(l))
              .join(' ');
            const firstDetail =
              bibResult.stdout
                .split('\n')
                .map((l) => l.trim())
                .find((l) => /error|warning|couldn't|not found|unknown/i.test(l)) ||
              cleanStderr ||
              `BibTeX exited with code ${bibResult.exitCode}; citations may be unresolved.`;
            bibDiagnostics.push({
              severity: 'warning',
              file: safeMainRel,
              line: null,
              message: `BibTeX pass failed: ${firstDetail}`,
              raw: bibLog || firstDetail,
            });
          }
        } catch (bibErr) {
          const bibMsg = bibErr?.message || 'BibTeX is unavailable in this WASM build';
          bibDiagnostics.push({
            severity: 'info',
            file: safeMainRel,
            line: null,
            message: `BibTeX pass skipped: ${bibMsg}`,
            raw: bibMsg,
          });
        }
      }
    }

    // After a successful BibTeX pass, run pdflatex to incorporate the generated .bbl
    if (ranBibtex) {
      FS.chdir(workDir);
      passResult = runSinglePdflatexPass(state, pdflatexArgs);
      logText = readTextIfExists(logPath) || passResult.stdout || passResult.stderr || '';
      parsed = parseLatexLog(logText, safeMainRel);
    }

    // Automatic follow-up passes when cross-references / TOC / hyperref / longtable / citations need stabilization
    // Skipped in fast draft mode.
    let passCount = 1;
    let needsPostBibtexPass = ranBibtex;
    while (
      !draft &&
      passResult.exitCode === 0 &&
      !parsed.hasErrors &&
      (parsed.needsRerun || needsPostBibtexPass) &&
      passCount < MAX_RERUN_PASSES
    ) {
      needsPostBibtexPass = false;
      passCount++;
      FS.chdir(workDir);
      passResult = runSinglePdflatexPass(state, pdflatexArgs);
      logText = readTextIfExists(logPath) || passResult.stdout || passResult.stderr || '';
      parsed = parseLatexLog(logText, safeMainRel);
    }

    for (const pkg of parsed.missingPackages) {
      missingPackagesSet.add(pkg);
    }

    // Detect biblatex/biber usage (`.bcf` control file or Biber rerun notice) and warn clearly
    const hasBcfFile = FS.analyzePath(bcfPath).exists;
    if (hasBcfFile || /Please\s*\(re\)run\s+Biber/i.test(logText)) {
      bibDiagnostics.push({
        severity: 'warning',
        file: safeMainRel,
        line: null,
        message:
          'Biber (biblatex default backend) is not supported in WebAssembly BusyTeX. Use \\usepackage[backend=bibtex]{biblatex} or classic BibTeX (\\bibliographystyle + \\bibliography) instead.',
        raw: hasBcfFile
          ? `Found ${stem}.bcf requiring Biber; use backend=bibtex or classic BibTeX.`
          : 'Log requested Biber; use backend=bibtex or classic BibTeX.',
      });
    }

    // Read generated PDF when compilation succeeded cleanly, or when allowPartialPdf is enabled
    const compiledCleanly = passResult.exitCode === 0 && !parsed.hasErrors;
    let pdfBytes = null;
    if ((compiledCleanly || allowPartialPdf) && FS.analyzePath(pdfPath).exists) {
      const rawPdf = FS.readFile(pdfPath);
      if (rawPdf && rawPdf.byteLength > 5) {
        // Verify %PDF- magic header and copy into an independent tightly-sized ArrayBuffer
        // so transferring [pdfBytes.buffer] never detaches Emscripten memory.
        const isPdf =
          rawPdf[0] === 0x25 && // %
          rawPdf[1] === 0x50 && // P
          rawPdf[2] === 0x44 && // D
          rawPdf[3] === 0x46 && // F
          rawPdf[4] === 0x2d;   // -
        if (isPdf) {
          pdfBytes = new Uint8Array(rawPdf.byteLength);
          pdfBytes.set(rawPdf);
        }
      }
    }

    const ok = compiledCleanly && pdfBytes !== null;
    const partialPdf = !ok && allowPartialPdf && pdfBytes !== null;

    // Parse uncompressed SyncTeX output when enabled and a PDF was produced
    let synctex = null;
    if (enableSynctex && (ok || partialPdf) && FS.analyzePath(synctexPath).exists) {
      const synctexText = readTextIfExists(synctexPath);
      if (synctexText) {
        synctex = parseSynctex(synctexText, PROJECT_DIR);
      }
    }

    const durationMs = Math.round(performance.now() - start);

    const diagnostics = [...parsed.diagnostics, ...bibDiagnostics];
    const errorType = ok
      ? null
      : classifyCompileError({
          diagnostics,
          missingPackages: missingPackagesSet,
          logText,
          stderr: passResult.stderr,
        });

    if (!ok && diagnostics.filter((d) => d.severity === 'error').length === 0) {
      const fallbackMessage =
        passResult.stderr.trim() ||
        'LaTeX compilation failed without producing a valid PDF. Inspect main.log for details.';
      diagnostics.push({
        severity: 'error',
        file: safeMainRel,
        line: null,
        message: fallbackMessage,
        raw: fallbackMessage,
      });
    }

    postStatus('ready', {
      cached: state.cached,
      message: state.cached ? 'WASM pdflatex ready (cached)' : 'WASM pdflatex ready',
    });

    return {
      ok,
      partialPdf,
      pdfBytes,
      pageCount: parsed.pageCount,
      synctex,
      log: logText,
      diagnostics,
      durationMs,
      missingPackages: Array.from(missingPackagesSet),
      errorType,
    };
  } catch (err) {
    // WASM runtime trap or unexpected Emscripten failure — reset engine so next compile recovers
    const cachedSnapshot = state?.cached ?? loadedFromCache;
    const durationMs = Math.round(performance.now() - start);
    const errorType = err?.errorType === 'NETWORK' ? 'NETWORK' : 'SYSTEM_WASM';
    const message = err?.message || 'Unexpected WASM runtime error during compilation';

    engineState = null;
    initPromise = null;

    postStatus('error', {
      cached: cachedSnapshot,
      message,
      errorType,
    });

    // Re-initialize in the background from CacheStorage / /wasm/* instead of pinning
    // the 100 MB texlive-basic.data buffer in RAM; posts STATUS { stage: 'ready' } once recovered.
    ensureEngineInitialized(configuredWasmBaseUrl).catch(() => {
      // Error STATUS already posted by ensureEngineInitialized
    });

    return {
      ok: false,
      partialPdf: false,
      pdfBytes: null,
      pageCount: null,
      synctex: null,
      log: `${message}\n${err?.stack || ''}`.trim(),
      diagnostics: [
        {
          severity: 'error',
          file: safeMainRel,
          line: null,
          message,
          raw: message,
        },
      ],
      durationMs,
      missingPackages: Array.from(missingPackagesSet),
      errorType,
    };
  }
}

// Wire Web Worker message handler only when running in a WorkerGlobalScope
if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'INIT') {
      if (typeof msg.wasmBaseUrl === 'string' && msg.wasmBaseUrl.trim()) {
        configuredWasmBaseUrl = msg.wasmBaseUrl;
      }
      if (typeof msg.texmfCdnUrl === 'string') {
        configuredTexmfCdnUrl = msg.texmfCdnUrl.trim();
      }
      if (engineState) {
        postStatus('ready', {
          cached: engineState.cached,
          message: engineState.cached ? 'WASM pdflatex ready (cached)' : 'WASM pdflatex ready',
        });
        return;
      }
      ensureEngineInitialized(configuredWasmBaseUrl).catch(() => {
        // Error STATUS already posted by ensureEngineInitialized
      });
      return;
    }

    if (msg.type === 'CLEAR_PKG_CACHE') {
      resetPackageResolverCache();
      return;
    }

    if (msg.type === 'COMPILE') {
      const requestId = msg.requestId;
      const mainFile = msg.mainFile || 'main.tex';
      const files = msg.files || {};
      if (typeof msg.texmfCdnUrl === 'string') {
        configuredTexmfCdnUrl = msg.texmfCdnUrl.trim();
      }
      const compileOptions = {
        draft: Boolean(msg.draft),
        allowPartialPdf: Boolean(msg.allowPartialPdf),
        synctex: msg.synctex !== false,
        texmfCdnUrl:
          typeof msg.texmfCdnUrl === 'string' ? msg.texmfCdnUrl.trim() : configuredTexmfCdnUrl,
      };

      // Serialize compiles sequentially so MEMFS `/project` is never concurrently mutated
      compileQueue = compileQueue
        .then(async () => {
          const result = await executeCompile(files, mainFile, compileOptions);
          const payload = {
            type: 'RESULT',
            requestId,
            ok: result.ok,
            partialPdf: Boolean(result.partialPdf),
            pdfBytes: result.pdfBytes,
            pageCount: result.pageCount ?? null,
            synctex: result.synctex ?? null,
            log: result.log,
            diagnostics: result.diagnostics,
            durationMs: result.durationMs,
            missingPackages: result.missingPackages,
            errorType: result.errorType,
          };

          if (payload.pdfBytes instanceof Uint8Array && payload.pdfBytes.byteLength > 0) {
            self.postMessage(payload, [payload.pdfBytes.buffer]);
          } else {
            self.postMessage(payload);
          }
        })
        .catch((err) => {
          const message = err?.message || 'Unhandled worker compile failure';
          self.postMessage({
            type: 'RESULT',
            requestId,
            ok: false,
            partialPdf: false,
            pdfBytes: null,
            pageCount: null,
            synctex: null,
            log: message,
            diagnostics: [{ severity: 'error', file: mainFile, line: null, message, raw: message }],
            durationMs: 0,
            missingPackages: [],
            errorType: 'SYSTEM_WASM',
          });
        });
    }
  });
}
