import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import * as Y from 'yjs';

import {
  ROUTES,
  DASHBOARD_SECTIONS,
  normalizePathname,
  buildWorkspaceUrl,
  buildDashboardUrl,
  resolveRouteLocation,
} from '../src/router.js';
import {
  PACKAGE_CATEGORIES,
  USEFUL_LATEX_PACKAGES,
  getPackageById,
  filterPackages,
} from '../src/packages-catalog.js';
import {
  PROJECTS_STORAGE_KEY,
  RECENT_ROOMS_KEY,
  loadProjects,
  upsertProject,
  renameProject,
  toggleProjectFavorite,
  removeProject,
  syncProjectsWithIndexedDb,
  filterLibraryProjects,
  getJumpBackProjects,
  calculateUserStorageUsage,
  getGuestProfile,
} from '../src/projects-store.js';
import {
  VALID_DASHBOARD_SECTIONS,
  normalizeDashboardSection,
  createDashboardController,
} from '../src/ui/dashboard.js';

const cloudflareWorkersLoaderHook = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') {
    return {
      shortCircuit: true,
      url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }',
    };
  }
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(cloudflareWorkersLoaderHook)}`);

const { default: workerEntrypoint, CONTENT_SECURITY_POLICY } = await import('../worker/index.js');

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
    _dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function createMockIdb() {
  const databases = new Map();
  return {
    open(dbName) {
      const req = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        const isNew = !databases.has(dbName);
        if (isNew) databases.set(dbName, new Map());
        const stores = databases.get(dbName);
        const db = {
          objectStoreNames: { contains: (n) => stores.has(n) },
          createObjectStore(n) {
            if (!stores.has(n)) stores.set(n, new Map());
            return {};
          },
          close() {},
          transaction(storeName) {
            const storeMap = stores.get(storeName) || new Map();
            const tx = {
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore() {
                return {
                  get(key) {
                    const r = { result: undefined, onsuccess: null };
                    queueMicrotask(() => {
                      r.result = storeMap.get(key);
                      r.onsuccess?.({ target: r });
                      tx.oncomplete?.({ target: tx });
                    });
                    return r;
                  },
                  put(val, key) {
                    storeMap.set(key, val);
                    const r = { result: key, onsuccess: null };
                    queueMicrotask(() => {
                      r.onsuccess?.({ target: r });
                      tx.oncomplete?.({ target: tx });
                    });
                    return r;
                  },
                  delete(key) {
                    storeMap.delete(key);
                    const r = { onsuccess: null };
                    queueMicrotask(() => {
                      r.onsuccess?.({ target: r });
                      tx.oncomplete?.({ target: tx });
                    });
                    return r;
                  },
                  getAllKeys() {
                    const r = { result: [], onsuccess: null };
                    queueMicrotask(() => {
                      r.result = Array.from(storeMap.keys());
                      r.onsuccess?.({ target: r });
                      tx.oncomplete?.({ target: tx });
                    });
                    return r;
                  },
                  clear() {
                    storeMap.clear();
                    const r = { onsuccess: null };
                    queueMicrotask(() => {
                      r.onsuccess?.({ target: r });
                      tx.oncomplete?.({ target: tx });
                    });
                    return r;
                  },
                };
              },
            };
            return tx;
          },
        };
        req.result = db;
        if (isNew) req.onupgradeneeded?.({ target: req });
        req.onsuccess?.({ target: req });
      });
      return req;
    },
  };
}

describe('SPA Router (/, /dashboard, /workspace) — src/router.js', () => {
  it('normalizes pathnames and builds canonical dashboard & workspace URLs', () => {
    assert.equal(normalizePathname(''), '/');
    assert.equal(normalizePathname('/index.html'), '/');
    assert.equal(normalizePathname('/dashboard/'), '/dashboard');
    assert.equal(normalizePathname('//workspace///'), '/workspace');

    assert.equal(buildDashboardUrl(), '/dashboard');
    assert.equal(buildDashboardUrl('overview'), '/dashboard');
    assert.equal(buildDashboardUrl('library-favorites'), '/dashboard#library-favorites');
    assert.equal(
      buildWorkspaceUrl('room-a1b2c3d4', 'my-secret'),
      '/workspace#room-a1b2c3d4!k=my-secret'
    );
  });

  it('resolves /, /dashboard, and /workspace routes and preserves #room!k= secrets on redirect', () => {
    // 1. Landing page + section anchors stay on frontpage
    assert.equal(resolveRouteLocation({ pathname: '/', hash: '' }).view, 'frontpage');
    const feat = resolveRouteLocation({ pathname: '/', hash: '#features' });
    assert.equal(feat.view, 'frontpage');
    assert.equal(feat.anchor, 'features');
    assert.equal(feat.redirectUrl, null);

    // 2. Legacy /#room-xxxx!k=secret redirects to /workspace#room-xxxx!k=secret untouched
    const legacyEncrypted = resolveRouteLocation({
      pathname: '/',
      search: '?ws=1',
      hash: '#room-abc12345!k=superSecretKey99',
    });
    assert.equal(legacyEncrypted.view, 'workspace');
    assert.equal(legacyEncrypted.roomId, 'room-abc12345');
    assert.equal(legacyEncrypted.key, 'superSecretKey99');
    assert.equal(legacyEncrypted.redirectUrl, '/workspace?ws=1#room-abc12345!k=superSecretKey99');

    // 3. /dashboard resolves known sections and defaults unknown hashes to overview
    for (const sec of DASHBOARD_SECTIONS) {
      const resolved = resolveRouteLocation({ pathname: '/dashboard', hash: `#${sec}` });
      assert.equal(resolved.view, 'dashboard');
      assert.equal(resolved.dashboardSection, sec);
    }

    // 4. /workspace without a room hash redirects cleanly to /dashboard
    const bareWorkspace = resolveRouteLocation({ pathname: '/workspace', hash: '' });
    assert.equal(bareWorkspace.view, 'dashboard');
    assert.equal(bareWorkspace.redirectUrl, '/dashboard');

    // 5. /workspace with valid room hash opens workspace directly
    const activeWorkspace = resolveRouteLocation({
      pathname: '/workspace',
      hash: '#room-xyz98765!k=key123',
    });
    assert.equal(activeWorkspace.view, 'workspace');
    assert.equal(activeWorkspace.redirectUrl, null);
    assert.equal(activeWorkspace.roomId, 'room-xyz98765');
    assert.equal(activeWorkspace.key, 'key123');
  });
});

