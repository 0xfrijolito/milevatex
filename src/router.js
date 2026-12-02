/**
 * Zero-dependency SPA routing helpers for MilevaTeX's 3 primary endpoints:
 * - `/`          -> Landing page (`view: 'frontpage'`)
 * - `/dashboard` -> Dashboard (`view: 'dashboard'`)
 * - `/workspace` -> Collaborative Editor (`view: 'workspace'`)
 *
 * Preserves URL fragments (`#room-xxxx!k=<secret>`) untouched on redirects so
 * E2E encryption keys never leave the client.
 */

import { parseRoomHashWithKey, formatRoomHash } from './crypto.js';

export const ROUTES = Object.freeze({
  LANDING: '/',
  DASHBOARD: '/dashboard',
  WORKSPACE: '/workspace',
});

export const DASHBOARD_SECTIONS = Object.freeze([
  'overview',
  'library-projects',
  'library-recent',
  'library-favorites',
  'explorer-templates',
  'explorer-packages',
  'jump-back',
  'settings',
]);

export const LANDING_ANCHOR_HASHES = new Set([
  'top',
  'how-it-works',
  'features',
  'templates',
  'philosophy',
  'technology',
  'faq',
]);

/**
 * Normalizes a URL pathname by collapsing duplicate slashes, stripping trailing
 * slashes (except `'/'`), and treating `'/index.html'` as `'/'`.
 *
 * @param {string} [pathname='/']
 * @returns {string}
 */
export function normalizePathname(pathname = '/') {
  const raw = typeof pathname === 'string' ? pathname.trim() : '';
  if (!raw) {
    return ROUTES.LANDING;
  }

  let normalized = raw.replace(/\/+/g, '/');
  if (!normalized.startsWith('/')) {
    normalized = `/${normalized}`;
  }
  if (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  if (normalized.toLowerCase() === '/index.html') {
    return ROUTES.LANDING;
  }
  return normalized;
}

/**
 * Builds a canonical `/workspace` URL preserving an optional query string and
 * `#room-xxxx` / `#room-xxxx!k=<secret>` hash fragment.
 *
 * @param {string} roomId
 * @param {string | null | undefined} [encryptionKey=null]
 * @param {string} [search='']
 * @returns {string}
 */
export function buildWorkspaceUrl(roomId, encryptionKey = null, search = '') {
  const cleanSearch = typeof search === 'string' ? search : '';
  const normalizedSearch =
    cleanSearch && !cleanSearch.startsWith('?') ? `?${cleanSearch}` : cleanSearch;
  return `${ROUTES.WORKSPACE}${normalizedSearch}${formatRoomHash(roomId, encryptionKey)}`;
}

/**
 * Builds a canonical `/dashboard` URL with an optional `#<section>` hash.
 *
 * @param {string} [section='overview']
 * @returns {string}
 */
export function buildDashboardUrl(section = 'overview') {
  const cleanSection = typeof section === 'string' ? section.replace(/^#/, '').trim() : '';
  return cleanSection && cleanSection !== 'overview'
    ? `${ROUTES.DASHBOARD}#${cleanSection}`
    : ROUTES.DASHBOARD;
}

/**
 * Resolves a browser `{ pathname, search, hash }` location into a deterministic
 * SPA route descriptor with optional canonical `redirectUrl`.
 *
 * @param {{ pathname?: string, search?: string, hash?: string }} [location]
 * @returns {{
 *   view: 'frontpage' | 'dashboard' | 'workspace',
 *   pathname: '/' | '/dashboard' | '/workspace',
 *   redirectUrl: string | null,
 *   roomId: string | null,
 *   key: string | null,
 *   anchor: string | null,
 *   dashboardSection: string | null
 * }}
 */
export function resolveRouteLocation({ pathname = '/', search = '', hash = '' } = {}) {
  const rawPathname = typeof pathname === 'string' && pathname ? pathname : '/';
  const normalizedPath = normalizePathname(rawPathname);
  const safeSearch = typeof search === 'string' ? search : '';
  const safeHash = typeof hash === 'string' ? hash : '';
  const normalizedHash = safeHash ? (safeHash.startsWith('#') ? safeHash : `#${safeHash}`) : '';
  const rawHash = normalizedHash.replace(/^#/, '').trim();
  const { roomId, key } = parseRoomHashWithKey(normalizedHash);

  // Case A: /workspace (or /workspace/...)
  if (normalizedPath === ROUTES.WORKSPACE || normalizedPath.startsWith(`${ROUTES.WORKSPACE}/`)) {
    if (roomId) {
      return {
        view: 'workspace',
        pathname: ROUTES.WORKSPACE,
        redirectUrl:
          rawPathname !== ROUTES.WORKSPACE
            ? `${ROUTES.WORKSPACE}${safeSearch}${normalizedHash}`
            : null,
        roomId,
        key,
        anchor: null,
        dashboardSection: null,
      };
    }
    return {
      view: 'dashboard',
      pathname: ROUTES.DASHBOARD,
      redirectUrl: ROUTES.DASHBOARD,
      roomId: null,
      key: null,
      anchor: null,
      dashboardSection: 'overview',
    };
  }

  // Case B: /dashboard (or /dashboard/...)
  if (normalizedPath === ROUTES.DASHBOARD || normalizedPath.startsWith(`${ROUTES.DASHBOARD}/`)) {
    const isKnownDashboardSection = DASHBOARD_SECTIONS.includes(rawHash);
    if (roomId && !isKnownDashboardSection) {
      return {
        view: 'workspace',
        pathname: ROUTES.WORKSPACE,
        redirectUrl: buildWorkspaceUrl(roomId, key, safeSearch),
        roomId,
        key,
        anchor: null,
        dashboardSection: null,
      };
    }

    const dashboardSection = isKnownDashboardSection ? rawHash : 'overview';
    return {
      view: 'dashboard',
      pathname: ROUTES.DASHBOARD,
      redirectUrl:
        rawPathname !== ROUTES.DASHBOARD
          ? `${ROUTES.DASHBOARD}${safeSearch}${rawHash ? `#${rawHash}` : ''}`
          : null,
      roomId: null,
      key: null,
      anchor: null,
      dashboardSection,
    };
  }

  // Case C: / (or unknown fallback)
  // Note: Check LANDING_ANCHOR_HASHES first so #top, #features, #how-it-works, etc.
  // on the landing page are NEVER mistaken for a room ID!
  const isLandingAnchor = Boolean(rawHash && LANDING_ANCHOR_HASHES.has(rawHash));
  if (roomId && !isLandingAnchor) {
    return {
      view: 'workspace',
      pathname: ROUTES.WORKSPACE,
      redirectUrl: `${ROUTES.WORKSPACE}${safeSearch}${normalizedHash}`,
      roomId,
      key,
      anchor: null,
      dashboardSection: null,
    };
  }

  if (normalizedPath !== ROUTES.LANDING) {
    return {
      view: 'frontpage',
      pathname: ROUTES.LANDING,
      redirectUrl: ROUTES.LANDING,
      roomId: null,
      key: null,
      anchor: null,
      dashboardSection: null,
    };
  }

  return {
    view: 'frontpage',
    pathname: ROUTES.LANDING,
    redirectUrl: rawPathname !== ROUTES.LANDING ? `${ROUTES.LANDING}${safeSearch}${normalizedHash}` : null,
    roomId: null,
    key: null,
    anchor: rawHash || null,
    dashboardSection: null,
  };
}
