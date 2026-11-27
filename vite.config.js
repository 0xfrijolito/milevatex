import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';

/**
 * Exclude `dist/wasm` from the production bundle whenever `VITE_WASM_BASE_URL`
 * points to an external HTTP(S) origin (e.g. Cloudflare R2), keeping `dist/`
 * well below Cloudflare Pages' 25 MiB per-file limit (< 1 MB total).
 * Local builds without a remote `VITE_WASM_BASE_URL` keep `dist/wasm/` intact
 * so `npm run preview` continues working offline.
 *
 * @param {string} wasmBaseUrl
 */
function excludeRemoteWasmPlugin(wasmBaseUrl) {
  let outDir = 'dist';
  const isRemote = /^https?:\/\//i.test(wasmBaseUrl);

  return {
    name: 'exclude-remote-wasm-from-dist',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir || 'dist';
    },
    closeBundle() {
      if (!isRemote) return;
      const distWasmDir = path.resolve(process.cwd(), outDir, 'wasm');
      if (fs.existsSync(distWasmDir)) {
        fs.rmSync(distWasmDir, { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const wasmBaseUrl = (process.env.VITE_WASM_BASE_URL || env.VITE_WASM_BASE_URL || '').trim();

  return {
    base: './',
    publicDir: 'public',
    plugins: [excludeRemoteWasmPlugin(wasmBaseUrl)],
    server: {
      headers: {
        // Allow Service Worker scoping at root and clean worker/WASM dev serving
        'Service-Worker-Allowed': '/',
      },
    },
    worker: {
      format: 'es',
    },
    build: {
      target: 'es2022',
      outDir: 'dist',
      assetsInlineLimit: 0,
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        input: 'index.html',
      },
    },
  };
});
