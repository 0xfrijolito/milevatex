/**
 * MilevaTeX Dashboard UI Controller (`/dashboard`).
 *
 * Implements the Solarized Light & Solarized Dark Flat / Brutalist workspace hub:
 *  - Top Bar: Brand + `<- LANDING`, Quick Join Room, `+ NEW PROJECT` creator,
 *    Theme toggle, and live Guest Connection Pill (`Guest · No Login`).
 *  - Left Sidebar: Overview, Library (`Proyectos`, `Recientes`, `Favoritos`),
 *    Explorer (`Templates`, `Packages utiles`), `Jump Back`, `Settings`,
 *    persistent Local Storage Usage Card, and Guest Session Status Card.
 *  - Main Views: `overview`, `library-projects`, `library-recent`,
 *    `library-favorites`, `explorer-templates`, `explorer-packages`,
 *    `jump-back`, and `settings`.
 *
 * Strict XSS-safe DOM construction via `createElement` and `textContent`.
 */

import {
  SOLARIZED_PEER_COLORS,
  computeInitials,
  normalizeRoomInput,
  parseRoomLink,
} from '../collaboration.js';
import { clearPackageCache, getPackageCacheStats } from '../package-resolver.js';
import {
  PACKAGE_CATEGORIES,
  USEFUL_LATEX_PACKAGES,
  filterPackages,
  getPackageById,
} from '../packages-catalog.js';
import * as persistenceMod from '../persistence.js';
import {
  calculateUserStorageUsage,
  clearAllProjectsMeta,
  filterLibraryProjects,
  getGuestProfile,
  getJumpBackProjects,
  loadProjects,
  removeProject,
  renameProject,
  syncProjectsWithIndexedDb,
  toggleProjectFavorite,
  upsertProject,
} from '../projects-store.js';
import * as snapshotsMod from '../snapshots.js';
import {
  LATEX_TEMPLATES,
  TEMPLATE_CATEGORIES,
  filterTemplates,
  getTemplateById,
} from '../templates.js';
import { resolveEncryptedRoomKeyInput } from './frontpage.js';
import { showConfirmModal } from './modal.js';
import {
  copyTextToClipboard,
  formatBytes,
  formatRelativeTime,
  safeStorageGet,
  safeStorageSet,
} from './utils.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_SOFT_CAP_BYTES = 50 * 1024 * 1024; // 50 MB local storage soft budget

const USER_NAME_KEY = 'weblatex:user-name';
const USER_COLOR_KEY = 'weblatex:user-color';
const COLLAB_USER_PREFS_KEY = 'web-latex:user-prefs:v1';
const COLLAB_SESSION_USER_KEY = 'web-latex:local-user:v1';

const BORDER_WIDTH_KEY = 'weblatex:border-width';
const THEME_STORAGE_KEY = 'weblatex:theme';
const FONT_SIZE_KEY = 'weblatex:font-size';
const WORD_WRAP_KEY = 'weblatex:word-wrap';
const SPELLCHECK_KEY = 'weblatex:spellcheck';
const AUTO_COMPILE_KEY = 'weblatex:auto-compile';
const DRAFT_MODE_KEY = 'weblatex:draft-mode';
const PARTIAL_PDF_KEY = 'weblatex:partial-pdf';
const TEXMF_CDN_URL_KEY = 'weblatex:texmf-cdn-url';

export const VALID_DASHBOARD_SECTIONS = Object.freeze([
  'overview',
  'library-projects',
  'library-recent',
  'library-favorites',
  'explorer-templates',
  'explorer-packages',
  'jump-back',
  'settings',
]);

const SECTION_ALIASES = Object.freeze({
  overview: 'overview',
  home: 'overview',
  projects: 'library-projects',
  'library-projects': 'library-projects',
  recent: 'library-recent',
  recents: 'library-recent',
  'library-recent': 'library-recent',
  favorites: 'library-favorites',
  favourites: 'library-favorites',
  starred: 'library-favorites',
  'library-favorites': 'library-favorites',
  templates: 'explorer-templates',
  'explorer-templates': 'explorer-templates',
  packages: 'explorer-packages',
  'explorer-packages': 'explorer-packages',
  'jump-back': 'jump-back',
  jumpback: 'jump-back',
  settings: 'settings',
});

/**
 * Normalize any section identifier or hash into a canonical dashboard section ID.
 * @param {string | null | undefined} raw
 * @returns {string}
 */
export function normalizeDashboardSection(raw) {
  const cleaned = String(raw || '')
    .replace(/^#/, '')
    .trim()
    .toLowerCase();
  return SECTION_ALIASES[cleaned] || 'overview';
}

/**
 * Strict XSS-safe element builder using `document.createElement` and `textContent`.
 *
 * @param {string} tag
 * @param {Record<string, any> | null} [props]
 * @param {...(Node | string | number | null | undefined | false)} children
 * @returns {HTMLElement}
 */
function h(tag, props = null, ...children) {
  const element = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'className') {
        element.className = String(value);
      } else if (key === 'text') {
        element.textContent = String(value);
      } else if (key === 'title') {
        element.title = String(value);
      } else if (key === 'hidden') {
        element.hidden = Boolean(value);
      } else if (key === 'disabled') {
        element.disabled = Boolean(value);
      } else if (key === 'checked') {
        element.checked = Boolean(value);
      } else if (key === 'value') {
        element.value = String(value);
      } else if (key === 'type') {
        element.type = String(value);
      } else if (key === 'placeholder') {
        element.placeholder = String(value);
      } else if (key === 'id') {
        element.id = String(value);
      } else if (key === 'name') {
        element.name = String(value);
      } else if (key === 'htmlFor') {
        element.htmlFor = String(value);
      } else if (key === 'tabIndex') {
        element.tabIndex = Number(value);
      } else if (key === 'spellcheck') {
        element.spellcheck = Boolean(value);
      } else if (key === 'autocomplete') {
        element.autocomplete = String(value);
      } else if (key === 'maxLength') {
        element.maxLength = Number(value);
      } else if (key === 'noValidate') {
        element.noValidate = Boolean(value);
      } else if (key === 'dataset' && typeof value === 'object') {
        for (const [dKey, dVal] of Object.entries(value)) {
          if (dVal !== undefined && dVal !== null) {
            element.dataset[dKey] = String(dVal);
          }
        }
      } else if (key === 'style' && typeof value === 'object') {
        for (const [sKey, sVal] of Object.entries(value)) {
          if (sVal !== undefined && sVal !== null) {
            element.style[sKey] = String(sVal);
          }
        }
      } else if (key === 'onClick' && typeof value === 'function') {
        element.addEventListener('click', value);
      } else if (key.startsWith('aria-') || key === 'role') {
        element.setAttribute(key, String(value));
      } else {
        element.setAttribute(key, String(value));
      }
    }
  }

  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (child instanceof Node) {
      element.appendChild(child);
    } else {
      element.appendChild(document.createTextNode(String(child)));
    }
  }

  return element;
}

/**
 * Create a crisp flat Solarized SVG icon via `createElementNS`.
 * @param {'sun' | 'moon' | 'grid' | 'folder' | 'clock' | 'star' | 'template' | 'package' | 'rocket' | 'sliders'} kind
 * @param {number} [size=15]
 * @returns {SVGElement}
 */
function createIconSvg(kind, size = 15) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'dash-icon');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'square');
  svg.setAttribute('stroke-linejoin', 'miter');
  svg.setAttribute('aria-hidden', 'true');

  const addPath = (d) => {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  };

  if (kind === 'sun') {
    const circle = document.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', '8');
    circle.setAttribute('cy', '8');
    circle.setAttribute('r', '3.1');
    svg.appendChild(circle);
    addPath(
      'M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1'
    );
  } else if (kind === 'moon') {
    addPath('M13.2 9.8A5.6 5.6 0 0 1 6.2 2.8a5.6 5.6 0 1 0 7 7z');
  } else if (kind === 'grid') {
    addPath('M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z');
  } else if (kind === 'folder') {
    addPath('M1.8 3.5h4.4l1.4 1.8h6.6v7.7H1.8z');
  } else if (kind === 'clock') {
    const circle = document.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', '8');
    circle.setAttribute('cy', '8');
    circle.setAttribute('r', '5.8');
    svg.appendChild(circle);
    addPath('M8 4.6V8l2.5 1.6');
  } else if (kind === 'star') {
    addPath('M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z');
  } else if (kind === 'template') {
    addPath('M2.5 2h8l3 3v9h-11zM10.5 2v3h3M5 8.5h6M5 11h4');
  } else if (kind === 'package') {
    addPath('M8 1.6l5.8 3.2v6.4L8 14.4 2.2 11.2V4.8zM2.2 4.8L8 8l5.8-3.2M8 8v6.4');
  } else if (kind === 'rocket') {
    addPath('M9.5 2.2L13.8 6.5l-4.6 4.6-3.7-.6-.6-3.7zM4.8 11.2L2.2 13.8M7.2 6.8l2 2');
  } else if (kind === 'sliders') {
    addPath('M2 4h12M2 8h12M2 12h12M5 2.5v3M11 6.5v3M7 10.5v3');
  }

  return svg;
}

/**
 * Compute a deterministic heuristic progress score & percent when a project
 * entry does not already carry one from `projects-store.js`.
 *
 * @param {object} p
 * @returns {{ score: number, percent: number, stageLabel: string }}
 */
function computeProjectProgress(p) {
  const words = Math.max(0, Number(p.wordCount) || 0);
  const files = Math.max(1, Number(p.fileCount) || 1);
  const snaps = Math.max(0, Number(p.snapshotCount) || 0);
  const bytes = Math.max(0, Number(p.byteSize) || 0);

  const hasStoreScore = Number.isFinite(p.progressScore);
  const rawScore = hasStoreScore
    ? Number(p.progressScore)
    : Number.isFinite(p.score)
    ? Number(p.score)
    : words * 1.2 + Math.max(0, files - 1) * 90 + snaps * 65 + Math.round(bytes / 120);

  let percent = Number.isFinite(p.progressPercent) ? Number(p.progressPercent) : NaN;
  if (!Number.isFinite(percent)) {
    percent = hasStoreScore
      ? Math.round(Math.min(100, Math.max(8, (rawScore / 115) * 100)))
      : Math.round(Math.min(100, Math.max(8, (Math.log10(rawScore + 15) - 1.1) * 44)));
  }
  percent = Math.max(6, Math.min(100, Math.round(percent)));

  let stageLabel = 'Starter';
  if (words >= 1200 || (words >= 500 && files >= 2) || snaps >= 5) {
    stageLabel = 'Advanced Manuscript';
  } else if (words >= 350 || files >= 2 || snaps >= 2) {
    stageLabel = 'In Progress';
  } else if (words >= 80 || bytes >= 1024) {
    stageLabel = 'Early Draft';
  }

  return { score: Math.round(rawScore), percent, stageLabel };
}

/**
 * Normalize a raw project entry from `projects-store.js` or fallback storage.
 * @param {any} raw
 * @returns {object | null}
 */
function normalizeProjectEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const roomId = String(raw.roomId || raw.id || '').trim();
  if (!roomId) return null;

  const templateId = typeof raw.templateId === 'string'
    ? raw.templateId
    : typeof raw.template === 'string'
    ? raw.template
    : '';
  const knownTpl = templateId ? getTemplateById(templateId) : undefined;
  const templateName =
    (typeof raw.templateName === 'string' && raw.templateName.trim()) ||
    knownTpl?.name ||
    (templateId && templateId !== 'blank' ? templateId : '');

  const wordCount = Number.isFinite(raw.wordCount)
    ? Math.max(0, Math.round(raw.wordCount))
    : Number.isFinite(raw.words)
    ? Math.max(0, Math.round(raw.words))
    : 0;

  const fileCount = Number.isFinite(raw.fileCount)
    ? Math.max(1, Math.round(raw.fileCount))
    : Number.isFinite(raw.filesCount)
    ? Math.max(1, Math.round(raw.filesCount))
    : Array.isArray(raw.files) && raw.files.length > 0
    ? raw.files.length
    : 1;

  const snapshotCount = Number.isFinite(raw.snapshotCount)
    ? Math.max(0, Math.round(raw.snapshotCount))
    : Number.isFinite(raw.snapshotsCount)
    ? Math.max(0, Math.round(raw.snapshotsCount))
    : 0;

  const byteSize = Number.isFinite(raw.byteSize)
    ? Math.max(0, raw.byteSize)
    : Number.isFinite(raw.bytes)
    ? Math.max(0, raw.bytes)
    : Number.isFinite(raw.sizeBytes)
    ? Math.max(0, raw.sizeBytes)
    : Number.isFinite(raw.size)
    ? Math.max(0, raw.size)
    : 0;

  const lastVisited = Number.isFinite(raw.lastVisited)
    ? raw.lastVisited
    : Number.isFinite(raw.updatedAt)
    ? raw.updatedAt
    : Number.isFinite(raw.lastOpenedAt)
    ? raw.lastOpenedAt
    : Number.isFinite(raw.createdAt)
    ? raw.createdAt
    : 0;

  const title =
    typeof raw.title === 'string' && raw.title.trim()
      ? raw.title.trim()
      : typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim()
      : templateName
      ? `${templateName} (${roomId})`
      : `Manuscript #${roomId.replace(/^room-/, '')}`;

  const base = {
    roomId,
    title,
    encrypted: Boolean(raw.encrypted ?? raw.isEncrypted),
    favorite: Boolean(raw.favorite ?? raw.isFavorite ?? raw.starred),
    templateId,
    templateName,
    wordCount,
    fileCount,
    snapshotCount,
    byteSize,
    lastVisited,
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : lastVisited,
    progressScore: raw.progressScore,
    progressPercent: raw.progressPercent,
    score: raw.score,
  };

  const progress = computeProjectProgress(base);
  return {
    ...base,
    progressScore: progress.score,
    progressPercent: progress.percent,
    stageLabel:
      typeof raw.stageLabel === 'string' && raw.stageLabel.trim()
        ? raw.stageLabel.trim()
        : progress.stageLabel,
  };
}

function readBoolStorage(key, fallback) {
  const raw = safeStorageGet(key);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return fallback;
}

/**
 * Create the MilevaTeX `/dashboard` UI controller.
 *
 * @param {object} options
 * @param {HTMLElement | null} options.containerEl
 * @param {any} [options.settings]
 * @param {(payload: { title: string, template: any, encrypted: boolean, passphrase: string }) => void} [options.onCreateProject]
 * @param {(payload: { roomId: string, key: string | null, title?: string }) => void} [options.onOpenProject]
 * @param {() => void} [options.onNavigateLanding]
 * @param {(sectionId: string) => void} [options.onSectionChange]
 * @param {(msg: string, type?: string, duration?: number) => void} [options.showToast]
 */
