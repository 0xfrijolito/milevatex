/**
 * Service Worker for:
 *   1. Strict cache-first caching of /wasm/* assets (same-origin & cross-origin CORS).
 *      Ensures large WebAssembly compiler bundles (~135 MB) are downloaded once per
 *      browser and served from CacheStorage on subsequent loads.
 *   2. Offline-capable App Shell caching (`web-latex-shell-v1`):
 *      - Navigation requests: network-first with cache fallback so offline reload works.
 *      - Same-origin production assets (`/assets/*`, `/style.css`, `/manifest.webmanifest`,
 *        etc., explicitly skipping Vite dev/API/WS paths): stale-while-revalidate.
 */

const CACHE_PREFIX = 'web-latex-wasm-';
const CACHE_NAME = `${CACHE_PREFIX}v2`;

const SHELL_CACHE_PREFIX = 'milevatex-shell-';
const LEGACY_SHELL_CACHE_PREFIX = 'web-latex-shell-';
const SHELL_CACHE_NAME = `${SHELL_CACHE_PREFIX}v1`;

const SKIPPED_SHELL_PATH_PREFIXES = [
  '/@vite',
  '/@fs',
  '/@id/',
  '/__vite',
  '/src/',
  '/node_modules/',
  '/api/',
  '/ws/',
  '/robots.txt',
  '/sitemap.xml',
];

const SHELL_ASSET_EXT_RE = /\.(?:js|mjs|css|html|json|webmanifest|svg|png|ico|woff2?|ttf|otf)$/i;

/**
 * Determine whether a fetch request targets a cacheable `/wasm/` asset.
 * Matches `GET` requests whose `url.pathname` contains `/wasm/` for BOTH
 * same-origin and cross-origin `http:`/`https:` URLs.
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
 * Check whether a same-origin pathname belongs to Vite dev tooling, APIs, WebSockets,
 * or the Service Worker script itself (none of which should be placed in the shell cache).
 *
 * @param {string} pathname
 * @returns {boolean}
 */
function isSkippedShellPath(pathname) {
  if (pathname === '/sw.js' || pathname.endsWith('/sw.js')) {
    return true;
  }
  return SKIPPED_SHELL_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix) || pathname.includes(prefix)
  );
}

/**
 * Determine whether a request is a same-origin top-level HTML navigation request.
 *
 * @param {Request} request
 * @returns {boolean}
 */
function isSameOriginNavigationRequest(request) {
  if (request.method !== 'GET' || request.mode !== 'navigate') {
    return false;
  }
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  if (url.origin !== self.location.origin) {
    return false;
  }
  return !isSkippedShellPath(url.pathname);
}

/**
 * Determine whether a request targets a cacheable same-origin production App Shell asset
 * (`/assets/*`, `/style.css`, `/manifest.webmanifest`, icons, fonts, etc.).
 * Explicitly skips Vite dev paths (`/@vite`, `/@fs`, `/src/`, `/node_modules/`),
 * `/api/`, `/ws/`, and `/sw.js`.
 *
 * @param {Request} request
 * @returns {boolean}
 */
function isShellAssetRequest(request) {
  if (request.method !== 'GET' || request.mode === 'navigate') {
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
  if (url.origin !== self.location.origin) {
    return false;
  }
  if (url.pathname.includes('/wasm/') || isSkippedShellPath(url.pathname)) {
    return false;
  }

  return (
    url.pathname.startsWith('/assets/') ||
    url.pathname.includes('/assets/') ||
    SHELL_ASSET_EXT_RE.test(url.pathname)
  );
}

/**
 * Cache-first handler for `/wasm/*` GET requests (same-origin & cross-origin CORS).
 * - Serves cached responses immediately when present (keyed by `request.url`).
 * - On cache miss, streams non-opaque `200 OK` responses immediately downstream via a
 *   passthrough `ReadableStream` (so `src/worker.js` receives live incremental download
 *   progress without blocking on `arrayBuffer()` or hitting Chromium's `response.clone()`
 *   tee backpressure bug), while accumulating chunks to write the complete `Response` into
 *   `web-latex-wasm-v2` once the stream finishes.
 * - Falls back cleanly to `arrayBuffer()` when `response.body` is unavailable.
 * - Passes Range requests safely through without attempting to cache 206 responses.
 *
 * @param {Request} request
 * @param {FetchEvent} [event]
 * @returns {Promise<Response>}
 */
async function handleWasmFetch(request, event) {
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
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const isHtmlFallback = contentType.includes('text/html');
  if (cache && response.status === 200 && response.type !== 'opaque' && !isRangeRequest && !isHtmlFallback) {
    if (!response.body || typeof response.body.getReader !== 'function') {
      // Fallback when ReadableStream body is unavailable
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
    }

    // Stream chunks downstream immediately for live download progress while accumulating
    // chunks to persist the complete response to CacheStorage once the stream finishes
    // (avoiding Chromium's response.clone() tee backpressure bug on 30–105 MB payloads).
    const reader = response.body.getReader();
    /** @type {Uint8Array[]} */
    const chunks = [];
    let totalBytes = 0;

    let finishCacheTask = () => {};
    const cacheDonePromise = new Promise((resolve) => {
      finishCacheTask = resolve;
    });
    if (event && typeof event.waitUntil === 'function') {
      event.waitUntil(cacheDonePromise);
    }

    const streamHeaders = new Headers(response.headers);
    const rawEncoding = (streamHeaders.get('content-encoding') || '').trim().toLowerCase();
    const hadContentEncoding = Boolean(rawEncoding && rawEncoding !== 'identity');
    streamHeaders.delete('content-encoding');
    streamHeaders.delete('transfer-encoding');
    if (hadContentEncoding) {
      streamHeaders.delete('content-length');
    }

    const passthroughStream = new ReadableStream({
      async pull(controller) {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              controller.close();
              const cacheHeaders = new Headers(response.headers);
              cacheHeaders.delete('content-encoding');
              cacheHeaders.delete('transfer-encoding');
              cacheHeaders.set('content-length', String(totalBytes));
              const blob = new Blob(chunks, {
                type: cacheHeaders.get('content-type') || '',
              });
              chunks.length = 0;
              try {
                await cache.put(
                  cacheKey,
                  new Response(blob, {
                    status: response.status,
                    statusText: response.statusText,
                    headers: cacheHeaders,
                  })
                );
              } catch {
                // Ignore cache write errors (e.g. storage quota exceeded)
              } finally {
                finishCacheTask();
              }
              return;
            }

            if (value && value.byteLength > 0) {
              chunks.push(value);
              totalBytes += value.byteLength;
              controller.enqueue(value);
              return;
            }
          }
        } catch (err) {
          chunks.length = 0;
          finishCacheTask();
          controller.error(err);
        }
      },
      async cancel(reason) {
        chunks.length = 0;
        finishCacheTask();
        try {
          await reader.cancel(reason);
        } catch {
          // Ignore upstream cancel errors
        }
      },
    });

    return new Response(passthroughStream, {
      status: response.status,
      statusText: response.statusText,
      headers: streamHeaders,
    });
  }

  return response;
}

