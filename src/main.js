import {
  DEFAULT_MAIN_FILE,
  MAX_BINARY_FILE_BYTES,
  MAX_ROOM_TOTAL_BYTES,
  generateRoomId,
  initCollaboration,
  parseSignalingUrls,
} from './collaboration.js';
import { createCompilerBridge } from './compiler-bridge.js';
import { generateRoomKey } from './crypto.js';
import { countLatexWords } from './latex-intel.js';
import { upsertProject } from './projects-store.js';
import {
  LANDING_ANCHOR_HASHES,
  ROUTES,
  buildDashboardUrl,
  buildWorkspaceUrl,
  resolveRouteLocation,
} from './router.js';
import { backwardSync, forwardSync } from './synctex.js';
import { applyTemplateToCollab } from './templates.js';
import { createCitationsController } from './ui/citations.js';
import { createDashboardController } from './ui/dashboard.js';
import { createDrawerController } from './ui/drawer.js';
import { createEditorController } from './ui/editor.js';
import { createExplorerController } from './ui/explorer.js';
import { createFrontpageController } from './ui/frontpage.js';
import { createHistoryCommentsController } from './ui/history-comments.js';
import { createLandingPreviewController } from './ui/landing-preview.js';
import { createLayoutController } from './ui/layout.js';
import { createSettingsController } from './ui/settings.js';
import { createTemplatesController } from './ui/templates.js';
import { createToolbarController } from './ui/toolbar.js';
import { copyTextToClipboard, createToastManager, formatBytes } from './ui/utils.js';

const APP_DEFAULT_TITLE = 'MilevaTeX — Free Online Collaborative LaTeX Editor';
const APP_DASHBOARD_TITLE = 'Dashboard — MilevaTeX';
const AUTO_COMPILE_DEBOUNCE_MS = 3500;
const DOC_ANALYSIS_DEBOUNCE_MS = 250;

function resolveConfiguredWasmBaseUrl() {
  const raw =
    typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_WASM_BASE_URL
      : '';
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return '/wasm/';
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

function isMobilePdfBrowser() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(pointer: coarse) and (max-width: 900px)').matches;
  }
  return false;
}

function buildPdfFrameSrc(pdfUrl, page = 1, zoom = 'auto') {
  if (!pdfUrl) return '';
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const params = [`page=${safePage}`];
  if (zoom && zoom !== 'auto') {
    params.push(`zoom=${encodeURIComponent(zoom)}`);
  }
  return `${pdfUrl}#${params.join('&')}`;
}

function getExtensionForImageMime(mimeType = '') {
  const lower = String(mimeType).toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('gif')) return 'gif';
  return 'png';
}

