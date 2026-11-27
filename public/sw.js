/**
 * Service Worker for cache-first caching of /wasm/* assets.
 * Implemented fully by Agent 3 (Caching & Export).
 */

const CACHE_NAME = 'web-latex-wasm-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || !url.pathname.includes('/wasm/')) {
    return;
  }

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(event.request);
      if (cached) return cached;
      const response = await fetch(event.request);
      if (response.ok) {
        cache.put(event.request, response.clone());
      }
      return response;
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'GET_CACHE_STATUS' && event.ports[0]) {
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.keys())
      .then((keys) => {
        event.ports[0].postMessage({
          type: 'CACHE_STATUS',
          cacheName: CACHE_NAME,
          cachedCount: keys.length,
          cachedUrls: keys.map((req) => req.url),
        });
      })
      .catch(() => {
        event.ports[0].postMessage({
          type: 'CACHE_STATUS',
          cacheName: CACHE_NAME,
          cachedCount: 0,
          cachedUrls: [],
        });
      });
  }
});
