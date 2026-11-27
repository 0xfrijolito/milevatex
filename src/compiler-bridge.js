/**
 * Main-thread bridge managing the isolated LaTeX Web Worker, Blob URL lifecycle,
 * Service Worker cache status detection, and Phase 4 structured compilation telemetry.
 *
 * @typedef {'USER_SYNTAX' | 'SYSTEM_WASM' | 'NETWORK' | null} CompilerErrorType
 *
 * @typedef {object} CompilerDiagnostic
 * @property {'error' | 'warning' | 'info'} severity
 * @property {string} file
 * @property {number | null} line
 * @property {string} message
 * @property {string} [raw]
 *
 * @typedef {object} CompilerTelemetryEvent
 * @property {'success' | 'error'} status
 * @property {number} durationMs
 * @property {string[]} missingPackages
 * @property {CompilerErrorType} errorType
 *
 * @typedef {object} CompilerStatusEvent
 * @property {'idle' | 'loading' | 'ready' | 'compiling' | 'error'} stage
 * @property {boolean} [cached]
 * @property {string} [message]
 *
 * @typedef {object} CompileResult
 * @property {boolean} ok
 * @property {string | null} pdfUrl
 * @property {Uint8Array | null} pdfBytes
 * @property {string} log
 * @property {CompilerDiagnostic[]} diagnostics
 * @property {number} durationMs
 * @property {string[]} missingPackages
 * @property {CompilerErrorType} errorType
 * @property {CompilerTelemetryEvent} telemetry
 *
 * @typedef {Record<string, { type: 'text' | 'binary', content: string | Uint8Array }>} FilesSnapshot
 *
 * @typedef {object} CompilerBridgeOptions
 * @property {string} [wasmBaseUrl='./wasm/']
 * @property {(status: CompilerStatusEvent) => void} [onStatusChange]
 * @property {(telemetry: CompilerTelemetryEvent) => void} [onTelemetry]
 *
 * @typedef {object} CompilerBridge
 * @property {() => Promise<void>} init
 * @property {(filesSnapshot: FilesSnapshot, opts?: { mainFile?: string }) => Promise<CompileResult>} compile
 * @property {() => Uint8Array | null} getLastPdfBytes
 * @property {() => string | null} getLastPdfUrl
 * @property {() => boolean} isCompiling
 * @property {() => void} destroy
 */

/**
 * Resolve `wasmBaseUrl` against the document location so the worker fetches
 * `/wasm/*` cleanly regardless of whether it runs from `/src/worker.js` (dev)
 * or `/assets/worker-*.js` (production build).
 *
 * @param {string} rawUrl
 * @returns {string}
 */
function resolveWasmBaseUrl(rawUrl) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  const base = trimmed || './wasm/';
  if (/^https?:\/\//i.test(base)) {
    return base.endsWith('/') ? base : `${base}/`;
  }
  if (typeof window !== 'undefined' && window.location) {
    const resolved = new URL(base, window.location.href).href;
    return resolved.endsWith('/') ? resolved : `${resolved}/`;
  }
  return base.endsWith('/') ? base : `${base}/`;
}

/**
 * Query the active Service Worker (`public/sw.js`) for `/wasm/` cache status.
 * Matches cached URLs against the active `wasmBaseUrl` (supports both same-origin
 * `./wasm/` and cross-origin Cloudflare R2 URLs).
 *
 * @param {string} [wasmBaseUrl]
 * @returns {Promise<{ cached: boolean, cachedCount: number } | null>}
 */
