/**
 * Shared WebAssembly asset URL resolution and Service Worker cache utilities.
 * Safe to import from main-thread modules, ES module Web Workers, and Node tests.
 */

export const CORE_WASM_ASSETS = Object.freeze([
  'busytex.wasm',
  'texlive-basic.data',
  'texlive-extra.tar.gz',
]);

/**
 * Normalize a WASM asset base URL so it always ends with `/` and resolves cleanly
 * across Vite dev (`/src/worker.js`), production builds (`/assets/worker-*.js`),
 * sub-path deployments, cross-origin CDNs (e.g. Cloudflare R2), and Node tests.
 *
 * @param {string} [rawUrl]
 * @param {string} [anchorHref]
 * @returns {string}
 */
export function normalizeWasmBaseUrl(rawUrl, anchorHref) {
  const raw = typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : './wasm/';
  if (/^https?:\/\//i.test(raw)) {
    return raw.endsWith('/') ? raw : `${raw}/`;
  }

  let anchor = '';
  if (typeof anchorHref === 'string' && anchorHref.trim()) {
    anchor = anchorHref.trim();
  } else if (typeof window !== 'undefined' && window.location?.href) {
    anchor = window.location.href;
  } else if (typeof self !== 'undefined' && self.location?.href) {
    anchor = self.location.href;
  }

  if (!anchor) {
    return raw.endsWith('/') ? raw : `${raw}/`;
  }

  try {
    if (raw.startsWith('/')) {
      const resolved = new URL(raw, anchor).href;
      return resolved.endsWith('/') ? resolved : `${resolved}/`;
    }

    const anchorUrl = new URL(anchor);
    const baseAnchor = /\/(src|assets)\/[^/]+$/.test(anchorUrl.pathname)
      ? new URL('../', anchorUrl).href
      : anchorUrl.href;
    const resolved = new URL(raw, baseAnchor).href;
    return resolved.endsWith('/') ? resolved : `${resolved}/`;
  } catch {
    return raw.endsWith('/') ? raw : `${raw}/`;
  }
}

/**
 * Query the active Service Worker (`public/sw.js`) for `/wasm/` cache status.
 * Matches cached URLs against the normalized `wasmBaseUrl` when provided.
 * Safe in Node / non-SW environments (returns `null`).
 *
 * @param {string} [wasmBaseUrl='']
 * @returns {Promise<{ cached: boolean, cachedCount: number, cachedUrls: string[] } | null>}
 */
export async function queryServiceWorkerCacheStatus(wasmBaseUrl = '') {
  if (
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    typeof MessageChannel === 'undefined'
  ) {
    return null;
  }

  const sw = navigator.serviceWorker;
  const hadController = Boolean(sw.controller);
  let target = sw.controller || null;

  if (!target && sw.ready && typeof sw.ready.then === 'function') {
    try {
      const reg = await Promise.race([
        sw.ready,
        new Promise((resolve) => setTimeout(() => resolve(null), 1000)),
      ]);
      target = sw.controller || reg?.active || null;
    } catch {
      target = null;
    }
  }

  if (!target) {
    return null;
  }

  const normalizedBase =
    typeof wasmBaseUrl === 'string' && wasmBaseUrl.trim()
      ? normalizeWasmBaseUrl(wasmBaseUrl)
      : '';
  const responseTimeoutMs = hadController ? 500 : 1000;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    const channel = new MessageChannel();
    const timer = setTimeout(() => finish(null), responseTimeoutMs);

    channel.port1.onmessage = (event) => {
      const data = event.data;
      if (data && data.type === 'CACHE_STATUS') {
        const urls = Array.isArray(data.cachedUrls)
          ? data.cachedUrls.filter((u) => typeof u === 'string')
          : [];
        const matchingUrls = normalizedBase
          ? urls.filter((u) => u.startsWith(normalizedBase))
          : urls;
        const hasCoreWasm = CORE_WASM_ASSETS.every((asset) =>
          matchingUrls.some((u) => u.includes(asset))
        );
        finish({
          cached: hasCoreWasm || matchingUrls.length >= 5,
          cachedCount: matchingUrls.length,
          cachedUrls: matchingUrls,
        });
      } else {
        finish(null);
      }
    };

    try {
      target.postMessage({ type: 'GET_CACHE_STATUS' }, [channel.port2]);
    } catch {
      finish(null);
    }
  });
}

/**
 * Wait briefly for the Service Worker to take control of the page (`controller`)
 * so cold-start WASM downloads are intercepted and cached on the very first run.
 * Safe in Node / non-SW environments (returns `false`).
 *
 * @param {number} [timeoutMs=1500]
 * @returns {Promise<boolean>}
 */
export function waitForServiceWorkerControl(timeoutMs = 1500) {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return Promise.resolve(false);
  }

  const sw = navigator.serviceWorker;
  if (sw.controller) {
    return Promise.resolve(true);
  }

  const effectiveTimeout =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0;
  if (effectiveTimeout === 0) {
    return Promise.resolve(Boolean(sw.controller));
  }

  return new Promise((resolve) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (typeof sw.removeEventListener === 'function') {
        sw.removeEventListener('controllerchange', onControllerChange);
      }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Boolean(sw.controller));
    };

    const onControllerChange = () => {
      finish();
    };

    const timer = setTimeout(finish, effectiveTimeout);

    if (typeof sw.addEventListener === 'function') {
      sw.addEventListener('controllerchange', onControllerChange);
    }

    if (sw.ready && typeof sw.ready.then === 'function') {
      sw.ready
        .then(() => {
          if (sw.controller) {
            finish();
          }
        })
        .catch(() => {
          // Ignore ready rejection; timeout will settle cleanly
        });
    }
  });
}
