import { SOLARIZED_PEER_COLORS } from '../collaboration.js';
import { clearPackageCache, getPackageCacheStats } from '../package-resolver.js';
import * as persistenceMod from '../persistence.js';
import * as snapshotsMod from '../snapshots.js';
import { queryServiceWorkerCacheStatus } from '../wasm-utils.js';
import { showConfirmModal } from './modal.js';
import { safeStorageGet, safeStorageSet } from './utils.js';

const BORDER_WIDTH_KEY = 'weblatex:border-width';
const ALLOWED_BORDER_WIDTHS = new Set(['1px', '2px', '3px']);

const THEME_STORAGE_KEY = 'weblatex:theme';
const ALLOWED_THEME_PREFS = new Set(['system', 'light', 'dark']);

const FONT_SIZE_KEY = 'weblatex:font-size';
const ALLOWED_FONT_SIZES = new Set(['12px', '13.5px', '15px', '17px']);
const DEFAULT_FONT_SIZE = '13.5px';

const WORD_WRAP_KEY = 'weblatex:word-wrap';
const SPELLCHECK_KEY = 'weblatex:spellcheck';
const AUTO_COMPILE_KEY = 'weblatex:auto-compile';
const DRAFT_MODE_KEY = 'weblatex:draft-mode';
const PARTIAL_PDF_KEY = 'weblatex:partial-pdf';
const TEXMF_CDN_URL_KEY = 'weblatex:texmf-cdn-url';

const SVG_NS = 'http://www.w3.org/2000/svg';

function readBoolPref(key, defaultValue) {
  const raw = safeStorageGet(key);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return defaultValue;
}

function getDefaultTexmfCdnUrl() {
  const raw =
    typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_TEXMF_CDN_URL
      : '';
  return typeof raw === 'string' ? raw.trim() : '';
}

function normalizeTexmfCdnUrl(raw) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return '';
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function createThemeIconSvg(showSun) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'theme-icon');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'square');
  svg.setAttribute('aria-hidden', 'true');

  if (showSun) {
    const circle = document.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', '8');
    circle.setAttribute('cy', '8');
    circle.setAttribute('r', '3.2');
    svg.appendChild(circle);

    const rays = document.createElementNS(SVG_NS, 'path');
    rays.setAttribute(
      'd',
      'M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1'
    );
    svg.appendChild(rays);
  } else {
    const moon = document.createElementNS(SVG_NS, 'path');
    moon.setAttribute(
      'd',
      'M13.2 9.8A5.6 5.6 0 0 1 6.2 2.8a5.6 5.6 0 1 0 7 7z'
    );
    svg.appendChild(moon);
  }

  return svg;
}