async function queryServiceWorkerCacheStatus(wasmBaseUrl = '') {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  const controller = navigator.serviceWorker.controller;
  if (!controller) return null;

  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 500);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      const data = event.data;
      if (data && data.type === 'CACHE_STATUS') {
        const urls = Array.isArray(data.cachedUrls) ? data.cachedUrls : [];
        const matchingUrls = wasmBaseUrl
          ? urls.filter((u) => typeof u === 'string' && u.startsWith(wasmBaseUrl))
          : urls;
        const hasCoreWasm =
          matchingUrls.some((u) => u.includes('busytex.wasm')) &&
          matchingUrls.some((u) => u.includes('texlive-basic.data')) &&
          matchingUrls.some((u) => u.includes('texlive-extra.tar.gz'));
        resolve({
          cached: hasCoreWasm || matchingUrls.length >= 5,
          cachedCount: matchingUrls.length,
        });
      } else {
        resolve(null);
      }
    };
    try {
      controller.postMessage({ type: 'GET_CACHE_STATUS' }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

/**
 * Prepare a clone-safe snapshot for `postMessage` so binary `Uint8Array` views
 * owned by `Y.Doc` are never mutated or detached.
 *
 * @param {FilesSnapshot} filesSnapshot
 * @returns {FilesSnapshot}
 */
function cloneFilesSnapshot(filesSnapshot) {
  /** @type {FilesSnapshot} */
  const cloned = {};
  if (!filesSnapshot || typeof filesSnapshot !== 'object') {
    return cloned;
  }
  for (const [name, entry] of Object.entries(filesSnapshot)) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.type === 'binary') {
      let copy;
      if (entry.content instanceof Uint8Array) {
        copy = new Uint8Array(entry.content.byteLength);
        copy.set(entry.content);
      } else if (entry.content instanceof ArrayBuffer) {
        copy = new Uint8Array(entry.content.slice(0));
      } else if (ArrayBuffer.isView(entry.content)) {
        const view = new Uint8Array(entry.content.buffer, entry.content.byteOffset, entry.content.byteLength);
        copy = new Uint8Array(view.byteLength);
        copy.set(view);
      } else {
        copy = new Uint8Array();
      }
      cloned[name] = { type: 'binary', content: copy };
    } else {
      cloned[name] = {
        type: 'text',
        content: typeof entry.content === 'string' ? entry.content : String(entry.content ?? ''),
      };
    }
  }
  return cloned;
}

/**
 * Creates a main-thread compiler bridge bound to `src/worker.js`.
 * Compilation is strictly manual via `bridge.compile(filesSnapshot)`.
 *
 * @param {CompilerBridgeOptions} [options]
 * @returns {CompilerBridge}
 */