/**
 * Network-first handler for same-origin navigation requests with App Shell cache fallback.
 * Caches `200 OK` HTML responses so offline reload works reliably.
 *
 * @param {Request} request
 * @returns {Promise<Response>}
 */
async function handleNavigationFetch(request) {
  let cache = null;
  try {
    cache = await caches.open(SHELL_CACHE_NAME);
  } catch {
    cache = null;
  }

  try {
    const response = await fetch(request);
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (
      cache &&
      response.status === 200 &&
      response.type !== 'opaque' &&
      contentType.includes('text/html')
    ) {
      try {
        await cache.put(request, response.clone());
      } catch {
        // Ignore cache write errors (e.g. quota exceeded)
      }
    }
    return response;
  } catch (networkErr) {
    if (cache) {
      try {
        const directMatch = await cache.match(request);
        if (directMatch) {
          return directMatch;
        }
        const scopeRoot = self.registration?.scope || `${self.location.origin}/`;
        const rootMatch =
          (await cache.match(scopeRoot)) ||
          (await cache.match(`${self.location.origin}/index.html`)) ||
          (await cache.match(`${self.location.origin}/`));
        if (rootMatch) {
          return rootMatch;
        }
      } catch {
        // Fall through to original network error
      }
    }
    throw networkErr;
  }
}

/**
 * Stale-while-revalidate handler for same-origin production App Shell assets.
 *
 * @param {Request} request
 * @param {FetchEvent} event
 * @returns {Promise<Response>}
 */
async function handleShellAssetFetch(request, event) {
  let cache = null;
  try {
    cache = await caches.open(SHELL_CACHE_NAME);
  } catch {
    cache = null;
  }

  let cached = null;
  if (cache) {
    try {
      cached = await cache.match(request);
    } catch {
      cached = null;
    }
  }

  const networkPromise = fetch(request).then(async (response) => {
    if (cache && response.status === 200 && response.type !== 'opaque') {
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const pathname = new URL(request.url).pathname;
      const isHtmlAsset = /\.html?$/i.test(pathname);
      if (!contentType.includes('text/html') || isHtmlAsset) {
        try {
          await cache.put(request, response.clone());
        } catch {
          // Ignore cache write errors
        }
      }
    }
    return response;
  });

  if (cached) {
    if (typeof event.waitUntil === 'function') {
      event.waitUntil(networkPromise.catch(() => {}));
    } else {
      networkPromise.catch(() => {});
    }
    return cached;
  }

  return networkPromise;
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
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(SHELL_CACHE_NAME);
        const urlsToPrecache = ['./', './index.html'];
        await Promise.allSettled(
          urlsToPrecache.map(async (url) => {
            const response = await fetch(url, { cache: 'no-cache' });
            const contentType = (response.headers.get('content-type') || '').toLowerCase();
            if (
              response.status === 200 &&
              response.type !== 'opaque' &&
              contentType.includes('text/html')
            ) {
              await cache.put(url, response);
            }
          })
        );
      } catch {
        // Non-fatal: precaching is best-effort (e.g. offline install or dev server)
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(
            (key) =>
              (key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME) ||
              (key.startsWith(SHELL_CACHE_PREFIX) && key !== SHELL_CACHE_NAME) ||
              key.startsWith(LEGACY_SHELL_CACHE_PREFIX)
          )
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  if (isWasmAssetRequest(event.request)) {
    event.respondWith(handleWasmFetch(event.request, event));
    return;
  }

  if (isSameOriginNavigationRequest(event.request)) {
    event.respondWith(handleNavigationFetch(event.request));
    return;
  }

  if (isShellAssetRequest(event.request)) {
    event.respondWith(handleShellAssetFetch(event.request, event));
  }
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
