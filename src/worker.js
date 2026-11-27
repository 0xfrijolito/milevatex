/**
 * Isolated Web Worker for client-side WASM pdflatex compilation.
 * Stub implementation — completed by Agent 2 (Compiler & Worker).
 *
 * Message Protocol:
 *   Incoming:
 *     - { type: 'INIT', wasmBaseUrl?: string }
 *     - { type: 'COMPILE', requestId: string, mainFile?: string, files: Record<string, { type: 'text' | 'binary', content: string | Uint8Array }> }
 *   Outgoing:
 *     - { type: 'STATUS', stage: 'loading' | 'ready' | 'compiling' | 'error', cached?: boolean, message?: string }
 *     - {
 *         type: 'RESULT',
 *         requestId: string,
 *         ok: boolean,
 *         pdfBytes: Uint8Array | null,       // transferred via [pdfBytes.buffer] when non-null
 *         log: string,
 *         diagnostics: Array<{ severity: 'error' | 'warning' | 'info', file: string, line: number | null, message: string, raw?: string }>,
 *         durationMs: number,
 *         missingPackages: string[],
 *         errorType: null | 'USER_SYNTAX' | 'SYSTEM_WASM' | 'NETWORK'
 *       }
 */

/**
 * Phase 2 Architectural Hook: Dynamic TeX Package CDN Resolution.
 * When MEMFS encounters ENOENT for a missing `.sty`/`.cls`/TeX asset, Agent 2's
 * filesystem hook routes through this resolver. In MVP it records the missing
 * package name and returns null; Phase 2 will resolve via Cloudflare R2 + ls-R + IndexedDB.
 *
 * @param {string} filename
 * @param {{ missingPackages: Set<string> }} context
 * @returns {Promise<Uint8Array | null>}
 */
async function resolveMissingPackageHook(filename, context) {
  if (filename) {
    context.missingPackages.add(filename);
  }
  return null;
}

self.addEventListener('message', async (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'INIT') {
    self.postMessage({
      type: 'STATUS',
      stage: 'ready',
      cached: false,
      message: 'Compiler worker stub ready (WASM engine pending Agent 2)',
    });
    return;
  }

  if (msg.type === 'COMPILE') {
    const start = performance.now();
    const missingPackages = new Set();
    // Reference Phase 2 hook to keep contract explicit
    void resolveMissingPackageHook;

    const durationMs = Math.round(performance.now() - start);
    const payload = {
      type: 'RESULT',
      requestId: msg.requestId,
      ok: false,
      pdfBytes: null,
      log: 'Compiler worker stub: pdflatex.wasm integration pending.',
      diagnostics: [
        {
          severity: 'info',
          file: msg.mainFile || 'main.tex',
          line: null,
          message: 'Compiler worker stub active; WASM engine not yet integrated.',
        },
      ],
      durationMs,
      missingPackages: Array.from(missingPackages),
      errorType: 'SYSTEM_WASM',
    };

    if (payload.pdfBytes instanceof Uint8Array && payload.pdfBytes.byteLength > 0) {
      self.postMessage(payload, [payload.pdfBytes.buffer]);
    } else {
      self.postMessage(payload);
    }
  }
});