export function createCompilerBridge(options = {}) {
  const wasmBaseUrl = resolveWasmBaseUrl(options.wasmBaseUrl ?? './wasm/');
  const onStatusChange = options.onStatusChange ?? (() => {});
  const onTelemetry = options.onTelemetry ?? (() => {});

  /** @type {Worker | null} */
  let worker = null;
  /** @type {string | null} */
  let lastPdfUrl = null;
  /** @type {Uint8Array | null} */
  let lastPdfBytes = null;
  /** @type {boolean} */
  let lastKnownCached = false;
  let activeCompiles = 0;
  let requestCounter = 0;
  let destroyed = false;
  let isReady = false;

  /** @type {Promise<void> | null} */
  let initWaitPromise = null;
  /** @type {(() => void) | null} */
  let resolveInitWait = null;
  /** @type {((err: Error) => void) | null} */
  let rejectInitWait = null;

  /** @type {Map<string, { resolve: (res: CompileResult) => void, reject: (err: Error) => void }>} */
  const pending = new Map();

  function revokePreviousPdfUrl() {
    if (lastPdfUrl) {
      URL.revokeObjectURL(lastPdfUrl);
      lastPdfUrl = null;
    }
  }

  function emitStatus(stage, cached, message) {
    if (typeof cached === 'boolean') {
      lastKnownCached = cached;
    }
    onStatusChange({
      stage,
      cached: typeof cached === 'boolean' ? cached : lastKnownCached,
      message,
    });
  }

  function settleInitSuccess() {
    isReady = true;
    if (resolveInitWait) {
      const resolve = resolveInitWait;
      resolveInitWait = null;
      rejectInitWait = null;
      resolve();
    }
  }

  function settleInitFailure(message) {
    isReady = false;
    initWaitPromise = null;
    if (rejectInitWait) {
      const reject = rejectInitWait;
      resolveInitWait = null;
      rejectInitWait = null;
      reject(new Error(message || 'Compiler initialization failed'));
    }
  }

  function ensureWorker() {
    if (destroyed) {
      throw new Error('Compiler bridge has been destroyed');
    }
    if (worker) return worker;

    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });

    worker.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'STATUS') {
        const cached = typeof msg.cached === 'boolean' ? msg.cached : lastKnownCached;
        emitStatus(msg.stage, cached, msg.message);

        if (msg.stage === 'ready') {
          settleInitSuccess();
        } else if (msg.stage === 'error' && !isReady) {
          settleInitFailure(msg.message);
        }
        return;
      }

      if (msg.type === 'RESULT') {
        activeCompiles = Math.max(0, activeCompiles - 1);
        const entry = pending.get(msg.requestId);
        if (!entry) return;
        pending.delete(msg.requestId);

        const ok = Boolean(msg.ok);
        const incomingPdfBytes = msg.pdfBytes instanceof Uint8Array ? msg.pdfBytes : null;
        let pdfUrl = lastPdfUrl;

        if (ok && incomingPdfBytes && incomingPdfBytes.byteLength > 0) {
          // Memory safety: ALWAYS revoke previous Blob URL before creating a new one
          revokePreviousPdfUrl();
          lastPdfBytes = incomingPdfBytes;
          const blob = new Blob([incomingPdfBytes], { type: 'application/pdf' });
          lastPdfUrl = URL.createObjectURL(blob);
          pdfUrl = lastPdfUrl;
        }

        /** @type {CompilerErrorType} */
        const errorType = ok
          ? null
          : msg.errorType === 'USER_SYNTAX' || msg.errorType === 'SYSTEM_WASM' || msg.errorType === 'NETWORK'
            ? msg.errorType
            : 'SYSTEM_WASM';

        /** @type {CompilerTelemetryEvent} */
        const telemetry = {
          status: ok ? 'success' : 'error',
          durationMs: typeof msg.durationMs === 'number' ? msg.durationMs : 0,
          missingPackages: Array.isArray(msg.missingPackages) ? msg.missingPackages : [],
          errorType,
        };
        onTelemetry(telemetry);

        // Refresh SW cache detection after a successful load/compile
        if (ok && !lastKnownCached) {
          queryServiceWorkerCacheStatus(wasmBaseUrl).then((swStatus) => {
            if (swStatus?.cached && !destroyed) {
              lastKnownCached = true;
            }
          });
        }

        entry.resolve({
          ok,
          pdfUrl,
          pdfBytes: ok ? lastPdfBytes : null,
          log: String(msg.log ?? ''),
          diagnostics: Array.isArray(msg.diagnostics) ? msg.diagnostics : [],
          durationMs: telemetry.durationMs,
          missingPackages: telemetry.missingPackages,
          errorType: telemetry.errorType,
          telemetry,
        });
      }
    });

    worker.addEventListener('error', (err) => {
      activeCompiles = 0;
      const message = err?.message || 'Worker runtime error';
      emitStatus('error', lastKnownCached, message);
      settleInitFailure(message);

      const error = new Error(message);
      for (const [id, entry] of pending.entries()) {
        pending.delete(id);
        entry.reject(error);
      }

      // Terminate crashed worker so next call can recreate cleanly
      if (worker) {
        worker.terminate();
        worker = null;
      }
      isReady = false;
    });

    return worker;
  }

  return {
    async init() {
      if (isReady && worker) return;
      if (initWaitPromise) return initWaitPromise;

      const swStatus = await queryServiceWorkerCacheStatus(wasmBaseUrl);
      if (swStatus && typeof swStatus.cached === 'boolean') {
        lastKnownCached = swStatus.cached;
      }

      const w = ensureWorker();
      initWaitPromise = new Promise((resolve, reject) => {
        resolveInitWait = resolve;
        rejectInitWait = reject;
      });

      emitStatus(
        'loading',
        lastKnownCached,
        lastKnownCached
          ? 'Loading WASM pdflatex from cache...'
          : 'Loading WASM pdflatex engine...'
      );
      w.postMessage({ type: 'INIT', wasmBaseUrl });

      return initWaitPromise;
    },

    compile(filesSnapshot, opts = {}) {
      const w = ensureWorker();
      const requestId = `compile-${++requestCounter}-${Date.now()}`;
      const mainFile = opts.mainFile || 'main.tex';

      // Ensure worker has the resolved wasmBaseUrl even if compile() is called before init()
      if (!isReady && !initWaitPromise) {
        w.postMessage({ type: 'INIT', wasmBaseUrl });
      }

      activeCompiles += 1;
      emitStatus('compiling', lastKnownCached, `Compiling ${mainFile}...`);

      const safeFiles = cloneFilesSnapshot(filesSnapshot);

      return new Promise((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
        w.postMessage({
          type: 'COMPILE',
          requestId,
          mainFile,
          files: safeFiles,
        });
      });
    },

    getLastPdfBytes() {
      return lastPdfBytes;
    },

    getLastPdfUrl() {
      return lastPdfUrl;
    },

    isCompiling() {
      return activeCompiles > 0;
    },

    destroy() {
      destroyed = true;
      activeCompiles = 0;
      isReady = false;
      revokePreviousPdfUrl();
      lastPdfBytes = null;
      settleInitFailure('Compiler bridge destroyed');
      if (worker) {
        worker.terminate();
        worker = null;
      }
      for (const [id, entry] of pending.entries()) {
        pending.delete(id);
        entry.reject(new Error('Compiler bridge destroyed'));
      }
    },
  };
}
