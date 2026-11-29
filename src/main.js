import {
  DEFAULT_MAIN_FILE,
  generateRoomId,
  initCollaboration,
  parseRoomIdFromHash,
  parseSignalingUrls,
} from './collaboration.js';
import { createCompilerBridge } from './compiler-bridge.js';
import { exportProjectZip } from './exporter.js';
import { createDrawerController } from './ui/drawer.js';
import { createEditorController } from './ui/editor.js';
import { createExplorerController } from './ui/explorer.js';
import { createFrontpageController } from './ui/frontpage.js';
import { createLayoutController } from './ui/layout.js';
import { createSettingsController } from './ui/settings.js';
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

function bootstrap() {
  // --- DOM References ---
  const frontpageEl = document.getElementById('frontpage');
  const appShellEl = document.getElementById('app');
  const brandHomeBtn = document.getElementById('btn-brand-home');
  const workspaceEl = document.getElementById('workspace');
  const roomBadgeEl = document.getElementById('room-badge');
  const peersStatusDotEl = document.getElementById('peers-status-dot');
  const peersAvatarsEl = document.getElementById('peers-avatars');
  const topBarActionsEl = document.querySelector('.top-bar-actions');
  const compileBtn = document.getElementById('btn-compile');
  const compileBtnLabelEl = document.getElementById('btn-compile-label');
  const cancelCompileBtn = document.getElementById('btn-cancel-compile');
  const placeholderCompileBtn = document.getElementById('btn-placeholder-compile');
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
  let wasmStage = 'idle';
  let wasmCachedFlag = false;
  let wasmStageMessage = '';
  let swCoreCached = false;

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

  const settings = createSettingsController({
    elements: {
      workspaceEl,
      activityFilesBtn: document.getElementById('activity-files'),
      activityRoomBtn: document.getElementById('activity-room'),
      sidebarPanelFiles: document.getElementById('sidebar-panel-files'),
      sidebarPanelRoom: document.getElementById('sidebar-panel-room'),
      userNameInput: document.getElementById('input-user-name'),
      colorSwatchesEl: document.getElementById('color-swatches'),
      borderWeightControlsEl: document.getElementById('border-weight-controls'),
      settingsCacheInfoEl: document.getElementById('settings-cache-info'),
      refreshCacheBtn: document.getElementById('btn-refresh-cache'),
      clearCacheBtn: document.getElementById('btn-clear-cache'),
    },
    wasmBaseUrl: CONFIGURED_WASM_BASE_URL,
    getActiveSession: () => activeSession,
    onFrontpageCacheLabel: (text) => frontpage.updateCacheLabel(text),
    onCacheStateChange: ({ swCoreCached: core, cleared }) => {
      swCoreCached = core;
      if (cleared) wasmCachedFlag = false;
      renderWasmStatus();
    },
    showToast,
  });

  let explorer = null;

  const editor = createEditorController({
    elements: {
      editorTabsEl: document.getElementById('editor-tabs'),
      editorMainHost: document.getElementById('editor-main-host'),
      editorAuxHost: document.getElementById('editor-aux-host'),
      editorBinaryHost: document.getElementById('editor-binary-host'),
      statusActiveFileEl,
      statusCursorEl: document.getElementById('status-cursor'),
    },
    getActiveSession: () => activeSession,
    onCompileShortcut: () => runManualCompile(),
    onSaveShortcut: () => handleLocalSave(),
    onFileListRefresh: (files) => explorer?.renderFileList(files),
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
    onCloseTab: (filename) => editor.closeTab(filename),
    onRenderTabs: () => editor.renderTabs(),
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

  settings.registerServiceWorker();

  // --- Shared Compiler Bridge ---
  const compiler = createCompilerBridge({
    wasmBaseUrl: CONFIGURED_WASM_BASE_URL,
    onStatusChange(status) {
      wasmStage = status.stage || 'idle';
      if (typeof status.cached === 'boolean') {
        wasmCachedFlag = status.cached;
      }
      wasmStageMessage = status.message || '';
      renderWasmStatus();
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

  // --- Status Bar & Peer Renderers ---
  function renderWasmStatus() {
    if (!statusWasmEl) return;
    const isCached = wasmCachedFlag || swCoreCached;
    let label = 'Idle';
    switch (wasmStage) {
      case 'loading':
        label = isCached ? 'Loading (Cached)' : 'Loading...';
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
    const isStale = hasPdf && Boolean(session.pdfTargetFile) && session.pdfTargetFile !== targetTex;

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
        pdfStatusLabelEl.title = isStale
          ? `${statusText} (showing ${builtPdfName}; compile ${targetTex} to update)`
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
    }
    updatePdfToolbar(activeSession);
  }

  function handleLocalSave() {
    const session = activeSession;
    if (!session) return;
    editor.flushAuxEditorSave(session);
    showToast('Saved locally', 'success', 1800);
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

    editor.destroyAuxEditor(session);
    editor.revokeBinaryPreviewUrl(session);

    session.mainEditorView?.destroy();
    session.collab.destroy();

    editor.cleanupDom();
    explorer.cleanupDom();
    if (peersAvatarsEl) peersAvatarsEl.textContent = '';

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
    unmountRoomSession();

    if (appShellEl) appShellEl.hidden = true;
    if (frontpageEl) frontpageEl.hidden = false;
    document.body.classList.remove('view-editor');
    document.body.classList.add('view-frontpage');
    document.title = APP_DEFAULT_TITLE;
    frontpage.clearJoinError();
    frontpage.renderRecentRooms();
    window.scrollTo(0, 0);
  }

  function enterRoom(roomId, { isNewRoom = false } = {}) {
    if (activeSession && activeSession.roomId === roomId) {
      if (frontpageEl) frontpageEl.hidden = true;
      if (appShellEl) appShellEl.hidden = false;
      document.body.classList.remove('view-frontpage');
      document.body.classList.add('view-editor');
      document.title = `#${roomId} — Web LaTeX`;
      return;
    }

    unmountRoomSession();

    if (frontpageEl) frontpageEl.hidden = true;
    if (appShellEl) appShellEl.hidden = false;
    document.body.classList.remove('view-frontpage');
    document.body.classList.add('view-editor');
    document.title = `#${roomId} — Web LaTeX`;

    const collab = initCollaboration({
      roomId,
      isNewRoom,
      ...(CONFIGURED_SIGNALING_URLS.length > 0 ? { signaling: CONFIGURED_SIGNALING_URLS } : {}),
    });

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
      pdfUrl: null,
      pdfBytes: null,
      pdfPageCount: null,
      pdfTargetFile: null,
      unsubFiles: null,
      unsubPeers: null,
      unsubConnection: null,
    };

    editor.createMainEditor(session);
    activeSession = session;

    if (roomBadgeEl) roomBadgeEl.textContent = `ROOM: #${collab.roomId}`;
    if (settingsRoomIdEl) settingsRoomIdEl.textContent = `#${collab.roomId}`;
    if (statusActiveFileEl) statusActiveFileEl.textContent = DEFAULT_MAIN_FILE;

    resetPdfPreview();
    drawer.reset();
    if (!compiler.isCompiling()) {
      setCompilingUiState(false);
    }

    session.unsubFiles = collab.observeFiles((files) => {
      if (activeSession !== session) return;
      const existingNames = new Set([DEFAULT_MAIN_FILE, ...files.map((f) => f.name)]);

      session.openTabs = session.openTabs.filter((name) => existingNames.has(name));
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

      editor.renderTabs();
      explorer.renderFileList(files);
    });

    session.unsubPeers = collab.observePeers((peers) => {
      if (activeSession !== session) return;
      renderPeers(peers);
    });

    session.unsubConnection = collab.observeConnection((status) => {
      if (activeSession !== session) return;
      renderConnectionStatus(status);
    });

    const initialFiles = collab.listFiles();
    settings.renderUserControls();
    editor.renderTabs();
    explorer.renderFileList(initialFiles);
    syncCompileTargetOptions(session, initialFiles);
    renderPeers(collab.getPeers());
    renderConnectionStatus(collab.getConnectionStatus());
    renderWasmStatus();
    editor.updateCursorStatus(session.mainEditorView);

    ensureCompilerWarm();
  }

  function navigateToCreateRoom() {
    const roomId = generateRoomId();
    window.history.pushState({ view: 'room', roomId }, '', `#${roomId}`);
    enterRoom(roomId, { isNewRoom: true });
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