describe('Useful LaTeX Packages Catalog — src/packages-catalog.js', () => {
  it('provides 12 curated bundled packages with unique IDs, runnable starterFiles, and category/search filtering', () => {
    assert.equal(USEFUL_LATEX_PACKAGES.length, 12);
    const ids = new Set();
    for (const pkg of USEFUL_LATEX_PACKAGES) {
      assert.ok(pkg.id && !ids.has(pkg.id), `Duplicate or empty package id: ${pkg.id}`);
      ids.add(pkg.id);
      assert.ok(PACKAGE_CATEGORIES.includes(pkg.category));
      assert.equal(pkg.bundled, true);
      assert.match(pkg.usepackage, /\\usepackage/);
      assert.match(pkg.starterFiles['main.tex'], /\\documentclass[\s\S]*\\begin\{document\}/);
      assert.equal(getPackageById(pkg.id), pkg);
    }

    const mathPkgs = filterPackages({ category: 'Math' });
    assert.ok(mathPkgs.length >= 2 && mathPkgs.every((p) => p.category === 'Math'));

    const tikzSearch = filterPackages({ query: 'commutative' });
    assert.ok(tikzSearch.some((p) => p.id === 'tikz'));
  });
});

describe('Dashboard Projects Store, Storage Meter & Guest Status — src/projects-store.js', () => {
  it('manages CRUD, favorites, Jump Back ranking, and strictly strips E2E keys from storage', async () => {
    const storage = createMemoryStorage();
    const mockIdb = createMockIdb();

    // Upsert with accidental !k= fragment must NEVER persist the key
    const p1 = upsertProject(
      {
        roomId: '#room-secret01!k=DO_NOT_STORE_ME',
        title: 'Confidential Preprint',
        encrypted: true,
        wordCount: 3200,
        fileCount: 4,
        snapshotCount: 5,
        byteSize: 98000,
      },
      storage
    );
    assert.equal(p1.roomId, 'room-secret01');
    const rawDump = JSON.stringify(storage._dump());
    assert.equal(rawDump.includes('DO_NOT_STORE_ME'), false, 'Secret key must never enter storage');

    upsertProject(
      {
        roomId: 'room-starter2',
        title: 'Quick Scratchpad',
        encrypted: false,
        wordCount: 15,
        fileCount: 1,
        snapshotCount: 0,
        byteSize: 512,
      },
      storage
    );

    // Toggle favorite & rename
    const fav = toggleProjectFavorite('room-secret01', storage);
    assert.equal(fav.favorite, true);
    const renamed = renameProject('room-secret01', '  Revised Algebraic Paper  ', storage);
    assert.equal(renamed.title, 'Revised Algebraic Paper');

    const all = loadProjects(storage);
    assert.equal(all.length, 2);
    assert.equal(filterLibraryProjects(all, { tab: 'favorites' }).length, 1);
    assert.equal(filterLibraryProjects(all, { query: 'Algebraic' })[0].roomId, 'room-secret01');

    // Jump Back ranks advanced manuscript above nearly empty scratchpad
    const jumpBack = getJumpBackProjects(all, 2);
    assert.equal(jumpBack[0].roomId, 'room-secret01');

    // Sync with IndexedDB extracts \title{...}, word count, file count, and calculates storage
    const ydoc = new Y.Doc();
    ydoc
      .getText('main.tex')
      .insert(0, '\\documentclass{article}\\title{Extracted From Yjs}\\begin{document}One two three four.\\end{document}');
    ydoc.getMap('files').set('refs.bib', { type: 'text', content: '@book{a, title={B}}' });
    const update = Y.encodeStateAsUpdate(ydoc);
    ydoc.destroy();

    await new Promise((resolve) => {
      const req = mockIdb.open('web-latex-rooms');
      req.onupgradeneeded = () => req.result.createObjectStore('rooms');
      req.onsuccess = () => {
        const tx = req.result.transaction('rooms');
        tx.objectStore('rooms').put({ update, updatedAt: Date.now() }, 'room-orphan99');
        tx.oncomplete = resolve;
      };
    });

    const synced = await syncProjectsWithIndexedDb({ storage, indexedDB: mockIdb });
    const orphan = synced.find((p) => p.roomId === 'room-orphan99');
    assert.ok(orphan);
    assert.equal(orphan.title, 'Extracted From Yjs');
    assert.equal(orphan.fileCount, 2);
    assert.ok(orphan.wordCount >= 4);

    const usage = await calculateUserStorageUsage({ storage, indexedDB: mockIdb });
    assert.ok(usage.totalBytes >= update.byteLength);
    assert.equal(usage.breakdown.roomsBytes, update.byteLength);
    assert.equal(usage.breakdown.roomsCount, 1);

    const guest = getGuestProfile({ storage });
    assert.equal(guest.authenticated, false);
    assert.equal(guest.role, 'Guest');
    assert.equal(guest.badge, 'GUEST');

    await removeProject('room-orphan99', { storage, indexedDB: mockIdb });
    assert.equal(loadProjects(storage).some((p) => p.roomId === 'room-orphan99'), false);
    assert.ok(storage.getItem(PROJECTS_STORAGE_KEY));
    assert.ok(storage.getItem(RECENT_ROOMS_KEY));
  });
});