export function createDashboardController({
  containerEl,
  settings = null,
  onCreateProject,
  onOpenProject,
  onNavigateLanding,
  onSectionChange,
  showToast,
} = {}) {
  let activeSection = 'overview';
  let overviewLibraryTab = 'projects'; // 'projects' | 'recent' | 'favorites'
  let librarySearchQuery = '';
  let librarySortBy = 'recent'; // 'recent' | 'advanced' | 'name' | 'size'
  let templatesSearchQuery = '';
  let templatesCategory = 'All';
  let packagesSearchQuery = '';
  let packagesCategory = 'All';

  // Shared E2E options for Explorer quick-creation (securely ON by default)
  let explorerEncrypted = true;
  let explorerPassphrase = '';

  // Expanded inline states (keyed by roomId)
  let pendingUnlockRoomId = null;
  let editingTitleRoomId = null;
  let mobileSidebarOpen = false;
  let joinPopoverOpen = false;
  let newProjectModalOpen = false;
  let isVisible = false;
  let destroyed = false;

  let cachedProjects = [];
  let cachedStorage = {
    totalBytes: 0,
    softCapBytes: DEFAULT_SOFT_CAP_BYTES,
    roomsBytes: 0,
    snapshotsBytes: 0,
    packagesBytes: 0,
    prefsBytes: 0,
    roomCount: 0,
    snapshotCount: 0,
    packageCount: 0,
    quotaBytes: null,
  };
  let swCacheState = {
    swCoreCached: Boolean(settings?.isCoreCached?.()),
    swCachedCount: 0,
    label: settings?.isCoreCached?.() ? 'WASM Cached' : 'On-Demand',
  };
  let pkgCacheStats = { count: 0, packages: [] };
  let isOnline =
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? navigator.onLine
      : true;

  // --- Store & Profile Helpers with Graceful Fallbacks ---

  function resolveGuestProfile() {
    let storeProfile = null;
    try {
      if (typeof getGuestProfile === 'function') {
        const maybe = getGuestProfile({ online: isOnline });
        if (maybe && typeof maybe === 'object' && typeof maybe.then !== 'function') {
          storeProfile = maybe;
        }
      }
    } catch {
      // Fallback to localStorage keys below
    }

    let collabPrefs = null;
    try {
      const rawSession =
        typeof sessionStorage !== 'undefined'
          ? sessionStorage.getItem(COLLAB_SESSION_USER_KEY)
          : null;
      const rawLocal = safeStorageGet(COLLAB_USER_PREFS_KEY);
      const parsed = rawSession ? JSON.parse(rawSession) : rawLocal ? JSON.parse(rawLocal) : null;
      if (parsed && typeof parsed === 'object') {
        collabPrefs = parsed;
      }
    } catch {
      // Ignore malformed JSON
    }

    const explicitName = safeStorageGet(USER_NAME_KEY);
    const explicitColor = safeStorageGet(USER_COLOR_KEY);

    const name =
      (explicitName && explicitName.trim()) ||
      (typeof storeProfile?.name === 'string' && storeProfile.name.trim()) ||
      (typeof storeProfile?.displayName === 'string' && storeProfile.displayName.trim()) ||
      (typeof collabPrefs?.name === 'string' && collabPrefs.name.trim()) ||
      'Noether';

    const rawColor =
      (explicitColor && /^#[0-9a-fA-F]{6}$/.test(explicitColor.trim()) && explicitColor.trim()) ||
      (typeof storeProfile?.color === 'string' &&
        /^#[0-9a-fA-F]{6}$/.test(storeProfile.color) &&
        storeProfile.color) ||
      (typeof collabPrefs?.color === 'string' &&
        /^#[0-9a-fA-F]{6}$/.test(collabPrefs.color) &&
        collabPrefs.color) ||
      SOLARIZED_PEER_COLORS[3]; // Solarized Blue default

    return {
      name: name.slice(0, 32),
      color: rawColor,
      initials: computeInitials(name),
      isGuest: true,
      online: isOnline,
    };
  }

  function persistGuestProfilePatch(patch = {}) {
    const current = resolveGuestProfile();
    const nextName =
      typeof patch.name === 'string' && patch.name.trim()
        ? patch.name.trim().slice(0, 32)
        : current.name;
    const nextColor =
      typeof patch.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.color)
        ? patch.color
        : current.color;

    safeStorageSet(USER_NAME_KEY, nextName);
    safeStorageSet(USER_COLOR_KEY, nextColor);
    const serialized = JSON.stringify({ name: nextName, color: nextColor });
    safeStorageSet(COLLAB_USER_PREFS_KEY, serialized);
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(COLLAB_SESSION_USER_KEY, serialized);
      }
    } catch {
      // Ignore restricted sessionStorage
    }

    // Keep workspace sidebar settings input in sync if present
    if (typeof document !== 'undefined') {
      const wsNameInput = document.getElementById('input-user-name');
      if (wsNameInput && document.activeElement !== wsNameInput) {
        wsNameInput.value = nextName;
      }
    }
    settings?.renderUserControls?.();

    return {
      name: nextName,
      color: nextColor,
      initials: computeInitials(nextName),
      isGuest: true,
      online: isOnline,
    };
  }

  function loadProjectsSnapshot() {
    try {
      if (typeof loadProjects === 'function') {
        const list = loadProjects();
        if (Array.isArray(list)) {
          return list.map(normalizeProjectEntry).filter(Boolean);
        }
      }
    } catch {
      // Fallback below
    }

    // Fallback: inspect `weblatex:projects-v1` or `weblatex:recent-rooms`
    for (const key of ['weblatex:projects-v1', 'weblatex:projects', 'weblatex:recent-rooms']) {
      const raw = safeStorageGet(key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.map(normalizeProjectEntry).filter(Boolean);
        }
      } catch {
        // Ignore
      }
    }
    return [];
  }

  function filterAndSortProjectsLocal(projects, { mode = 'projects', query = '', sort = 'recent' } = {}) {
    const q = String(query || '').trim().toLowerCase();
    let list = Array.isArray(projects) ? [...projects] : [];

    if (mode === 'favorites' || mode === 'library-favorites') {
      list = list.filter((p) => p.favorite);
    } else if (mode === 'recent' || mode === 'library-recent') {
      list = list.filter((p) => p.lastVisited > 0 || list.length > 0);
    }

    if (q) {
      list = list.filter((p) => {
        const hay = `${p.title} #${p.roomId} ${p.roomId} ${p.templateName} ${p.templateId}`.toLowerCase();
        return hay.includes(q);
      });
    }

    const effectiveSort =
      mode === 'recent' && sort === 'recent' ? 'recent' : sort || 'recent';

    list.sort((a, b) => {
      if (effectiveSort === 'advanced') {
        if (b.progressScore !== a.progressScore) return b.progressScore - a.progressScore;
        return b.lastVisited - a.lastVisited;
      }
      if (effectiveSort === 'name') {
        return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      }
      if (effectiveSort === 'size') {
        if (b.byteSize !== a.byteSize) return b.byteSize - a.byteSize;
        return b.lastVisited - a.lastVisited;
      }
      // Default: recent
      return b.lastVisited - a.lastVisited;
    });

    if (mode === 'recent' || mode === 'library-recent') {
      return list.slice(0, 15);
    }
    return list;
  }

  function getFilteredProjects({ mode = 'projects', query = '', sort = 'recent' } = {}) {
    if (typeof filterLibraryProjects === 'function') {
      try {
        const tabKey =
          mode === 'favorites' || mode === 'library-favorites'
            ? 'favorites'
            : mode === 'recent' || mode === 'library-recent'
            ? 'recent'
            : 'projects';
        const sortMap = {
          recent: 'recent',
          advanced: 'progress',
          progress: 'progress',
          name: 'name',
          size: 'size',
        };
        const resolvedSort = sortMap[sort] || 'recent';
        // Note: In `library-recent`, if user explicitly chooses a non-recent sort dropdown, sort accordingly
        if (tabKey === 'recent' && resolvedSort !== 'recent') {
          return filterAndSortProjectsLocal(cachedProjects, { mode: 'recent', query, sort });
        }
        const res = filterLibraryProjects(cachedProjects, {
          tab: tabKey,
          query,
          sortBy: resolvedSort,
        });
        if (Array.isArray(res)) {
          return res.map(normalizeProjectEntry).filter(Boolean);
        }
      } catch {
        // Use local deterministic fallback below
      }
    }
    return filterAndSortProjectsLocal(cachedProjects, { mode, query, sort });
  }

  function getRankedJumpBackProjects(limit = 3) {
    if (typeof getJumpBackProjects === 'function') {
      try {
        const res = getJumpBackProjects(cachedProjects, limit);
        if (Array.isArray(res)) {
          return res.map(normalizeProjectEntry).filter(Boolean).slice(0, limit);
        }
      } catch {
        // Fallback below
      }
    }
    return [...cachedProjects]
      .sort((a, b) => {
        if (b.progressScore !== a.progressScore) return b.progressScore - a.progressScore;
        return b.lastVisited - a.lastVisited;
      })
      .slice(0, limit);
  }

  function normalizeStorageSnapshot(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const breakdown = src.breakdown && typeof src.breakdown === 'object' ? src.breakdown : {};

    const roomsBytes = Math.max(
      0,
      Number(src.roomsBytes ?? src.projectsBytes ?? breakdown.roomsBytes ?? breakdown.rooms ?? 0) || 0
    );
    const snapshotsBytes = Math.max(
      0,
      Number(src.snapshotsBytes ?? breakdown.snapshotsBytes ?? breakdown.snapshots ?? 0) || 0
    );
    const packagesBytes = Math.max(
      0,
      Number(
        src.packagesBytes ??
          src.pkgCacheBytes ??
          src.texmfBytes ??
          src.packageCacheBytes ??
          breakdown.pkgCacheBytes ??
          breakdown.packagesBytes ??
          breakdown.packages ??
          0
      ) || 0
    );
    const prefsBytes = Math.max(
      0,
      Number(
        src.prefsBytes ??
          src.preferencesBytes ??
          src.localStorageBytes ??
          src.metaBytes ??
          breakdown.localStorageBytes ??
          breakdown.prefsBytes ??
          breakdown.preferences ??
          breakdown.localStorage ??
          0
      ) || 0
    );

    const computedSum = roomsBytes + snapshotsBytes + packagesBytes + prefsBytes;
    const totalBytes = Math.max(
      computedSum,
      Number(src.totalBytes ?? src.usedBytes ?? src.total ?? 0) || 0
    );
    const softCapBytes =
      Number(src.softCapBytes ?? src.limitBytes ?? src.maxBytes ?? src.budgetBytes) > 0
        ? Number(src.softCapBytes ?? src.limitBytes ?? src.maxBytes ?? src.budgetBytes)
        : DEFAULT_SOFT_CAP_BYTES;

    const fallbackSnaps = cachedProjects.reduce((acc, p) => acc + (p.snapshotCount || 0), 0);
    const rawRoomCount =
      src.roomCount ?? src.projectCount ?? src.roomsCount ?? breakdown.roomsCount;
    const rawSnapCount =
      src.snapshotCount ?? src.snapshotsCount ?? breakdown.snapshotsCount;
    const rawPkgCount =
      src.packageCount ?? src.packagesCount ?? breakdown.pkgCacheCount;

    return {
      totalBytes,
      softCapBytes,
      roomsBytes,
      snapshotsBytes,
      packagesBytes,
      prefsBytes,
      roomCount: Number.isFinite(rawRoomCount)
        ? Math.max(cachedProjects.length, Number(rawRoomCount))
        : cachedProjects.length,
      snapshotCount: Number.isFinite(rawSnapCount) ? Number(rawSnapCount) : fallbackSnaps,
      packageCount: Number.isFinite(rawPkgCount) ? Number(rawPkgCount) : pkgCacheStats.count || 0,
      quotaBytes:
        Number.isFinite(src.quotaBytes ?? src.browserQuotaBytes) &&
        Number(src.quotaBytes ?? src.browserQuotaBytes) > 0
          ? Number(src.quotaBytes ?? src.browserQuotaBytes)
          : null,
    };
  }

  // --- Shell DOM Construction ---
  if (!containerEl || typeof document === 'undefined') {
    return {
      show(section) {
        if (section) activeSection = normalizeDashboardSection(section);
      },
      hide() {},
      async refresh() {},
      setActiveSection(section) {
        activeSection = normalizeDashboardSection(section);
      },
      updateSwCacheStatus() {},
      destroy() {
        destroyed = true;
      },
    };
  }

  containerEl.classList.add('dashboard-shell');
  containerEl.textContent = '';

  // Top Bar Elements
  const mobileMenuBtn = h(
    'button',
    {
      type: 'button',
      className: 'btn btn-theme dash-mobile-menu-btn',
      title: 'Toggle dashboard navigation',
      'aria-label': 'Toggle dashboard navigation',
      'aria-expanded': 'false',
      onClick: () => setMobileSidebarOpen(!mobileSidebarOpen),
    },
    '☰'
  );

  const brandBtn = h(
    'button',
    {
      type: 'button',
      className: 'brand-badge brand-badge--interactive dash-brand-btn',
      title: 'MilevaTeX — Return to Landing Page (/)',
      onClick: () => onNavigateLanding?.(),
    },
    'MILEVATEX'
  );

  const landingHintBtn = h(
    'button',
    {
      type: 'button',
      className: 'dash-landing-btn',
      title: 'Visit Landing Page (/)',
      onClick: () => onNavigateLanding?.(),
    },
    '← LANDING'
  );

  const workspaceTagEl = h('span', { className: 'dash-workspace-tag' }, 'DASHBOARD');

  // Quick Join Shared Room inline form + mobile toggle
  const joinInputEl = h('input', {
    type: 'text',
    className: 'dash-input dash-join-input',
    placeholder: '#room-xxxx or invite link',
    autocomplete: 'off',
    spellcheck: false,
    'aria-label': 'Join shared room by ID or invite link',
  });

  const joinErrorPopupEl = h('div', {
    className: 'dash-join-error',
    role: 'alert',
    'aria-live': 'polite',
    hidden: true,
  });

  function setQuickJoinError(msg) {
    joinErrorPopupEl.textContent = msg || '';
    joinErrorPopupEl.hidden = !msg;
    joinInputEl.classList.toggle('is-invalid', Boolean(msg));
    joinInputEl.setAttribute('aria-invalid', msg ? 'true' : 'false');
  }

  joinInputEl.addEventListener('input', () => {
    if (!joinErrorPopupEl.hidden) {
      setQuickJoinError('');
    }
  });

  const joinFormEl = h(
    'form',
    {
      className: 'dash-join-form',
      noValidate: true,
    },
    joinInputEl,
    h('button', { type: 'submit', className: 'btn dash-btn-secondary dash-join-submit' }, 'JOIN'),
    joinErrorPopupEl
  );

  joinFormEl.addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = joinInputEl.value || '';
    if (!raw.trim()) {
      setQuickJoinError('Enter #room-xxxx or paste a shared invite URL.');
      joinInputEl.focus();
      return;
    }
    const parsed = parseRoomLink(raw);
    const normalizedId = parsed?.roomId || normalizeRoomInput(raw);
    if (!normalizedId) {
      setQuickJoinError('Invalid room ID. Expected #room-xxxxxxxx or a full invite link.');
      joinInputEl.focus();
      return;
    }
    setQuickJoinError('');
    joinInputEl.value = '';
    setJoinPopoverOpen(false);
    const known = cachedProjects.find((p) => p.roomId === normalizedId);
    if (!known && typeof upsertProject === 'function') {
      upsertProject({
        roomId: normalizedId,
        encrypted: Boolean(parsed?.key),
      });
    }
    onOpenProject?.({
      roomId: normalizedId,
      key: parsed?.key || null,
      title: known?.title || '',
    });
  });

  const mobileJoinToggleBtn = h(
    'button',
    {
      type: 'button',
      className: 'btn dash-btn-secondary dash-mobile-join-btn',
      title: 'Join Shared Room',
      'aria-expanded': 'false',
      onClick: () => setJoinPopoverOpen(!joinPopoverOpen),
    },
    'JOIN ROOM'
  );

  const joinWrapEl = h('div', { className: 'dash-join-wrap' }, mobileJoinToggleBtn, joinFormEl);

  const topNewProjectBtn = h(
    'button',
    {
      type: 'button',
      className: 'btn btn-compile dash-new-project-btn',
      title: 'Create a new LaTeX project',
      onClick: () => openNewProjectModal(),
    },
    '+ NEW PROJECT'
  );

  const topThemeBtn = h('button', {
    type: 'button',
    className: 'btn btn-theme dash-theme-btn',
    onClick: () => {
      if (settings?.cycleTheme) {
        settings.cycleTheme();
      } else {
        const cur = document.documentElement?.dataset.theme === 'dark' ? 'dark' : 'light';
        const next = cur === 'dark' ? 'light' : 'dark';
        safeStorageSet(THEME_STORAGE_KEY, next);
        if (document.documentElement) {
          document.documentElement.dataset.theme = next;
        }
      }
      renderTopThemeButton();
      if (activeSection === 'settings') {
        renderActiveMainView();
      }
    },
  });

  // 6. Guest Connection Pill (`.dash-guest-pill`)
  const guestPillNetDotEl = h('span', { className: 'status-dot status-dot--online' });
  const guestPillColorDotEl = h('span', { className: 'dash-guest-color-dot' });
  const guestPillNameEl = h('span', { className: 'dash-guest-pill-name' });
  const guestPillBadgeEl = h('span', { className: 'dash-guest-pill-badge' }, 'GUEST');

  const guestPillBtn = h(
    'button',
    {
      type: 'button',
      className: 'dash-guest-pill',
      title: 'Guest · No Login — Click to customize Guest Profile & Settings',
      onClick: () => navigateToSection('settings', { focusGuest: true }),
    },
    guestPillNetDotEl,
    guestPillColorDotEl,
    guestPillNameEl,
    guestPillBadgeEl
  );

  const topbarEl = h(
    'header',
    { className: 'dash-topbar' },
    h(
      'div',
      { className: 'dash-topbar-left' },
      mobileMenuBtn,
      brandBtn,
      landingHintBtn,
      workspaceTagEl
    ),
    h(
      'div',
      { className: 'dash-topbar-actions' },
      joinWrapEl,
      topNewProjectBtn,
      topThemeBtn,
      guestPillBtn
    )
  );

  // --- Left Sidebar Construction (`.dash-sidebar`) ---
  /** @type {Map<string, { btn: HTMLButtonElement, badgeEl: HTMLElement | null }>} */
  const navButtonsMap = new Map();

  function createNavItem({ section, label, icon, badgeText = null }) {
    const badgeEl =
      badgeText !== null ? h('span', { className: 'dash-nav-badge' }, badgeText) : null;
    const btn = h(
      'button',
      {
        type: 'button',
        className: 'dash-nav-btn',
        dataset: { section },
        onClick: () => navigateToSection(section),
      },
      createIconSvg(icon, 14),
      h('span', { className: 'dash-nav-label' }, label),
      badgeEl
    );
    navButtonsMap.set(section, { btn, badgeEl });
    return btn;
  }

  // 4. Persistent Storage Usage Card (`.dash-storage-card`)
  const storageSummaryLabelEl = h('span', { className: 'dash-storage-amount' }, '0 B / 50.00 MB');
  const storageSegRoomsEl = h('span', {
    className: 'dash-storage-seg dash-storage-seg--rooms',
    title: 'CRDT Rooms',
  });
  const storageSegSnapsEl = h('span', {
    className: 'dash-storage-seg dash-storage-seg--snapshots',
    title: 'Saved Snapshots',
  });
  const storageSegPkgsEl = h('span', {
    className: 'dash-storage-seg dash-storage-seg--packages',
    title: 'Dynamic TeX Packages',
  });
  const storageMiniStatsEl = h(
    'div',
    { className: 'dash-storage-meta' },
    '0 projects · 0 snapshots'
  );
  const storageWasmBadgeEl = h(
    'span',
    { className: 'dash-wasm-badge' },
    'On-Demand'
  );
  const storageDetailsBtn = h(
    'button',
    {
      type: 'button',
      className: 'dash-link-btn',
      onClick: () => navigateToSection('settings', { scrollToStorage: true }),
    },
    'Details →'
  );

  const storageCardEl = h(
    'section',
    { className: 'dash-storage-card', 'aria-label': 'Local Browser Storage Usage' },
    h(
      'div',
      { className: 'dash-storage-head' },
      h('span', { className: 'dash-card-kicker' }, 'LOCAL STORAGE'),
      storageSummaryLabelEl
    ),
    h(
      'div',
      { className: 'dash-storage-bar', role: 'img', 'aria-label': 'Storage usage breakdown' },
      storageSegRoomsEl,
      storageSegSnapsEl,
      storageSegPkgsEl
    ),
    h(
      'div',
      { className: 'dash-storage-legend' },
      h(
        'span',
        { className: 'dash-legend-item' },
        h('span', { className: 'dash-legend-swatch dash-legend-swatch--rooms' }),
        'Rooms'
      ),
      h(
        'span',
        { className: 'dash-legend-item' },
        h('span', { className: 'dash-legend-swatch dash-legend-swatch--snapshots' }),
        'Snaps'
      ),
      h(
        'span',
        { className: 'dash-legend-item' },
        h('span', { className: 'dash-legend-swatch dash-legend-swatch--packages' }),
        'Pkgs'
      )
    ),
    storageMiniStatsEl,
    h('div', { className: 'dash-storage-foot' }, storageWasmBadgeEl, storageDetailsBtn)
  );

  // 6. Guest Session Status Card (`.dash-guest-card`)
  const sidebarGuestAvatarEl = h('span', { className: 'dash-guest-avatar' }, 'NO');
  const sidebarGuestNameEl = h('strong', { className: 'dash-guest-name' }, 'Noether');
  const sidebarGuestConnDotEl = h('span', { className: 'status-dot status-dot--online' });
  const sidebarGuestConnTextEl = h(
    'span',
    { className: 'dash-guest-conn-text' },
    'Connected · Relay Ready'
  );

  const guestCardEl = h(
    'section',
    { className: 'dash-guest-card', 'aria-label': 'Guest Session Status' },
    h(
      'div',
      { className: 'dash-guest-card-top' },
      sidebarGuestAvatarEl,
      h(
        'div',
        { className: 'dash-guest-card-id' },
        sidebarGuestNameEl,
        h('span', { className: 'dash-guest-mode-badge' }, 'GUEST MODE (LOCAL)')
      )
    ),
    h(
      'div',
      { className: 'dash-guest-conn-row' },
      sidebarGuestConnDotEl,
      sidebarGuestConnTextEl
    ),
    h(
      'p',
      { className: 'dash-guest-note' },
      'Using MilevaTeX as Guest. Cloud login is not required (coming soon).'
    )
  );

  const sidebarEl = h(
    'aside',
    { className: 'dash-sidebar', 'aria-label': 'Dashboard Navigation' },
    h(
      'nav',
      { className: 'dash-nav-scroll' },
      h(
        'div',
        { className: 'dash-nav-group' },
        createNavItem({ section: 'overview', label: 'Overview', icon: 'grid' })
      ),
      h(
        'div',
        { className: 'dash-nav-group' },
        h('div', { className: 'dash-nav-heading' }, 'LIBRARY'),
        createNavItem({
          section: 'library-projects',
          label: 'Proyectos',
          icon: 'folder',
          badgeText: '0',
        }),
        createNavItem({
          section: 'library-recent',
          label: 'Recientes',
          icon: 'clock',
          badgeText: '0',
        }),
        createNavItem({
          section: 'library-favorites',
          label: 'Favoritos',
          icon: 'star',
          badgeText: '★ 0',
        })
      ),
      h(
        'div',
        { className: 'dash-nav-group' },
        h('div', { className: 'dash-nav-heading' }, 'EXPLORER'),
        createNavItem({
          section: 'explorer-templates',
          label: 'Templates',
          icon: 'template',
          badgeText: String(LATEX_TEMPLATES.length),
        }),
        createNavItem({
          section: 'explorer-packages',
          label: 'Packages útiles',
          icon: 'package',
          badgeText: String(USEFUL_LATEX_PACKAGES.length),
        })
      ),
      h(
        'div',
        { className: 'dash-nav-group' },
        h('div', { className: 'dash-nav-heading' }, 'WORKSPACE'),
        createNavItem({
          section: 'jump-back',
          label: 'Jump Back',
          icon: 'rocket',
        }),
        createNavItem({
          section: 'settings',
          label: 'Settings',
          icon: 'sliders',
        })
      )
    ),
    h('div', { className: 'dash-sidebar-footer' }, storageCardEl, guestCardEl)
  );

  const sidebarBackdropEl = h('div', {
    className: 'dash-sidebar-backdrop',
    hidden: true,
    onClick: () => setMobileSidebarOpen(false),
  });

  const mainInnerEl = h('div', { className: 'dash-main-inner' });
  const mainEl = h(
    'main',
    { className: 'dash-main', tabIndex: -1 },
    mainInnerEl
  );

  const bodyGridEl = h(
    'div',
    { className: 'dash-body' },
    sidebarBackdropEl,
    sidebarEl,
    mainEl
  );

  // --- New Project Creator Modal (Flat Brutalist Dialog) ---
  let modalSelectedTemplateId = 'blank';
  const modalTitleInputEl = h('input', {
    type: 'text',
    id: 'dash-new-proj-title',
    className: 'dash-input',
    placeholder: 'e.g., Spectral Stability of Compact Operators',
    maxLength: 80,
    autocomplete: 'off',
  });
  const modalTemplatesGridEl = h('div', { className: 'dash-modal-tpl-grid' });
  const modalE2eCheckboxEl = h('input', {
    type: 'checkbox',
    id: 'dash-new-proj-e2e',
    checked: true,
  });
  const modalPassphraseInputEl = h('input', {
    type: 'password',
    id: 'dash-new-proj-passphrase',
    className: 'dash-input',
    placeholder: 'Optional custom passphrase (auto-generated 128-bit key if blank)',
    autocomplete: 'off',
    spellcheck: false,
  });
  const modalE2eNoteEl = h(
    'p',
    { className: 'dash-field-hint' },
    'AES-256-GCM encryption is ON by default. Secret keys stay strictly inside the #room!k=... URL fragment and are never sent to our relay or stored in localStorage.'
  );

  function syncModalE2eState() {
    const enabled = Boolean(modalE2eCheckboxEl.checked);
    modalPassphraseInputEl.disabled = !enabled;
    modalPassphraseInputEl.setAttribute('aria-disabled', String(!enabled));
    modalE2eNoteEl.textContent = enabled
      ? 'AES-256-GCM encryption is ON. Secret keys stay strictly inside the #room!k=... URL fragment and are never sent to our relay or stored in localStorage.'
      : 'Encryption is OFF for this room. Anyone with the #room-xxxx ID can sync via the relay.';
  }

  modalE2eCheckboxEl.addEventListener('change', syncModalE2eState);

  function renderModalTemplateChoices() {
    modalTemplatesGridEl.textContent = '';
    const choices = [
      {
        id: 'blank',
        name: 'Blank Document',
        badge: 'STARTER',
        category: 'Core',
        fileCount: 1,
      },
      ...LATEX_TEMPLATES.map((t) => ({
        id: t.id,
        name: t.name,
        badge: t.badge,
        category: t.category,
        fileCount: Object.keys(t.files || {}).length,
      })),
    ];

    for (const choice of choices) {
      const selected = modalSelectedTemplateId === choice.id;
      const cardBtn = h(
        'button',
        {
          type: 'button',
          className: `dash-modal-tpl-btn${selected ? ' is-selected' : ''}`,
          'aria-pressed': String(selected),
          onClick: () => {
            modalSelectedTemplateId = choice.id;
            renderModalTemplateChoices();
          },
        },
        h(
          'div',
          { className: 'dash-modal-tpl-top' },
          h('span', { className: 'dash-badge dash-badge--muted' }, choice.badge),
          h('span', { className: 'dash-mono-meta' }, `${choice.fileCount}f`)
        ),
        h('strong', { className: 'dash-modal-tpl-name' }, choice.name)
      );
      modalTemplatesGridEl.appendChild(cardBtn);
    }
  }

  const newProjectFormEl = h(
    'form',
    { className: 'modal-body dash-new-proj-form', noValidate: true },
    h(
      'div',
      { className: 'dash-form-field' },
      h('label', { className: 'dash-field-label', htmlFor: 'dash-new-proj-title' }, 'PROJECT TITLE'),
      modalTitleInputEl
    ),
    h(
      'div',
      { className: 'dash-form-field' },
      h('span', { className: 'dash-field-label' }, 'STARTER TEMPLATE (BLANK + 7 CURATED)'),
      modalTemplatesGridEl
    ),
    h(
      'div',
      { className: 'dash-form-field dash-e2e-box' },
      h(
        'label',
        { className: 'dash-checkbox-row', htmlFor: 'dash-new-proj-e2e' },
        modalE2eCheckboxEl,
        h('span', null, 'End-to-End Encrypted Room (AES-256-GCM)'),
        h('span', { className: 'dash-badge dash-badge--e2e' }, 'DEFAULT ON')
      ),
      modalPassphraseInputEl,
      modalE2eNoteEl
    ),
    h(
      'div',
      { className: 'dash-modal-actions' },
      h(
        'button',
        {
          type: 'button',
          className: 'btn dash-btn-secondary',
          onClick: () => closeNewProjectModal(),
        },
        'CANCEL'
      ),
      h(
        'button',
        { type: 'submit', className: 'btn btn-compile' },
        'CREATE & OPEN WORKSPACE →'
      )
    )
  );

  newProjectFormEl.addEventListener('submit', (e) => {
    e.preventDefault();
    const tpl =
      modalSelectedTemplateId === 'blank'
        ? null
        : getTemplateById(modalSelectedTemplateId) || null;
    const rawTitle = modalTitleInputEl.value.trim();
    const title = rawTitle || (tpl ? tpl.name : 'Untitled LaTeX Project');
    const encrypted = Boolean(modalE2eCheckboxEl.checked);
    const passphrase = encrypted ? modalPassphraseInputEl.value.trim() : '';
    closeNewProjectModal();
    onCreateProject?.({ title, template: tpl, encrypted, passphrase });
  });

  const newProjectModalBackdropEl = h(
    'div',
    {
      className: 'modal-backdrop dash-modal-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'dash-new-proj-heading',
      hidden: true,
    },
    h(
      'div',
      { className: 'modal-dialog dash-new-proj-dialog' },
      h(
        'div',
        { className: 'modal-header' },
        h('h2', { id: 'dash-new-proj-heading', className: 'modal-title' }, 'CREATE NEW LATEX PROJECT'),
        h(
          'button',
          {
            type: 'button',
            className: 'btn-mini',
            'aria-label': 'Close new project dialog',
            onClick: () => closeNewProjectModal(),
          },
          'ESC ×'
        )
      ),
      newProjectFormEl
    )
  );

  newProjectModalBackdropEl.addEventListener('click', (e) => {
    if (e.target === newProjectModalBackdropEl) {
      closeNewProjectModal();
    }
  });

  containerEl.append(topbarEl, bodyGridEl, newProjectModalBackdropEl);

  function openNewProjectModal({ preselectedTemplateId = 'blank', suggestedTitle = '' } = {}) {
    modalSelectedTemplateId = preselectedTemplateId || 'blank';
    modalTitleInputEl.value = suggestedTitle || '';
    modalE2eCheckboxEl.checked = true;
    modalPassphraseInputEl.value = '';
    syncModalE2eState();
    renderModalTemplateChoices();
    newProjectModalOpen = true;
    newProjectModalBackdropEl.hidden = false;
    modalTitleInputEl.focus();
  }

  function closeNewProjectModal() {
    if (!newProjectModalOpen && newProjectModalBackdropEl.hidden) return;
    newProjectModalOpen = false;
    newProjectModalBackdropEl.hidden = true;
    modalPassphraseInputEl.value = '';
  }

  function setMobileSidebarOpen(open) {
    mobileSidebarOpen = Boolean(open);
    sidebarEl.classList.toggle('is-open', mobileSidebarOpen);
    sidebarBackdropEl.hidden = !mobileSidebarOpen;
    mobileMenuBtn.setAttribute('aria-expanded', String(mobileSidebarOpen));
  }

  function setJoinPopoverOpen(open) {
    joinPopoverOpen = Boolean(open);
    joinWrapEl.classList.toggle('is-popover-open', joinPopoverOpen);
    mobileJoinToggleBtn.setAttribute('aria-expanded', String(joinPopoverOpen));
    if (joinPopoverOpen) {
      joinInputEl.focus();
    }
  }

  // --- Reactive Chrome Renderers (Topbar + Sidebar) ---

  function getEffectiveTheme() {
    if (settings?.getResolvedTheme) {
      return settings.getResolvedTheme();
    }
    return document.documentElement?.dataset.theme === 'dark' ? 'dark' : 'light';
  }

  function renderTopThemeButton() {
    const isDark = getEffectiveTheme() === 'dark';
    const nextLabel = isDark ? 'LIGHT' : 'DARK';
    const title = `Switch to Solarized ${isDark ? 'Light' : 'Dark'}`;
    topThemeBtn.textContent = '';
    topThemeBtn.append(
      createIconSvg(isDark ? 'sun' : 'moon', 14),
      h('span', { className: 'theme-btn-label' }, nextLabel)
    );
    topThemeBtn.title = title;
    topThemeBtn.setAttribute('aria-label', title);
  }

  function renderGuestChrome() {
    const guest = resolveGuestProfile();

    // Topbar Guest Connection Pill
    guestPillNetDotEl.className = `status-dot ${
      isOnline ? 'status-dot--online' : 'status-dot--syncing'
    }`;
    guestPillNetDotEl.title = isOnline ? 'Online · Relay Ready' : 'Offline · Local IndexedDB';
    guestPillColorDotEl.style.backgroundColor = guest.color;
    guestPillNameEl.textContent = guest.name;
    guestPillBtn.title = `${guest.name} — Guest · No Login (${
      isOnline ? 'Online' : 'Offline'
    }). Click for Guest Profile & Settings.`;

    // Sidebar Guest Session Status Card
    sidebarGuestAvatarEl.textContent = guest.initials;
    sidebarGuestAvatarEl.style.backgroundColor = guest.color;
    sidebarGuestNameEl.textContent = guest.name;
    sidebarGuestConnDotEl.className = `status-dot ${
      isOnline ? 'status-dot--online' : 'status-dot--syncing'
    }`;
    sidebarGuestConnTextEl.textContent = isOnline
      ? 'Connected · Relay Ready'
      : 'Offline · IndexedDB Local';
  }

  function renderSidebarNavAndBadges() {
    const totalCount = cachedProjects.length;
    const recentCount = Math.min(cachedProjects.length, 15);
    const favCount = cachedProjects.filter((p) => p.favorite).length;

    const projNav = navButtonsMap.get('library-projects');
    if (projNav?.badgeEl) projNav.badgeEl.textContent = String(totalCount);

    const recNav = navButtonsMap.get('library-recent');
    if (recNav?.badgeEl) recNav.badgeEl.textContent = String(recentCount);

    const favNav = navButtonsMap.get('library-favorites');
    if (favNav?.badgeEl) favNav.badgeEl.textContent = `★ ${favCount}`;

    for (const [sec, { btn }] of navButtonsMap.entries()) {
      const active = sec === activeSection;
      btn.classList.toggle('is-active', active);
      if (active) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    }
  }

  function renderSidebarStorageCard() {
    const s = cachedStorage;
    storageSummaryLabelEl.textContent = `${formatBytes(s.totalBytes)} / ${formatBytes(
      s.softCapBytes
    )}`;

    const denom = Math.max(s.softCapBytes, s.totalBytes, 1);
    const pct = (bytes) => {
      if (!bytes || bytes <= 0) return 0;
      return Math.max(1.5, Math.min(100, (bytes / denom) * 100));
    };

    storageSegRoomsEl.style.width = `${pct(s.roomsBytes)}%`;
    storageSegSnapsEl.style.width = `${pct(s.snapshotsBytes)}%`;
    storageSegPkgsEl.style.width = `${pct(s.packagesBytes)}%`;

    storageMiniStatsEl.textContent = `${s.roomCount} project${
      s.roomCount === 1 ? '' : 's'
    } · ${s.snapshotCount} snapshot${s.snapshotCount === 1 ? '' : 's'}`;

    const isCached = Boolean(swCacheState.swCoreCached);
    storageWasmBadgeEl.textContent = isCached ? 'WASM Cached' : 'On-Demand';
    storageWasmBadgeEl.className = `dash-wasm-badge ${
      isCached ? 'dash-wasm-badge--ready' : 'dash-wasm-badge--ondemand'
    }`;
  }

  // --- Shared Project Action Handlers (Favorite, Rename, Unlock/Open, Delete) ---

  async function handleToggleFavorite(project) {
    try {
      if (typeof toggleProjectFavorite === 'function') {
        await toggleProjectFavorite(project.roomId);
      }
      cachedProjects = loadProjectsSnapshot();
      const updated = cachedProjects.find((p) => p.roomId === project.roomId);
      if (!updated) {
        project.favorite = !project.favorite;
      }
      renderSidebarNavAndBadges();
      renderActiveMainView();
      const nowStarred = updated ? updated.favorite : project.favorite;
      showToast?.(
        nowStarred
          ? `Starred "${updated?.title || project.title}"`
          : `Removed "${updated?.title || project.title}" from Favorites`,
        'info',
        2000
      );
    } catch {
      showToast?.('Could not update favorite status.', 'error');
    }
  }

  async function handleRenameProject(project, nextTitleRaw) {
    const cleaned = String(nextTitleRaw || '').trim();
    if (!cleaned) {
      showToast?.('Project title cannot be empty.', 'warn');
      return;
    }
    try {
      if (typeof renameProject === 'function') {
        await renameProject(project.roomId, cleaned);
      }
      editingTitleRoomId = null;
      cachedProjects = loadProjectsSnapshot();
      renderActiveMainView();
      showToast?.(`Renamed project to "${cleaned}"`, 'success', 2200);
    } catch {
      showToast?.('Failed to rename project.', 'error');
    }
  }

  async function handleDeleteProject(project) {
    const { confirmed } = await showConfirmModal({
      title: 'Delete Local Project',
      message: `Remove "${project.title}" (#${project.roomId}) from your Dashboard Library and delete its local IndexedDB copy & saved snapshots?\n\nRemote peers currently inside #${project.roomId} are unaffected.`,
      confirmLabel: 'Delete Project',
      cancelLabel: 'Cancel',
      danger: true,
    });
    if (!confirmed) return;

    try {
      if (typeof removeProject === 'function') {
        await removeProject(project.roomId);
      } else {
        await Promise.all([
          persistenceMod.deletePersistedRoom?.(project.roomId),
          snapshotsMod.clearRoomSnapshots?.(project.roomId),
        ]);
      }
      if (pendingUnlockRoomId === project.roomId) pendingUnlockRoomId = null;
      if (editingTitleRoomId === project.roomId) editingTitleRoomId = null;
      await refresh();
      showToast?.(`Deleted "${project.title}" (#${project.roomId}).`, 'info', 2600);
    } catch {
      showToast?.('Failed to delete local project.', 'error');
    }
  }

  function handleOpenOrPromptProject(project) {
    if (project.encrypted) {
      pendingUnlockRoomId = pendingUnlockRoomId === project.roomId ? null : project.roomId;
      renderActiveMainView();
      return;
    }
    pendingUnlockRoomId = null;
    onOpenProject?.({
      roomId: project.roomId,
      key: null,
      title: project.title,
    });
  }

  /**
   * Build the inline E2E unlock prompt (identical zero-knowledge security model to `frontpage.js`).
   */
  function buildInlineUnlockForm(project) {
    const keyInput = h('input', {
      type: 'password',
      className: 'dash-input dash-unlock-input',
      placeholder: `Enter key, passphrase, or #${project.roomId}!k=... link`,
      autocomplete: 'off',
      spellcheck: false,
      'aria-label': `Encryption key for #${project.roomId}`,
    });

    const errEl = h('div', {
      className: 'dash-inline-error',
      role: 'alert',
      'aria-live': 'polite',
      hidden: true,
    });

    keyInput.addEventListener('input', () => {
      if (!errEl.hidden) {
        errEl.hidden = true;
        errEl.textContent = '';
        keyInput.classList.remove('is-invalid');
      }
    });

    keyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        pendingUnlockRoomId = null;
        renderActiveMainView();
      }
    });

    const form = h(
      'form',
      { className: 'dash-unlock-form', noValidate: true },
      h(
        'div',
        { className: 'dash-unlock-label' },
        `🔒 End-to-end encrypted room #${project.roomId} — enter passphrase/key or paste full #${project.roomId}!k=... link (keys are never saved in localStorage):`
      ),
      h(
        'div',
        { className: 'dash-unlock-row' },
        keyInput,
        h('button', { type: 'submit', className: 'btn btn-compile dash-btn-compact' }, 'UNLOCK →'),
        h(
          'button',
          {
            type: 'button',
            className: 'btn dash-btn-secondary dash-btn-compact',
            onClick: () => {
              pendingUnlockRoomId = null;
              renderActiveMainView();
            },
          },
          'CANCEL'
        )
      ),
      errEl
    );

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const resolved = resolveEncryptedRoomKeyInput(project.roomId, keyInput.value);
      if (!resolved.ok) {
        errEl.textContent = resolved.error;
        errEl.hidden = false;
        keyInput.classList.add('is-invalid');
        keyInput.focus();
        return;
      }
      keyInput.value = '';
      pendingUnlockRoomId = null;
      onOpenProject?.({
        roomId: resolved.roomId,
        key: resolved.key,
        title: project.title,
      });
    });

    queueMicrotask(() => {
      try {
        keyInput.focus();
      } catch {
        // Ignore focus error in detached/headless envs
      }
    });

    return form;
  }

  /**
   * Build an inline project row/card for Library & Overview lists.
   */
  function buildProjectRowCard(project) {
    const isUnlockOpen = Boolean(project.encrypted && pendingUnlockRoomId === project.roomId);
    const isRenaming = editingTitleRoomId === project.roomId;

    const starBtn = h(
      'button',
      {
        type: 'button',
        className: `dash-star-btn${project.favorite ? ' is-starred' : ''}`,
        title: project.favorite ? 'Unstar project' : 'Add project to Favorites',
        'aria-label': project.favorite
          ? `Remove ${project.title} from Favorites`
          : `Star ${project.title}`,
        'aria-pressed': String(project.favorite),
        onClick: () => handleToggleFavorite(project),
      },
      project.favorite ? '★' : '☆'
    );

    let titleZone;
    if (isRenaming) {
      const renameInput = h('input', {
        type: 'text',
        className: 'dash-input dash-rename-input',
        value: project.title,
        maxLength: 80,
        'aria-label': 'Project title',
      });
      renameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          editingTitleRoomId = null;
          renderActiveMainView();
        }
      });
      const renameForm = h(
        'form',
        { className: 'dash-rename-form', noValidate: true },
        renameInput,
        h('button', { type: 'submit', className: 'btn-mini btn-mini--accent' }, 'SAVE'),
        h(
          'button',
          {
            type: 'button',
            className: 'btn-mini',
            onClick: () => {
              editingTitleRoomId = null;
              renderActiveMainView();
            },
          },
          'CANCEL'
        )
      );
      renameForm.addEventListener('submit', (e) => {
        e.preventDefault();
        handleRenameProject(project, renameInput.value);
      });
      queueMicrotask(() => {
        try {
          renameInput.focus();
          renameInput.select();
        } catch {
          // Ignore
        }
      });
      titleZone = renameForm;
    } else {
      titleZone = h(
        'div',
        { className: 'dash-project-title-row' },
        h(
          'button',
          {
            type: 'button',
            className: 'dash-project-title-btn',
            title: `Open "${project.title}"`,
            onClick: () => handleOpenOrPromptProject(project),
          },
          project.title
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dash-icon-action',
            title: 'Rename project',
            'aria-label': `Rename ${project.title}`,
            onClick: () => {
              editingTitleRoomId = project.roomId;
              renderActiveMainView();
            },
          },
          '✎'
        )
      );
    }

    const badgesRow = h(
      'div',
      { className: 'dash-project-badges' },
      h('span', { className: 'dash-room-chip' }, `#${project.roomId}`),
      project.encrypted
        ? h(
            'span',
            {
              className: 'dash-badge dash-badge--e2e',
              title: 'End-to-end encrypted room (AES-256-GCM)',
            },
            'E2E'
          )
        : null,
      project.templateName
        ? h('span', { className: 'dash-badge dash-badge--muted' }, project.templateName)
        : null
    );

    const relTime = formatRelativeTime(project.lastVisited) || 'local';
    const metricsText = `${project.fileCount} file${
      project.fileCount === 1 ? '' : 's'
    } · ${project.wordCount.toLocaleString()} words · ${formatBytes(
      project.byteSize
    )} · ${relTime}`;

    const openBtn = h(
      'button',
      {
        type: 'button',
        className: 'btn btn-compile dash-btn-compact',
        'aria-expanded': project.encrypted ? String(isUnlockOpen) : undefined,
        onClick: () => handleOpenOrPromptProject(project),
      },
      project.encrypted && isUnlockOpen ? 'CLOSE KEY' : 'OPEN →'
    );

    const deleteBtn = h(
      'button',
      {
        type: 'button',
        className: 'btn-mini dash-delete-btn',
        title: `Delete local copy of #${project.roomId}`,
        'aria-label': `Delete ${project.title}`,
        onClick: () => handleDeleteProject(project),
      },
      '×'
    );

    return h(
      'article',
      { className: `dash-project-row${isUnlockOpen ? ' is-expanded' : ''}` },
      h(
        'div',
        { className: 'dash-project-row-main' },
        starBtn,
        h(
          'div',
          { className: 'dash-project-info' },
          titleZone,
          h(
            'div',
            { className: 'dash-project-sub' },
            badgesRow,
            h('span', { className: 'dash-mono-meta' }, metricsText)
          )
        ),
        h('div', { className: 'dash-project-actions' }, openBtn, deleteBtn)
      ),
      isUnlockOpen ? buildInlineUnlockForm(project) : null
    );
  }

  /**
   * Build a rich Jump Back manuscript card (for Overview top-3 & dedicated `jump-back` view).
   */
  function buildJumpBackCard(project, rankIndex = null) {
    const isUnlockOpen = Boolean(project.encrypted && pendingUnlockRoomId === project.roomId);
    const relTime = formatRelativeTime(project.lastVisited) || 'recently';

    return h(
      'article',
      { className: `dash-jump-card${isUnlockOpen ? ' is-expanded' : ''}` },
      h(
        'div',
        { className: 'dash-jump-card-head' },
        h(
          'div',
          { className: 'dash-jump-badges' },
          rankIndex !== null
            ? h('span', { className: 'dash-rank-badge' }, `#${rankIndex + 1}`)
            : null,
          h('span', { className: 'dash-room-chip' }, `#${project.roomId}`),
          project.encrypted
            ? h('span', { className: 'dash-badge dash-badge--e2e' }, 'E2E')
            : null,
          project.templateName
            ? h('span', { className: 'dash-badge dash-badge--muted' }, project.templateName)
            : null
        ),
        h(
          'button',
          {
            type: 'button',
            className: `dash-star-btn${project.favorite ? ' is-starred' : ''}`,
            title: project.favorite ? 'Unstar project' : 'Add to Favorites',
            'aria-label': project.favorite ? 'Unstar project' : 'Star project',
            onClick: () => handleToggleFavorite(project),
          },
          project.favorite ? '★' : '☆'
        )
      ),
      h('h3', { className: 'dash-jump-title' }, project.title),
      h(
        'div',
        { className: 'dash-jump-stats-grid' },
        h(
          'div',
          { className: 'dash-stat-cell' },
          h('span', { className: 'dash-stat-val' }, project.wordCount.toLocaleString()),
          h('span', { className: 'dash-stat-lbl' }, 'WORDS')
        ),
        h(
          'div',
          { className: 'dash-stat-cell' },
          h('span', { className: 'dash-stat-val' }, String(project.fileCount)),
          h('span', { className: 'dash-stat-lbl' }, 'FILES')
        ),
        h(
          'div',
          { className: 'dash-stat-cell' },
          h('span', { className: 'dash-stat-val' }, String(project.snapshotCount)),
          h('span', { className: 'dash-stat-lbl' }, 'SNAPSHOTS')
        ),
        h(
          'div',
          { className: 'dash-stat-cell' },
          h('span', { className: 'dash-stat-val' }, formatBytes(project.byteSize)),
          h('span', { className: 'dash-stat-lbl' }, 'SIZE')
        )
      ),
      h(
        'div',
        { className: 'dash-progress-wrap' },
        h(
          'div',
          { className: 'dash-progress-head' },
          h('span', { className: 'dash-progress-stage' }, project.stageLabel),
          h('span', { className: 'dash-mono-meta' }, `Updated ${relTime}`)
        ),
        h(
          'div',
          {
            className: 'dash-progress-track',
            role: 'progressbar',
            'aria-valuenow': String(project.progressPercent),
            'aria-valuemin': '0',
            'aria-valuemax': '100',
          },
          h('div', {
            className: 'dash-progress-fill',
            style: { width: `${project.progressPercent}%` },
          })
        )
      ),
      h(
        'div',
        { className: 'dash-jump-foot' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-compile dash-jump-resume-btn',
            onClick: () => handleOpenOrPromptProject(project),
          },
          project.encrypted && isUnlockOpen ? 'CANCEL UNLOCK' : 'Resume in Workspace →'
        )
      ),
      isUnlockOpen ? buildInlineUnlockForm(project) : null
    );
  }

  /**
   * Build the zero-projects empty-state starter banner with 1-click starters.
   */
  function buildZeroProjectsStarterBanner() {
    const academicTpl = getTemplateById('academic-article');
    const amsMathTpl = getTemplateById('ams-math-paper');

    return h(
      'div',
      { className: 'dash-starter-banner' },
      h(
        'div',
        { className: 'dash-starter-copy' },
        h('span', { className: 'dash-card-kicker' }, 'ZERO-SETUP LOCAL WORKSPACE'),
        h('h3', { className: 'dash-starter-title' }, 'Start your first LaTeX manuscript'),
        h(
          'p',
          { className: 'dash-starter-desc' },
          'Projects compile 100% locally via BusyTeX WebAssembly, persist offline in IndexedDB, and sync live across peers with end-to-end AES-256-GCM encryption enabled by default.'
        )
      ),
      h(
        'div',
        { className: 'dash-starter-actions' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-compile',
            onClick: () =>
              onCreateProject?.({
                title: 'First LaTeX Project',
                template: null,
                encrypted: true,
                passphrase: '',
              }),
          },
          '+ Create First Project'
        ),
        academicTpl
          ? h(
              'button',
              {
                type: 'button',
                className: 'btn dash-btn-secondary',
                onClick: () =>
                  onCreateProject?.({
                    title: academicTpl.name,
                    template: academicTpl,
                    encrypted: true,
                    passphrase: '',
                  }),
              },
              'Academic Article →'
            )
          : null,
        amsMathTpl
          ? h(
              'button',
              {
                type: 'button',
                className: 'btn dash-btn-secondary',
                onClick: () =>
                  onCreateProject?.({
                    title: amsMathTpl.name,
                    template: amsMathTpl,
                    encrypted: true,
                    passphrase: '',
                  }),
              },
              'AMS Math Paper →'
            )
          : null
      )
    );
  }

  // --- Section View Builders ---

  function renderOverviewSection() {
    const guest = resolveGuestProfile();
    const totalWords = cachedProjects.reduce((acc, p) => acc + (p.wordCount || 0), 0);
    const totalSnaps = cachedProjects.reduce((acc, p) => acc + (p.snapshotCount || 0), 0);
    const jumpBackTop = getRankedJumpBackProjects(3);

    // 1. Welcome Header
    const welcomeHero = h(
      'section',
      { className: 'dash-welcome-banner' },
      h(
        'div',
        { className: 'dash-welcome-copy' },
        h(
          'div',
          { className: 'dash-welcome-kicker-row' },
          h('span', { className: 'dash-card-kicker' }, 'DASHBOARD HUB · GUEST SESSION'),
          h(
            'span',
            { className: 'dash-mono-meta' },
            `${cachedProjects.length} project${
              cachedProjects.length === 1 ? '' : 's'
            } · ${totalWords.toLocaleString()} words · ${totalSnaps} snapshot${
              totalSnaps === 1 ? '' : 's'
            }`
          )
        ),
        h('h1', { className: 'dash-page-title' }, `Welcome back, ${guest.name}`),
        h(
          'p',
          { className: 'dash-page-subtitle' },
          'Pick up your latest manuscripts, launch a pre-configured TeX Live template, or open a shared room link.'
        )
      ),
      h(
        'div',
        { className: 'dash-welcome-ctas' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-compile',
            onClick: () => openNewProjectModal(),
          },
          '+ New Project'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn dash-btn-secondary',
            onClick: () => {
              setJoinPopoverOpen(true);
              joinInputEl.focus();
            },
          },
          'Import / Open Room'
        )
      )
    );

    // 2. Jump Back — Últimos proyectos avanzados
    const jumpBackSection = h(
      'section',
      { className: 'dash-section' },
      h(
        'div',
        { className: 'dash-section-head' },
        h(
          'div',
          null,
          h('h2', { className: 'dash-section-title' }, 'Jump Back — Últimos proyectos avanzados'),
          h(
            'p',
            { className: 'dash-section-desc' },
            'Ranked by manuscript depth (words, multi-file structure, saved snapshots, and source size).'
          )
        ),
        cachedProjects.length > 0
          ? h(
              'button',
              {
                type: 'button',
                className: 'dash-link-btn',
                onClick: () => navigateToSection('jump-back'),
              },
              'View All Ranked →'
            )
          : null
      ),
      jumpBackTop.length > 0
        ? h(
            'div',
            { className: 'dash-jump-grid' },
            ...jumpBackTop.map((p, idx) => buildJumpBackCard(p, idx))
          )
        : buildZeroProjectsStarterBanner()
    );

    // 3. Library Quick View (inline tabs: Proyectos, Recientes, Favoritos + View All ->)
    const tabMap = [
      { id: 'projects', label: `Proyectos (${cachedProjects.length})`, targetSection: 'library-projects' },
      {
        id: 'recent',
        label: `Recientes (${Math.min(cachedProjects.length, 15)})`,
        targetSection: 'library-recent',
      },
      {
        id: 'favorites',
        label: `Favoritos (★ ${cachedProjects.filter((p) => p.favorite).length})`,
        targetSection: 'library-favorites',
      },
    ];
    const activeTabMeta = tabMap.find((t) => t.id === overviewLibraryTab) || tabMap[0];
    const quickList = getFilteredProjects({
      mode: overviewLibraryTab,
      query: '',
      sort: 'recent',
    }).slice(0, 5);

    const libraryQuickSection = h(
      'section',
      { className: 'dash-section' },
      h(
        'div',
        { className: 'dash-section-head dash-section-head--wrap' },
        h(
          'div',
          { className: 'dash-inline-tabs', role: 'tablist', 'aria-label': 'Library quick view' },
          ...tabMap.map((t) =>
            h(
              'button',
              {
                type: 'button',
                role: 'tab',
                className: `dash-tab-pill${overviewLibraryTab === t.id ? ' is-active' : ''}`,
                'aria-selected': String(overviewLibraryTab === t.id),
                onClick: () => {
                  overviewLibraryTab = t.id;
                  renderActiveMainView();
                },
              },
              t.label
            )
          )
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dash-link-btn',
            onClick: () => navigateToSection(activeTabMeta.targetSection),
          },
          'View All →'
        )
      ),
      quickList.length > 0
        ? h('div', { className: 'dash-project-list' }, ...quickList.map((p) => buildProjectRowCard(p)))
        : h(
            'div',
            { className: 'dash-empty-box' },
            h(
              'p',
              { className: 'dash-empty-text' },
              overviewLibraryTab === 'favorites'
                ? 'No starred projects yet. Click ☆ on any manuscript to pin it to Favoritos.'
                : 'No local manuscripts recorded yet. Create a project or join an existing #room-xxxx.'
            )
          )
    );

    // 4. Explorer Highlights (Top Templates & Useful Packages preview)
    const featuredTemplates = LATEX_TEMPLATES.slice(0, 3);
    const featuredPackages = USEFUL_LATEX_PACKAGES.slice(0, 3);

    const explorerHighlightsSection = h(
      'section',
      { className: 'dash-section' },
      h(
        'div',
        { className: 'dash-section-head' },
        h('h2', { className: 'dash-section-title' }, 'Explorer Highlights — Templates & Packages útiles'),
        h(
          'div',
          { className: 'dash-inline-links' },
          h(
            'button',
            {
              type: 'button',
              className: 'dash-link-btn',
              onClick: () => navigateToSection('explorer-templates'),
            },
            'All 7 Templates →'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dash-link-btn',
              onClick: () => navigateToSection('explorer-packages'),
            },
            'All 12 Packages →'
          )
        )
      ),
      h(
        'div',
        { className: 'dash-highlights-grid' },
        h(
          'div',
          { className: 'dash-panel-card' },
          h('div', { className: 'dash-card-kicker' }, 'READY-TO-COMPILE TEMPLATES'),
          h(
            'div',
            { className: 'dash-mini-list' },
            ...featuredTemplates.map((tpl) =>
              h(
                'div',
                { className: 'dash-mini-item' },
                h(
                  'div',
                  { className: 'dash-mini-item-copy' },
                  h(
                    'div',
                    { className: 'dash-mini-item-head' },
                    h('strong', null, tpl.name),
                    h('span', { className: 'dash-badge dash-badge--muted' }, tpl.badge)
                  ),
                  h('span', { className: 'dash-mini-item-desc' }, tpl.description)
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn-mini btn-mini--accent',
                    onClick: () =>
                      onCreateProject?.({
                        title: tpl.name,
                        template: tpl,
                        encrypted: true,
                        passphrase: '',
                      }),
                  },
                  'Use →'
                )
              )
            )
          )
        ),
        h(
          'div',
          { className: 'dash-panel-card' },
          h('div', { className: 'dash-card-kicker' }, 'BUNDLED PACKAGES ÚTILES'),
          h(
            'div',
            { className: 'dash-mini-list' },
            ...featuredPackages.map((pkg) =>
              h(
                'div',
                { className: 'dash-mini-item' },
                h(
                  'div',
                  { className: 'dash-mini-item-copy' },
                  h(
                    'div',
                    { className: 'dash-mini-item-head' },
                    h('strong', null, pkg.name),
                    h('span', { className: 'dash-badge dash-badge--bundled' }, 'BUNDLED')
                  ),
                  h('code', { className: 'dash-inline-code' }, pkg.usepackage)
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn-mini',
                    title: `Copy ${pkg.usepackage}`,
                    onClick: async () => {
                      try {
                        await copyTextToClipboard(pkg.usepackage);
                        showToast?.(`Copied ${pkg.usepackage}`, 'success', 2000);
                      } catch {
                        showToast?.('Clipboard copy failed.', 'error');
                      }
                    },
                  },
                  'Copy'
                )
              )
            )
          )
        )
      )
    );

    // 5. Storage & Guest Status Summary Row
    const summaryRowSection = h(
      'section',
      { className: 'dash-section dash-summary-grid' },
      h(
        'div',
        { className: 'dash-panel-card' },
        h(
          'div',
          { className: 'dash-panel-card-head' },
          h('span', { className: 'dash-card-kicker' }, 'STORAGE BREAKDOWN (INDEXEDDB + CACHE)'),
          h(
            'button',
            {
              type: 'button',
              className: 'dash-link-btn',
              onClick: () => navigateToSection('settings', { scrollToStorage: true }),
            },
            'Inspect & Clean →'
          )
        ),
        h(
          'div',
          { className: 'dash-kv-grid' },
          h(
            'div',
            { className: 'dash-kv-row' },
            h('span', null, 'Local CRDT Rooms'),
            h('strong', { className: 'dash-mono-meta' }, formatBytes(cachedStorage.roomsBytes))
          ),
          h(
            'div',
            { className: 'dash-kv-row' },
            h('span', null, 'Saved History Snapshots'),
            h('strong', { className: 'dash-mono-meta' }, formatBytes(cachedStorage.snapshotsBytes))
          ),
          h(
            'div',
            { className: 'dash-kv-row' },
            h('span', null, 'Dynamic TeX Packages'),
            h('strong', { className: 'dash-mono-meta' }, formatBytes(cachedStorage.packagesBytes))
          ),
          h(
            'div',
            { className: 'dash-kv-row' },
            h('span', null, 'Offline WASM Compiler'),
            h(
              'strong',
              { className: 'dash-mono-meta' },
              swCacheState.swCoreCached ? 'Cached Ready' : 'Downloads on 1st Build'
            )
          )
        )
      ),
      h(
        'div',
        { className: 'dash-panel-card' },
        h(
          'div',
          { className: 'dash-panel-card-head' },
          h('span', { className: 'dash-card-kicker' }, 'GUEST COLLABORATOR SESSION'),
          h(
            'button',
            {
              type: 'button',
              className: 'dash-link-btn',
              onClick: () => navigateToSection('settings', { focusGuest: true }),
            },
            'Edit Profile →'
          )
        ),
        h(
          'div',
          { className: 'dash-guest-summary-body' },
          h(
            'span',
            {
              className: 'dash-guest-avatar dash-guest-avatar--lg',
              style: { backgroundColor: guest.color },
            },
            guest.initials
          ),
          h(
            'div',
            { className: 'dash-guest-summary-copy' },
            h(
              'div',
              { className: 'dash-guest-summary-title' },
              h('strong', null, guest.name),
              h('span', { className: 'dash-badge dash-badge--guest' }, 'GUEST · NO LOGIN')
            ),
            h(
              'p',
              { className: 'dash-guest-note' },
              isOnline
                ? 'Edge WebSocket + WebRTC P2P ready. Your manuscripts live locally in IndexedDB—no account required.'
                : 'Currently offline. Full editing, snapshot history, and cached WASM pdflatex remain available locally.'
            )
          )
        )
      )
    );

    mainInnerEl.replaceChildren(
      welcomeHero,
      jumpBackSection,
      libraryQuickSection,
      explorerHighlightsSection,
      summaryRowSection
    );
  }

  function renderLibrarySection(sectionId) {
    const mode =
      sectionId === 'library-favorites'
        ? 'favorites'
        : sectionId === 'library-recent'
        ? 'recent'
        : 'projects';

    const copyByMode = {
      projects: {
        kicker: 'LIBRARY · ALL MANUSCRIPTS',
        title: 'Proyectos',
        subtitle:
          'All LaTeX rooms created or opened in this browser. Rename titles locally, star favorites, or unlock E2E rooms.',
        emptyTitle: 'No local projects yet',
        emptyDesc:
          'Create a blank or template-backed LaTeX room—everything persists automatically in browser IndexedDB.',
      },
      recent: {
        kicker: 'LIBRARY · RECENT ACTIVITY',
        title: 'Recientes',
        subtitle: 'Recently opened and edited manuscripts ordered by your latest workspace activity.',
        emptyTitle: 'No recent rooms yet',
        emptyDesc: 'Rooms you create or join appear here with relative timestamps and instant resume.',
      },
      favorites: {
        kicker: 'LIBRARY · STARRED MANUSCRIPTS',
        title: 'Favoritos',
        subtitle: 'Your pinned manuscripts for rapid one-click access.',
        emptyTitle: 'No starred favorites yet',
        emptyDesc:
          'Click the star (☆) icon next to any project in Proyectos or Overview to pin it here.',
      },
    }[mode];

    const searchInput = h('input', {
      type: 'search',
      className: 'dash-input dash-search-input',
      placeholder: 'Search by title, #room-id, or template...',
      value: librarySearchQuery,
      'aria-label': 'Search projects',
    });

    const sortSelect = h(
      'select',
      {
        className: 'dash-select',
        'aria-label': 'Sort projects',
      },
      h('option', { value: 'recent', selected: librarySortBy === 'recent' ? 'selected' : null }, 'Sort: Recent'),
      h(
        'option',
        { value: 'advanced', selected: librarySortBy === 'advanced' ? 'selected' : null },
        'Sort: Most Advanced'
      ),
      h('option', { value: 'name', selected: librarySortBy === 'name' ? 'selected' : null }, 'Sort: Name A–Z'),
      h(
        'option',
        { value: 'size', selected: librarySortBy === 'size' ? 'selected' : null },
        'Sort: Storage Size'
      )
    );
    sortSelect.value = librarySortBy;

    const listContainer = h('div', { className: 'dash-project-list-wrap' });

    const renderFilteredList = () => {
      const items = getFilteredProjects({
        mode,
        query: librarySearchQuery,
        sort: librarySortBy,
      });
      listContainer.textContent = '';

      if (items.length === 0) {
        const hasSearch = Boolean(librarySearchQuery.trim());
        listContainer.appendChild(
          h(
            'div',
            { className: 'dash-empty-box dash-empty-box--lg' },
            h(
              'h3',
              { className: 'dash-empty-title' },
              hasSearch ? 'No matching projects' : copyByMode.emptyTitle
            ),
            h(
              'p',
              { className: 'dash-empty-text' },
              hasSearch
                ? `No projects matched "${librarySearchQuery}". Try clearing your search filter.`
                : copyByMode.emptyDesc
            ),
            h(
              'div',
              { className: 'dash-empty-actions' },
              hasSearch
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn dash-btn-secondary',
                      onClick: () => {
                        librarySearchQuery = '';
                        searchInput.value = '';
                        renderFilteredList();
                      },
                    },
                    'Clear Search'
                  )
                : mode === 'favorites' && cachedProjects.length > 0
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn dash-btn-secondary',
                      onClick: () => navigateToSection('library-projects'),
                    },
                    'Browse All Proyectos →'
                  )
                : h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-compile',
                      onClick: () => openNewProjectModal(),
                    },
                    '+ Create New Project'
                  )
            )
          )
        );
        return;
      }

      const listEl = h('div', { className: 'dash-project-list' });
      for (const proj of items) {
        listEl.appendChild(buildProjectRowCard(proj));
      }
      listContainer.appendChild(listEl);
    };

    searchInput.addEventListener('input', () => {
      librarySearchQuery = searchInput.value || '';
      renderFilteredList();
    });

    sortSelect.addEventListener('change', () => {
      librarySortBy = sortSelect.value || 'recent';
      renderFilteredList();
    });

    renderFilteredList();

    mainInnerEl.replaceChildren(
      h(
        'header',
        { className: 'dash-view-header' },
        h(
          'div',
          null,
          h('span', { className: 'dash-card-kicker' }, copyByMode.kicker),
          h('h1', { className: 'dash-page-title' }, copyByMode.title),
          h('p', { className: 'dash-page-subtitle' }, copyByMode.subtitle)
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-compile',
            onClick: () => openNewProjectModal(),
          },
          '+ New Project'
        )
      ),
      h(
        'div',
        { className: 'dash-toolbar' },
        searchInput,
        sortSelect
      ),
      listContainer
    );
  }

  /**
   * Shared E2E launch options bar for Templates & Packages Explorer views.
   */
  function buildExplorerE2eBar() {
    const chk = h('input', {
      type: 'checkbox',
      checked: explorerEncrypted,
    });
    const passInput = h('input', {
      type: 'password',
      className: 'dash-input dash-input--compact',
      placeholder: 'Optional E2E passphrase (auto key if blank)',
      value: explorerPassphrase,
      disabled: !explorerEncrypted,
      autocomplete: 'off',
      spellcheck: false,
      'aria-label': 'Optional encryption passphrase for new template project',
    });

    chk.addEventListener('change', () => {
      explorerEncrypted = Boolean(chk.checked);
      passInput.disabled = !explorerEncrypted;
      if (!explorerEncrypted) {
        explorerPassphrase = '';
        passInput.value = '';
      }
    });

    passInput.addEventListener('input', () => {
      explorerPassphrase = passInput.value;
    });

    return h(
      'div',
      { className: 'dash-explorer-e2e-bar' },
      h(
        'label',
        { className: 'dash-checkbox-row' },
        chk,
        h('span', null, 'Protect new room with AES-256-GCM (E2E)')
      ),
      passInput
    );
  }

  function renderExplorerTemplatesSection() {
    const searchInput = h('input', {
      type: 'search',
      className: 'dash-input dash-search-input',
      placeholder: 'Search templates by title, class, file, or tag...',
      value: templatesSearchQuery,
      'aria-label': 'Search LaTeX templates',
    });

    const pillsWrap = h('div', {
      className: 'dash-filter-pills',
      role: 'group',
      'aria-label': 'Template categories',
    });
    const cardsGridWrap = h('div', { className: 'dash-cards-grid-wrap' });

    const renderPills = () => {
      pillsWrap.textContent = '';
      for (const cat of TEMPLATE_CATEGORIES) {
        const active = templatesCategory === cat;
        pillsWrap.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: `dash-pill-btn${active ? ' is-active' : ''}`,
              'aria-pressed': String(active),
              onClick: () => {
                templatesCategory = cat;
                renderPills();
                renderCards();
              },
            },
            cat
          )
        );
      }
    };

    const renderCards = () => {
      const items = filterTemplates(templatesSearchQuery, templatesCategory);
      cardsGridWrap.textContent = '';

      if (items.length === 0) {
        cardsGridWrap.appendChild(
          h(
            'div',
            { className: 'dash-empty-box' },
            h('p', { className: 'dash-empty-text' }, 'No templates match your search or category filter.')
          )
        );
        return;
      }

      const grid = h('div', { className: 'dash-catalog-grid' });
      for (const tpl of items) {
        const fileNames = Object.keys(tpl.files || {});
        grid.appendChild(
          h(
            'article',
            { className: 'dash-catalog-card' },
            h(
              'div',
              { className: 'dash-catalog-card-top' },
              h('span', { className: 'dash-card-kicker' }, tpl.category.toUpperCase()),
              h('span', { className: 'dash-badge dash-badge--accent' }, tpl.badge)
            ),
            h('h3', { className: 'dash-catalog-title' }, tpl.name),
            h('p', { className: 'dash-catalog-desc' }, tpl.description),
            h(
              'div',
              { className: 'dash-chip-row', 'aria-label': 'Included files' },
              ...fileNames.map((fn) => h('span', { className: 'dash-file-chip' }, fn))
            ),
            h(
              'div',
              { className: 'dash-chip-row' },
              ...(tpl.tags || []).map((tag) => h('span', { className: 'dash-tag-chip' }, `#${tag}`))
            ),
            h(
              'div',
              { className: 'dash-catalog-foot' },
              h(
                'span',
                { className: 'dash-mono-meta' },
                `${fileNames.length} file${fileNames.length === 1 ? '' : 's'}`
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-compile dash-btn-compact',
                  onClick: () =>
                    onCreateProject?.({
                      title: tpl.name,
                      template: tpl,
                      encrypted: explorerEncrypted,
                      passphrase: explorerEncrypted ? explorerPassphrase.trim() : '',
                    }),
                },
                'Use Template →'
              )
            )
          )
        );
      }
      cardsGridWrap.appendChild(grid);
    };

    searchInput.addEventListener('input', () => {
      templatesSearchQuery = searchInput.value || '';
      renderCards();
    });

    renderPills();
    renderCards();

    mainInnerEl.replaceChildren(
      h(
        'header',
        { className: 'dash-view-header' },
        h(
          'div',
          null,
          h('span', { className: 'dash-card-kicker' }, 'EXPLORER · CURATED STARTERS'),
          h('h1', { className: 'dash-page-title' }, 'LaTeX Templates'),
          h(
            'p',
            { className: 'dash-page-subtitle' },
            `${LATEX_TEMPLATES.length} ready-to-compile manuscripts verified against the bundled BusyTeX WebAssembly TeX Live distribution.`
          )
        )
      ),
      buildExplorerE2eBar(),
      h('div', { className: 'dash-toolbar dash-toolbar--stack' }, searchInput, pillsWrap),
      cardsGridWrap
    );
  }

  function renderExplorerPackagesSection() {
    const searchInput = h('input', {
      type: 'search',
      className: 'dash-input dash-search-input',
      placeholder: 'Search packages (e.g. mathtools, tikz, booktabs, microtype, natbib)...',
      value: packagesSearchQuery,
      'aria-label': 'Search useful LaTeX packages',
    });

    const pillsWrap = h('div', {
      className: 'dash-filter-pills',
      role: 'group',
      'aria-label': 'Package categories',
    });
    const cardsGridWrap = h('div', { className: 'dash-cards-grid-wrap' });

    const categories =
      Array.isArray(PACKAGE_CATEGORIES) && PACKAGE_CATEGORIES.length > 0
        ? PACKAGE_CATEGORIES
        : ['All', 'Math', 'Graphics', 'Tables', 'Typography', 'Layout', 'Bibliography'];

    const renderPills = () => {
      pillsWrap.textContent = '';
      for (const cat of categories) {
        const active = packagesCategory === cat;
        pillsWrap.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: `dash-pill-btn${active ? ' is-active' : ''}`,
              'aria-pressed': String(active),
              onClick: () => {
                packagesCategory = cat;
                renderPills();
                renderCards();
              },
            },
            cat
          )
        );
      }
    };

    const renderCards = () => {
      const items =
        typeof filterPackages === 'function'
          ? filterPackages({ category: packagesCategory, query: packagesSearchQuery })
          : USEFUL_LATEX_PACKAGES;
      cardsGridWrap.textContent = '';

      if (!items || items.length === 0) {
        cardsGridWrap.appendChild(
          h(
            'div',
            { className: 'dash-empty-box' },
            h('p', { className: 'dash-empty-text' }, 'No packages match your filter.')
          )
        );
        return;
      }

      const grid = h('div', { className: 'dash-catalog-grid dash-catalog-grid--packages' });
      for (const pkg of items) {
        const resolvedPkg = getPackageById?.(pkg.id) || pkg;
        const starterFiles = resolvedPkg.starterFiles || resolvedPkg.files || {};

        grid.appendChild(
          h(
            'article',
            { className: 'dash-catalog-card dash-package-card' },
            h(
              'div',
              { className: 'dash-catalog-card-top' },
              h(
                'div',
                { className: 'dash-pkg-badges' },
                h('span', { className: 'dash-card-kicker' }, String(pkg.category || '').toUpperCase()),
                pkg.bundled !== false
                  ? h('span', { className: 'dash-badge dash-badge--bundled' }, 'BUNDLED')
                  : null
              ),
              pkg.badge ? h('span', { className: 'dash-badge dash-badge--muted' }, pkg.badge) : null
            ),
            h('h3', { className: 'dash-catalog-title' }, pkg.name),
            h('p', { className: 'dash-catalog-desc' }, pkg.description),
            h('code', { className: 'dash-usepackage-line' }, pkg.usepackage),
            h(
              'pre',
              { className: 'dash-code-snippet' },
              h('code', null, pkg.snippet || '')
            ),
            h(
              'div',
              { className: 'dash-catalog-foot dash-pkg-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn dash-btn-secondary dash-btn-compact',
                  onClick: async () => {
                    try {
                      await copyTextToClipboard(pkg.usepackage);
                      showToast?.(`Copied: ${pkg.usepackage}`, 'success', 2200);
                    } catch {
                      showToast?.('Could not copy to clipboard.', 'error');
                    }
                  },
                },
                'Copy \\usepackage'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-compile dash-btn-compact',
                  onClick: () =>
                    onCreateProject?.({
                      title: `${pkg.packageName || pkg.name} Example`,
                      template: {
                        id: `pkg-${pkg.id}`,
                        name: `${pkg.name} Showcase`,
                        mainFile: resolvedPkg.mainFile || 'main.tex',
                        files: starterFiles,
                      },
                      encrypted: explorerEncrypted,
                      passphrase: explorerEncrypted ? explorerPassphrase.trim() : '',
                    }),
                },
                'Try Example →'
              )
            )
          )
        );
      }
      cardsGridWrap.appendChild(grid);
    };

    searchInput.addEventListener('input', () => {
      packagesSearchQuery = searchInput.value || '';
      renderCards();
    });

    renderPills();
    renderCards();

    mainInnerEl.replaceChildren(
      h(
        'header',
        { className: 'dash-view-header' },
        h(
          'div',
          null,
          h('span', { className: 'dash-card-kicker' }, 'EXPLORER · BUNDLED TEX LIVE PACKAGES'),
          h('h1', { className: 'dash-page-title' }, 'Packages útiles'),
          h(
            'p',
            { className: 'dash-page-subtitle' },
            `${USEFUL_LATEX_PACKAGES.length} high-impact LaTeX packages pre-installed inside MilevaTeX's offline WASM compiler—copy the preamble line or launch a runnable showcase in 1 click.`
          )
        )
      ),
      buildExplorerE2eBar(),
      h('div', { className: 'dash-toolbar dash-toolbar--stack' }, searchInput, pillsWrap),
      cardsGridWrap
    );
  }

  function renderJumpBackSection() {
    const ranked = getRankedJumpBackProjects(Math.max(12, cachedProjects.length));

    mainInnerEl.replaceChildren(
      h(
        'header',
        { className: 'dash-view-header' },
        h(
          'div',
          null,
          h('span', { className: 'dash-card-kicker' }, 'JUMP BACK · MANUSCRIPT PROGRESS RANKING'),
          h('h1', { className: 'dash-page-title' }, 'Últimos proyectos avanzados'),
          h(
            'p',
            { className: 'dash-page-subtitle' },
            'Your most developed manuscripts ranked by word count, multi-file organization, saved history snapshots, and total document size.'
          )
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-compile',
            onClick: () => openNewProjectModal(),
          },
          '+ New Project'
        )
      ),
      ranked.length > 0
        ? h(
            'div',
            { className: 'dash-jump-grid dash-jump-grid--full' },
            ...ranked.map((p, idx) => buildJumpBackCard(p, idx))
          )
        : buildZeroProjectsStarterBanner()
    );
  }

  // --- Synchronized Settings View (`settings`) ---

  function syncWorkspaceControlClick(selector) {
    if (typeof document === 'undefined') return false;
    const el = document.querySelector(selector);
    if (el instanceof HTMLElement) {
      el.click();
      return true;
    }
    return false;
  }

  function syncWorkspaceCheckbox(id, storageKey, checked) {
    safeStorageSet(storageKey, String(Boolean(checked)));
    if (typeof document !== 'undefined') {
      const wsChk = document.getElementById(id);
      if (wsChk && 'checked' in wsChk) {
        wsChk.checked = Boolean(checked);
        wsChk.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  }

  function renderSettingsSection({ focusGuest = false, scrollToStorage = false } = {}) {
    const guest = resolveGuestProfile();
    const prefs = settings?.getPreferences?.() || {
      fontSize: safeStorageGet(FONT_SIZE_KEY) || '13.5px',
      wordWrap: readBoolStorage(WORD_WRAP_KEY, true),
      spellcheck: readBoolStorage(SPELLCHECK_KEY, false),
      autoCompile: readBoolStorage(AUTO_COMPILE_KEY, false),
      draftMode: readBoolStorage(DRAFT_MODE_KEY, false),
      partialPdf: readBoolStorage(PARTIAL_PDF_KEY, false),
      texmfCdnUrl: safeStorageGet(TEXMF_CDN_URL_KEY) || '',
    };

    const currentThemePref = settings?.getThemePreference?.() || safeStorageGet(THEME_STORAGE_KEY) || 'system';
    const currentBorderWidth = safeStorageGet(BORDER_WIDTH_KEY) || '2px';

    // 1. Guest Profile & Session Panel
    const guestAvatarPreview = h(
      'span',
      {
        className: 'dash-guest-avatar dash-guest-avatar--lg',
        style: { backgroundColor: guest.color },
      },
      guest.initials
    );

    const guestNameInput = h('input', {
      type: 'text',
      id: 'dash-settings-user-name',
      className: 'dash-input',
      value: guest.name,
      maxLength: 32,
      placeholder: 'Collaborator display name',
      autocomplete: 'off',
    });

    const swatchesWrap = h('div', {
      className: 'color-swatches',
      role: 'group',
      'aria-label': 'Collaborator cursor & avatar color',
    });

    const renderSwatches = (selectedColor) => {
      swatchesWrap.textContent = '';
      for (const color of SOLARIZED_PEER_COLORS) {
        const isSelected = selectedColor.toLowerCase() === color.toLowerCase();
        swatchesWrap.appendChild(
          h('button', {
            type: 'button',
            className: `color-swatch${isSelected ? ' is-selected' : ''}`,
            style: { backgroundColor: color },
            title: color,
            'aria-label': `Select Solarized accent ${color}`,
            'aria-pressed': String(isSelected),
            onClick: () => {
              const updated = persistGuestProfilePatch({ color });
              guestAvatarPreview.style.backgroundColor = updated.color;
              guestAvatarPreview.textContent = updated.initials;
              renderSwatches(updated.color);
              renderGuestChrome();
              showToast?.(`Collaborator color updated (${color})`, 'info', 1800);
            },
          })
        );
      }
    };
    renderSwatches(guest.color);

    guestNameInput.addEventListener('input', () => {
      const trimmed = guestNameInput.value.trim();
      if (!trimmed) return;
      const updated = persistGuestProfilePatch({ name: trimmed });
      guestAvatarPreview.textContent = updated.initials;
      renderGuestChrome();
    });

    const guestPanelEl = h(
      'section',
      { id: 'dash-settings-guest', className: 'dash-settings-card' },
      h('span', { className: 'dash-card-kicker' }, '1 · GUEST PROFILE & SESSION'),
      h('h2', { className: 'dash-settings-title' }, 'Collaborator Identity & Guest Status'),
      h(
        'div',
        { className: 'dash-guest-status-banner' },
        guestAvatarPreview,
        h(
          'div',
          { className: 'dash-guest-status-copy' },
          h(
            'strong',
            null,
            'Status: Guest (Unauthenticated) · Local IndexedDB Sync'
          ),
          h(
            'span',
            { className: 'dash-mono-meta' },
            isOnline
              ? 'Network: Online · Ephemeral Edge Relay + WebRTC Ready'
              : 'Network: Offline · Local IndexedDB + Cached WASM Active'
          ),
          h(
            'span',
            { className: 'dash-guest-note' },
            'Using MilevaTeX as Guest. Cloud login is not required (coming soon).'
          )
        )
      ),
      h(
        'div',
        { className: 'dash-form-field' },
        h('label', { className: 'dash-field-label', htmlFor: 'dash-settings-user-name' }, 'DISPLAY NAME'),
        guestNameInput
      ),
      h(
        'div',
        { className: 'dash-form-field' },
        h('span', { className: 'dash-field-label' }, 'SOLARIZED COLLABORATOR COLOR'),
        swatchesWrap
      )
    );

    // 2. Appearance Panel (Theme + Structural Border Weight)
    const themeOptions = [
      { value: 'system', label: 'Auto' },
      { value: 'light', label: 'Solarized Light' },
      { value: 'dark', label: 'Solarized Dark' },
    ];
    const themeSegWrap = h('div', { className: 'segmented-control dash-seg-3' });
    const renderThemeSegs = (activePref) => {
      themeSegWrap.textContent = '';
      for (const opt of themeOptions) {
        const isActive = activePref === opt.value;
        themeSegWrap.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: `seg-btn${isActive ? ' is-active' : ''}`,
              'aria-pressed': String(isActive),
              onClick: () => {
                if (settings?.setThemePreference) {
                  settings.setThemePreference(opt.value, { persist: true });
                } else {
                  safeStorageSet(THEME_STORAGE_KEY, opt.value);
                  const resolved =
                    opt.value === 'dark'
                      ? 'dark'
                      : opt.value === 'light'
                      ? 'light'
                      : window.matchMedia?.('(prefers-color-scheme: dark)').matches
                      ? 'dark'
                      : 'light';
                  if (document.documentElement) {
                    document.documentElement.dataset.theme = resolved;
                  }
                }
                renderTopThemeButton();
                renderThemeSegs(opt.value);
              },
            },
            opt.label
          )
        );
      }
    };
    renderThemeSegs(currentThemePref);

    const borderOptions = ['1px', '2px', '3px'];
    const borderSegWrap = h('div', { className: 'segmented-control dash-seg-3' });
    const renderBorderSegs = (activeWidth) => {
      borderSegWrap.textContent = '';
      for (const w of borderOptions) {
        const isActive = activeWidth === w;
        borderSegWrap.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: `seg-btn${isActive ? ' is-active' : ''}`,
              'aria-pressed': String(isActive),
              onClick: () => {
                safeStorageSet(BORDER_WIDTH_KEY, w);
                document.documentElement?.style.setProperty('--border-width', w);
                syncWorkspaceControlClick(`#border-weight-controls [data-border="${w}"]`);
                renderBorderSegs(w);
              },
            },
            w
          )
        );
      }
    };
    renderBorderSegs(currentBorderWidth);

    const appearancePanelEl = h(
      'section',
      { className: 'dash-settings-card' },
      h('span', { className: 'dash-card-kicker' }, '2 · APPEARANCE & DESIGN SYSTEM'),
      h('h2', { className: 'dash-settings-title' }, 'Solarized Theme & Structural Borders'),
      h(
        'div',
        { className: 'dash-form-field' },
        h('span', { className: 'dash-field-label' }, 'COLOR SCHEME'),
        themeSegWrap
      ),
      h(
        'div',
        { className: 'dash-form-field' },
        h('span', { className: 'dash-field-label' }, 'STRUCTURAL BORDER WEIGHT'),
        borderSegWrap
      )
    );

    // 3. Editor Preferences Panel
    const fontSizes = ['12px', '13.5px', '15px', '17px'];
    const fontSegWrap = h('div', { className: 'segmented-control dash-seg-4' });
    const renderFontSegs = (activeSize) => {
      fontSegWrap.textContent = '';
      for (const sz of fontSizes) {
        const isActive = activeSize === sz;
        fontSegWrap.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: `seg-btn${isActive ? ' is-active' : ''}`,
              'aria-pressed': String(isActive),
              onClick: () => {
                safeStorageSet(FONT_SIZE_KEY, sz);
                document.documentElement?.style.setProperty('--editor-font-size', sz);
                syncWorkspaceControlClick(`#font-size-controls [data-font-size="${sz}"]`);
                renderFontSegs(sz);
              },
            },
            sz
          )
        );
      }
    };
    renderFontSegs(prefs.fontSize || '13.5px');

    const wordWrapChk = h('input', {
      type: 'checkbox',
      checked: Boolean(prefs.wordWrap),
    });
    wordWrapChk.addEventListener('change', () => {
      syncWorkspaceCheckbox('chk-word-wrap', WORD_WRAP_KEY, wordWrapChk.checked);
    });

    const spellcheckChk = h('input', {
      type: 'checkbox',
      checked: Boolean(prefs.spellcheck),
    });
    spellcheckChk.addEventListener('change', () => {
      syncWorkspaceCheckbox('chk-spellcheck', SPELLCHECK_KEY, spellcheckChk.checked);
    });

    const editorPanelEl = h(
      'section',
      { className: 'dash-settings-card' },
      h('span', { className: 'dash-card-kicker' }, '3 · CODEMIRROR 6 EDITOR'),
      h('h2', { className: 'dash-settings-title' }, 'Editor Preferences'),
      h(
        'div',
        { className: 'dash-form-field' },
        h('span', { className: 'dash-field-label' }, 'EDITOR FONT SIZE'),
        fontSegWrap
      ),
      h(
        'label',
        { className: 'dash-toggle-row' },
        wordWrapChk,
        h(
          'div',
          null,
          h('strong', null, 'Soft Word Wrap'),
          h('span', { className: 'dash-toggle-desc' }, 'Wrap long LaTeX paragraphs inside the CodeMirror viewport.')
        )
      ),
      h(
        'label',
        { className: 'dash-toggle-row' },
        spellcheckChk,
        h(
          'div',
          null,
          h('strong', null, 'Browser Spellcheck'),
          h('span', { className: 'dash-toggle-desc' }, 'Enable native browser spellcheck underlines on prose.')
        )
      )
    );

    // 4. LaTeX Compiler & Dynamic Package CDN Panel
    const autoCompileChk = h('input', {
      type: 'checkbox',
      checked: Boolean(prefs.autoCompile),
    });
    autoCompileChk.addEventListener('change', () => {
      syncWorkspaceCheckbox('chk-auto-compile', AUTO_COMPILE_KEY, autoCompileChk.checked);
    });

    const draftModeChk = h('input', {
      type: 'checkbox',
      checked: Boolean(prefs.draftMode),
    });
    draftModeChk.addEventListener('change', () => {
      syncWorkspaceCheckbox('chk-draft-mode', DRAFT_MODE_KEY, draftModeChk.checked);
    });

    const partialPdfChk = h('input', {
      type: 'checkbox',
      checked: Boolean(prefs.partialPdf),
    });
    partialPdfChk.addEventListener('change', () => {
      syncWorkspaceCheckbox('chk-partial-pdf', PARTIAL_PDF_KEY, partialPdfChk.checked);
    });

    const cdnInput = h('input', {
      type: 'url',
      className: 'dash-input',
      placeholder: 'https://your-texlive-cdn.example.com/texmf-dist/',
      value: prefs.texmfCdnUrl || '',
      spellcheck: false,
      'aria-label': 'Dynamic TeX Live CDN base URL',
    });

    const pkgCacheReadoutEl = h(
      'span',
      { className: 'dash-mono-meta' },
      pkgCacheStats.count > 0
        ? `Cached dynamic packages: ${pkgCacheStats.count}`
        : prefs.texmfCdnUrl
        ? '0 dynamic packages cached (CDN configured)'
        : '0 dynamic packages cached (CDN optional)'
    );

    const handleSaveCdn = () => {
      const raw = cdnInput.value.trim();
      if (raw && !/^https?:\/\//i.test(raw)) {
        showToast?.('TeX Package CDN URL must start with https:// or http://', 'error');
        return;
      }
      const normalized = raw ? (raw.endsWith('/') ? raw : `${raw}/`) : '';
      cdnInput.value = normalized;
      safeStorageSet(TEXMF_CDN_URL_KEY, normalized);

      if (typeof document !== 'undefined') {
        const wsInput = document.getElementById('input-texmf-cdn-url');
        const wsSaveBtn = document.getElementById('btn-save-texmf-cdn');
        if (wsInput && wsSaveBtn) {
          wsInput.value = normalized;
          wsSaveBtn.click();
          return;
        }
      }
      showToast?.(
        normalized ? `TeX Package CDN set to ${normalized}` : 'TeX Package CDN cleared',
        'info',
        2400
      );
    };

    const compilerPanelEl = h(
      'section',
      { className: 'dash-settings-card' },
      h('span', { className: 'dash-card-kicker' }, '4 · WASM PDFLATEX & PACKAGE CDN'),
      h('h2', { className: 'dash-settings-title' }, 'LaTeX Compiler & Dynamic TeX Live Resolver'),
      h(
        'label',
        { className: 'dash-toggle-row' },
        autoCompileChk,
        h(
          'div',
          null,
          h('strong', null, 'Auto-Compile on Idle'),
          h('span', { className: 'dash-toggle-desc' }, 'Automatically re-run pdflatex 3.5s after edits pause.')
        )
      ),
      h(
        'label',
        { className: 'dash-toggle-row' },
        draftModeChk,
        h(
          'div',
          null,
          h('strong', null, 'Fast Draft Mode'),
          h('span', { className: 'dash-toggle-desc' }, 'Skip heavy graphics & BibTeX passes for rapid prose iteration.')
        )
      ),
      h(
        'label',
        { className: 'dash-toggle-row' },
        partialPdfChk,
        h(
          'div',
          null,
          h('strong', null, 'Render Partial PDF on Non-Fatal Errors'),
          h('span', { className: 'dash-toggle-desc' }, 'Display generated PDF output even when pdflatex exits non-zero.')
        )
      ),
      h(
        'div',
        { className: 'dash-form-field' },
        h('span', { className: 'dash-field-label' }, 'DYNAMIC TEX LIVE CDN URL (OPTIONAL)'),
        h(
          'div',
          { className: 'dash-inline-input-row' },
          cdnInput,
          h(
            'button',
            { type: 'button', className: 'btn dash-btn-secondary', onClick: handleSaveCdn },
            'SAVE CDN'
          )
        ),
        h(
          'div',
          { className: 'dash-inline-status-row' },
          pkgCacheReadoutEl,
          h(
            'button',
            {
              type: 'button',
              className: 'btn-mini',
              onClick: async () => {
                try {
                  await clearPackageCache();
                  await settings?.refreshPackageCacheStats?.();
                  await refresh();
                  showToast?.('Dynamic TeX package cache cleared.', 'info');
                } catch {
                  showToast?.('Failed to clear package cache.', 'error');
                }
              },
            },
            'Clear Package Cache'
          )
        )
      )
    );

    // 5. Storage & Offline Cache + Danger Zone Panel
    const s = cachedStorage;
    const wasmStatusText = swCacheState.swCoreCached
      ? `Ready offline (${swCacheState.swCachedCount || 5} WASM assets cached)`
      : swCacheState.swCachedCount > 0
      ? `Partial cache (${swCacheState.swCachedCount}/5 WASM assets)`
      : 'On-Demand (downloads & caches automatically on first compile)';

    const storagePanelEl = h(
      'section',
      { id: 'dash-settings-storage', className: 'dash-settings-card' },
      h('span', { className: 'dash-card-kicker' }, '5 · LOCAL STORAGE & OFFLINE CACHE'),
      h('h2', { className: 'dash-settings-title' }, 'Browser IndexedDB Breakdown & Offline WASM'),
      h(
        'div',
        { className: 'dash-kv-grid dash-kv-grid--bordered' },
        h(
          'div',
          { className: 'dash-kv-row' },
          h('span', null, `Rooms (IndexedDB · ${s.roomCount} rooms)`),
          h('strong', { className: 'dash-mono-meta' }, formatBytes(s.roomsBytes))
        ),
        h(
          'div',
          { className: 'dash-kv-row' },
          h('span', null, `Snapshots (IndexedDB · ${s.snapshotCount} saved)`),
          h('strong', { className: 'dash-mono-meta' }, formatBytes(s.snapshotsBytes))
        ),
        h(
          'div',
          { className: 'dash-kv-row' },
          h('span', null, `TeX Package Cache (${s.packageCount} files)`),
          h('strong', { className: 'dash-mono-meta' }, formatBytes(s.packagesBytes))
        ),
        h(
          'div',
          { className: 'dash-kv-row' },
          h('span', null, 'Preferences & Project Metadata (localStorage)'),
          h('strong', { className: 'dash-mono-meta' }, formatBytes(s.prefsBytes))
        ),
        h(
          'div',
          { className: 'dash-kv-row' },
          h('span', null, 'Total Tracked Usage / Soft Budget'),
          h(
            'strong',
            { className: 'dash-mono-meta' },
            `${formatBytes(s.totalBytes)} / ${formatBytes(s.softCapBytes)}`
          )
        ),
        s.quotaBytes
          ? h(
              'div',
              { className: 'dash-kv-row' },
              h('span', null, 'Browser Origin Quota Estimate'),
              h('strong', { className: 'dash-mono-meta' }, formatBytes(s.quotaBytes))
            )
          : null
      ),
      h(
        'div',
        { className: 'dash-wasm-box' },
        h(
          'div',
          null,
          h('div', { className: 'dash-field-label' }, 'OFFLINE BUSYTEX WASM COMPILER CACHE'),
          h('span', { className: 'dash-mono-meta' }, wasmStatusText)
        ),
        h(
          'div',
          { className: 'dash-wasm-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'btn-mini',
              onClick: async () => {
                const status = await settings?.queryServiceWorkerCache?.();
                if (status) {
                  updateSwCacheStatus(status);
                }
                await refresh();
                showToast?.('Refreshed storage & WASM cache status.', 'info', 1800);
              },
            },
            'Refresh Status'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'btn-mini',
              onClick: async () => {
                await settings?.clearServiceWorkerCache?.();
                swCacheState = { swCoreCached: false, swCachedCount: 0, label: 'On-Demand' };
                renderSidebarStorageCard();
                renderSettingsSection();
              },
            },
            'Clear WASM Cache'
          )
        )
      ),
      h(
        'div',
        { className: 'dash-danger-zone' },
        h(
          'div',
          null,
          h('strong', { className: 'dash-danger-title' }, 'Danger Zone — Reset Local Workspace Data'),
          h(
            'p',
            { className: 'dash-danger-desc' },
            'Permanently delete all local project records, persisted IndexedDB Yjs rooms, and saved history snapshots from this browser.'
          )
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-cancel',
            onClick: async () => {
              const { confirmed } = await showConfirmModal({
                title: 'Clear All Local Projects & Snapshots',
                message:
                  'Delete ALL local projects, IndexedDB room states, and saved snapshots from this browser?\n\nExport any important .zip archives first. Remote peers currently editing shared rooms are unaffected.',
                confirmLabel: 'Clear All Local Data',
                cancelLabel: 'Cancel',
                danger: true,
              });
              if (!confirmed) return;
              try {
                if (typeof clearAllProjectsMeta === 'function') {
                  clearAllProjectsMeta();
                }
                await Promise.all([
                  persistenceMod.clearAllPersistedRooms?.(),
                  snapshotsMod.clearAllRoomSnapshots?.(),
                ]);
                pendingUnlockRoomId = null;
                editingTitleRoomId = null;
                await refresh();
                showToast?.('Cleared all local projects and snapshots.', 'info', 2800);
              } catch {
                showToast?.('Failed to clear all local project data.', 'error');
              }
            },
          },
          'Clear All Local Projects & Snapshots'
        )
      )
    );

    mainInnerEl.replaceChildren(
      h(
        'header',
        { className: 'dash-view-header' },
        h(
          'div',
          null,
          h('span', { className: 'dash-card-kicker' }, 'PREFERENCES · SYNCHRONIZED WITH WORKSPACE'),
          h('h1', { className: 'dash-page-title' }, 'Settings & Local Storage'),
          h(
            'p',
            { className: 'dash-page-subtitle' },
            'Every setting updates immediately across both /dashboard and /workspace.'
          )
        )
      ),
      h(
        'div',
        { className: 'dash-settings-grid' },
        guestPanelEl,
        appearancePanelEl,
        editorPanelEl,
        compilerPanelEl,
        storagePanelEl
      )
    );

    if (focusGuest) {
      queueMicrotask(() => {
        try {
          guestNameInput.focus();
        } catch {
          // Ignore
        }
      });
    } else if (scrollToStorage) {
      queueMicrotask(() => {
        try {
          storagePanelEl.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        } catch {
          // Ignore
        }
      });
    }
  }

  // --- Master Render Dispatcher ---

  function renderActiveMainView(extraOpts = {}) {
    if (destroyed) return;
    if (activeSection === 'overview') {
      renderOverviewSection();
    } else if (
      activeSection === 'library-projects' ||
      activeSection === 'library-recent' ||
      activeSection === 'library-favorites'
    ) {
      renderLibrarySection(activeSection);
    } else if (activeSection === 'explorer-templates') {
      renderExplorerTemplatesSection();
    } else if (activeSection === 'explorer-packages') {
      renderExplorerPackagesSection();
    } else if (activeSection === 'jump-back') {
      renderJumpBackSection();
    } else if (activeSection === 'settings') {
      renderSettingsSection(extraOpts);
    } else {
      renderOverviewSection();
    }
  }

  function renderAllChrome() {
    renderTopThemeButton();
    renderGuestChrome();
    renderSidebarNavAndBadges();
    renderSidebarStorageCard();
  }

  function navigateToSection(section, extraOpts = {}) {
    const normalized = normalizeDashboardSection(section);
    const changed = normalized !== activeSection;
    activeSection = normalized;
    pendingUnlockRoomId = null;
    editingTitleRoomId = null;
    setMobileSidebarOpen(false);
    renderSidebarNavAndBadges();
    renderActiveMainView(extraOpts);
    if (!extraOpts.scrollToStorage) {
      mainEl.scrollTop = 0;
    }
    if (changed || extraOpts.forceNotify) {
      onSectionChange?.(activeSection);
    }
  }

  // --- Controller Public Methods ---

  async function refresh() {
    if (destroyed) return;

    // 1. Fast synchronous snapshot first so UI never flashes blank
    cachedProjects = loadProjectsSnapshot();
    renderAllChrome();
    if (isVisible) {
      renderActiveMainView();
    }

    // 2. Async IndexedDB sync + Storage breakdown + Package cache stats
    try {
      const [syncedList, rawStorage, pkgStats] = await Promise.all([
        typeof syncProjectsWithIndexedDb === 'function'
          ? Promise.resolve(syncProjectsWithIndexedDb()).catch(() => null)
          : Promise.resolve(null),
        typeof calculateUserStorageUsage === 'function'
          ? Promise.resolve(calculateUserStorageUsage()).catch(() => null)
          : Promise.resolve(null),
        Promise.resolve(getPackageCacheStats()).catch(() => ({ count: 0, packages: [] })),
      ]);

      if (destroyed) return;

      if (Array.isArray(syncedList)) {
        cachedProjects = syncedList.map(normalizeProjectEntry).filter(Boolean);
      } else {
        cachedProjects = loadProjectsSnapshot();
      }

      if (pkgStats && typeof pkgStats === 'object') {
        pkgCacheStats = {
          count: Number(pkgStats.count) || 0,
          packages: Array.isArray(pkgStats.packages) ? pkgStats.packages : [],
        };
      }

      cachedStorage = normalizeStorageSnapshot(rawStorage);

      if (settings?.isCoreCached) {
        swCacheState.swCoreCached = Boolean(settings.isCoreCached());
      }

      renderAllChrome();
      // Avoid clobbering active typing inside an input inside `mainInnerEl`
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      const userTypingInMain =
        activeEl &&
        mainInnerEl.contains(activeEl) &&
        (activeEl.tagName === 'INPUT' || activeEl.tagName === 'SELECT' || activeEl.tagName === 'TEXTAREA');

      if (isVisible && !userTypingInMain) {
        renderActiveMainView();
      }
    } catch {
      // Graceful degradation when IndexedDB is unavailable
    }
  }

  function setActiveSection(section, { notify = false } = {}) {
    const normalized = normalizeDashboardSection(section);
    activeSection = normalized;
    pendingUnlockRoomId = null;
    editingTitleRoomId = null;
    setMobileSidebarOpen(false);
    renderSidebarNavAndBadges();
    if (isVisible) {
      renderActiveMainView();
      mainEl.scrollTop = 0;
    }
    if (notify) {
      onSectionChange?.(activeSection);
    }
  }

  function updateSwCacheStatus(info) {
    if (typeof info === 'string') {
      const lower = info.toLowerCase();
      swCacheState = {
        swCoreCached: lower.includes('ready') || lower.includes('cached'),
        swCachedCount: swCacheState.swCachedCount,
        label: info,
      };
    } else if (info && typeof info === 'object') {
      const count = Number.isFinite(info.swCachedCount)
        ? info.swCachedCount
        : Number.isFinite(info.cachedCount)
        ? info.cachedCount
        : Array.isArray(info.cachedUrls)
        ? info.cachedUrls.length
        : 0;
      const core = Boolean(info.swCoreCached ?? info.cached) || count >= 5;
      swCacheState = {
        swCoreCached: core,
        swCachedCount: count,
        label: core ? 'WASM Cached' : 'On-Demand',
      };
    }
    renderSidebarStorageCard();
  }

  function show(section) {
    if (destroyed) return;
    isVisible = true;
    if (section !== undefined && section !== null && String(section).trim() !== '') {
      activeSection = normalizeDashboardSection(section);
    }
    settings?.setLandingThemeLock?.(false);
    containerEl.hidden = false;
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.add('view-dashboard');
    }
    renderAllChrome();
    renderActiveMainView();
    refresh();
  }

  function hide() {
    isVisible = false;
    closeNewProjectModal();
    setMobileSidebarOpen(false);
    setJoinPopoverOpen(false);
    containerEl.hidden = true;
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('view-dashboard');
    }
  }

  // --- Global Listeners (Online/Offline + Escape Key) ---
  const onOnlineChange = () => {
    isOnline =
      typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
        ? navigator.onLine
        : true;
    renderGuestChrome();
    if (isVisible && (activeSection === 'overview' || activeSection === 'settings')) {
      const activeEl = document.activeElement;
      const typing = activeEl && mainInnerEl.contains(activeEl) && activeEl.tagName === 'INPUT';
      if (!typing) renderActiveMainView();
    }
  };

  const onGlobalKeyDown = (e) => {
    if (!isVisible) return;
    if (e.key === 'Escape') {
      if (newProjectModalOpen) {
        e.preventDefault();
        closeNewProjectModal();
      } else if (joinPopoverOpen) {
        setJoinPopoverOpen(false);
      } else if (mobileSidebarOpen) {
        setMobileSidebarOpen(false);
      }
    }
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', onOnlineChange);
    window.addEventListener('offline', onOnlineChange);
    window.addEventListener('keydown', onGlobalKeyDown);
  }

  // Initial static chrome render while hidden
  renderAllChrome();

  return {
    show,
    hide,
    refresh,
    setActiveSection,
    updateSwCacheStatus,
    destroy() {
      destroyed = true;
      isVisible = false;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('online', onOnlineChange);
        window.removeEventListener('offline', onOnlineChange);
        window.removeEventListener('keydown', onGlobalKeyDown);
      }
      containerEl.textContent = '';
    },
  };
}