function bootstrap() {
  // --- DOM References ---
  const frontpageEl = document.getElementById('frontpage');
  const dashboardEl = document.getElementById('dashboard');
  const appShellEl = document.getElementById('app');
  const brandHomeBtn = document.getElementById('btn-brand-home');
  const backDashboardBtn = document.getElementById('btn-back-dashboard');
  const workspaceEl = document.getElementById('workspace');
  const roomBadgeEl = document.getElementById('room-badge');
  const e2eBadgeEl = document.getElementById('e2e-badge');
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
  const pdfPrevBtn = document.getElementById('btn-pdf-prev');
  const pdfPageInputEl = document.getElementById('pdf-page-input');
  const pdfPageTotalEl = document.getElementById('pdf-page-total');
  const pdfNextBtn = document.getElementById('btn-pdf-next');
  const pdfZoomSelectEl = document.getElementById('pdf-zoom-select');
  const synctexBackwardBtn = document.getElementById('btn-synctex-backward');
  const pdfMobileBannerEl = document.getElementById('pdf-mobile-banner');
  const mobileOpenPdfBtn = document.getElementById('btn-mobile-open-pdf');
  const mobileDownloadPdfBtn = document.getElementById('btn-mobile-download-pdf');
  const downloadPdfBtn = document.getElementById('btn-download-pdf');
  const openPdfBtn = document.getElementById('btn-open-pdf');
  const pdfPlaceholderEl = document.getElementById('pdf-placeholder');
  const pdfFrameEl = document.getElementById('pdf-preview');
  const statusP2pEl = document.getElementById('status-p2p');
  const statusWasmEl = document.getElementById('status-wasm');
  const statusWordsEl = document.getElementById('status-words');
  const statusActiveFileEl = document.getElementById('status-active-file');

  // --- Shared App State ---
  let activeSession = null;
  let currentView = null; // 'frontpage' | 'dashboard' | 'workspace' | null
  let dashboard = null;
  let wasmStage = 'idle';
  let wasmCachedFlag = false;
  let wasmStageMessage = '';
  let wasmProgress = null;
  let wasmLoadedBytes = null;
  let wasmTotalBytes = null;
  let swCoreCached = false;
  let swReadyAwaited = false;
  let docAnalysisTimer = null;
  let autoCompileTimer = null;
  let pdfReloadTimer = null;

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
      e2eToggleCheckbox: document.getElementById('fp-e2e-toggle'),
      e2ePassphraseWrap: document.getElementById('fp-e2e-passphrase-wrap'),
      e2ePassphraseInput: document.getElementById('fp-e2e-passphrase'),
      e2ePassphraseHintEl: document.getElementById('fp-e2e-passphrase-hint'),
      joinRoomForm: document.getElementById('join-room-form'),
      joinRoomInput: document.getElementById('join-room-input'),
      joinRoomErrorEl: document.getElementById('join-room-error'),
      frontpageSwStatusEl: document.getElementById('frontpage-sw-status'),
      recentRoomsSectionEl: document.getElementById('recent-rooms-section'),
      recentRoomsListEl: document.getElementById('recent-rooms-list'),
    },
    onCreateRoom: ({ encrypted = false, passphrase = '' } = {}) =>
      navigateToCreateRoom({ encrypted, passphrase }),
    onJoinRoom: (target) => navigateToExistingRoom(target),
  });

  const showcaseContainer = frontpageEl?.querySelector?.('.fp-showcase') || null;
  if (showcaseContainer) {
    createLandingPreviewController({
      container: showcaseContainer,
      onOpenInEditor: (previewFiles) => {
        const opts = frontpage.getCreateRoomOptions?.() || {};
        navigateToCreateRoom({
          template: {
            name: 'Live Preview Draft',
            mainFile: DEFAULT_MAIN_FILE,
            files: previewFiles,
          },
          encrypted: Boolean(opts.encrypted),
          passphrase: opts.passphrase || '',
        });
      },
    });
  }

  let editor = null;
  let explorer = null;
  let citations = null;
  let historyComments = null;

  function clearAutoCompileTimer() {
    if (autoCompileTimer !== null) {
      clearTimeout(autoCompileTimer);
      autoCompileTimer = null;
    }
  }

  function clearDocAnalysisTimer() {
    if (docAnalysisTimer !== null) {
      clearTimeout(docAnalysisTimer);
      docAnalysisTimer = null;
    }
  }

  const settings = createSettingsController({
    elements: {
      workspaceEl,
      activityFilesBtn: document.getElementById('activity-files'),
      activityTemplatesBtn: document.getElementById('activity-templates'),
      activityCitationsBtn: document.getElementById('activity-citations'),
      activityCommentsBtn: document.getElementById('activity-comments'),
      activityHistoryBtn: document.getElementById('activity-history'),
      activityRoomBtn: document.getElementById('activity-room'),
      sidebarPanelFiles: document.getElementById('sidebar-panel-files'),
      sidebarPanelTemplates: document.getElementById('sidebar-panel-templates'),
      sidebarPanelCitations: document.getElementById('sidebar-panel-citations'),
      sidebarPanelComments: document.getElementById('sidebar-panel-comments'),
      sidebarPanelHistory: document.getElementById('sidebar-panel-history'),
      sidebarPanelRoom: document.getElementById('sidebar-panel-room'),
      sidebarBackdropEl: document.getElementById('sidebar-backdrop'),
      userNameInput: document.getElementById('input-user-name'),
      colorSwatchesEl: document.getElementById('color-swatches'),
      themeControlsEl: document.getElementById('theme-controls'),
      editorThemeBtn: document.getElementById('btn-editor-theme'),
      borderWeightControlsEl: document.getElementById('border-weight-controls'),
      fontSizeControlsEl: document.getElementById('font-size-controls'),
      wordWrapCheckbox: document.getElementById('pref-word-wrap'),
      spellcheckCheckbox: document.getElementById('pref-spellcheck'),
      autoCompileCheckbox: document.getElementById('pref-auto-compile'),
      draftModeCheckbox: document.getElementById('pref-draft-mode'),
      partialPdfCheckbox: document.getElementById('pref-partial-pdf'),
      texmfCdnUrlInput: document.getElementById('input-texmf-cdn-url'),
      saveTexmfCdnBtn: document.getElementById('btn-save-texmf-cdn'),
      pkgCacheInfoEl: document.getElementById('settings-pkg-cache-info'),
      clearPkgCacheBtn: document.getElementById('btn-clear-pkg-cache'),
      settingsCacheInfoEl: document.getElementById('settings-cache-info'),
      refreshCacheBtn: document.getElementById('btn-refresh-cache'),
      clearCacheBtn: document.getElementById('btn-clear-cache'),
      clearRoomsBtn: document.getElementById('btn-clear-rooms'),
    },
    wasmBaseUrl: CONFIGURED_WASM_BASE_URL,
    getActiveSession: () => activeSession,
    onFrontpageCacheLabel: (text) => {
      frontpage.updateCacheLabel(text);
      dashboard?.updateSwCacheStatus?.(text);
    },
    onCacheStateChange: ({ swCachedCount: count, swCoreCached: core, cleared }) => {
      swCoreCached = core;
      if (cleared) wasmCachedFlag = false;
      renderWasmStatus();
      dashboard?.updateSwCacheStatus?.({ swCachedCount: count, swCoreCached: core });
      if (core && activeSession && wasmStage === 'idle') {
        ensureCompilerWarm();
      }
    },
    onThemeChange: (resolvedTheme) => {
      editor?.setTheme?.(resolvedTheme);
      if (currentView === 'dashboard') {
        dashboard?.refresh?.();
      }
    },
    onEditorPrefsChange: (prefs) => {
      editor?.setFontSize?.(prefs.fontSize);
      editor?.setWordWrap?.(prefs.wordWrap);
      editor?.setSpellcheck?.(prefs.spellcheck);
    },
    onCompilerPrefsChange: (prefs) => {
      if (!prefs.autoCompile) {
        clearAutoCompileTimer();
      }
    },
    onClearLocalRooms: () => {
      frontpage.clearAllRecentRooms?.();
      dashboard?.refresh?.();
    },
    onClearPackageCache: () => {
      compiler.clearPackageCache?.();
      dashboard?.refresh?.();
    },
    onCitationsPanelOpen: () => {
      citations?.refreshLocalBibliography(activeSession);
    },
    onCommentsPanelOpen: () => {
      historyComments?.renderComments(activeSession);
      const loc = editor?.getCursorLocation?.();
      if (loc) historyComments?.updateAttachLineHint(loc);
    },
    onHistoryPanelOpen: () => {
      historyComments?.refreshSnapshots(activeSession);
    },
    showToast,
  });

  const initialPrefs = settings.getPreferences();

  if (dashboardEl) {
    dashboard = createDashboardController({
      containerEl: dashboardEl,
      settings,
      onCreateProject: ({ title, template, encrypted = true, passphrase = '' } = {}) =>
        navigateToCreateRoom({ title, template, encrypted, passphrase }),
      onOpenProject: ({ roomId, key = null, title } = {}) =>
        navigateToExistingRoom({ roomId, key, title }),
      onNavigateLanding: () => navigateToFrontpage(),
      onSectionChange: (section) => {
        if (currentView !== 'dashboard') return;
        const nextUrl = buildDashboardUrl(section);
        const currentUrl = `${window.location.pathname}${window.location.hash}`;
        if (currentUrl !== nextUrl) {
          window.history.replaceState({ view: 'dashboard', section }, '', nextUrl);
        }
      },
      showToast,
    });
  }

  function recordSessionProjectStats(session) {
    if (!session?.collab) return;
    try {
      const files = session.collab.listFiles();
      const mainWords = countLatexWords(session.collab.mainText.toString())?.words ?? 0;
      const totalBytes =
        typeof session.collab.getTotalProjectBytes === 'function'
          ? session.collab.getTotalProjectBytes()
          : 0;
      upsertProject({
        roomId: session.roomId,
        encrypted: Boolean(session.collab.isEncrypted),
        fileCount: 1 + files.length,
        wordCount: mainWords,
        ...(totalBytes > 0 ? { byteSize: totalBytes } : {}),
        updatedAt: Date.now(),
        lastVisited: Date.now(),
      });
    } catch {
      // Ignore metadata persistence errors
    }
  }

  function updateWordsAndOutline(session, text, filename, activeLine = null) {
    if (!session || activeSession !== session) return;
    const safeText = typeof text === 'string' ? text : '';
    const safeFile = filename || session.activeFile || DEFAULT_MAIN_FILE;
    if (statusWordsEl) {
      const counts = countLatexWords(safeText);
      const w = counts?.words ?? 0;
      const c = counts?.chars ?? 0;
      statusWordsEl.textContent = `${w} word${w === 1 ? '' : 's'}`;
      statusWordsEl.title = `${w} words · ${c} non-whitespace chars (${safeFile})`;
    }
    explorer?.renderOutline?.(safeText, safeFile, activeLine);
    recordSessionProjectStats(session);
  }

  function scheduleAutoCompile(session) {
    if (!session || activeSession !== session) return;
    if (!settings.getPreferences().autoCompile) return;
    clearAutoCompileTimer();
    autoCompileTimer = setTimeout(() => {
      autoCompileTimer = null;
      if (activeSession !== session) return;
      if (!settings.getPreferences().autoCompile) return;
      if (compiler.isCompiling()) return;
      runManualCompile({ auto: true });
    }, AUTO_COMPILE_DEBOUNCE_MS);
  }

  async function handlePasteImage(file) {
    const session = activeSession;
    if (!session || !file) return;

    const size = typeof file.size === 'number' ? file.size : 0;
    if (size > MAX_BINARY_FILE_BYTES) {
      showToast(
        `Pasted image exceeds 2MB file limit (${formatBytes(size)}).`,
        'error',
        4500
      );
      return;
    }

    const currentTotal =
      typeof session.collab.getTotalProjectBytes === 'function'
        ? session.collab.getTotalProjectBytes()
        : 0;
    if (currentTotal + size > MAX_ROOM_TOTAL_BYTES) {
      showToast(
        `Cannot paste image: exceeds 6MB room storage limit (${formatBytes(currentTotal + size)}).`,
        'error',
        4500
      );
      return;
    }

    try {
      const buf = await file.arrayBuffer();
      if (activeSession !== session) return;
      const bytes = new Uint8Array(buf);
      if (bytes.byteLength > MAX_BINARY_FILE_BYTES) {
        showToast(
          `Pasted image exceeds 2MB file limit (${formatBytes(bytes.byteLength)}).`,
          'error',
          4500
        );
        return;
      }

      const ext = getExtensionForImageMime(file.type || 'image/png');
      const stamp = new Date()
        .toISOString()
        .replace(/[-:T]/g, '')
        .slice(0, 14);
      const rand = Math.random().toString(36).slice(2, 6);
      const stem = `paste-${stamp}-${rand}`;
      const filename = `figures/${stem}.${ext}`;

      session.collab.setFile(filename, {
        type: 'binary',
        content: bytes,
        mimeType: file.type || `image/${ext === 'jpg' ? 'jpeg' : ext}`,
      });

      const figureSnippet = [
        '\\begin{figure}[htbp]',
        '  \\centering',
        `  \\includegraphics[width=0.8\\linewidth]{${filename}}`,
        '  \\caption{Pasted figure}',
        `  \\label{fig:${stem}}`,
        '\\end{figure}',
        '',
      ].join('\n');

      editor?.insertAtCursor?.(figureSnippet);
      showToast(`Saved pasted image to ${filename}`, 'success', 2600);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to paste image into project',
        'error',
        4500
      );
    }
  }

  function handleEditorDocChange({ text, file, line } = {}) {
    const session = activeSession;
    if (!session) return;
    const activeFile = file || session.activeFile || DEFAULT_MAIN_FILE;
    const activeLine = typeof line === 'number' && line > 0 ? line : 1;

    historyComments?.updateAttachLineHint({ file: activeFile, line: activeLine });

    clearDocAnalysisTimer();
    docAnalysisTimer = setTimeout(() => {
      docAnalysisTimer = null;
      if (activeSession !== session) return;
      const latestText =
        typeof text === 'string' ? text : editor?.getActiveDocText?.() ?? '';
      updateWordsAndOutline(session, latestText, activeFile, activeLine);
    }, DOC_ANALYSIS_DEBOUNCE_MS);
  }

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
    initialWordWrap: initialPrefs.wordWrap,
    initialSpellcheck: initialPrefs.spellcheck,
    initialFontSize: initialPrefs.fontSize,
    getActiveSession: () => activeSession,
    onCompileShortcut: () => runManualCompile(),
    onSaveShortcut: () => handleLocalSave(),
    onPasteImage: (file) => handlePasteImage(file),
    onDocChange: (payload) => handleEditorDocChange(payload),
    onActiveFileChange: (filename) => {
      const session = activeSession;
      if (!session) return;
      session.collab.setActiveFile?.(filename);
      const loc = editor?.getCursorLocation?.() || { file: filename, line: 1 };
      historyComments?.updateAttachLineHint(loc);
      const text = editor?.getActiveDocText?.() ?? '';
      updateWordsAndOutline(session, text, filename, loc.line);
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
      outlineToggleBtn: document.getElementById('outline-toggle'),
      outlineCountEl: document.getElementById('outline-count-badge'),
      outlineBodyEl: document.getElementById('outline-body'),
      outlineListEl: document.getElementById('outline-list'),
    },
    getActiveSession: () => activeSession,
    onOpenFile: (filename) => editor.openFile(filename),
    onJumpToLine: (file, line) => {
      if (layout.isMobileViewport()) {
        layout.setMobilePane('editor');
      }
      editor.jumpToLine(file, line);
    },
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

  createToolbarController({
    elements: {
      toolbarEl: document.getElementById('editor-toolbar'),
      toolbarToggleBtn: document.getElementById('btn-toolbar-toggle'),
      mathBtn: document.getElementById('btn-toolbar-math'),
      mathPopoverEl: document.getElementById('toolbar-math-popover'),
      mathTabsEl: document.getElementById('toolbar-math-tabs'),
      mathGridEl: document.getElementById('toolbar-math-grid'),
      tableBtn: document.getElementById('btn-toolbar-table'),
      tablePopoverEl: document.getElementById('toolbar-table-popover'),
      tableFormEl: document.getElementById('toolbar-table-form'),
      tableRowsInput: document.getElementById('toolbar-table-rows'),
      tableColsInput: document.getElementById('toolbar-table-cols'),
      tablePreviewEl: document.getElementById('toolbar-table-preview'),
      topShortcutsBtn: document.getElementById('btn-shortcuts-help'),
      shortcutsModalEl: document.getElementById('shortcuts-modal'),
      shortcutsCloseBtn: document.getElementById('btn-shortcuts-close'),
    },
    onWrapSelection: (before, after, placeholder) => {
      editor?.wrapSelection?.(before, after, placeholder);
    },
    onInsertText: (text) => {
      editor?.insertAtCursor?.(text);
    },
    onToggleComment: () => {
      editor?.toggleLineComment?.();
    },
    onOpenCitations: () => {
      settings.openPanel('citations');
    },
    onForwardSync: () => {
      handleForwardSync();
    },
    showToast,
  });

  historyComments = createHistoryCommentsController({
    elements: {
      snapshotForm: document.getElementById('snapshot-form'),
      snapshotLabelInput: document.getElementById('snapshot-label-input'),
      snapshotsCountBadgeEl: document.getElementById('snapshots-count-badge'),
      snapshotsListEl: document.getElementById('snapshots-list'),
      commentForm: document.getElementById('comment-form'),
      commentInput: document.getElementById('comment-input'),
      commentAttachLineCheckbox: document.getElementById('comment-attach-line'),
      commentAttachLineLabelEl: document.getElementById('comment-attach-line-label'),
      commentsFilterOpenBtn: document.getElementById('btn-comments-filter-open'),
      commentsFilterAllBtn: document.getElementById('btn-comments-filter-all'),
      commentsCountBadgeEl: document.getElementById('comments-count-badge'),
      commentsBadgeEl: document.getElementById('comments-badge'),
      commentsListEl: document.getElementById('comments-list'),
    },
    getActiveSession: () => activeSession,
    onJumpToLine: (file, line) => {
      if (layout.isMobileViewport()) {
        layout.setMobilePane('editor');
      }
      editor.jumpToLine(file, line);
    },
    onAfterRestore: (session) => {
      const files = session.collab.listFiles();
      const peers = session.collab.getPeers();
      syncCompileTargetOptions(session, files);
      explorer.renderFileList(files, peers);
      editor.renderTabs(peers);
      citations?.refreshLocalBibliography(session);
      const loc = editor?.getCursorLocation?.() || { file: session.activeFile, line: 1 };
      updateWordsAndOutline(session, editor?.getActiveDocText?.() ?? '', loc.file, loc.line);
    },
    onMobileCloseSidebar: () => {
      if (layout.isMobileViewport()) {
        settings.closeSidebar?.();
      }
    },
    showToast,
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
      updateWordsAndOutline(
        session,
        editor?.getActiveDocText?.() ?? session.collab.mainText.toString(),
        session.compileTarget,
        1
      );
    },
    onCreateRoomWithTemplate: (template) => {
      const opts = frontpage.getCreateRoomOptions?.() || {};
      navigateToCreateRoom({
        template,
        encrypted: Boolean(opts.encrypted),
        passphrase: opts.passphrase || '',
      });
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
    texmfCdnUrl: initialPrefs.texmfCdnUrl,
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

  // --- PDF Preview, Page/Zoom Preservation & SyncTeX ---
  function applyPdfFrameSrc(session, { forceReload = false } = {}) {
    if (!pdfFrameEl || !session?.pdfUrl) return;
    if (pdfReloadTimer !== null) {
      clearTimeout(pdfReloadTimer);
      pdfReloadTimer = null;
    }
    const nextSrc = buildPdfFrameSrc(session.pdfUrl, session.pdfPage, session.pdfZoom);
    const currentSrc = pdfFrameEl.getAttribute('src') || '';
    const sameBaseBlob = currentSrc.startsWith(session.pdfUrl);

    if (forceReload && sameBaseBlob) {
      pdfFrameEl.src = 'about:blank';
      pdfReloadTimer = setTimeout(() => {
        pdfReloadTimer = null;
        if (activeSession !== session || !session.pdfUrl || !pdfFrameEl) return;
        pdfFrameEl.src = nextSrc;
      }, 25);
    } else {
      pdfFrameEl.src = nextSrc;
    }
  }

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
    const isPartial = hasPdf && Boolean(session.pdfPartial);
    const totalPages =
      typeof session?.pdfPageCount === 'number' && session.pdfPageCount > 0
        ? session.pdfPageCount
        : null;
    const currentPage =
      hasPdf && typeof session?.pdfPage === 'number' && session.pdfPage >= 1
        ? totalPages
          ? Math.min(session.pdfPage, totalPages)
          : session.pdfPage
        : 1;
    const hasSynctex = Boolean(hasPdf && session?.synctexIndex);

    if (placeholderPdfNameEl) {
      placeholderPdfNameEl.textContent = targetPdfName;
    }

    if (pdfPrevBtn) {
      pdfPrevBtn.disabled = !hasPdf || currentPage <= 1;
    }

    if (pdfNextBtn) {
      pdfNextBtn.disabled = !hasPdf || (totalPages !== null && currentPage >= totalPages);
    }

    if (pdfPageInputEl) {
      pdfPageInputEl.disabled = !hasPdf;
      if (hasPdf) {
        if (totalPages !== null) {
          pdfPageInputEl.max = String(totalPages);
        } else {
          pdfPageInputEl.removeAttribute('max');
        }
        if (document.activeElement !== pdfPageInputEl) {
          pdfPageInputEl.value = String(currentPage);
        }
      } else {
        pdfPageInputEl.value = '';
        pdfPageInputEl.removeAttribute('max');
      }
    }

    if (pdfPageTotalEl) {
      pdfPageTotalEl.textContent = hasPdf ? String(totalPages ?? '?') : '—';
    }

    if (pdfZoomSelectEl) {
      pdfZoomSelectEl.disabled = !hasPdf;
      if (session?.pdfZoom) {
        pdfZoomSelectEl.value = session.pdfZoom;
      }
    }

    if (synctexBackwardBtn) {
      synctexBackwardBtn.disabled = !hasSynctex;
      synctexBackwardBtn.title = hasSynctex
        ? `SyncTeX Backward Sync: Jump to LaTeX source for PDF page ${currentPage} (adjust the page box if you scrolled manually)`
        : 'Compile (non-draft) to enable SyncTeX backward sync';
    }

    if (pdfMobileBannerEl) {
      pdfMobileBannerEl.hidden = !(hasPdf && isMobilePdfBrowser());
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
      pdfStatusLabelEl.classList.toggle('is-partial', isPartial);
      if (hasPdf) {
        const pageSuffix =
          totalPages !== null
            ? ` · ${totalPages} ${totalPages === 1 ? 'page' : 'pages'}`
            : '';
        const partialSuffix = isPartial ? ' · Partial PDF' : '';
        const staleSuffix = isStale ? ' · Stale' : '';
        const statusText = `${builtPdfName}${pageSuffix}${partialSuffix}${staleSuffix}`;
        pdfStatusLabelEl.textContent = statusText;
        pdfStatusLabelEl.title = isPartial
          ? `${statusText} (compiled with errors — showing partial PDF)`
          : isTargetMismatch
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

  function handleForwardSync() {
    const session = activeSession;
    if (!session) return;
    if (!session.synctexIndex || !session.pdfUrl) {
      showToast('Compile (with Fast Draft off) to enable SyncTeX.', 'warn', 2600);
      return;
    }
    const loc = editor?.getCursorLocation?.();
    if (!loc) return;
    const page = forwardSync(session.synctexIndex, loc.file, loc.line);
    if (typeof page !== 'number' || page < 1) {
      showToast(`No SyncTeX match for ${loc.file}:${loc.line}`, 'warn', 2400);
      return;
    }
    const maxPage =
      typeof session.pdfPageCount === 'number' && session.pdfPageCount > 0
        ? session.pdfPageCount
        : page;
    session.pdfPage = Math.max(1, Math.min(page, maxPage));
    applyPdfFrameSrc(session, { forceReload: true });
    updatePdfToolbar(session);
    if (layout.isMobileViewport()) {
      layout.setMobilePane('pdf');
    }
    showToast(`Synced to PDF page ${session.pdfPage}`, 'info', 1800);
  }

  function resolveRequestedPdfPage(session, rawValue) {
    const fallback = session?.pdfPage || 1;
    const parsed = Number.parseInt(String(rawValue ?? '').trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
      return fallback;
    }
    const maxPage =
      typeof session?.pdfPageCount === 'number' && session.pdfPageCount > 0
        ? session.pdfPageCount
        : null;
    return maxPage ? Math.min(parsed, maxPage) : parsed;
  }

  function commitPdfPageInput({ reloadFrame = true } = {}) {
    const session = activeSession;
    if (!session || !pdfPageInputEl) return 1;
    const hasPdf = Boolean(
      session.pdfUrl || (session.pdfBytes && session.pdfBytes.byteLength > 0)
    );
    if (!hasPdf) return 1;
    const nextPage = resolveRequestedPdfPage(session, pdfPageInputEl.value);
    const changed = nextPage !== session.pdfPage;
    session.pdfPage = nextPage;
    pdfPageInputEl.value = String(nextPage);
    if (reloadFrame && session.pdfUrl && changed) {
      applyPdfFrameSrc(session, { forceReload: true });
    }
    updatePdfToolbar(session);
    return nextPage;
  }

  function handleBackwardSync() {
    const session = activeSession;
    if (!session) return;
    if (!session.synctexIndex) {
      showToast('Compile (with Fast Draft off) to enable SyncTeX.', 'warn', 2600);
      return;
    }
    const page =
      pdfPageInputEl && !pdfPageInputEl.disabled && pdfPageInputEl.value.trim()
        ? commitPdfPageInput({ reloadFrame: true })
        : session.pdfPage || 1;
    const target = backwardSync(session.synctexIndex, page);
    if (!target || !target.file) {
      showToast(`No source mapping found for page ${page}.`, 'warn', 2400);
      return;
    }
    if (layout.isMobileViewport()) {
      layout.setMobilePane('editor');
    }
    editor.jumpToLine(target.file, target.line || 1);
    showToast(`Synced to ${target.file}:${target.line || 1}`, 'info', 1800);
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
    if (pdfReloadTimer !== null) {
      clearTimeout(pdfReloadTimer);
      pdfReloadTimer = null;
    }
    if (pdfFrameEl) {
      pdfFrameEl.hidden = true;
      pdfFrameEl.removeAttribute('src');
    }
    if (pdfPlaceholderEl) {
      pdfPlaceholderEl.hidden = false;
    }
    if (pdfMobileBannerEl) {
      pdfMobileBannerEl.hidden = true;
    }
    if (activeSession) {
      activeSession.pdfUrl = null;
      activeSession.pdfBytes = null;
      activeSession.pdfPageCount = null;
      activeSession.pdfPage = 1;
      activeSession.pdfPartial = false;
      activeSession.synctexIndex = null;
      activeSession.pdfTargetFile = null;
      activeSession.pdfDirty = false;
    }
    updatePdfToolbar(activeSession);
  }

  async function handleLocalSave() {
    const session = activeSession;
    if (!session) return;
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

  async function runManualCompile({ auto = false } = {}) {
    const session = activeSession;
    if (!session || compiler.isCompiling()) return;

    clearAutoCompileTimer();

    const targetFile = session.compileTarget || DEFAULT_MAIN_FILE;
    const targetPdfName = getPdfFilename(targetFile);
    const prefs = settings.getPreferences();

    setCompilingUiState(true);
    const modeNote = prefs.draftMode ? ' (Fast Draft)' : '';
    const triggerNote = auto ? 'Auto-compiling' : 'Compiling';
    drawer.setSummary('warn', 'BUILD', `${triggerNote} ${targetFile}${modeNote} in Web Worker...`);

    try {
      await waitForServiceWorkerBeforeCompile();
      if (activeSession !== session) return;
      const snapshot = session.collab.getSnapshot();
      const result = await compiler.compile(snapshot, {
        mainFile: targetFile,
        draft: prefs.draftMode,
        allowPartialPdf: prefs.partialPdf,
        synctex: !prefs.draftMode,
        texmfCdnUrl: prefs.texmfCdnUrl,
      });

      if (activeSession !== session) return;

      if (result?.cancelled) {
        drawer.setSummary('warn', 'STOP', 'Compilation cancelled by user');
        return;
      }

      const diagnostics = Array.isArray(result?.diagnostics) ? result.diagnostics : [];
      drawer.renderDiagnostics(result);
      editor.applyDiagnostics(session, diagnostics);

      const pageCount =
        typeof result?.pageCount === 'number' && result.pageCount > 0 ? result.pageCount : null;

      if (result.ok && result.pdfUrl) {
        session.pdfUrl = result.pdfUrl;
        session.pdfBytes = result.pdfBytes || compiler.getLastPdfBytes();
        session.pdfPageCount = pageCount;
        session.pdfPage = pageCount
          ? Math.max(1, Math.min(session.pdfPage || 1, pageCount))
          : 1;
        session.pdfPartial = false;
        session.synctexIndex = result.synctex || null;
        session.pdfTargetFile = targetFile;
        session.pdfDirty = false;
        if (pdfPlaceholderEl) pdfPlaceholderEl.hidden = true;
        if (pdfFrameEl) {
          pdfFrameEl.hidden = false;
          applyPdfFrameSrc(session, { forceReload: false });
        }
        updatePdfToolbar(session);
        const warnCount = diagnostics.filter((d) => d.severity === 'warning').length;
        const duration = Math.round(result.durationMs || 0);
        const pagePart =
          pageCount !== null ? `${pageCount} page${pageCount === 1 ? '' : 's'}, ` : '';
        const draftTag = prefs.draftMode ? ' [Draft]' : '';
        drawer.setSummary(
          warnCount > 0 ? 'warn' : 'ok',
          'OK',
          `${targetPdfName} built in ${duration}ms${draftTag} (${pagePart}0 errors, ${warnCount} warning${warnCount === 1 ? '' : 's'})`
        );
        historyComments?.autoSaveSnapshot(
          session,
          prefs.draftMode ? 'Auto (Draft compile)' : 'Auto (Compile)'
        );
      } else if (result?.timedOut) {
        drawer.setSummary('error', 'TIME', 'Compilation timed out — worker restarted');
        drawer.setExpanded(true);
        showToast('Compilation timed out', 'error');
      } else if (!result.ok && result.partialPdf && result.pdfUrl) {
        session.pdfUrl = result.pdfUrl;
        session.pdfBytes = result.pdfBytes || compiler.getLastPdfBytes();
        session.pdfPageCount = pageCount;
        session.pdfPage = pageCount
          ? Math.max(1, Math.min(session.pdfPage || 1, pageCount))
          : 1;
        session.pdfPartial = true;
        session.synctexIndex = result.synctex || null;
        session.pdfTargetFile = targetFile;
        session.pdfDirty = false;
        if (pdfPlaceholderEl) pdfPlaceholderEl.hidden = true;
        if (pdfFrameEl) {
          pdfFrameEl.hidden = false;
          applyPdfFrameSrc(session, { forceReload: false });
        }
        updatePdfToolbar(session);
        const errCount = diagnostics.filter((d) => d.severity === 'error').length;
        const warnCount = diagnostics.filter((d) => d.severity === 'warning').length;
        const duration = Math.round(result.durationMs || 0);
        drawer.setSummary(
          'error',
          'ERR · Partial PDF',
          `Build had ${errCount || 1} error${errCount === 1 ? '' : 's'} in ${duration}ms (${warnCount} warning${warnCount === 1 ? '' : 's'}) — showing partial PDF`
        );
        drawer.setExpanded(true);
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

    recordSessionProjectStats(session);

    clearAutoCompileTimer();
    clearDocAnalysisTimer();
    activeSession = null;

    session.unsubFiles?.();
    session.unsubPeers?.();
    session.unsubConnection?.();
    session.unsubError?.();
    session.unsubDocDirty?.();
    session.unsubComments?.();

    editor.destroyAuxEditor(session);
    editor.revokeBinaryPreviewUrl(session);

    session.mainEditorView?.destroy();
    session.collab.destroy();

    editor.cleanupDom();
    explorer.cleanupDom();
    citations?.cleanup();
    historyComments?.cleanup();
    if (peersAvatarsEl) peersAvatarsEl.textContent = '';
    if (mobilePeersBadgeEl) mobilePeersBadgeEl.textContent = '1';
    if (e2eBadgeEl) e2eBadgeEl.hidden = true;
    if (statusWordsEl) statusWordsEl.textContent = '0 words';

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

  function getPreferredScrollBehavior() {
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return 'auto';
    }
    return 'smooth';
  }

  function scrollToLandingAnchor(rawHash) {
    const behavior = getPreferredScrollBehavior();
    if (!rawHash || rawHash === 'top') {
      if (typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior });
      }
      return;
    }
    if (LANDING_ANCHOR_HASHES.has(rawHash)) {
      document.getElementById(rawHash)?.scrollIntoView?.({
        behavior,
        block: 'start',
      });
    }
  }

  function showFrontpage(anchor = null) {
    if (currentView === 'frontpage' && !activeSession) {
      if (anchor || anchor === '') {
        scrollToLandingAnchor(anchor);
      }
      return;
    }
    unmountRoomSession();
    dashboard?.hide?.();
    currentView = 'frontpage';

    delete document.documentElement.dataset.initialView;
    if (appShellEl) appShellEl.hidden = true;
    if (workspaceEl) workspaceEl.hidden = true;
    if (dashboardEl) dashboardEl.hidden = true;
    if (frontpageEl) frontpageEl.hidden = false;
    document.body.classList.remove('view-editor', 'view-dashboard');
    document.body.classList.add('view-frontpage');
    settings.setLandingThemeLock?.(true);
    document.title = APP_DEFAULT_TITLE;
    frontpage.clearJoinError();
    frontpage.renderRecentRooms();

    const rawHash = anchor !== null ? anchor : (window.location.hash || '').replace(/^#/, '').trim();
    if (!rawHash || rawHash === 'top' || LANDING_ANCHOR_HASHES.has(rawHash)) {
      scrollToLandingAnchor(rawHash);
    }
  }

  function showDashboard(section = 'overview') {
    unmountRoomSession();
    currentView = 'dashboard';

    delete document.documentElement.dataset.initialView;
    if (frontpageEl) frontpageEl.hidden = true;
    if (appShellEl) appShellEl.hidden = true;
    if (workspaceEl) workspaceEl.hidden = true;
    document.body.classList.remove('view-frontpage', 'view-editor');
    document.body.classList.add('view-dashboard');
    settings.setLandingThemeLock?.(false);
    document.title = APP_DASHBOARD_TITLE;
    dashboard?.show?.(section || 'overview');
  }

  function enterRoom(
    roomId,
    { isNewRoom = false, template = null, encryptionKey = null, title = null } = {}
  ) {
    const normalizedKey = typeof encryptionKey === 'string' && encryptionKey ? encryptionKey : null;
    if (
      activeSession &&
      activeSession.roomId === roomId &&
      (activeSession.encryptionKey || null) === normalizedKey
    ) {
      dashboard?.hide?.();
      currentView = 'workspace';
      delete document.documentElement.dataset.initialView;
      if (frontpageEl) frontpageEl.hidden = true;
      if (dashboardEl) dashboardEl.hidden = true;
      if (appShellEl) appShellEl.hidden = false;
      if (workspaceEl) workspaceEl.hidden = false;
      document.body.classList.remove('view-frontpage', 'view-dashboard');
      document.body.classList.add('view-editor');
      settings.setLandingThemeLock?.(false);
      document.title = `#${roomId} — MilevaTeX`;
      return;
    }

    unmountRoomSession();
    dashboard?.hide?.();
    currentView = 'workspace';

    delete document.documentElement.dataset.initialView;
    if (frontpageEl) frontpageEl.hidden = true;
    if (dashboardEl) dashboardEl.hidden = true;
    if (appShellEl) appShellEl.hidden = false;
    if (workspaceEl) workspaceEl.hidden = false;
    document.body.classList.remove('view-frontpage', 'view-dashboard');
    document.body.classList.add('view-editor');
    settings.setLandingThemeLock?.(false);
    document.title = `#${roomId} — MilevaTeX`;

    const collab = initCollaboration({
      roomId,
      isNewRoom,
      ...(normalizedKey ? { encryptionKey: normalizedKey } : {}),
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

    frontpage.recordRecentRoom(collab.roomId, { encrypted: Boolean(collab.isEncrypted) });
    const trimmedTitle = typeof title === 'string' ? title.trim() : '';
    upsertProject({
      roomId: collab.roomId,
      ...(trimmedTitle
        ? { title: trimmedTitle }
        : isNewRoom && template?.name
        ? { title: template.name }
        : {}),
      encrypted: Boolean(collab.isEncrypted),
      ...(template
        ? {
            templateId: template.id || null,
            templateName: template.name || null,
          }
        : {}),
      fileCount: 1 + collab.listFiles().length,
      wordCount: countLatexWords(collab.mainText.toString())?.words ?? 0,
      lastVisited: Date.now(),
      updatedAt: Date.now(),
    });

    const session = {
      roomId: collab.roomId,
      encryptionKey: normalizedKey,
      collab,
      mainEditorView: null,
      auxEditorView: null,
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
      pdfPage: 1,
      pdfZoom: pdfZoomSelectEl?.value || 'auto',
      pdfPartial: false,
      synctexIndex: null,
      pdfTargetFile: null,
      pdfDirty: false,
      unsubFiles: null,
      unsubPeers: null,
      unsubConnection: null,
      unsubError: null,
      unsubDocDirty: null,
      unsubComments: null,
    };

    editor.createMainEditor(session);
    activeSession = session;

    collab.setActiveFile?.(DEFAULT_MAIN_FILE);

    if (roomBadgeEl) roomBadgeEl.textContent = `ROOM: #${collab.roomId}`;
    if (e2eBadgeEl) e2eBadgeEl.hidden = !collab.isEncrypted;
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
      scheduleAutoCompile(session);
    };
    collab.ydoc.on('update', onDocDirty);
    session.unsubDocDirty = () => collab.ydoc.off('update', onDocDirty);

    session.unsubError = collab.observeError?.((err) => {
      if (activeSession !== session) return;
      const msg = err?.message || 'Collaboration sync error';
      showToast(msg, 'error', 5000);
    });

    session.unsubComments = collab.observeComments?.(() => {
      if (activeSession !== session) return;
      historyComments?.renderComments(session);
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
    historyComments?.renderComments(session);
    historyComments?.refreshSnapshots(session);
    renderPeers(initialPeers);
    renderConnectionStatus(collab.getConnectionStatus());
    renderWasmStatus();
    renderWasmProgress();
    editor.updateCursorStatus(session.mainEditorView);
    updateWordsAndOutline(session, collab.mainText.toString(), DEFAULT_MAIN_FILE, 1);
    historyComments?.updateAttachLineHint({ file: DEFAULT_MAIN_FILE, line: 1 });

    if (template && collab.isEncrypted) {
      showToast(`Created E2E encrypted room with "${template.name}" template`, 'success');
    } else if (template) {
      showToast(`Created room with "${template.name}" template`, 'success');
    } else if (collab.isEncrypted && isNewRoom) {
      showToast('Created E2E encrypted room — share full URL to invite peers', 'success', 4000);
    }

    if (settings.isCoreCached()) {
      ensureCompilerWarm();
    }
  }

  function navigateToCreateRoom(options = null) {
    let template = null;
    let encrypted = false;
    let passphrase = '';
    let title = '';
    if (options && typeof options === 'object') {
      if ('files' in options && 'name' in options && !('template' in options)) {
        template = options;
      } else {
        template = options.template || null;
        encrypted = Boolean(options.encrypted);
        passphrase = typeof options.passphrase === 'string' ? options.passphrase.trim() : '';
        title = typeof options.title === 'string' ? options.title.trim() : '';
      }
    }
    const roomId = generateRoomId();
    const encryptionKey = encrypted ? passphrase || generateRoomKey() : null;
    const workspaceUrl = buildWorkspaceUrl(roomId, encryptionKey);
    window.history.pushState({ view: 'workspace', roomId }, '', workspaceUrl);
    enterRoom(roomId, { isNewRoom: true, template, encryptionKey, title });
  }

  function navigateToExistingRoom(target) {
    const roomId = typeof target === 'string' ? target : target?.roomId;
    const key = typeof target === 'object' && target ? target.key || null : null;
    const title = typeof target === 'object' && target ? target.title || null : null;
    if (!roomId) return;
    const workspaceUrl = buildWorkspaceUrl(roomId, key);
    window.history.pushState({ view: 'workspace', roomId }, '', workspaceUrl);
    enterRoom(roomId, { isNewRoom: false, encryptionKey: key, title });
  }

  function navigateToDashboard(section = 'overview') {
    const dashboardUrl = buildDashboardUrl(section);
    window.history.pushState({ view: 'dashboard', section }, '', dashboardUrl);
    showDashboard(section);
  }

  function navigateToFrontpage() {
    window.history.pushState({ view: 'frontpage' }, '', ROUTES.LANDING);
    showFrontpage('top');
  }

  function syncViewWithLocation() {
    const route = resolveRouteLocation({
      pathname: window.location.pathname,
      search: window.location.search,
      hash: window.location.hash,
    });

    if (route.redirectUrl) {
      window.history.replaceState({ view: route.view }, '', route.redirectUrl);
    }

    if (route.view === 'workspace' && route.roomId) {
      enterRoom(route.roomId, { isNewRoom: false, encryptionKey: route.key });
      return;
    }

    if (route.view === 'dashboard') {
      showDashboard(route.dashboardSection || 'overview');
      return;
    }

    showFrontpage(route.anchor);
  }

  // --- Global Event Bindings ---
  frontpageEl?.addEventListener('click', (e) => {
    const dashLink = e.target?.closest?.('a[href^="/dashboard"]');
    if (
      dashLink &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.shiftKey &&
      !e.altKey &&
      e.button === 0
    ) {
      e.preventDefault();
      const href = dashLink.getAttribute('href') || '/dashboard';
      const section = href.includes('#') ? href.split('#')[1] : 'overview';
      navigateToDashboard(section);
      return;
    }

    const anchor = e.target?.closest?.('a[href^="#"]');
    if (!anchor) return;
    const targetHash = (anchor.getAttribute('href') || '').replace(/^#/, '').trim();
    if (!LANDING_ANCHOR_HASHES.has(targetHash)) return;
    const currentHash = (window.location.hash || '').replace(/^#/, '').trim();
    if (currentHash === targetHash || (targetHash === 'top' && !currentHash)) {
      e.preventDefault();
      scrollToLandingAnchor(targetHash);
    }
  });
  brandHomeBtn?.addEventListener('click', navigateToFrontpage);
  backDashboardBtn?.addEventListener('click', () => navigateToDashboard('overview'));
  window.addEventListener('popstate', syncViewWithLocation);
  window.addEventListener('hashchange', syncViewWithLocation);

  async function handleInviteCopy() {
    if (!activeSession) return;
    try {
      await copyTextToClipboard(window.location.href);
      const msg = activeSession.collab.isEncrypted
        ? `Encrypted room link copied (#${activeSession.roomId} — key included)`
        : `Room link copied (#${activeSession.roomId})`;
      showToast(msg, 'success');
    } catch {
      showToast(`Share URL: ${window.location.href}`, 'info', 5000);
    }
  }

  inviteBtn?.addEventListener('click', handleInviteCopy);
  roomBadgeEl?.addEventListener('click', handleInviteCopy);
  settingsCopyBtn?.addEventListener('click', handleInviteCopy);

  compileBtn?.addEventListener('click', () => runManualCompile());
  cancelCompileBtn?.addEventListener('click', handleCancelCompile);
  placeholderCompileBtn?.addEventListener('click', () => runManualCompile());

  compileTargetSelectEl?.addEventListener('change', () => {
    const session = activeSession;
    if (!session) return;
    session.compileTarget = compileTargetSelectEl.value || DEFAULT_MAIN_FILE;
    updatePdfToolbar(session);
  });

  pdfPrevBtn?.addEventListener('click', () => {
    const session = activeSession;
    if (!session || !session.pdfUrl) return;
    const next = Math.max(1, (session.pdfPage || 1) - 1);
    if (next === session.pdfPage) return;
    session.pdfPage = next;
    applyPdfFrameSrc(session, { forceReload: true });
    updatePdfToolbar(session);
  });

  pdfPageInputEl?.addEventListener('focus', () => {
    pdfPageInputEl.select();
  });

  pdfPageInputEl?.addEventListener('change', () => {
    commitPdfPageInput({ reloadFrame: true });
  });

  pdfPageInputEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitPdfPageInput({ reloadFrame: true });
      pdfPageInputEl.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (activeSession) {
        pdfPageInputEl.value = String(activeSession.pdfPage || 1);
      }
      pdfPageInputEl.blur();
    }
  });

  pdfNextBtn?.addEventListener('click', () => {
    const session = activeSession;
    if (!session || !session.pdfUrl) return;
    const maxPage =
      typeof session.pdfPageCount === 'number' && session.pdfPageCount > 0
        ? session.pdfPageCount
        : (session.pdfPage || 1) + 1;
    const next = Math.min(maxPage, (session.pdfPage || 1) + 1);
    if (next === session.pdfPage) return;
    session.pdfPage = next;
    applyPdfFrameSrc(session, { forceReload: true });
    updatePdfToolbar(session);
  });

  pdfZoomSelectEl?.addEventListener('change', () => {
    const session = activeSession;
    if (!session) return;
    session.pdfZoom = pdfZoomSelectEl.value || 'auto';
    if (session.pdfUrl) {
      applyPdfFrameSrc(session, { forceReload: true });
    }
  });

  synctexBackwardBtn?.addEventListener('click', handleBackwardSync);

  function triggerPdfDownload() {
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
  }

  function triggerPdfOpenTab() {
    const session = activeSession;
    if (!session) return;
    const url = session.pdfUrl || compiler.getLastPdfUrl();
    if (url) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  downloadPdfBtn?.addEventListener('click', triggerPdfDownload);
  mobileDownloadPdfBtn?.addEventListener('click', triggerPdfDownload);
  openPdfBtn?.addEventListener('click', triggerPdfOpenTab);
  mobileOpenPdfBtn?.addEventListener('click', triggerPdfOpenTab);

  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    if (!activeSession) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      runManualCompile();
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      handleLocalSave();
    } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'j') {
      e.preventDefault();
      handleForwardSync();
    }
  });

  exportBtn?.addEventListener('click', async () => {
    const session = activeSession;
    if (!session) return;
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
