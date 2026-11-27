import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  publicDir: 'public',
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
});
