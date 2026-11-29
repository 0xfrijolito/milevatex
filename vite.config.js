import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';

const WASM_MIME_TYPES = {
  '.js': 'application/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.data': 'application/octet-stream',
  '.gz': 'application/gzip',
};

/**
 * Serve `/wasm/*` directly from `public/wasm/` during `vite dev` and `vite preview`
 * without relying on Vite's startup `publicFiles` snapshot (so newly added binaries
 * work immediately) and return a real HTTP 404 instead of SPA `index.html` fallback.
 */
function serveLocalWasmPlugin() {
  const wasmDir = path.resolve(process.cwd(), 'public', 'wasm');

  const wasmMiddleware = (req, res, next) => {
    const rawUrl = req.url || '';
    const pathname = rawUrl.split('?')[0];
    if (!pathname.startsWith('/wasm/')) {
      next();
      return;
    }

    let relPath;
    try {
      relPath = decodeURIComponent(pathname.slice('/wasm/'.length));
    } catch {
      res.statusCode = 400;
      res.end('Bad Request');
      return;
    }

    const fullPath = path.resolve(wasmDir, relPath);
    if (!fullPath.startsWith(wasmDir + path.sep) || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(`WASM asset not found: ${pathname}`);
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    const stat = fs.statSync(fullPath);
    res.statusCode = 200;
    res.setHeader('Content-Type', WASM_MIME_TYPES[ext] || 'application/octet-stream');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Cache-Control', 'no-cache');

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    fs.createReadStream(fullPath).pipe(res);
  };

  return {
    name: 'serve-local-wasm-directly',
    configureServer(server) {
      server.middlewares.use(wasmMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(wasmMiddleware);
    },
  };
}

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
    plugins: [serveLocalWasmPlugin(), excludeRemoteWasmPlugin(wasmBaseUrl)],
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
      chunkSizeWarningLimit: 600,
      rollupOptions: {
        input: 'index.html',
        output: {
          manualChunks(id) {
            const normalizedId = id.replace(/\\/g, '/');
            if (!normalizedId.includes('/node_modules/')) return undefined;
            if (
              normalizedId.includes('/node_modules/@codemirror/') ||
              normalizedId.includes('/node_modules/@lezer/') ||
              normalizedId.includes('/node_modules/codemirror-lang-latex/') ||
              normalizedId.includes('/node_modules/style-mod/') ||
              normalizedId.includes('/node_modules/w3c-keyname/') ||
              normalizedId.includes('/node_modules/crelt/')
            ) {
              return 'codemirror';
            }
            if (
              normalizedId.includes('/node_modules/yjs/') ||
              normalizedId.includes('/node_modules/y-webrtc/') ||
              normalizedId.includes('/node_modules/y-protocols/') ||
              normalizedId.includes('/node_modules/y-codemirror.next/') ||
              normalizedId.includes('/node_modules/lib0/') ||
              normalizedId.includes('/node_modules/simple-peer/')
            ) {
              return 'yjs-collab';
            }
            if (
              normalizedId.includes('/node_modules/jszip/') ||
              normalizedId.includes('/node_modules/pako/')
            ) {
              return 'jszip';
            }
            return undefined;
          },
        },
      },
    },
  };
});