describe('Cloudflare Worker SPA endpoints & Dashboard HTML integration', () => {
  it('serves index.html fallback with CSP and no-cache headers on /dashboard and /workspace', async () => {
    const htmlBody = '<!doctype html><html><body>MilevaTeX</body></html>';
    const env = {
      COLLAB_ROOM: { idFromName: () => 'id', get: () => ({ fetch: async () => new Response('ok') }) },
      ASSETS: {
        async fetch(req) {
          const u = new URL(req.url);
          if (u.pathname === '/' || u.pathname === '/index.html') {
            return new Response(htmlBody, {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            });
          }
          return new Response('Not Found', { status: 404 });
        },
      },
    };

    for (const path of ['/dashboard', '/dashboard/', '/workspace', '/workspace/']) {
      const res = await workerEntrypoint.fetch(new Request(`https://milevatex.com${path}`), env);
      assert.equal(res.status, 200, `Expected 200 SPA fallback for ${path}`);
      assert.equal(await res.text(), htmlBody);
      assert.equal(res.headers.get('Content-Security-Policy'), CONTENT_SECURITY_POLICY);
      assert.equal(res.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate');
    }
  });

  it('verifies Dashboard container, section normalizer, and primary navigation hooks in index.html', () => {
    assert.equal(VALID_DASHBOARD_SECTIONS.length, 8);
    assert.equal(normalizeDashboardSection('#favorites'), 'library-favorites');
    assert.equal(normalizeDashboardSection('packages'), 'explorer-packages');
    assert.equal(normalizeDashboardSection('unknown'), 'overview');
    assert.equal(typeof createDashboardController, 'function');

    const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    assert.match(indexHtml, /<div id="dashboard" class="dashboard-shell" hidden><\/div>/);
    assert.match(indexHtml, /id="btn-open-dashboard"[\s\S]*?href="\/dashboard"/);
    assert.match(indexHtml, /id="btn-header-dashboard"[\s\S]*?href="\/dashboard"/);
    assert.match(indexHtml, /id="btn-back-dashboard"/);
    assert.equal(ROUTES.DASHBOARD, '/dashboard');
    assert.equal(ROUTES.WORKSPACE, '/workspace');
  });
});
