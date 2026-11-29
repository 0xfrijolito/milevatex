import {
  DEFAULT_MAIN_FILE,
  generateRoomId,
  initCollaboration,
  parseRoomIdFromHash,
  parseSignalingUrls,
} from './collaboration.js';
import { createCompilerBridge } from './compiler-bridge.js';
import { applyTemplateToCollab } from './templates.js';
import { createCitationsController } from './ui/citations.js';
import { createDrawerController } from './ui/drawer.js';
import { createEditorController } from './ui/editor.js';
import { createExplorerController } from './ui/explorer.js';
import { createFrontpageController } from './ui/frontpage.js';
import { createLayoutController } from './ui/layout.js';
import { createSettingsController } from './ui/settings.js';
import { createTemplatesController } from './ui/templates.js';
import { copyTextToClipboard, createToastManager } from './ui/utils.js';

const APP_DEFAULT_TITLE = 'Web LaTeX — Collaborative Client-Side LaTeX Editor';

function resolveConfiguredWasmBaseUrl() {
  const raw =
    typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_WASM_BASE_URL
      : '';
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return './wasm/';
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function resolveConfiguredSignalingUrls() {
  const raw =
    typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_SIGNALING_URL
      : '';
  return parseSignalingUrls(raw);
}

const CONFIGURED_WASM_BASE_URL = resolveConfiguredWasmBaseUrl();
const CONFIGURED_SIGNALING_URLS = resolveConfiguredSignalingUrls();

const TRANSPORT_MODE_LABELS = {
  'ws+p2p': 'WS+P2P',
  ws: 'WS',
  'p2p-local': 'P2P Local',
  offline: 'Offline',
};

function formatTransportMode(mode) {
  if (!mode || typeof mode !== 'string') return '';
  return TRANSPORT_MODE_LABELS[mode] || mode;
}

function getPdfFilename(texFile = DEFAULT_MAIN_FILE) {
  const raw = typeof texFile === 'string' && texFile.trim() ? texFile.trim() : DEFAULT_MAIN_FILE;
  const base = raw.split('/').pop() || DEFAULT_MAIN_FILE;
  const stem = base.replace(/\.tex$/i, '') || 'main';
  return `${stem}.pdf`;
}

function formatMegabytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0.0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function bootstrap() {
  // --- DOM References ---
  const frontpageEl = document.getElementById('frontpage');
  const appShellEl = document.getElementById('app');
  const brandHomeBtn = document.getElementById('btn-brand-home');
  const workspaceEl = document.getElementById('workspace');
  const roomBadgeEl = document.getElementById('room-badge');
  const mobilePeersBadgeEl = document.getElementById('mobile-peers-badge');
  const peersStatusDotEl = document.getElementById('peers-status-dot');
  const peersAvatarsEl = document.getElementById('peers-avatars');
  const topBarActionsEl = document.querySelector('.top-bar-actions');
  const compileBtn = document.getElementById('btn-compile');
  const compileBtnLabelEl = document.getElementById('btn-compile-label');
  const cancelCompileBtn = document.getElementById('btn-cancel-compile');
  const placeholderCompileBtn = document.getElementById('btn-placeholder-compile');
  const wasmProgressWrapEl = document.getElementById('wasm-progress-wrap');
  const wasmProgressTrackEl = wasmProgressWrapEl?.querySelector('.wasm-progress-track') || null;
  const wasmProgressBarEl = document.getElementById('wasm-progress-bar');
  const wasmProgressLabelEl = document.getElementById('wasm-progress-label');
  const inviteBtn = document.getElementById('btn-invite');
  const exportBtn = document.getElementById('btn-export');
  const settingsRoomIdEl = document.getElementById('settings-room-id');
  const settingsCopyBtn = document.getElementById('btn-settings-copy');
  const compileTargetSelectEl = document.getElementById('compile-target-select');
  const pdfStatusLabelEl = document.getElementById('pdf-status-label');
  const placeholderPdfNameEl = document.getElementById('placeholder-pdf-name');
  const downloadPdfBtn = document.getElementById('btn-download-pdf');
  const openPdfBtn = document.getElementById('btn-open-pdf');
  const pdfPlaceholderEl = document.getElementById('pdf-placeholder');
  const pdfFrameEl = document.getElementById('pdf-preview');
  const statusP2pEl = document.getElementById('status-p2p');
  const statusWasmEl = document.getElementById('status-wasm');
  const statusActiveFileEl = document.getElementById('status-active-file');

  // --- Shared App State ---
  let activeSession = null;
  let currentView = null; // 'frontpage' | 'room' | null
  let wasmStage = 'idle';
  let wasmCachedFlag = false;
  let wasmStageMessage = '';
  let wasmProgress = null;
  let wasmLoadedBytes = null;
  let wasmTotalBytes = null;
  let swCoreCached = false;
  let swReadyAwaited = false;

  const { showToast } = createToastManager(document.getElementById('toast-container'));

  // --- Controllers ---
  const layout = createLayoutController({
    elements: {
      workspaceEl,
      paneResizerEl: document.getElementById('pane-resizer'),
      mobileToggleEditorBtn: document.getElementById('btn-mobile-editor'),
      mobileTogglePdfBtn: document.getElementById('btn-mobile-pdf'),
    },
  });

  const frontpage = createFrontpageController({
    elements: {
      createRoomBtn: document.getElementById('btn-create-room'),
      headerCreateRoomBtn: document.getElementById('btn-header-create-room'),
      joinRoomForm: document.getElementById('join-room-form'),
      joinRoomInput: document.getElementById('join-room-input'),
      joinRoomErrorEl: document.getElementById('join-room-error'),
      frontpageSwStatusEl: document.getElementById('frontpage-sw-status'),
      recentRoomsSectionEl: document.getElementById('recent-rooms-section'),
      recentRoomsListEl: document.getElementById('recent-rooms-list'),
    },
    onCreateRoom: () => navigateToCreateRoom(),
    onJoinRoom: (roomId) => navigateToExistingRoom(roomId),
  });

  let editor = null;
  let explorer = null;
  let citations = null;

  const settings = createSettingsController({
    elements: {
      workspaceEl,
      activityFilesBtn: document.getElementById('activity-files'),
      activityTemplatesBtn: document.getElementById('activity-templates'),
      activityCitationsBtn: document.getElementById('activity-citations'),
      activityRoomBtn: document.getElementById('activity-room'),
      sidebarPanelFiles: document.getElementById('sidebar-panel-files'),
      sidebarPanelTemplates: document.getElementById('sidebar-panel-templates'),
      sidebarPanelCitations: document.getElementById('sidebar-panel-citations'),
      sidebarPanelRoom: document.getElementById('sidebar-panel-room'),
      sidebarBackdropEl: document.getElementById('sidebar-backdrop'),
      userNameInput: document.getElementById('input-user-name'),
      colorSwatchesEl: document.getElementById('color-swatches'),
      themeControlsEl: document.getElementById('theme-controls'),
      frontpageThemeBtn: document.getElementById('btn-frontpage-theme'),
      editorThemeBtn: document.getElementById('btn-editor-theme'),
      borderWeightControlsEl: document.getElementById('border-weight-controls'),
      settingsCacheInfoEl: document.getElementById('settings-cache-info'),
      refreshCacheBtn: document.getElementById('btn-refresh-cache'),
      clearCacheBtn: document.getElementById('btn-clear-cache'),
      clearRoomsBtn: document.getElementById('btn-clear-rooms'),
    },
    wasmBaseUrl: CONFIGURED_WASM_BASE_URL,
    getActiveSession: () => activeSession,
    onFrontpageCacheLabel: (text) => frontpage.updateCacheLabel(text),
    onCacheStateChange: ({ swCoreCached: core, cleared }) => {
      swCoreCached = core;
      if (cleared) wasmCachedFlag = false;
      renderWasmStatus();
      if (core && activeSession && wasmStage === 'idle') {
        ensureCompilerWarm();
      }
    },
    onThemeChange: (resolvedTheme) => {
      editor?.setTheme?.(resolvedTheme);
    },
    onClearLocalRooms: () => {
      frontpage.clearAllRecentRooms?.();
    },
    onCitationsPanelOpen: () => {
      citations?.refreshLocalBibliography(activeSession);
    },
    showToast,
  });

  editor = createEditorController({
    elements: {
      editorTabsEl: document.getElementById('editor-tabs'),
      editorMainHost: document.getElementById('editor-main-host'),
      editorAuxHost: document.getElementById('editor-aux-host'),
      editorBinaryHost: document.getElementById('editor-binary-host'),
      statusActiveFileEl,
      statusCursorEl: document.getElementById('status-cursor'),
    },
    initialTheme: settings.getResolvedTheme?.(),
    getActiveSession: () => activeSession,
    onCompileShortcut: () => runManualCompile(),
    onSaveShortcut: () => handleLocalSave(),
    onActiveFileChange: (filename) => {
      activeSession?.collab.setActiveFile?.(filename);
    },
    onFileListRefresh: (files) => explorer?.renderFileList(files, activeSession?.collab.getPeers?.()),
  });

  explorer = createExplorerController({
    elements: {
      sidebarEl: document.getElementById('explorer-sidebar'),
      newFileBtn: document.getElementById('btn-new-file'),
      uploadFileBtn: document.getElementById('btn-upload-file'),
      fileUploadInput: document.getElementById('file-upload-input'),
      newFileForm: document.getElementById('new-file-form'),
      newFileInput: document.getElementById('new-file-input'),
      cancelNewFileBtn: document.getElementById('btn-cancel-new-file'),
      fileCountBadgeEl: document.getElementById('file-count-badge'),
      fileListEl: document.getElementById('file-list'),
    },
    getActiveSession: () => activeSession,
    onOpenFile: (filename) => editor.openFile(filename),
    onMobileFileOpen: () => {
      if (layout.isMobileViewport()) {
        settings.closeSidebar?.();
      }
    },
    onCloseTab: (filename) => editor.closeTab(filename),
    onRenderTabs: () => editor.renderTabs(activeSession?.collab.getPeers?.()),
    onRenameFile: (oldName, newName) => {
      const session = activeSession;
      if (!session) return;
      if (session.compileTarget === oldName) {
        session.compileTarget = /\.tex$/i.test(newName) ? newName : DEFAULT_MAIN_FILE;
      }
      syncCompileTargetOptions(session);
    },
    onDeleteFile: (deletedName) => {
      const session = activeSession;
      if (!session) return;
      if (session.compileTarget === deletedName) {
        session.compileTarget = DEFAULT_MAIN_FILE;
      }
      syncCompileTargetOptions(session);
    },
    showToast,
  });

  const drawer = createDrawerController({
    elements: {
      outputDrawerEl: document.getElementById('output-drawer'),
      outputDrawerHeaderEl: document.getElementById('output-drawer-header'),
      outputDrawerToggleEl: document.getElementById('output-drawer-toggle'),
      outputDrawerBodyEl: document.getElementById('output-drawer-body'),
      drawerChevronEl: document.getElementById('drawer-chevron'),
      drawerBadgeEl: document.getElementById('drawer-badge'),
      drawerSummaryEl: document.getElementById('drawer-summary'),
      drawerTabProblemsBtn: document.getElementById('drawer-tab-problems'),
      drawerTabLogBtn: document.getElementById('drawer-tab-log'),
      diagnosticsListEl: document.getElementById('diagnostics-list'),
      rawLogOutputEl: document.getElementById('raw-log-output'),
    },
    onJumpToLine: (file, line) => {
      if (layout.isMobileViewport()) {
        layout.setMobilePane('editor');
      }
      editor.jumpToLine(file, line);
    },
  });

  createTemplatesController({
    elements: {
      templatesSearchInput: document.getElementById('templates-search-input'),
      templatesCategoriesEl: document.getElementById('templates-categories'),
      templatesListEl: document.getElementById('templates-list'),
      templatesCountEl: document.getElementById('templates-count-badge'),
      frontpageTemplatesGridEl: document.getElementById('fp-templates-grid'),
    },
    getActiveSession: () => activeSession,
    onApplyComplete: (template) => {
      const session = activeSession;
      if (!session) return;
      session.compileTarget = template.mainFile || DEFAULT_MAIN_FILE;
      editor.openFile(session.compileTarget);
      const files = session.collab.listFiles();
      const peers = session.collab.getPeers();
      syncCompileTargetOptions(session, files);
      explorer.renderFileList(files, peers);
      editor.renderTabs(peers);
      citations?.refreshLocalBibliography(session);
    },
    onCreateRoomWithTemplate: (template) => {
      navigateToCreateRoom(template);
    },
    onMobileCloseSidebar: () => {
      if (layout.isMobileViewport()) {
        settings.closeSidebar?.();
      }
    },
    showToast,
  });

  citations = createCitationsController({
    elements: {
      citationsForm: document.getElementById('citations-search-form'),
      citationsQueryInput: document.getElementById('citations-query-input'),
      citationsSearchBtn: document.getElementById('btn-citations-search'),
      citationsTargetBibSelect: document.getElementById('citations-target-bib'),
      citationsStatusEl: document.getElementById('citations-status'),
      citationsResultsListEl: document.getElementById('citations-results-list'),
      citationsLocalCountEl: document.getElementById('citations-local-count'),
      citationsLocalFilterInput: document.getElementById('citations-local-filter'),
      citationsLocalListEl: document.getElementById('citations-local-list'),
    },
    getActiveSession: () => activeSession,
    onInsertCite: (citeCommand) => {
      if (layout.isMobileViewport()) {
        layout.setMobilePane('editor');
      }
      if (activeSession && /\.bib$/i.test(activeSession.activeFile)) {
        editor.openFile(activeSession.compileTarget || DEFAULT_MAIN_FILE);
      }
      return editor.insertAtCursor(citeCommand);
    },
    onOpenBibFile: (bibFile) => {
      if (layout.isMobileViewport()) {
        layout.setMobilePane('editor');
      }
      editor.openFile(bibFile);
    },
    onMobileCloseSidebar: () => {
      if (layout.isMobileViewport()) {
        settings.closeSidebar?.();
      }
    },
    showToast,
  });

  const swReadyPromise = Promise.resolve(settings.registerServiceWorker());

  async function waitForServiceWorkerBeforeCompile() {
    if (swReadyAwaited) return;
    swReadyAwaited = true;
    let timerId = null;
    await Promise.race([
      swReadyPromise.catch(() => {}),
      new Promise((resolve) => {
        timerId = setTimeout(resolve, 1200);
      }),
    ]);
    if (timerId !== null) clearTimeout(timerId);
  }

  // --- Shared Compiler Bridge ---
  const compiler = createCompilerBridge({
    wasmBaseUrl: CONFIGURED_WASM_BASE_URL,
    onStatusChange(status) {
      wasmStage = status.stage || 'idle';
      if (typeof status.cached === 'boolean') {
        wasmCachedFlag = status.cached;
      }
      wasmStageMessage = status.message || '';
      if (wasmStage === 'loading') {
        if (typeof status.progress === 'number' && Number.isFinite(status.progress)) {
          wasmProgress = Math.max(0, Math.min(100, Math.round(status.progress)));
        }
        if (typeof status.loadedBytes === 'number' && Number.isFinite(status.loadedBytes)) {
          wasmLoadedBytes = status.loadedBytes;
        }
        if (typeof status.totalBytes === 'number' && Number.isFinite(status.totalBytes)) {
          wasmTotalBytes = status.totalBytes;
        }
      } else {
        wasmProgress = null;
        wasmLoadedBytes = null;
        wasmTotalBytes = null;
      }
      renderWasmStatus();
      renderWasmProgress();
      if (wasmStage === 'ready') {
        settings.queryServiceWorkerCache();
      }
    },
    onTelemetry(telemetry) {
      if (typeof window !== 'undefined') {
        window.__webLatexLastTelemetry = {
          ...telemetry,
          timestamp: Date.now(),
          roomId: activeSession?.roomId || null,
          mainFile: activeSession?.compileTarget || DEFAULT_MAIN_FILE,
        };
      }
    },
  });

  function ensureCompilerWarm() {
    compiler.init().catch(() => {});
  }

  function renderWasmProgress() {
    if (!wasmProgressWrapEl) return;
    const isLoading = wasmStage === 'loading';
    wasmProgressWrapEl.hidden = !isLoading;
    if (!isLoading) return;

    const isCached = wasmCachedFlag || swCoreCached;
    const pct = wasmProgress !== null ? wasmProgress : 0;
    if (wasmProgressBarEl) {
      wasmProgressBarEl.style.width = `${pct}%`;
    }
    if (wasmProgressTrackEl) {
      wasmProgressTrackEl.setAttribute('aria-valuenow', String(pct));
    }
    if (wasmProgressLabelEl) {
      if (wasmProgress !== null && wasmLoadedBytes !== null && wasmTotalBytes !== null && wasmTotalBytes > 0) {
        const verb = isCached ? 'Loading cached WASM' : 'Downloading WASM';
        wasmProgressLabelEl.textContent = `${verb}: ${pct}% (${formatMegabytes(wasmLoadedBytes)} / ${formatMegabytes(wasmTotalBytes)})`;
      } else if (wasmProgress !== null) {
        const verb = isCached ? 'Loading cached WASM' : 'Downloading WASM';
        wasmProgressLabelEl.textContent = `${verb}: ${pct}%`;
      } else {
        wasmProgressLabelEl.textContent = wasmStageMessage || 'Initializing WASM compiler...';
      }
    }
  }

  // --- Status Bar & Peer Renderers ---
  function renderWasmStatus() {
    if (!statusWasmEl) return;
    const isCached = wasmCachedFlag || swCoreCached;
    let label = 'Idle';
    switch (wasmStage) {
      case 'loading':
        if (wasmProgress !== null) {
          label = isCached ? `Loading ${wasmProgress}% (Cached)` : `Downloading ${wasmProgress}%...`;
        } else {
          label = isCached ? 'Loading (Cached)' : 'Loading...';
        }
        break;
      case 'ready':
        label = isCached ? 'Ready (Cached)' : 'Ready';
        break;
      case 'compiling':
        label = 'Compiling...';
        break;
      case 'error':
        label = wasmStageMessage ? `Error (${wasmStageMessage})` : 'Error';
        break;
      default:
        label = isCached ? 'Ready (Cached)' : 'Idle';
        break;
    }
    statusWasmEl.textContent = `WASM Engine: ${label}`;
  }

  function renderConnectionStatus(status) {
    const modeLabel = formatTransportMode(status?.transportMode);
    if (statusP2pEl) {
      const stateWord =
        status.state === 'connected'
          ? 'Connected'
          : status.state === 'disconnected'
          ? 'Disconnected'
          : 'Connecting';
      const peerWord = status.peerCount === 1 ? 'peer' : 'peers';
      const modeSuffix = modeLabel ? ` [${modeLabel}]` : '';
      statusP2pEl.textContent = `P2P: ${stateWord} (${status.peerCount} ${peerWord})${modeSuffix}`;
    }
    if (peersStatusDotEl) {
      peersStatusDotEl.className = 'status-dot';
      const modeTitle = modeLabel ? ` (${modeLabel})` : '';
      if (status.state === 'connected') {
        peersStatusDotEl.classList.add('status-dot--online');
        peersStatusDotEl.title = `P2P Connected${modeTitle}`;
      } else if (status.state === 'disconnected') {
        peersStatusDotEl.classList.add('status-dot--offline');
        peersStatusDotEl.title = `P2P Disconnected${modeTitle}`;
      } else {
        peersStatusDotEl.classList.add('status-dot--syncing');
        peersStatusDotEl.title = `P2P Syncing${modeTitle}`;
      }
    }
  }

  function renderPeers(peers) {
    if (mobilePeersBadgeEl) {
      mobilePeersBadgeEl.textContent = String(peers.length);
      const countText = peers.length === 1 ? '1 online (Solo)' : `${peers.length} online`;
      mobilePeersBadgeEl.title = countText;
      mobilePeersBadgeEl.setAttribute('aria-label', `${countText} collaborators`);
    }

    if (!peersAvatarsEl) return;
    peersAvatarsEl.textContent = '';

    const MAX_VISIBLE = 5;
    const visible = peers.slice(0, MAX_VISIBLE);
    const overflow = peers.length - visible.length;

    for (const peer of visible) {
      const badge = document.createElement('span');
      badge.className = 'peer-avatar';
      badge.style.backgroundColor = peer.color;
      badge.textContent = peer.initials;
      badge.title = peer.isLocal ? `${peer.name} (You)` : peer.name;
      peersAvatarsEl.appendChild(badge);
    }

    if (overflow > 0) {
      const more = document.createElement('span');
      more.className = 'peer-avatar peer-avatar--overflow';
      more.textContent = `+${overflow}`;
      more.title = `${overflow} more collaborator${overflow === 1 ? '' : 's'}`;
      peersAvatarsEl.appendChild(more);
    }

    const label = document.createElement('span');
    label.className = 'peer-count-label';
    label.textContent = peers.length === 1 ? 'You (Solo)' : `${peers.length} online`;
    peersAvatarsEl.appendChild(label);
  }

  // --- Compile Controls & Manual Build ---
  function updatePdfToolbar(session = activeSession) {
    const targetTex = session?.compileTarget || DEFAULT_MAIN_FILE;
    const targetPdfName = getPdfFilename(targetTex);
    const builtPdfName = getPdfFilename(session?.pdfTargetFile || targetTex);
    const hasPdf = Boolean(
      session && (session.pdfUrl || (session.pdfBytes && session.pdfBytes.byteLength > 0))
    );
    const isTargetMismatch =
      hasPdf && Boolean(session.pdfTargetFile) && session.pdfTargetFile !== targetTex;
    const isStale = hasPdf && (Boolean(session.pdfDirty) || isTargetMismatch);

    if (placeholderPdfNameEl) {
      placeholderPdfNameEl.textContent = targetPdfName;
    }

    if (downloadPdfBtn) {
      downloadPdfBtn.disabled = !hasPdf;
      downloadPdfBtn.title = hasPdf ? `Download ${builtPdfName}` : 'Compile a PDF first';
    }

    if (openPdfBtn) {
      openPdfBtn.disabled = !hasPdf;
      openPdfBtn.title = hasPdf ? `Open ${builtPdfName} in a new tab` : 'Compile a PDF first';
    }

    if (pdfStatusLabelEl) {
      pdfStatusLabelEl.classList.toggle('is-stale', isStale);
      if (hasPdf) {
        const pageSuffix =
          typeof session.pdfPageCount === 'number' && session.pdfPageCount > 0
            ? ` · ${session.pdfPageCount} ${session.pdfPageCount === 1 ? 'page' : 'pages'}`
            : '';
        const staleSuffix = isStale ? ' · Stale' : '';
        const statusText = `${builtPdfName}${pageSuffix}${staleSuffix}`;
        pdfStatusLabelEl.textContent = statusText;
        pdfStatusLabelEl.title = isTargetMismatch
          ? `${statusText} (showing ${builtPdfName}; compile ${targetTex} to update)`
          : isStale
          ? `${statusText} (source edited; press Ctrl+Enter to rebuild)`
          : statusText;
      } else {
        pdfStatusLabelEl.textContent = `${targetPdfName} · Not built`;
        pdfStatusLabelEl.title = `${targetPdfName} · Not built`;
      }
    }
  }

  function syncCompileTargetOptions(session = activeSession, files = null) {
    if (!session) {
      if (compileTargetSelectEl) {
        compileTargetSelectEl.textContent = '';
        const opt = document.createElement('option');
        opt.value = DEFAULT_MAIN_FILE;
        opt.textContent = DEFAULT_MAIN_FILE;
        compileTargetSelectEl.appendChild(opt);
        compileTargetSelectEl.value = DEFAULT_MAIN_FILE;
      }
      updatePdfToolbar(null);
      return;
    }

    const fileList = Array.isArray(files) ? files : session.collab.listFiles();
    const texFiles = [
      DEFAULT_MAIN_FILE,
      ...fileList
        .filter((f) => f && f.type !== 'binary' && /\.tex$/i.test(f.name) && f.name !== DEFAULT_MAIN_FILE)
        .map((f) => f.name),
    ];

    if (!texFiles.includes(session.compileTarget)) {
      session.compileTarget = DEFAULT_MAIN_FILE;
    }

    if (compileTargetSelectEl) {
      compileTargetSelectEl.textContent = '';
      for (const texName of texFiles) {
        const opt = document.createElement('option');
        opt.value = texName;
        opt.textContent = texName;
        compileTargetSelectEl.appendChild(opt);
      }
      compileTargetSelectEl.value = session.compileTarget;
    }

    updatePdfToolbar(session);
  }

  function setCompilingUiState(compiling) {
    topBarActionsEl?.classList.toggle('is-compiling-active', Boolean(compiling));
    if (compileBtn) {
      compileBtn.disabled = compiling;
      compileBtn.classList.toggle('is-compiling', compiling);
      if (compileBtnLabelEl) {
        compileBtnLabelEl.textContent = compiling ? 'COMPILING...' : 'COMPILE';
      } else {
        compileBtn.textContent = compiling ? 'COMPILING...' : 'COMPILE';
      }
      const shortcutEl = compileBtn.querySelector('.compile-shortcut');
      if (shortcutEl) {
        shortcutEl.hidden = compiling;
      }
    }
    if (cancelCompileBtn) {
      cancelCompileBtn.hidden = !compiling;
      cancelCompileBtn.disabled = !compiling;
    }
    if (placeholderCompileBtn) {
      placeholderCompileBtn.disabled = compiling;
      placeholderCompileBtn.textContent = compiling ? 'COMPILING...' : 'COMPILE NOW';
    }
  }

  function resetPdfPreview() {
    if (pdfFrameEl) {
      pdfFrameEl.hidden = true;
      pdfFrameEl.removeAttribute('src');
    }
    if (pdfPlaceholderEl) {
      pdfPlaceholderEl.hidden = false;
    }
    if (activeSession) {
      activeSession.pdfUrl = null;
      activeSession.pdfBytes = null;
      activeSession.pdfPageCount = null;
      activeSession.pdfTargetFile = null;
      activeSession.pdfDirty = false;
    }
    updatePdfToolbar(activeSession);
  }

  async function handleLocalSave() {
    const session = activeSession;
    if (!session) return;
    editor.flushAuxEditorSave(session);
    const persistence = session.collab.persistence;
    if (!persistence?.isAvailable) {
      showToast('Local persistence unavailable', 'warn', 2400);
      return;
    }
    try {
      await persistence.flush();
      showToast('Saved locally', 'success', 1800);
    } catch {
      showToast('Local persistence unavailable', 'warn', 2400);
    }
  }

  function handleCancelCompile() {
    if (!compiler.isCompiling()) return;
    if (typeof compiler.cancel === 'function') {
      compiler.cancel();
      setCompilingUiState(false);
      drawer.setSummary('warn', 'STOP', 'Compilation cancelled by user');
      showToast('Compilation cancelled', 'warn');
    } else {
      showToast('Cancel is not supported by the current compiler bridge.', 'warn');
    }
  }

  async function runManualCompile() {
    const session = activeSession;
    if (!session || compiler.isCompiling()) return;

    const targetFile = session.compileTarget || DEFAULT_MAIN_FILE;
    const targetPdfName = getPdfFilename(targetFile);

    editor.flushAuxEditorSave(session);
    setCompilingUiState(true);
    drawer.setSummary('warn', 'BUILD', `Compiling ${targetFile} in Web Worker...`);

    try {
      await waitForServiceWorkerBeforeCompile();
      if (activeSession !== session) return;
      const snapshot = session.collab.getSnapshot();
      const result = await compiler.compile(snapshot, { mainFile: targetFile });

      if (activeSession !== session) return;

      if (result?.cancelled) {
        drawer.setSummary('warn', 'STOP', 'Compilation cancelled by user');
        return;
      }

      const diagnostics = Array.isArray(result?.diagnostics) ? result.diagnostics : [];
      drawer.renderDiagnostics(result);
      editor.applyDiagnostics(session, diagnostics);

      if (result.ok && result.pdfUrl) {
        session.pdfUrl = result.pdfUrl;
        session.pdfBytes = result.pdfBytes || compiler.getLastPdfBytes();
        session.pdfPageCount = typeof result.pageCount === 'number' ? result.pageCount : null;
        session.pdfTargetFile = targetFile;
        session.pdfDirty = false;
        if (pdfPlaceholderEl) pdfPlaceholderEl.hidden = true;
        if (pdfFrameEl) {
          pdfFrameEl.hidden = false;
          pdfFrameEl.src = result.pdfUrl;
        }
        updatePdfToolbar(session);
        const warnCount = diagnostics.filter((d) => d.severity === 'warning').length;
        const duration = Math.round(result.durationMs || 0);
        const pagePart =
          typeof result.pageCount === 'number' && result.pageCount > 0
            ? `${result.pageCount} page${result.pageCount === 1 ? '' : 's'}, `
            : '';
        drawer.setSummary(
          warnCount > 0 ? 'warn' : 'ok',
          'OK',
          `${targetPdfName} built in ${duration}ms (${pagePart}0 errors, ${warnCount} warning${warnCount === 1 ? '' : 's'})`
        );
      } else if (result?.timedOut) {
        drawer.setSummary('error', 'TIME', 'Compilation timed out — worker restarted');
        drawer.setExpanded(true);
        showToast('Compilation timed out', 'error');
      } else {
        const errCount = diagnostics.filter((d) => d.severity === 'error').length;
        const warnCount = diagnostics.filter((d) => d.severity === 'warning').length;
        const duration = Math.round(result.durationMs || 0);
        drawer.setSummary(
          'error',
          'ERR',
          `Build failed in ${duration}ms (${errCount || 1} error${errCount === 1 ? '' : 's'}, ${warnCount} warning${warnCount === 1 ? '' : 's'})`
        );
        drawer.setExpanded(true);
      }
    } catch (err) {
      if (activeSession !== session) return;
      if (err && typeof err === 'object' && err.cancelled) {
        drawer.setSummary('warn', 'STOP', 'Compilation cancelled by user');
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout = Boolean(err && typeof err === 'object' && err.timedOut);
      const errorDiag = [{ severity: 'error', file: targetFile, line: null, message: msg }];
      drawer.setSummary('error', isTimeout ? 'TIME' : 'ERR', `Compiler error: ${msg}`);
      drawer.renderDiagnostics({ ok: false, log: msg, diagnostics: errorDiag });
      editor.applyDiagnostics(session, errorDiag);
      drawer.setExpanded(true);
      showToast(`Compile failed: ${msg}`, 'error');
    } finally {
      if (!compiler.isCompiling()) {
        setCompilingUiState(false);
      }
    }
  }

  // ============================================================================
  // ROOM SESSION LIFECYCLE & ROUTING (Frontpage <-> Collaborative Editor)
  // ============================================================================

  function unmountRoomSession() {
    const session = activeSession;
    if (!session) return;

    editor.flushAuxEditorSave(session);
    activeSession = null;

    session.unsubFiles?.();
    session.unsubPeers?.();
    session.unsubConnection?.();
    session.unsubError?.();
    session.unsubDocDirty?.();

    editor.destroyAuxEditor(session);
    editor.revokeBinaryPreviewUrl(session);

    session.mainEditorView?.destroy();
    session.collab.destroy();

    editor.cleanupDom();
    explorer.cleanupDom();
    citations?.cleanup();
    if (peersAvatarsEl) peersAvatarsEl.textContent = '';
    if (mobilePeersBadgeEl) mobilePeersBadgeEl.textContent = '1';

    if (compiler.isCompiling()) {
      compiler.cancel?.();
    }
    compiler.clearLastPdf?.();
    resetPdfPreview();
    syncCompileTargetOptions(null);
    drawer.reset();
    if (!compiler.isCompiling()) {
      setCompilingUiState(false);
    }
  }

  function showFrontpage() {
    if (currentView === 'frontpage' && !activeSession) {
      return;
    }
    unmountRoomSession();
    currentView = 'frontpage';

    if (appShellEl) appShellEl.hidden = true;
    if (frontpageEl) frontpageEl.hidden = false;
    document.body.classList.remove('view-editor');
    document.body.classList.add('view-frontpage');
    document.title = APP_DEFAULT_TITLE;
    frontpage.clearJoinError();
    frontpage.renderRecentRooms();
    window.scrollTo(0, 0);
  }

  function enterRoom(roomId, { isNewRoom = false, template = null } = {}) {
    if (activeSession && activeSession.roomId === roomId) {
      currentView = 'room';
      if (frontpageEl) frontpageEl.hidden = true;
      if (appShellEl) appShellEl.hidden = false;
      document.body.classList.remove('view-frontpage');
      document.body.classList.add('view-editor');
      document.title = `#${roomId} — Web LaTeX`;
      return;
    }

    unmountRoomSession();
    currentView = 'room';

    if (frontpageEl) frontpageEl.hidden = true;
    if (appShellEl) appShellEl.hidden = false;
    document.body.classList.remove('view-frontpage');
    document.body.classList.add('view-editor');
    document.title = `#${roomId} — Web LaTeX`;

    const collab = initCollaboration({
      roomId,
      isNewRoom,
      ...(template?.files?.[DEFAULT_MAIN_FILE]
        ? { initialMainTex: template.files[DEFAULT_MAIN_FILE] }
        : {}),
      ...(CONFIGURED_SIGNALING_URLS.length > 0 ? { signaling: CONFIGURED_SIGNALING_URLS } : {}),
    });

    if (template) {
      try {
        applyTemplateToCollab(collab, template, { clearExistingAux: false });
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Failed to initialize template files',
          'error'
        );
      }
    }

    frontpage.recordRecentRoom(collab.roomId);

    const session = {
      roomId: collab.roomId,
      collab,
      mainEditorView: null,
      auxEditorView: null,
      auxBoundToYjs: false,
      auxSyncTimer: null,
      lastAuxWritten: { file: null, content: null },
      lastDiagnostics: [],
      binaryPreviewUrl: null,
      openTabs: [DEFAULT_MAIN_FILE],
      activeFile: DEFAULT_MAIN_FILE,
      compileTarget: DEFAULT_MAIN_FILE,
      renamingFile: null,
      pendingRename: null,
      tabViewStates: new Map(),
      collapsedFolders: new Set(),
      pdfUrl: null,
      pdfBytes: null,
      pdfPageCount: null,
      pdfTargetFile: null,
      pdfDirty: false,
      unsubFiles: null,
      unsubPeers: null,
      unsubConnection: null,
      unsubError: null,
      unsubDocDirty: null,
    };

    editor.createMainEditor(session);
    activeSession = session;

    collab.setActiveFile?.(DEFAULT_MAIN_FILE);

    if (roomBadgeEl) roomBadgeEl.textContent = `ROOM: #${collab.roomId}`;
    if (settingsRoomIdEl) settingsRoomIdEl.textContent = `#${collab.roomId}`;
    if (statusActiveFileEl) statusActiveFileEl.textContent = DEFAULT_MAIN_FILE;

    resetPdfPreview();
    drawer.reset();
    if (!compiler.isCompiling()) {
      setCompilingUiState(false);
    }

    const onDocDirty = (_update, origin) => {
      if (activeSession !== session) return;
      if (origin === 'indexeddb' || origin === 'seed') return;
      const hasPdf = Boolean(
        session.pdfUrl || (session.pdfBytes && session.pdfBytes.byteLength > 0)
      );
      if (hasPdf && !session.pdfDirty) {
        session.pdfDirty = true;
        updatePdfToolbar(session);
      }
    };
    collab.ydoc.on('update', onDocDirty);
    session.unsubDocDirty = () => collab.ydoc.off('update', onDocDirty);

    session.unsubError = collab.observeError?.((err) => {
      if (activeSession !== session) return;
      const msg = err?.message || 'Collaboration sync error';
      showToast(msg, 'error', 5000);
    });

    session.unsubFiles = collab.observeFiles((files) => {
      if (activeSession !== session) return;

      const pending = session.pendingRename;
      if (pending && pending.oldName && pending.newName) {
        const { oldName, newName } = pending;
        session.openTabs = session.openTabs.map((name) => (name === oldName ? newName : name));
        if (session.activeFile === oldName) {
          session.activeFile = newName;
          if (statusActiveFileEl) statusActiveFileEl.textContent = newName;
          collab.setActiveFile?.(newName);
        }
        if (session.compileTarget === oldName) {
          session.compileTarget = /\.tex$/i.test(newName) ? newName : DEFAULT_MAIN_FILE;
        }
      }

      const existingNames = new Set([DEFAULT_MAIN_FILE, ...files.map((f) => f.name)]);

      const seenTabs = new Set();
      session.openTabs = session.openTabs.filter((name) => {
        if (!existingNames.has(name) || seenTabs.has(name)) return false;
        seenTabs.add(name);
        return true;
      });
      if (!session.openTabs.includes(DEFAULT_MAIN_FILE)) {
        session.openTabs.unshift(DEFAULT_MAIN_FILE);
      }

      syncCompileTargetOptions(session, files);

      if (!existingNames.has(session.activeFile)) {
        editor.openFile(DEFAULT_MAIN_FILE);
        return;
      }

      if (session.activeFile !== DEFAULT_MAIN_FILE) {
        const entry = collab.getFile(session.activeFile);
        editor.syncRemoteAuxFile(session, entry);
      }

      const peers = collab.getPeers();
      editor.renderTabs(peers);
      explorer.renderFileList(files, peers);
      citations?.refreshLocalBibliography(session);
    });

    session.unsubPeers = collab.observePeers((peers) => {
      if (activeSession !== session) return;
      renderPeers(peers);
      editor.renderTabs(peers);
      if (!session.renamingFile) {
        explorer.renderFileList(collab.listFiles(), peers);
      }
    });

    session.unsubConnection = collab.observeConnection((status) => {
      if (activeSession !== session) return;
      renderConnectionStatus(status);
    });

    const initialFiles = collab.listFiles();
    const initialPeers = collab.getPeers();
    settings.renderUserControls();
    editor.renderTabs(initialPeers);
    explorer.renderFileList(initialFiles, initialPeers);
    syncCompileTargetOptions(session, initialFiles);
    citations?.refreshLocalBibliography(session);
    renderPeers(initialPeers);
    renderConnectionStatus(collab.getConnectionStatus());
    renderWasmStatus();
    renderWasmProgress();
    editor.updateCursorStatus(session.mainEditorView);

    if (template) {
      showToast(`Created room with "${template.name}" template`, 'success');
    }

    if (settings.isCoreCached()) {
      ensureCompilerWarm();
    }
  }

  function navigateToCreateRoom(template = null) {
    const roomId = generateRoomId();
    window.history.pushState({ view: 'room', roomId }, '', `#${roomId}`);
    enterRoom(roomId, { isNewRoom: true, template });
  }

  function navigateToExistingRoom(roomId) {
    window.history.pushState({ view: 'room', roomId }, '', `#${roomId}`);
    enterRoom(roomId, { isNewRoom: false });
  }

  function navigateToFrontpage() {
    const cleanUrl = `${window.location.pathname}${window.location.search}`;
    window.history.pushState({ view: 'frontpage' }, '', cleanUrl);
    showFrontpage();
  }

  function syncViewWithLocation() {
    const roomId = parseRoomIdFromHash(window.location.hash);
    if (roomId) {
      enterRoom(roomId, { isNewRoom: false });
    } else {
      showFrontpage();
    }
  }

  // --- Global Event Bindings ---
  brandHomeBtn?.addEventListener('click', navigateToFrontpage);
  window.addEventListener('popstate', syncViewWithLocation);
  window.addEventListener('hashchange', syncViewWithLocation);

  async function handleInviteCopy() {
    if (!activeSession) return;
    try {
      await copyTextToClipboard(window.location.href);
      showToast(`Room link copied (#${activeSession.roomId})`, 'success');
    } catch {
      showToast(`Share URL: ${window.location.href}`, 'info', 5000);
    }
  }

  inviteBtn?.addEventListener('click', handleInviteCopy);
  roomBadgeEl?.addEventListener('click', handleInviteCopy);
  settingsCopyBtn?.addEventListener('click', handleInviteCopy);

  compileBtn?.addEventListener('click', runManualCompile);
  cancelCompileBtn?.addEventListener('click', handleCancelCompile);
  placeholderCompileBtn?.addEventListener('click', runManualCompile);

  compileTargetSelectEl?.addEventListener('change', () => {
    const session = activeSession;
    if (!session) return;
    session.compileTarget = compileTargetSelectEl.value || DEFAULT_MAIN_FILE;
    updatePdfToolbar(session);
  });

  downloadPdfBtn?.addEventListener('click', () => {
    const session = activeSession;
    if (!session) return;
    const pdfName = getPdfFilename(session.pdfTargetFile || session.compileTarget);
    const url = session.pdfUrl || compiler.getLastPdfUrl();
    if (url) {
      const link = document.createElement('a');
      link.href = url;
      link.download = pdfName;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      return;
    }
    if (session.pdfBytes && session.pdfBytes.byteLength > 0) {
      const blob = new Blob([session.pdfBytes], { type: 'application/pdf' });
      const tmpUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = tmpUrl;
      link.download = pdfName;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(tmpUrl), 1000);
    }
  });

  openPdfBtn?.addEventListener('click', () => {
    const session = activeSession;
    if (!session) return;
    const url = session.pdfUrl || compiler.getLastPdfUrl();
    if (url) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  });

  window.addEventListener('keydown', (e) => {
    if (!activeSession) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      runManualCompile();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      handleLocalSave();
    }
  });

  exportBtn?.addEventListener('click', async () => {
    const session = activeSession;
    if (!session) return;
    editor.flushAuxEditorSave(session);
    try {
      const { exportProjectZip } = await import('./exporter.js');
      const result = await exportProjectZip({
        filesMap: session.collab.getSnapshot(),
        mainTex: session.collab.mainText.toString(),
        pdfBytes: session.pdfBytes,
        pdfFilename: getPdfFilename(session.pdfTargetFile || session.compileTarget),
        filename: 'project.zip',
        autoDownload: true,
      });
      showToast(
        `Exported ${result.filename} (${result.fileCount} file${result.fileCount === 1 ? '' : 's'})`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ZIP export failed', 'error');
    }
  });

  syncViewWithLocation();

  window.addEventListener('beforeunload', () => {
    unmountRoomSession();
    compiler.destroy();
  });
}

bootstrap();
