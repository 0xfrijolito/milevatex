/**
 * Main-thread bridge managing the isolated LaTeX Web Worker, Blob URL lifecycle,
 * and Phase 4 structured compilation telemetry.
 * Stub implementation — completed by Agent 2 (Compiler & Worker).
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
 * Creates a main-thread compiler bridge bound to `src/worker.js`.
 * Compilation is strictly manual via `bridge.compile(filesSnapshot)`.
 *
 * @param {CompilerBridgeOptions} [options]
 * @returns {CompilerBridge}
 */
export function createCompilerBridge(options = {}) {
  const wasmBaseUrl = options.wasmBaseUrl ?? './wasm/';
  const onStatusChange = options.onStatusChange ?? (() => {});
  const onTelemetry = options.onTelemetry ?? (() => {});

  /** @type {Worker | null} */
  let worker = null;
  /** @type {string | null} */
  let lastPdfUrl = null;
  /** @type {Uint8Array | null} */
  let lastPdfBytes = null;
  let compiling = false;
  let requestCounter = 0;

  /** @type {Map<string, { resolve: (res: CompileResult) => void, reject: (err: Error) => void }>} */
  const pending = new Map();

  function revokePreviousPdfUrl() {
    if (lastPdfUrl) {
      URL.revokeObjectURL(lastPdfUrl);
      lastPdfUrl = null;
    }
  }

  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'STATUS') {
        onStatusChange({
          stage: msg.stage,
          cached: msg.cached,
          message: msg.message,
        });
        return;
      }

      if (msg.type === 'RESULT') {
        compiling = false;
        const entry = pending.get(msg.requestId);
        if (!entry) return;
        pending.delete(msg.requestId);

        let pdfUrl = lastPdfUrl;
        let pdfBytes = msg.pdfBytes instanceof Uint8Array ? msg.pdfBytes : null;

        if (msg.ok && pdfBytes && pdfBytes.byteLength > 0) {
          revokePreviousPdfUrl();
          lastPdfBytes = pdfBytes;
          const blob = new Blob([pdfBytes], { type: 'application/pdf' });
          lastPdfUrl = URL.createObjectURL(blob);
          pdfUrl = lastPdfUrl;
        }

        /** @type {CompilerTelemetryEvent} */
        const telemetry = {
          status: msg.ok ? 'success' : 'error',
          durationMs: typeof msg.durationMs === 'number' ? msg.durationMs : 0,
          missingPackages: Array.isArray(msg.missingPackages) ? msg.missingPackages : [],
          errorType: msg.errorType ?? null,
        };
        onTelemetry(telemetry);

        entry.resolve({
          ok: Boolean(msg.ok),
          pdfUrl,
          pdfBytes: msg.ok ? lastPdfBytes : null,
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
      compiling = false;
      onStatusChange({ stage: 'error', message: err.message || 'Worker runtime error' });
      const error = new Error(err.message || 'Worker runtime error');
      for (const [id, entry] of pending.entries()) {
        pending.delete(id);
        entry.reject(error);
      }
    });

    return worker;
  }

  return {
    async init() {
      const w = ensureWorker();
      w.postMessage({ type: 'INIT', wasmBaseUrl });
    },

    compile(filesSnapshot, opts = {}) {
      const w = ensureWorker();
      const requestId = `compile-${++requestCounter}-${Date.now()}`;
      compiling = true;
      onStatusChange({ stage: 'compiling', message: 'Compiling LaTeX...' });

      return new Promise((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
        w.postMessage({
          type: 'COMPILE',
          requestId,
          mainFile: opts.mainFile || 'main.tex',
          files: filesSnapshot || {},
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
      return compiling;
    },

    destroy() {
      revokePreviousPdfUrl();
      lastPdfBytes = null;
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
