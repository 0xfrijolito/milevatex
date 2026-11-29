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
 * @property {number} [progress]
 * @property {number} [loadedBytes]
 * @property {number} [totalBytes]
 *
 * @typedef {object} CompileResult
 * @property {boolean} ok
 * @property {boolean} partialPdf
 * @property {string | null} pdfUrl
 * @property {Uint8Array | null} pdfBytes
 * @property {number | null} pageCount
 * @property {object | null} synctex
 * @property {boolean} cancelled
 * @property {boolean} timedOut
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
 * @property {string} [texmfCdnUrl='']
 * @property {(status: CompilerStatusEvent) => void} [onStatusChange]
 * @property {(telemetry: CompilerTelemetryEvent) => void} [onTelemetry]
 *
 * @typedef {object} CompileOptions
 * @property {string} [mainFile='main.tex']
 * @property {number | null} [timeoutMs=45000]
 * @property {boolean} [draft=false]
 * @property {boolean} [allowPartialPdf=false]
 * @property {boolean} [synctex=true]
 * @property {string} [texmfCdnUrl]
 *
 * @typedef {object} CompilerBridge
 * @property {() => Promise<void>} init
 * @property {(filesSnapshot: FilesSnapshot, opts?: CompileOptions) => Promise<CompileResult>} compile
 * @property {() => boolean} cancel
 * @property {() => boolean} clearPackageCache
 * @property {() => void} clearLastPdf
 * @property {() => Uint8Array | null} getLastPdfBytes
 * @property {() => string | null} getLastPdfUrl
 * @property {() => boolean} isCompiling
 * @property {() => void} destroy
 */

import {
  normalizeWasmBaseUrl,
  queryServiceWorkerCacheStatus,
  waitForServiceWorkerControl,
} from './wasm-utils.js';

