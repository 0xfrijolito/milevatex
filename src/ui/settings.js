import { SOLARIZED_PEER_COLORS } from '../collaboration.js';
import { safeStorageGet, safeStorageSet } from './utils.js';

const BORDER_WIDTH_KEY = 'weblatex:border-width';
const ALLOWED_BORDER_WIDTHS = new Set(['1px', '2px', '3px']);

export function createSettingsController({
  elements,
  wasmBaseUrl,
  getActiveSession,
  onFrontpageCacheLabel,
  onCacheStateChange,
  showToast,
}) {
  const {
    workspaceEl,
    activityFilesBtn,
    activityRoomBtn,
    sidebarPanelFiles,
    sidebarPanelRoom,
    userNameInput,
    colorSwatchesEl,
    borderWeightControlsEl,
    settingsCacheInfoEl,
    refreshCacheBtn,
    clearCacheBtn,
  } = elements;

  const narrowViewportQuery =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 900px)')
      : null;

  let activeSidebarPanel = 'files'; // 'files' | 'room'
  let sidebarCollapsed = narrowViewportQuery ? narrowViewportQuery.matches : window.innerWidth <= 900;
  let swCachedCount = 0;
  let swCoreCached = false;

  function applySidebarClasses() {
    workspaceEl?.classList.toggle('is-sidebar-collapsed', sidebarCollapsed);

    const filesActive = !sidebarCollapsed && activeSidebarPanel === 'files';
    const roomActive = !sidebarCollapsed && activeSidebarPanel === 'room';

    activityFilesBtn?.classList.toggle('is-active', filesActive);
    activityFilesBtn?.setAttribute('aria-pressed', String(filesActive));
    activityRoomBtn?.classList.toggle('is-active', roomActive);
    activityRoomBtn?.setAttribute('aria-pressed', String(roomActive));

    if (sidebarPanelFiles) sidebarPanelFiles.hidden = !filesActive;
    if (sidebarPanelRoom) sidebarPanelRoom.hidden = !roomActive;
  }

  function setSidebarState(panel) {
    if (!sidebarCollapsed && activeSidebarPanel === panel) {
      sidebarCollapsed = true;
    } else {
      sidebarCollapsed = false;
      activeSidebarPanel = panel;
    }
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

  async function queryServiceWorkerCache() {
    if (!('serviceWorker' in navigator)) {
      if (settingsCacheInfoEl) settingsCacheInfoEl.textContent = 'Service Worker unavailable';
      onFrontpageCacheLabel('Unavailable');
      return { cachedCount: 0, cachedUrls: [] };
    }
    try {
      const reg = await navigator.serviceWorker.ready;
      const target = navigator.serviceWorker.controller || reg.active;
      if (!target) {
        if (settingsCacheInfoEl) settingsCacheInfoEl.textContent = 'SW registered (reload to activate)';
        onFrontpageCacheLabel('Activating');
        return { cachedCount: 0, cachedUrls: [] };
      }
      const status = await new Promise((resolve) => {
        const channel = new MessageChannel();
        const timer = setTimeout(() => resolve({ cachedCount: 0, cachedUrls: [] }), 1500);
        channel.port1.onmessage = (event) => {
          clearTimeout(timer);
          resolve(event.data || { cachedCount: 0, cachedUrls: [] });
        };
        target.postMessage({ type: 'GET_CACHE_STATUS' }, [channel.port2]);
      });
      const urls = Array.isArray(status.cachedUrls) ? status.cachedUrls : [];
      const activeWasmBaseHref = new URL(wasmBaseUrl, window.location.href).href;
      const matchingUrls = urls.filter(
        (u) => typeof u === 'string' && u.startsWith(activeWasmBaseHref)
      );
      swCachedCount = matchingUrls.length;
      const hasCoreWasm =
        matchingUrls.some((u) => u.includes('busytex.wasm')) &&
        matchingUrls.some((u) => u.includes('texlive-basic.data')) &&
        matchingUrls.some((u) => u.includes('texlive-extra.tar.gz'));
      swCoreCached = hasCoreWasm || swCachedCount >= 5;

      if (settingsCacheInfoEl) {
        if (swCoreCached) {
          settingsCacheInfoEl.textContent = `Cached: ${swCachedCount} WASM asset${swCachedCount === 1 ? '' : 's'}`;
        } else if (swCachedCount > 0) {
          settingsCacheInfoEl.textContent = `Partial cache: ${swCachedCount}/5 WASM assets`;
        } else {
          settingsCacheInfoEl.textContent = 'Not cached yet (downloads on first compile)';
        }
      }
      onFrontpageCacheLabel(
        swCoreCached
          ? `Ready (${swCachedCount} asset${swCachedCount === 1 ? '' : 's'})`
          : swCachedCount > 0
          ? `Partial (${swCachedCount}/5 assets)`
          : 'Downloads on first build'
      );
      onCacheStateChange({ swCachedCount, swCoreCached });
      return status;
    } catch {
      if (settingsCacheInfoEl) settingsCacheInfoEl.textContent = 'Cache status unavailable';
      onFrontpageCacheLabel('Idle');
      return { cachedCount: 0, cachedUrls: [] };
    }
  }

  async function clearServiceWorkerCache() {
    if (!('serviceWorker' in navigator)) return;
    try {
      const reg = await navigator.serviceWorker.ready;
      const target = navigator.serviceWorker.controller || reg.active;
      if (!target) {
        showToast('Service Worker is not active yet.', 'warn');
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
      onCacheStateChange({ swCachedCount, swCoreCached, cleared: true });
      await queryServiceWorkerCache();
      showToast('WASM cache cleared.', 'info');
    } catch {
      showToast('Failed to clear WASM cache.', 'error');
    }
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('./sw.js')
        .then(() => queryServiceWorkerCache())
        .catch(() => {
          if (settingsCacheInfoEl) settingsCacheInfoEl.textContent = 'SW registration skipped';
          onFrontpageCacheLabel('Not active');
        });
    } else {
      onFrontpageCacheLabel('Unavailable');
    }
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

  // Bind events
  activityFilesBtn?.addEventListener('click', () => setSidebarState('files'));
  activityRoomBtn?.addEventListener('click', () => {
    setSidebarState('room');
    if (!sidebarCollapsed && activeSidebarPanel === 'room') {
      queryServiceWorkerCache();
    }
  });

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

  refreshCacheBtn?.addEventListener('click', () => queryServiceWorkerCache());
  clearCacheBtn?.addEventListener('click', () => clearServiceWorkerCache());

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

  const savedBorderWidth = safeStorageGet(BORDER_WIDTH_KEY);
  if (savedBorderWidth && ALLOWED_BORDER_WIDTHS.has(savedBorderWidth)) {
    applyBorderWidth(savedBorderWidth, { persist: false });
  }

  applySidebarClasses();

  return {
    setSidebarState,
    renderUserControls,
    queryServiceWorkerCache,
    clearServiceWorkerCache,
    registerServiceWorker,
    isCoreCached: () => swCoreCached,
  };
}