export function createSettingsController({
  elements,
  wasmBaseUrl,
  getActiveSession,
  onFrontpageCacheLabel,
  onCacheStateChange,
  onThemeChange,
  onClearLocalRooms,
  onClearPackageCache,
  onCitationsPanelOpen,
  onCommentsPanelOpen,
  onHistoryPanelOpen,
  onEditorPrefsChange,
  onCompilerPrefsChange,
  showToast,
}) {
  const {
    workspaceEl,
    activityFilesBtn,
    activityTemplatesBtn,
    activityCitationsBtn,
    activityCommentsBtn,
    activityHistoryBtn,
    activityRoomBtn,
    sidebarPanelFiles,
    sidebarPanelTemplates,
    sidebarPanelCitations,
    sidebarPanelComments,
    sidebarPanelHistory,
    sidebarPanelRoom,
    sidebarBackdropEl,
    userNameInput,
    colorSwatchesEl,
    borderWeightControlsEl,
    themeControlsEl,
    frontpageThemeBtn,
    editorThemeBtn,
    fontSizeControlsEl,
    wordWrapCheckbox,
    spellcheckCheckbox,
    autoCompileCheckbox,
    draftModeCheckbox,
    partialPdfCheckbox,
    texmfCdnUrlInput,
    saveTexmfCdnBtn,
    pkgCacheInfoEl,
    clearPkgCacheBtn,
    settingsCacheInfoEl,
    refreshCacheBtn,
    clearCacheBtn,
    clearRoomsBtn,
  } = elements;

  const narrowViewportQuery =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 900px)')
      : null;

  const darkSchemeQuery =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;

  let activeSidebarPanel = 'files'; // 'files' | 'templates' | 'citations' | 'comments' | 'history' | 'room'
  let sidebarCollapsed = narrowViewportQuery
    ? narrowViewportQuery.matches
    : typeof window !== 'undefined' && window.innerWidth <= 900;
  let swCachedCount = 0;
  let swCoreCached = false;

  const savedThemePref = safeStorageGet(THEME_STORAGE_KEY);
  let themePref = ALLOWED_THEME_PREFS.has(savedThemePref) ? savedThemePref : 'system';
  let resolvedTheme = resolveTheme(themePref);

  // Persisted Editor & Compiler Preferences
  const savedFontSize = safeStorageGet(FONT_SIZE_KEY);
  let fontSize = ALLOWED_FONT_SIZES.has(savedFontSize) ? savedFontSize : DEFAULT_FONT_SIZE;
  let wordWrap = readBoolPref(WORD_WRAP_KEY, true);
  let spellcheck = readBoolPref(SPELLCHECK_KEY, false);
  let autoCompile = readBoolPref(AUTO_COMPILE_KEY, false);
  let draftMode = readBoolPref(DRAFT_MODE_KEY, false);
  let partialPdf = readBoolPref(PARTIAL_PDF_KEY, false);

  const savedTexmfCdn = safeStorageGet(TEXMF_CDN_URL_KEY);
  let texmfCdnUrl =
    savedTexmfCdn !== null
      ? normalizeTexmfCdnUrl(savedTexmfCdn)
      : normalizeTexmfCdnUrl(getDefaultTexmfCdnUrl());

  function getPreferences() {
    return {
      fontSize,
      wordWrap,
      spellcheck,
      autoCompile,
      draftMode,
      partialPdf,
      texmfCdnUrl,
    };
  }

  function resolveTheme(pref) {
    if (pref === 'dark') return 'dark';
    if (pref === 'light') return 'light';
    return darkSchemeQuery?.matches ? 'dark' : 'light';
  }

  function renderThemeButton(btn, { showLabel = false } = {}) {
    if (!btn) return;
    const isDark = resolvedTheme === 'dark';
    const nextLabel = isDark ? 'LIGHT' : 'DARK';
    const currentDesc =
      themePref === 'system'
        ? `Auto (Solarized ${isDark ? 'Dark' : 'Light'})`
        : `Solarized ${isDark ? 'Dark' : 'Light'}`;
    const title = `Theme: ${currentDesc} — Switch to Solarized ${isDark ? 'Light' : 'Dark'}`;

    btn.textContent = '';
    btn.appendChild(createThemeIconSvg(isDark));
    if (showLabel) {
      const label = document.createElement('span');
      label.className = 'theme-btn-label';
      label.textContent = nextLabel;
      btn.appendChild(label);
    }
    btn.dataset.theme = resolvedTheme;
    btn.dataset.themePref = themePref;
    btn.title = title;
    btn.setAttribute('aria-label', title);
  }

  function applyTheme({ notify = true } = {}) {
    resolvedTheme = resolveTheme(themePref);

    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.dataset.theme = resolvedTheme;
      document.documentElement.style.colorScheme = resolvedTheme;
    }

    themeControlsEl?.querySelectorAll('[data-theme-pref]').forEach((el) => {
      const isActive = el.dataset.themePref === themePref;
      el.classList.toggle('is-active', isActive);
      el.setAttribute('aria-pressed', String(isActive));
    });

    renderThemeButton(frontpageThemeBtn, { showLabel: true });
    renderThemeButton(editorThemeBtn, { showLabel: false });

    if (notify) {
      onThemeChange?.(resolvedTheme, themePref);
    }
  }

  function setThemePreference(pref, { persist = true } = {}) {
    const normalized = ALLOWED_THEME_PREFS.has(pref) ? pref : 'system';
    themePref = normalized;
    if (persist) {
      safeStorageSet(THEME_STORAGE_KEY, normalized);
    }
    applyTheme({ notify: true });
  }

  function cycleTheme() {
    const nextPref = resolvedTheme === 'dark' ? 'light' : 'dark';
    setThemePreference(nextPref, { persist: true });
  }

  function applyFontSize(size, { persist = false, notify = false } = {}) {
    const normalized = ALLOWED_FONT_SIZES.has(size) ? size : DEFAULT_FONT_SIZE;
    fontSize = normalized;
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.style.setProperty('--editor-font-size', normalized);
    }
    fontSizeControlsEl?.querySelectorAll('[data-font-size]').forEach((el) => {
      const isActive = el.dataset.fontSize === normalized;
      el.classList.toggle('is-active', isActive);
      el.setAttribute('aria-pressed', String(isActive));
    });
    if (persist) {
      safeStorageSet(FONT_SIZE_KEY, normalized);
    }
    if (notify) {
      onEditorPrefsChange?.(getPreferences());
    }
  }

  function syncPreferenceInputs() {
    if (wordWrapCheckbox) wordWrapCheckbox.checked = wordWrap;
    if (spellcheckCheckbox) spellcheckCheckbox.checked = spellcheck;
    if (autoCompileCheckbox) autoCompileCheckbox.checked = autoCompile;
    if (draftModeCheckbox) draftModeCheckbox.checked = draftMode;
    if (partialPdfCheckbox) partialPdfCheckbox.checked = partialPdf;
    if (texmfCdnUrlInput && document.activeElement !== texmfCdnUrlInput) {
      texmfCdnUrlInput.value = texmfCdnUrl;
    }
  }

  function applySidebarClasses() {
    workspaceEl?.classList.toggle('is-sidebar-collapsed', sidebarCollapsed);

    const panels = [
      ['files', activityFilesBtn, sidebarPanelFiles],
      ['templates', activityTemplatesBtn, sidebarPanelTemplates],
      ['citations', activityCitationsBtn, sidebarPanelCitations],
      ['comments', activityCommentsBtn, sidebarPanelComments],
      ['history', activityHistoryBtn, sidebarPanelHistory],
      ['room', activityRoomBtn, sidebarPanelRoom],
    ];

    for (const [key, btn, panelEl] of panels) {
      const isActive = !sidebarCollapsed && activeSidebarPanel === key;
      btn?.classList.toggle('is-active', isActive);
      btn?.setAttribute('aria-pressed', String(isActive));
      if (panelEl) panelEl.hidden = !isActive;
    }

    if (sidebarBackdropEl) sidebarBackdropEl.hidden = sidebarCollapsed;
  }

  function triggerPanelOpenHook(panel) {
    if (panel === 'citations') {
      onCitationsPanelOpen?.();
    } else if (panel === 'comments') {
      onCommentsPanelOpen?.();
    } else if (panel === 'history') {
      onHistoryPanelOpen?.();
    } else if (panel === 'room') {
      queryServiceWorkerCache();
      refreshPackageCacheStats();
    }
  }

  function setSidebarState(panel) {
    if (!sidebarCollapsed && activeSidebarPanel === panel) {
      sidebarCollapsed = true;
    } else {
      sidebarCollapsed = false;
      activeSidebarPanel = panel;
    }
    applySidebarClasses();
    if (!sidebarCollapsed) {
      triggerPanelOpenHook(activeSidebarPanel);
    }
  }

  function openPanel(panel) {
    sidebarCollapsed = false;
    activeSidebarPanel = panel;
    applySidebarClasses();
    triggerPanelOpenHook(activeSidebarPanel);
  }

  function closeSidebar() {
    if (sidebarCollapsed) return;
    sidebarCollapsed = true;
    applySidebarClasses();
  }

  function renderUserControls() {
    const session = getActiveSession();
    if (!session) return;
    const user = session.collab.localUser;
    if (userNameInput && document.activeElement !== userNameInput) {
      userNameInput.value = user.name;
    }
    if (!colorSwatchesEl) return;
    colorSwatchesEl.textContent = '';
    for (const color of SOLARIZED_PEER_COLORS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `color-swatch${user.color.toLowerCase() === color.toLowerCase() ? ' is-selected' : ''}`;
      btn.style.backgroundColor = color;
      btn.title = color;
      btn.setAttribute('aria-label', `Select color ${color}`);
      btn.addEventListener('click', () => {
        if (getActiveSession() !== session) return;
        session.collab.setLocalUser({ color });
        renderUserControls();
      });
      colorSwatchesEl.appendChild(btn);
    }
  }

  async function refreshPackageCacheStats() {
    if (!pkgCacheInfoEl) return { count: 0, packages: [] };
    try {
      const stats = await getPackageCacheStats();
      const count = typeof stats?.count === 'number' ? stats.count : 0;
      if (count > 0) {
        const sample = Array.isArray(stats.packages) ? stats.packages.slice(0, 3).join(', ') : '';
        const more = count > 3 ? `, +${count - 3} more` : '';
        pkgCacheInfoEl.textContent = `Cached: ${count} package${count === 1 ? '' : 's'}${sample ? ` (${sample}${more})` : ''}`;
      } else {
        pkgCacheInfoEl.textContent = texmfCdnUrl
          ? '0 dynamic packages cached (CDN configured)'
          : '0 dynamic packages cached (CDN not set)';
      }
      return stats || { count: 0, packages: [] };
    } catch {
      pkgCacheInfoEl.textContent = 'Package cache unavailable';
      return { count: 0, packages: [] };
    }
  }

  async function queryServiceWorkerCache() {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      if (settingsCacheInfoEl) settingsCacheInfoEl.textContent = 'Service Worker unavailable';
      onFrontpageCacheLabel?.('Unavailable');
      return { cachedCount: 0, cachedUrls: [] };
    }
    try {
      const status = await queryServiceWorkerCacheStatus(wasmBaseUrl);
      if (!status) {
        if (settingsCacheInfoEl) settingsCacheInfoEl.textContent = 'SW registered (reload to activate)';
        onFrontpageCacheLabel?.('Activating');
        return { cachedCount: 0, cachedUrls: [] };
      }

      const urls = Array.isArray(status.cachedUrls) ? status.cachedUrls : [];
      let matchingUrls = urls;
      if (urls.length > 0 && wasmBaseUrl) {
        try {
          const activeWasmBaseHref = new URL(wasmBaseUrl, window.location.href).href;
          matchingUrls = urls.filter(
            (u) => typeof u === 'string' && u.startsWith(activeWasmBaseHref)
          );
        } catch {
          matchingUrls = urls;
        }
      }

      swCachedCount =
        urls.length > 0 ? matchingUrls.length : Number.isFinite(status.cachedCount) ? status.cachedCount : 0;
      const hasCoreWasm =
        matchingUrls.some((u) => u.includes('busytex.wasm')) &&
        matchingUrls.some((u) => u.includes('texlive-basic.data')) &&
        matchingUrls.some((u) => u.includes('texlive-extra.tar.gz'));
      swCoreCached = Boolean(status.cached) || hasCoreWasm || swCachedCount >= 5;

      if (settingsCacheInfoEl) {
        if (swCoreCached) {
          settingsCacheInfoEl.textContent = `Cached: ${swCachedCount} WASM asset${swCachedCount === 1 ? '' : 's'}`;
        } else if (swCachedCount > 0) {
          settingsCacheInfoEl.textContent = `Partial cache: ${swCachedCount}/5 WASM assets`;
        } else {
          settingsCacheInfoEl.textContent = 'Not cached yet (downloads on first compile)';
        }
      }
      onFrontpageCacheLabel?.(
        swCoreCached
          ? `Ready (${swCachedCount} asset${swCachedCount === 1 ? '' : 's'})`
          : swCachedCount > 0
          ? `Partial (${swCachedCount}/5 assets)`
          : 'Downloads on first build'
      );
      onCacheStateChange?.({ swCachedCount, swCoreCached });
      return status;
    } catch {
      if (settingsCacheInfoEl) settingsCacheInfoEl.textContent = 'Cache status unavailable';
      onFrontpageCacheLabel?.('Idle');
      return { cachedCount: 0, cachedUrls: [] };
    }
  }

  async function clearServiceWorkerCache() {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    try {
      const reg = await navigator.serviceWorker.ready;
      const target = navigator.serviceWorker.controller || reg.active;
      if (!target) {
        showToast?.('Service Worker is not active yet.', 'warn');
        return;
      }
      await new Promise((resolve) => {
        const channel = new MessageChannel();
        const timer = setTimeout(() => resolve(null), 1500);
        channel.port1.onmessage = (event) => {
          clearTimeout(timer);
          resolve(event.data);
        };
        target.postMessage({ type: 'CLEAR_WASM_CACHE' }, [channel.port2]);
      });
      swCachedCount = 0;
      swCoreCached = false;
      onCacheStateChange?.({ swCachedCount, swCoreCached, cleared: true });
      await queryServiceWorkerCache();
      showToast?.('WASM cache cleared.', 'info');
    } catch {
      showToast?.('Failed to clear WASM cache.', 'error');
    }
  }

  function registerServiceWorker() {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      return navigator.serviceWorker
        .register('./sw.js')
        .then(() => queryServiceWorkerCache())
        .catch(() => {
          if (settingsCacheInfoEl) settingsCacheInfoEl.textContent = 'SW registration skipped';
          onFrontpageCacheLabel?.('Not active');
          return { cachedCount: 0, cachedUrls: [] };
        });
    }
    onFrontpageCacheLabel?.('Unavailable');
    return Promise.resolve({ cachedCount: 0, cachedUrls: [] });
  }

  function applyBorderWidth(width, { persist = false } = {}) {
    const normalized = ALLOWED_BORDER_WIDTHS.has(width) ? width : '2px';
    document.documentElement.style.setProperty('--border-width', normalized);
    borderWeightControlsEl?.querySelectorAll('.seg-btn').forEach((el) => {
      el.classList.toggle('is-active', el.dataset.border === normalized);
    });
    if (persist) {
      safeStorageSet(BORDER_WIDTH_KEY, normalized);
    }
  }

  function commitTexmfCdnUrl() {
    if (!texmfCdnUrlInput) return;
    const raw = texmfCdnUrlInput.value.trim();
    if (raw && !/^https?:\/\//i.test(raw)) {
      showToast?.('TeX Package CDN URL must start with https:// or http://', 'error');
      return;
    }
    texmfCdnUrl = normalizeTexmfCdnUrl(raw);
    texmfCdnUrlInput.value = texmfCdnUrl;
    safeStorageSet(TEXMF_CDN_URL_KEY, texmfCdnUrl);
    onCompilerPrefsChange?.(getPreferences());
    refreshPackageCacheStats();
    showToast?.(
      texmfCdnUrl ? `TeX Package CDN set to ${texmfCdnUrl}` : 'TeX Package CDN cleared',
      'info',
      2400
    );
  }

  // Bind events
  activityFilesBtn?.addEventListener('click', () => setSidebarState('files'));
  activityTemplatesBtn?.addEventListener('click', () => setSidebarState('templates'));
  activityCitationsBtn?.addEventListener('click', () => setSidebarState('citations'));
  activityCommentsBtn?.addEventListener('click', () => setSidebarState('comments'));
  activityHistoryBtn?.addEventListener('click', () => setSidebarState('history'));
  activityRoomBtn?.addEventListener('click', () => setSidebarState('room'));
  sidebarBackdropEl?.addEventListener('click', () => closeSidebar());

  userNameInput?.addEventListener('input', () => {
    const session = getActiveSession();
    if (!session) return;
    const val = userNameInput.value.trim();
    if (val) {
      session.collab.setLocalUser({ name: val });
    }
  });

  borderWeightControlsEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-border]');
    if (!btn) return;
    applyBorderWidth(btn.dataset.border, { persist: true });
  });

  themeControlsEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-theme-pref]');
    if (!btn) return;
    setThemePreference(btn.dataset.themePref, { persist: true });
  });

  frontpageThemeBtn?.addEventListener('click', () => cycleTheme());
  editorThemeBtn?.addEventListener('click', () => cycleTheme());

  fontSizeControlsEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-font-size]');
    if (!btn) return;
    applyFontSize(btn.dataset.fontSize, { persist: true, notify: true });
  });

  wordWrapCheckbox?.addEventListener('change', () => {
    wordWrap = Boolean(wordWrapCheckbox.checked);
    safeStorageSet(WORD_WRAP_KEY, String(wordWrap));
    onEditorPrefsChange?.(getPreferences());
  });

  spellcheckCheckbox?.addEventListener('change', () => {
    spellcheck = Boolean(spellcheckCheckbox.checked);
    safeStorageSet(SPELLCHECK_KEY, String(spellcheck));
    onEditorPrefsChange?.(getPreferences());
  });

  autoCompileCheckbox?.addEventListener('change', () => {
    autoCompile = Boolean(autoCompileCheckbox.checked);
    safeStorageSet(AUTO_COMPILE_KEY, String(autoCompile));
    onCompilerPrefsChange?.(getPreferences());
  });

  draftModeCheckbox?.addEventListener('change', () => {
    draftMode = Boolean(draftModeCheckbox.checked);
    safeStorageSet(DRAFT_MODE_KEY, String(draftMode));
    onCompilerPrefsChange?.(getPreferences());
  });

  partialPdfCheckbox?.addEventListener('change', () => {
    partialPdf = Boolean(partialPdfCheckbox.checked);
    safeStorageSet(PARTIAL_PDF_KEY, String(partialPdf));
    onCompilerPrefsChange?.(getPreferences());
  });

  saveTexmfCdnBtn?.addEventListener('click', commitTexmfCdnUrl);
  texmfCdnUrlInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitTexmfCdnUrl();
    }
  });

  clearPkgCacheBtn?.addEventListener('click', async () => {
    try {
      await clearPackageCache();
      await onClearPackageCache?.();
      await refreshPackageCacheStats();
      showToast?.('Dynamic TeX package cache cleared.', 'info');
    } catch {
      showToast?.('Failed to clear TeX package cache.', 'error');
    }
  });

  refreshCacheBtn?.addEventListener('click', () => queryServiceWorkerCache());
  clearCacheBtn?.addEventListener('click', () => clearServiceWorkerCache());

  clearRoomsBtn?.addEventListener('click', async () => {
    const { confirmed } = await showConfirmModal({
      title: 'Clear Local Rooms',
      message:
        'Clear all locally persisted rooms from browser IndexedDB? Active peers in remote rooms are unaffected.',
      confirmLabel: 'Clear Local Rooms',
      cancelLabel: 'Cancel',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await Promise.all([
        persistenceMod.clearAllPersistedRooms?.(),
        snapshotsMod.clearAllRoomSnapshots?.(),
      ]);
      onClearLocalRooms?.();
      showToast?.('Cleared all local rooms from browser storage.', 'info');
    } catch {
      showToast?.('Failed to clear local rooms.', 'error');
    }
  });

  if (narrowViewportQuery) {
    const handleViewportChange = (event) => {
      if (event.matches && !sidebarCollapsed) {
        sidebarCollapsed = true;
        applySidebarClasses();
      }
    };
    if (typeof narrowViewportQuery.addEventListener === 'function') {
      narrowViewportQuery.addEventListener('change', handleViewportChange);
    } else if (typeof narrowViewportQuery.addListener === 'function') {
      narrowViewportQuery.addListener(handleViewportChange);
    }
  }

  if (darkSchemeQuery) {
    const handleColorSchemeChange = () => {
      if (themePref === 'system') {
        applyTheme({ notify: true });
      }
    };
    if (typeof darkSchemeQuery.addEventListener === 'function') {
      darkSchemeQuery.addEventListener('change', handleColorSchemeChange);
    } else if (typeof darkSchemeQuery.addListener === 'function') {
      darkSchemeQuery.addListener(handleColorSchemeChange);
    }
  }

  const savedBorderWidth = safeStorageGet(BORDER_WIDTH_KEY);
  if (savedBorderWidth && ALLOWED_BORDER_WIDTHS.has(savedBorderWidth)) {
    applyBorderWidth(savedBorderWidth, { persist: false });
  }

  applyFontSize(fontSize, { persist: false, notify: false });
  syncPreferenceInputs();
  applyTheme({ notify: false });
  applySidebarClasses();

  return {
    setSidebarState,
    openPanel,
    closeSidebar,
    renderUserControls,
    queryServiceWorkerCache,
    clearServiceWorkerCache,
    refreshPackageCacheStats,
    registerServiceWorker,
    getPreferences,
    isCoreCached: () => swCoreCached,
    getResolvedTheme: () => resolvedTheme,
    getThemePreference: () => themePref,
    setThemePreference,
    cycleTheme,
  };
}