const DEFAULT_COMPILE_TIMEOUT_MS = 45000;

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
  const wasmBaseUrl = normalizeWasmBaseUrl(options.wasmBaseUrl ?? './wasm/');
  let texmfCdnUrl = typeof options.texmfCdnUrl === 'string' ? options.texmfCdnUrl.trim() : '';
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

  /** @type {Map<string, { resolve: (res: CompileResult) => void, reject: (err: Error) => void, mainFile: string, startedAt: number, timer: ReturnType<typeof setTimeout> | null }>} */
  const pending = new Map();

  function revokePreviousPdfUrl() {
    if (lastPdfUrl) {
      URL.revokeObjectURL(lastPdfUrl);
      lastPdfUrl = null;
    }
  }

  function emitStatus(stage, cached, message, extra = {}) {
    if (typeof cached === 'boolean') {
      lastKnownCached = cached;
    }
    /** @type {CompilerStatusEvent} */
    const statusEvent = {
      stage,
      cached: typeof cached === 'boolean' ? cached : lastKnownCached,
      message,
    };
    if (typeof extra.progress === 'number' && Number.isFinite(extra.progress)) {
      statusEvent.progress = extra.progress;
    }
    if (typeof extra.loadedBytes === 'number' && Number.isFinite(extra.loadedBytes)) {
      statusEvent.loadedBytes = extra.loadedBytes;
    }
    if (typeof extra.totalBytes === 'number' && Number.isFinite(extra.totalBytes)) {
      statusEvent.totalBytes = extra.totalBytes;
    }
    onStatusChange(statusEvent);
  }

  function settleInitSuccess() {
    isReady = true;
    initWaitPromise = null;
    if (resolveInitWait) {
      const resolve = resolveInitWait;
      resolveInitWait = null;
      rejectInitWait = null;
      resolve();
    }
  }

  function settleInitFailure(message, errorType) {
    isReady = false;
    initWaitPromise = null;
    if (rejectInitWait) {
      const reject = rejectInitWait;
      resolveInitWait = null;
      rejectInitWait = null;
      const err = new Error(message || 'Compiler initialization failed');
      if (errorType) {
        err.errorType = errorType;
      }
      reject(err);
    }
  }

  function terminateAndResetWorker(reason) {
    activeCompiles = 0;
    isReady = false;
    settleInitFailure(reason);
    if (worker) {
      worker.terminate();
      worker = null;
    }
  }

  /**
   * Abort all in-flight compiles (via user cancel or timeout), terminate the stuck
   * worker, reset readiness/init state so the next compile spawns a fresh worker,
   * and resolve pending promises cleanly with `cancelled` / `timedOut` flags.
   *
   * @param {{ cancelled: boolean, timedOut: boolean, message: string, statusStage: 'idle' | 'error', emitTelemetry: boolean }} opts
   */
  function abortPendingCompiles({ cancelled, timedOut, message, statusStage, emitTelemetry }) {
    const entries = Array.from(pending.entries());
    pending.clear();
    for (const [, entry] of entries) {
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
      }
    }

    terminateAndResetWorker(message);
    emitStatus(statusStage, lastKnownCached, message);

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    /** @type {CompilerErrorType} */
    const errorType = timedOut ? 'SYSTEM_WASM' : null;
    const severity = timedOut ? 'error' : 'info';

    for (const [, entry] of entries) {
      const durationMs = Math.max(0, Math.round(now - entry.startedAt));
      /** @type {CompilerTelemetryEvent} */
      const telemetry = {
        status: 'error',
        durationMs,
        missingPackages: [],
        errorType,
      };
      if (emitTelemetry) {
        onTelemetry(telemetry);
      }
      entry.resolve({
        ok: false,
        partialPdf: false,
        pdfUrl: lastPdfUrl,
        pdfBytes: null,
        pageCount: null,
        synctex: null,
        cancelled,
        timedOut,
        log: message,
        diagnostics: [
          {
            severity,
            file: entry.mainFile,
            line: null,
            message,
            raw: message,
          },
        ],
        durationMs,
        missingPackages: [],
        errorType,
        telemetry,
      });
    }
  }

  function ensureWorker() {
    if (destroyed) {
      throw new Error('Compiler bridge has been destroyed');
    }
    if (worker) return worker;

    const currentWorker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker = currentWorker;

    currentWorker.addEventListener('message', (event) => {
      if (worker !== currentWorker) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'STATUS') {
        const cached = typeof msg.cached === 'boolean' ? msg.cached : lastKnownCached;
        emitStatus(msg.stage, cached, msg.message, {
          progress: msg.progress,
          loadedBytes: msg.loadedBytes,
          totalBytes: msg.totalBytes,
        });

        if (msg.stage === 'ready') {
          settleInitSuccess();
        } else if (msg.stage === 'error') {
          settleInitFailure(msg.message, msg.errorType);
        }
        return;
      }

      if (msg.type === 'RESULT') {
        const entry = pending.get(msg.requestId);
        if (!entry) return;
        pending.delete(msg.requestId);
        if (entry.timer !== null) {
          clearTimeout(entry.timer);
        }
        activeCompiles = Math.max(0, activeCompiles - 1);

        const ok = Boolean(msg.ok);
        const incomingPdfBytes = msg.pdfBytes instanceof Uint8Array ? msg.pdfBytes : null;
        const hasIncomingPdf = Boolean(incomingPdfBytes && incomingPdfBytes.byteLength > 0);
        const partialPdf = !ok && Boolean(msg.partialPdf) && hasIncomingPdf;
        const pageCount =
          typeof msg.pageCount === 'number' && Number.isFinite(msg.pageCount) ? msg.pageCount : null;
        const synctex = msg.synctex && typeof msg.synctex === 'object' ? msg.synctex : null;
        let pdfUrl = lastPdfUrl;

        if ((ok || partialPdf) && hasIncomingPdf) {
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
          partialPdf,
          pdfUrl,
          pdfBytes: ok || partialPdf ? lastPdfBytes : null,
          pageCount,
          synctex,
          cancelled: false,
          timedOut: false,
          log: String(msg.log ?? ''),
          diagnostics: Array.isArray(msg.diagnostics) ? msg.diagnostics : [],
          durationMs: telemetry.durationMs,
          missingPackages: telemetry.missingPackages,
          errorType: telemetry.errorType,
          telemetry,
        });
      }
    });

    currentWorker.addEventListener('error', (err) => {
      if (worker !== currentWorker) return;
      const message = err?.message || 'Worker runtime error';
      emitStatus('error', lastKnownCached, message);

      const error = new Error(message);
      const entries = Array.from(pending.entries());
      pending.clear();
      for (const [, entry] of entries) {
        if (entry.timer !== null) {
          clearTimeout(entry.timer);
        }
        entry.reject(error);
      }

      // Terminate crashed worker so next call can recreate cleanly
      terminateAndResetWorker(message);
    });

    return currentWorker;
  }

  const bridge = {
    init() {
      if (isReady && worker) return Promise.resolve();
      if (initWaitPromise) return initWaitPromise;
      if (destroyed) return Promise.reject(new Error('Compiler bridge has been destroyed'));

      const p = new Promise((resolve, reject) => {
        resolveInitWait = resolve;
        rejectInitWait = reject;
      });
      initWaitPromise = p;

      const swControlPromise =
        !worker && typeof navigator !== 'undefined' && 'serviceWorker' in navigator
          ? waitForServiceWorkerControl(1500)
          : Promise.resolve(false);

      swControlPromise
        .then(() => {
          if (destroyed || initWaitPromise !== p) return null;
          return queryServiceWorkerCacheStatus(wasmBaseUrl);
        })
        .then((swStatus) => {
          if (destroyed || initWaitPromise !== p) return;
          if (swStatus && typeof swStatus.cached === 'boolean') {
            lastKnownCached = swStatus.cached;
          }

          const w = ensureWorker();
          emitStatus(
            'loading',
            lastKnownCached,
            lastKnownCached
              ? 'Loading WASM pdflatex from cache...'
              : 'Loading WASM pdflatex engine...'
          );
          w.postMessage({ type: 'INIT', wasmBaseUrl, texmfCdnUrl });
        })
        .catch((err) => {
          if (initWaitPromise === p) {
            settleInitFailure(err?.message || 'Compiler initialization failed', err?.errorType);
          }
        });

      return initWaitPromise;
    },

    compile(filesSnapshot, opts = {}) {
      if (destroyed) {
        throw new Error('Compiler bridge has been destroyed');
      }

      const requestId = `compile-${++requestCounter}-${Date.now()}`;
      const mainFile = opts.mainFile || 'main.tex';
      const draft = Boolean(opts.draft);
      const allowPartialPdf = Boolean(opts.allowPartialPdf);
      const synctex = opts.synctex !== false;
      if (typeof opts.texmfCdnUrl === 'string') {
        texmfCdnUrl = opts.texmfCdnUrl.trim();
      }
      const effectiveTexmfCdnUrl = texmfCdnUrl;
      const rawTimeout = opts.timeoutMs === undefined ? DEFAULT_COMPILE_TIMEOUT_MS : opts.timeoutMs;
      const effectiveTimeoutMs =
        typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0
          ? rawTimeout
          : null;

      const safeFiles = cloneFilesSnapshot(filesSnapshot);
      const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
      activeCompiles += 1;

      return new Promise((resolve, reject) => {
        const entry = {
          resolve,
          reject,
          mainFile,
          startedAt,
          timer: null,
        };
        pending.set(requestId, entry);

        const dispatchCompile = () => {
          // Entry may have been cancelled, errored, or bridge destroyed while awaiting init()
          if (destroyed || !pending.has(requestId)) {
            return;
          }

          let w;
          try {
            w = ensureWorker();
          } catch (err) {
            pending.delete(requestId);
            activeCompiles = Math.max(0, activeCompiles - 1);
            reject(err instanceof Error ? err : new Error(String(err)));
            return;
          }

          entry.startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
          emitStatus('compiling', lastKnownCached, `Compiling ${mainFile}...`);

          // Start compile timeout strictly for the actual compilation execution (not WASM download/init)
          if (effectiveTimeoutMs !== null) {
            entry.timer = setTimeout(() => {
              if (!pending.has(requestId)) return;
              const seconds =
                effectiveTimeoutMs >= 1000
                  ? `${Math.round(effectiveTimeoutMs / 100) / 10}s`
                  : `${effectiveTimeoutMs}ms`;
              abortPendingCompiles({
                cancelled: false,
                timedOut: true,
                message: `Compilation timed out after ${seconds}`,
                statusStage: 'error',
                emitTelemetry: true,
              });
            }, effectiveTimeoutMs);
          }

          w.postMessage({
            type: 'COMPILE',
            requestId,
            mainFile,
            files: safeFiles,
            draft,
            allowPartialPdf,
            synctex,
            texmfCdnUrl: effectiveTexmfCdnUrl,
          });
        };

        if (isReady && worker) {
          dispatchCompile();
        } else {
          // Wait for download/initialization without running the compile timeout;
          // pending entry + activeCompiles remain active so isCompiling() is true and cancel() aborts cleanly.
          bridge.init().then(
            () => {
              dispatchCompile();
            },
            (initErr) => {
              if (!pending.has(requestId)) return;
              pending.delete(requestId);
              activeCompiles = Math.max(0, activeCompiles - 1);

              const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
              const durationMs = Math.max(0, Math.round(now - entry.startedAt));
              const message = initErr?.message || 'Failed to initialize WASM compiler';
              /** @type {CompilerErrorType} */
              const errorType =
                initErr?.errorType === 'NETWORK' ||
                /network|fetch|http|cors|html fallback/i.test(message)
                  ? 'NETWORK'
                  : 'SYSTEM_WASM';
              /** @type {CompilerTelemetryEvent} */
              const telemetry = {
                status: 'error',
                durationMs,
                missingPackages: [],
                errorType,
              };
              onTelemetry(telemetry);
              resolve({
                ok: false,
                partialPdf: false,
                pdfUrl: lastPdfUrl,
                pdfBytes: null,
                pageCount: null,
                synctex: null,
                cancelled: false,
                timedOut: false,
                log: message,
                diagnostics: [
                  {
                    severity: 'error',
                    file: mainFile,
                    line: null,
                    message,
                    raw: message,
                  },
                ],
                durationMs,
                missingPackages: [],
                errorType,
                telemetry,
              });
            }
          );
        }
      });
    },

    cancel() {
      if (activeCompiles === 0 && pending.size === 0) {
        return false;
      }
      abortPendingCompiles({
        cancelled: true,
        timedOut: false,
        message: 'Compilation cancelled',
        statusStage: 'idle',
        emitTelemetry: false,
      });
      return true;
    },

    clearPackageCache() {
      if (destroyed || !worker) {
        return false;
      }
      try {
        worker.postMessage({ type: 'CLEAR_PKG_CACHE' });
        return true;
      } catch {
        return false;
      }
    },

    clearLastPdf() {
      revokePreviousPdfUrl();
      lastPdfBytes = null;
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
      revokePreviousPdfUrl();
      lastPdfBytes = null;
      const entries = Array.from(pending.entries());
      pending.clear();
      for (const [, entry] of entries) {
        if (entry.timer !== null) {
          clearTimeout(entry.timer);
        }
        entry.reject(new Error('Compiler bridge destroyed'));
      }
      terminateAndResetWorker('Compiler bridge destroyed');
    },
  };

  return bridge;
}
