/**
 * Service Worker for strict cache-first caching of /wasm/* assets.
 * Supports both same-origin (`/wasm/*`) and cross-origin HTTP(S) WASM hosts
 * (such as Cloudflare R2 `*.r2.dev/wasm/*` or `wasm.yourdomain.com/wasm/*`).
 * Ensures large WebAssembly compiler bundles (~135 MB) are downloaded once
 * per browser and served from CacheStorage on subsequent loads.
 */

const CACHE_PREFIX = 'web-latex-wasm-';
const CACHE_NAME = `${CACHE_PREFIX}v2`;

/**
 * Determine whether a fetch request targets a cacheable `/wasm/` asset.
 * Matches `GET` requests whose `url.pathname` contains `/wasm/` for BOTH
 * same-origin and cross-origin `http:`/`https:` URLs.
 * Non-GET requests and non-`/wasm/` paths (app assets, Vite HMR, WebRTC, etc.)
 * are never intercepted.
 *
 * @param {Request} request
 * @returns {boolean}
 */
function isWasmAssetRequest(request) {
  if (request.method !== 'GET') {
    return false;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return false;
  }

  return url.pathname.includes('/wasm/');
}

/**
 * Cache-first handler for `/wasm/*` GET requests (same-origin & cross-origin CORS).
 * - Serves cached responses immediately when present (keyed by `request.url`).
 * - On cache miss, fetches from network and materializes non-opaque `200 OK`
 *   responses via `arrayBuffer()`, stripping `content-encoding`/`transfer-encoding`,
 *   setting exact `content-length`, preserving `content-type` & CORS headers,
 *   caching under `request.url` in `web-latex-wasm-v1`, and returning a fresh Response.
 * - Passes Range requests safely through without attempting to cache 206 responses.
 *
 * @param {Request} request
 * @returns {Promise<Response>}
 */
async function handleWasmFetch(request) {
  const isRangeRequest = request.headers.has('range');
  const cacheKey = request.url;
  let cache = null;

  try {
    cache = await caches.open(CACHE_NAME);
  } catch {
    cache = null;
  }

  if (!isRangeRequest && cache) {
    try {
      const cached = await cache.match(cacheKey, { ignoreVary: true });
      if (cached) {
        const cachedCt = (cached.headers.get('content-type') || '').toLowerCase();
        if (!cachedCt.includes('text/html')) {
          return cached;
        }
        // Evict any poisoned HTML fallback entry and refetch from network
        await cache.delete(cacheKey, { ignoreVary: true });
      }
    } catch {
      // Fall through to network fetch if cache lookup fails
    }
  }

  const response = await fetch(request);

  // Only cache complete non-opaque 200 OK non-range, non-HTML responses (never cache SPA index.html fallbacks).
  // Materialize the body via arrayBuffer() rather than response.clone() so large chunked/gzipped
  // /wasm/* payloads (30–105 MB) never hit Chromium's ReadableStream tee backpressure NetworkError.
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const isHtmlFallback = contentType.includes('text/html');
  if (cache && response.status === 200 && response.type !== 'opaque' && !isRangeRequest && !isHtmlFallback) {
    try {
      const buffer = await response.arrayBuffer();
      const headers = new Headers(response.headers);
      headers.delete('content-encoding');
      headers.delete('transfer-encoding');
      headers.set('content-length', String(buffer.byteLength));

      const responseInit = {
        status: response.status,
        statusText: response.statusText,
        headers,
      };

      try {
        await cache.put(cacheKey, new Response(buffer, responseInit));
      } catch {
        // Ignore cache write errors (e.g. storage quota exceeded) so the response still returns
      }

      return new Response(buffer, responseInit);
    } catch {
      // If reading the response body failed, fall through to return or rethrow
    }
  }

  return response;
}

/**
 * Send a reply payload back via MessageChannel port or client source.
 *
 * @param {ExtendableMessageEvent} event
 * @param {object} payload
 */
function replyToClient(event, payload) {
  const port = event.ports && event.ports[0];
  if (port) {
    port.postMessage(payload);
  } else if (event.source && typeof event.source.postMessage === 'function') {
    event.source.postMessage(payload);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  if (!isWasmAssetRequest(event.request)) {
    return;
  }

  event.respondWith(handleWasmFetch(event.request));
});

self.addEventListener('message', (event) => {
  const msgType = event.data?.type;
  if (!msgType) {
    return;
  }

  if (msgType === 'GET_CACHE_STATUS') {
    const task = (async () => {
      try {
        const cache = await caches.open(CACHE_NAME);
        const requests = await cache.keys();
        replyToClient(event, {
          type: 'CACHE_STATUS',
          cacheName: CACHE_NAME,
          cachedCount: requests.length,
          cachedUrls: requests.map((req) => req.url),
        });
      } catch {
        replyToClient(event, {
          type: 'CACHE_STATUS',
          cacheName: CACHE_NAME,
          cachedCount: 0,
          cachedUrls: [],
        });
      }
    })();

    if (typeof event.waitUntil === 'function') {
      event.waitUntil(task);
    }
    return;
  }

  if (msgType === 'CLEAR_WASM_CACHE') {
    const task = (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX))
            .map((key) => caches.delete(key))
        );
        replyToClient(event, {
          type: 'CACHE_CLEARED',
          ok: true,
        });
      } catch {
        replyToClient(event, {
          type: 'CACHE_CLEARED',
          ok: false,
        });
      }
    })();

    if (typeof event.waitUntil === 'function') {
      event.waitUntil(task);
    }
  }
});
