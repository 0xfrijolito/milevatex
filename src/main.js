import { EditorState, Prec } from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  rectangularSelection,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import {
  HighlightStyle,
  syntaxHighlighting,
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
} from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { latex } from 'codemirror-lang-latex';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import {
  initCollaboration,
  generateRoomId,
  parseRoomIdFromHash,
  normalizeRoomInput,
  parseSignalingUrls,
  DEFAULT_MAIN_FILE,
  MAX_BINARY_FILE_BYTES,
  SOLARIZED_PEER_COLORS,
} from './collaboration.js';
import { createCompilerBridge } from './compiler-bridge.js';
import { exportProjectZip } from './exporter.js';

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

const TEXT_EXTENSIONS = new Set([
  '.tex',
  '.bib',
  '.sty',
  '.cls',
  '.bst',
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.xml',
  '.yaml',
  '.yml',
  '.cfg',
  '.def',
  '.dtx',
  '.ins',
]);

const LATEX_EXTENSIONS = new Set(['.tex', '.sty', '.cls', '.bib', '.dtx', '.ins']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp']);

/**
 * Custom Solarized Light syntax highlighting (SPEC.md Section 6.D.3):
 * - Comments: #93a1a1
 * - Keywords/commands (\begin, \section): #859900
 * - Math/braces: #268bd2
 * - Strings: #2aa198
 */
const solarizedLightHighlight = HighlightStyle.define([
  { tag: tags.comment, color: '#93a1a1', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.definitionKeyword], color: '#859900', fontWeight: '600' },
  { tag: tags.heading, color: '#859900', fontWeight: '700' },
  {
    tag: [tags.bracket, tags.processingInstruction, tags.operator, tags.variableName],
    color: '#268bd2',
  },
  { tag: tags.string, color: '#2aa198' },
  { tag: tags.className, color: '#cb4b16', fontWeight: '600' },
  { tag: [tags.labelName, tags.quote], color: '#6c71c4' },
  { tag: tags.number, color: '#d33682' },
  { tag: tags.meta, color: '#586e75' },
  { tag: tags.strong, color: '#073642', fontWeight: '700' },
  { tag: tags.emphasis, color: '#073642', fontStyle: 'italic' },
  { tag: tags.monospace, color: '#2aa198' },
  { tag: tags.invalid, color: '#dc322f', textDecoration: 'underline' },
  { tag: tags.content, color: '#073642' },
]);

const solarizedLightEditorTheme = EditorView.theme({
  '&': {
    backgroundColor: '#fdf6e3',
    color: '#073642',
  },
  '.cm-content': {
    caretColor: '#073642',
    padding: '10px 0',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: '#073642',
    borderLeftWidth: '2px',
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: '#eee8d5',
  },
  '.cm-matchingBracket, .cm-nonmatchingBracket': {
    backgroundColor: '#e4decb',
    outline: '1px solid #268bd2',
  },
});

function getFileExtension(name) {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx).toLowerCase() : '';
}

function isTextUpload(file) {
  const ext = getFileExtension(file.name);
  if (TEXT_EXTENSIONS.has(ext)) return true;
  if (file.type && (file.type.startsWith('text/') || file.type === 'application/json')) return true;
  return false;
}

function isImageFile(name, mimeType = '') {
  if (mimeType && mimeType.startsWith('image/')) return true;
  return IMAGE_EXTENSIONS.has(getFileExtension(name));
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  const ok = document.execCommand('copy');
  textarea.remove();
  if (!ok) {
    throw new Error('Clipboard write failed');
  }
}

function bootstrap() {
  // --- Frontpage & Shell DOM References ---
  const frontpageEl = document.getElementById('frontpage');
  const appShellEl = document.getElementById('app');
  const createRoomBtn = document.getElementById('btn-create-room');
  const headerCreateRoomBtn = document.getElementById('btn-header-create-room');
  const joinRoomForm = document.getElementById('join-room-form');
  const joinRoomInput = document.getElementById('join-room-input');
  const joinRoomErrorEl = document.getElementById('join-room-error');
  const frontpageSwStatusEl = document.getElementById('frontpage-sw-status');

  // --- Editor DOM References ---
  const brandHomeBtn = document.getElementById('btn-brand-home');
  const workspaceEl = document.getElementById('workspace');
  const roomBadgeEl = document.getElementById('room-badge');
  const peersStatusDotEl = document.getElementById('peers-status-dot');
  const peersAvatarsEl = document.getElementById('peers-avatars');
  const compileBtn = document.getElementById('btn-compile');
  const placeholderCompileBtn = document.getElementById('btn-placeholder-compile');
  const inviteBtn = document.getElementById('btn-invite');
  const exportBtn = document.getElementById('btn-export');

  const activityFilesBtn = document.getElementById('activity-files');
  const activityRoomBtn = document.getElementById('activity-room');
  const sidebarEl = document.getElementById('explorer-sidebar');
  const sidebarPanelFiles = document.getElementById('sidebar-panel-files');
  const sidebarPanelRoom = document.getElementById('sidebar-panel-room');

  const newFileBtn = document.getElementById('btn-new-file');
  const uploadFileBtn = document.getElementById('btn-upload-file');
  const fileUploadInput = document.getElementById('file-upload-input');
  const newFileForm = document.getElementById('new-file-form');
  const newFileInput = document.getElementById('new-file-input');
  const cancelNewFileBtn = document.getElementById('btn-cancel-new-file');
  const fileCountBadgeEl = document.getElementById('file-count-badge');
  const fileListEl = document.getElementById('file-list');

  const settingsRoomIdEl = document.getElementById('settings-room-id');
  const settingsCopyBtn = document.getElementById('btn-settings-copy');
  const userNameInput = document.getElementById('input-user-name');
  const colorSwatchesEl = document.getElementById('color-swatches');
  const borderWeightControlsEl = document.getElementById('border-weight-controls');
  const settingsCacheInfoEl = document.getElementById('settings-cache-info');
  const refreshCacheBtn = document.getElementById('btn-refresh-cache');
  const clearCacheBtn = document.getElementById('btn-clear-cache');

  const editorTabsEl = document.getElementById('editor-tabs');
  const editorMainHost = document.getElementById('editor-main-host');
  const editorAuxHost = document.getElementById('editor-aux-host');
  const editorBinaryHost = document.getElementById('editor-binary-host');

  const outputDrawerEl = document.getElementById('output-drawer');
  const outputDrawerHeaderEl = document.getElementById('output-drawer-header');
  const outputDrawerBodyEl = document.getElementById('output-drawer-body');
  const drawerChevronEl = document.getElementById('drawer-chevron');
  const drawerBadgeEl = document.getElementById('drawer-badge');
  const drawerSummaryEl = document.getElementById('drawer-summary');
  const drawerTabProblemsBtn = document.getElementById('drawer-tab-problems');
  const drawerTabLogBtn = document.getElementById('drawer-tab-log');
  const diagnosticsListEl = document.getElementById('diagnostics-list');
  const rawLogOutputEl = document.getElementById('raw-log-output');

  const pdfPlaceholderEl = document.getElementById('pdf-placeholder');
  const pdfFrameEl = document.getElementById('pdf-preview');

  const statusP2pEl = document.getElementById('status-p2p');
  const statusWasmEl = document.getElementById('status-wasm');
  const statusActiveFileEl = document.getElementById('status-active-file');
  const statusCursorEl = document.getElementById('status-cursor');
  const toastContainerEl = document.getElementById('toast-container');

  // --- Persistent App-Level State (reused across Frontpage <-> Room transitions) ---
  let activeSidebarPanel = 'files'; // 'files' | 'room'
  let sidebarCollapsed = false;
  let drawerExpanded = false;
  let drawerMode = 'problems'; // 'problems' | 'log'
  let swCachedCount = 0;
  let swCoreCached = false;
  let wasmStage = 'idle';
  let wasmCachedFlag = false;
  let wasmStageMessage = '';

  /**
   * Active collaborative room session, or `null` when viewing the Frontpage.
   * @type {{
   *   roomId: string,
   *   collab: import('./collaboration.js').CollaborationHandle,
   *   mainEditorView: EditorView,
   *   auxEditorView: EditorView | null,
   *   auxSyncTimer: ReturnType<typeof setTimeout> | null,
   *   lastAuxWritten: { file: string | null, content: string | null },
   *   binaryPreviewUrl: string | null,
   *   openTabs: string[],
   *   activeFile: string,
   *   renamingFile: string | null,
   *   pdfBytes: Uint8Array | null,
   *   unsubFiles: (() => void) | null,
   *   unsubPeers: (() => void) | null,
   *   unsubConnection: (() => void) | null,
   * } | null}
   */
  let activeSession = null;

  // --- Toast Helper ---
  function showToast(message, variant = 'info', durationMs = 3200) {
    if (!toastContainerEl) return;
    const toast = document.createElement('div');
    toast.className = `toast toast--${variant}`;
    toast.textContent = message;
    toastContainerEl.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, durationMs);
  }

  // --- Frontpage Validation Helpers ---
  function setJoinError(message) {
    if (joinRoomErrorEl) {
      joinRoomErrorEl.textContent = message;
      joinRoomErrorEl.hidden = !message;
    }
    if (joinRoomInput) {
      joinRoomInput.classList.toggle('is-invalid', Boolean(message));
      joinRoomInput.setAttribute('aria-invalid', message ? 'true' : 'false');
    }
  }

  function clearJoinError() {
    setJoinError('');
  }

  // --- Service Worker Registration & Cache Query ---
  function updateFrontpageCacheLabel(text) {
    if (frontpageSwStatusEl) {
      frontpageSwStatusEl.textContent = `WASM Cache: ${text}`;
    }
  }

  async function queryServiceWorkerCache() {
    if (!('serviceWorker' in navigator)) {
      if (settingsCacheInfoEl) settingsCacheInfoEl.textContent = 'Service Worker unavailable';
      updateFrontpageCacheLabel('Unavailable');
      return { cachedCount: 0, cachedUrls: [] };
    }
    try {
      const reg = await navigator.serviceWorker.ready;
      const target = navigator.serviceWorker.controller || reg.active;
      if (!target) {
        if (settingsCacheInfoEl) settingsCacheInfoEl.textContent = 'SW registered (reload to activate)';
        updateFrontpageCacheLabel('Activating');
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
      const activeWasmBaseHref = new URL(CONFIGURED_WASM_BASE_URL, window.location.href).href;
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
      updateFrontpageCacheLabel(
        swCoreCached
          ? `Ready (${swCachedCount} asset${swCachedCount === 1 ? '' : 's'})`
          : swCachedCount > 0
          ? `Partial (${swCachedCount}/5 assets)`
          : 'Downloads on first build'
      );
      renderWasmStatus();
      return status;
    } catch {
      if (settingsCacheInfoEl) settingsCacheInfoEl.textContent = 'Cache status unavailable';
      updateFrontpageCacheLabel('Idle');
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
      wasmCachedFlag = false;
      await queryServiceWorkerCache();
      showToast('WASM cache cleared.', 'info');
    } catch {
      showToast('Failed to clear WASM cache.', 'error');
    }
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('/sw.js')
      .then(() => queryServiceWorkerCache())
      .catch(() => {
        if (settingsCacheInfoEl) settingsCacheInfoEl.textContent = 'SW registration skipped';
        updateFrontpageCacheLabel('Not active');
      });
  } else {
    updateFrontpageCacheLabel('Unavailable');
  }

  // --- Shared Compiler Bridge (reused cleanly across room switches; lazy init on first room entry) ---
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
        queryServiceWorkerCache();
      }
    },
  });

  function ensureCompilerWarm() {
    // Idempotent: reuses the existing worker if already ready or warming up; never triggers compile
    compiler.init().catch(() => {});
  }

  // --- Status Bar Renderers ---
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
    if (statusP2pEl) {
      const stateWord =
        status.state === 'connected'
          ? 'Connected'
          : status.state === 'disconnected'
          ? 'Disconnected'
          : 'Connecting';
      const peerWord = status.peerCount === 1 ? 'peer' : 'peers';
      statusP2pEl.textContent = `P2P: ${stateWord} (${status.peerCount} ${peerWord})`;
    }
    if (peersStatusDotEl) {
      peersStatusDotEl.className = 'status-dot';
      if (status.state === 'connected') {
        peersStatusDotEl.classList.add('status-dot--online');
        peersStatusDotEl.title = 'P2P Connected';
      } else if (status.state === 'disconnected') {
        peersStatusDotEl.classList.add('status-dot--offline');
        peersStatusDotEl.title = 'P2P Disconnected';
      } else {
        peersStatusDotEl.classList.add('status-dot--syncing');
        peersStatusDotEl.title = 'P2P Syncing';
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

  function updateCursorStatus(view) {
    if (!statusCursorEl || !view) return;
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    const col = head - line.from + 1;
    statusCursorEl.textContent = `Ln ${line.number}, Col ${col}`;
  }

  function resetCompileButtons() {
    if (compileBtn) {
      compileBtn.disabled = false;
      compileBtn.classList.remove('is-compiling');
      compileBtn.textContent = 'COMPILE (Ctrl+Enter)';
    }
    if (placeholderCompileBtn) {
      placeholderCompileBtn.disabled = false;
      placeholderCompileBtn.textContent = 'COMPILE NOW';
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
  }

  function resetOutputDrawer() {
    setDrawerExpanded(false);
    setDrawerMode('problems');
    setDrawerSummary('idle', 'IDLE', 'Ready — Press Ctrl+Enter or click COMPILE');
    if (diagnosticsListEl) diagnosticsListEl.textContent = '';
    if (rawLogOutputEl) rawLogOutputEl.textContent = '';
  }

  // --- Manual Compile Trigger (STRICTLY MANUAL — NEVER on onChange or WebRTC) ---
  async function runManualCompile() {
    const session = activeSession;
    if (!session || compiler.isCompiling()) return;

    // Flush any pending debounced edit in an auxiliary text file before snapshotting
    flushAuxEditorSave(session);

    if (compileBtn) {
      compileBtn.disabled = true;
      compileBtn.classList.add('is-compiling');
      compileBtn.textContent = 'COMPILING...';
    }
    if (placeholderCompileBtn) {
      placeholderCompileBtn.disabled = true;
      placeholderCompileBtn.textContent = 'COMPILING...';
    }

    setDrawerSummary('warn', 'BUILD', 'Compiling main.tex in Web Worker...');

    try {
      const snapshot = session.collab.getSnapshot();
      const result = await compiler.compile(snapshot, { mainFile: DEFAULT_MAIN_FILE });

      // Ignore result if user navigated away or switched rooms mid-compile
      if (activeSession !== session) return;

      renderCompileDiagnostics(result);

      if (result.ok && result.pdfUrl) {
        session.pdfBytes = result.pdfBytes || compiler.getLastPdfBytes();
        if (pdfPlaceholderEl) pdfPlaceholderEl.hidden = true;
        if (pdfFrameEl) {
          pdfFrameEl.hidden = false;
          pdfFrameEl.src = result.pdfUrl;
        }
        const warnCount = result.diagnostics.filter((d) => d.severity === 'warning').length;
        const duration = Math.round(result.durationMs || 0);
        setDrawerSummary(
          warnCount > 0 ? 'warn' : 'ok',
          'OK',
          `main.pdf built in ${duration}ms (0 errors, ${warnCount} warning${warnCount === 1 ? '' : 's'})`
        );
      } else {
        const errCount = result.diagnostics.filter((d) => d.severity === 'error').length;
        const warnCount = result.diagnostics.filter((d) => d.severity === 'warning').length;
        const duration = Math.round(result.durationMs || 0);
        setDrawerSummary(
          'error',
          'ERR',
          `Build failed in ${duration}ms (${errCount || 1} error${errCount === 1 ? '' : 's'}, ${warnCount} warning${warnCount === 1 ? '' : 's'})`
        );
        setDrawerExpanded(true);
      }
    } catch (err) {
      if (activeSession !== session) return;
      const msg = err instanceof Error ? err.message : String(err);
      setDrawerSummary('error', 'ERR', `Compiler error: ${msg}`);
      renderCompileDiagnostics({
        ok: false,
        log: msg,
        diagnostics: [{ severity: 'error', file: DEFAULT_MAIN_FILE, line: null, message: msg }],
      });
      setDrawerExpanded(true);
      showToast(`Compile failed: ${msg}`, 'error');
    } finally {
      if (!compiler.isCompiling()) {
        resetCompileButtons();
      }
    }
  }

  // --- Shared CodeMirror 6 Extensions ---
  const compileShortcutKeymap = Prec.highest(
    keymap.of([
      {
        key: 'Mod-Enter',
        run: () => {
          runManualCompile();
          return true;
        },
      },
    ])
  );

  function buildBaseEditorExtensions(useLatexMode, onSelectionChange) {
    const exts = [
      compileShortcutKeymap,
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      foldGutter(),
      drawSelection(),
      rectangularSelection(),
      indentOnInput(),
      bracketMatching(),
      EditorView.lineWrapping,
      solarizedLightEditorTheme,
      syntaxHighlighting(solarizedLightHighlight),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet || update.docChanged) {
          onSelectionChange(update.view);
        }
      }),
    ];
    if (useLatexMode) {
      exts.push(
        latex({
          enableLinting: false,
          enableTooltips: false,
          enableAutocomplete: true,
          autoCloseTags: true,
          autoCloseBrackets: true,
        })
      );
    }
    return exts;
  }

  // --- Auxiliary Text Editor & Binary Preview Management ---
  function flushAuxEditorSave(session = activeSession) {
    if (!session) return;
    if (session.auxSyncTimer !== null) {
      clearTimeout(session.auxSyncTimer);
      session.auxSyncTimer = null;
    }
    if (!session.auxEditorView || session.activeFile === DEFAULT_MAIN_FILE) return;
    const entry = session.collab.getFile(session.activeFile);
    if (!entry || entry.type !== 'text') return;
    const currentText = session.auxEditorView.state.doc.toString();
    if (currentText !== entry.content) {
      session.lastAuxWritten = { file: session.activeFile, content: currentText };
      session.collab.setFile(session.activeFile, {
        type: 'text',
        content: currentText,
        mimeType: entry.mimeType || 'text/plain',
      });
    }
  }

  function destroyAuxEditor(session = activeSession) {
    if (!session) return;
    flushAuxEditorSave(session);
    if (session.auxEditorView) {
      session.auxEditorView.destroy();
      session.auxEditorView = null;
    }
    if (editorAuxHost) editorAuxHost.textContent = '';
    session.lastAuxWritten = { file: null, content: null };
  }

  function revokeBinaryPreviewUrl(session = activeSession) {
    if (!session) return;
    if (session.binaryPreviewUrl) {
      URL.revokeObjectURL(session.binaryPreviewUrl);
      session.binaryPreviewUrl = null;
    }
  }

  function mountAuxTextEditor(session, filename, entry) {
    destroyAuxEditor(session);
    const useLatex = LATEX_EXTENSIONS.has(getFileExtension(filename));
    const initialContent = String(entry.content ?? '');
    session.lastAuxWritten = { file: filename, content: initialContent };

    session.auxEditorView = new EditorView({
      state: EditorState.create({
        doc: initialContent,
        extensions: [
          ...buildBaseEditorExtensions(useLatex, (view) => {
            if (activeSession === session && session.activeFile === filename) {
              updateCursorStatus(view);
            }
          }),
          history(),
          keymap.of([...historyKeymap, ...foldKeymap, ...defaultKeymap, indentWithTab]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || activeSession !== session) return;
            const nextContent = update.state.doc.toString();
            if (
              nextContent === session.lastAuxWritten.content &&
              session.lastAuxWritten.file === filename
            ) {
              return;
            }
            if (session.auxSyncTimer !== null) clearTimeout(session.auxSyncTimer);
            session.auxSyncTimer = setTimeout(() => {
              session.auxSyncTimer = null;
              if (activeSession !== session) return;
              const existing = session.collab.getFile(filename);
              if (!existing || existing.type !== 'text') return;
              session.lastAuxWritten = { file: filename, content: nextContent };
              session.collab.setFile(filename, {
                type: 'text',
                content: nextContent,
                mimeType: existing.mimeType || 'text/plain',
              });
            }, 140);
          }),
        ],
      }),
      parent: editorAuxHost,
    });
    updateCursorStatus(session.auxEditorView);
  }

  function renderBinaryPreview(session, filename, entry) {
    revokeBinaryPreviewUrl(session);
    if (!editorBinaryHost) return;
    editorBinaryHost.textContent = '';

    const bytes = entry.content instanceof Uint8Array ? entry.content : new Uint8Array(0);
    const mimeType = entry.mimeType || 'application/octet-stream';
    const blob = new Blob([bytes], { type: mimeType });
    session.binaryPreviewUrl = URL.createObjectURL(blob);

    const card = document.createElement('div');
    card.className = 'binary-card';

    if (isImageFile(filename, mimeType)) {
      const img = document.createElement('img');
      img.className = 'binary-image';
      img.src = session.binaryPreviewUrl;
      img.alt = filename;
      card.appendChild(img);
    }

    const meta = document.createElement('div');
    meta.className = 'binary-meta';

    const nameTag = document.createElement('span');
    nameTag.className = 'binary-tag';
    nameTag.textContent = filename;

    const sizeTag = document.createElement('span');
    sizeTag.className = 'binary-tag';
    sizeTag.textContent = formatBytes(bytes.byteLength);

    const mimeTag = document.createElement('span');
    mimeTag.className = 'binary-tag';
    mimeTag.textContent = mimeType;

    meta.append(nameTag, sizeTag, mimeTag);
    card.appendChild(meta);

    const dlBtn = document.createElement('a');
    dlBtn.className = 'btn btn-export';
    dlBtn.href = session.binaryPreviewUrl;
    dlBtn.download = filename.split('/').pop() || filename;
    dlBtn.textContent = 'DOWNLOAD ASSET';
    dlBtn.style.textDecoration = 'none';
    card.appendChild(dlBtn);

    editorBinaryHost.appendChild(card);

    if (statusCursorEl) {
      statusCursorEl.textContent = `Binary (${formatBytes(bytes.byteLength)})`;
    }
  }

  function openFile(filename) {
    const session = activeSession;
    if (!session) return;

    if (filename !== DEFAULT_MAIN_FILE && !session.collab.getFile(filename)) {
      filename = DEFAULT_MAIN_FILE;
    }

    if (session.activeFile !== filename) {
      flushAuxEditorSave(session);
    }

    if (!session.openTabs.includes(filename)) {
      session.openTabs.push(filename);
    }
    session.activeFile = filename;

    if (statusActiveFileEl) {
      statusActiveFileEl.textContent = session.activeFile;
    }

    if (session.activeFile === DEFAULT_MAIN_FILE) {
      destroyAuxEditor(session);
      revokeBinaryPreviewUrl(session);
      if (editorMainHost) editorMainHost.hidden = false;
      if (editorAuxHost) editorAuxHost.hidden = true;
      if (editorBinaryHost) editorBinaryHost.hidden = true;
      updateCursorStatus(session.mainEditorView);
    } else {
      const entry = session.collab.getFile(session.activeFile);
      if (editorMainHost) editorMainHost.hidden = true;
      if (entry && entry.type === 'binary') {
        destroyAuxEditor(session);
        if (editorAuxHost) editorAuxHost.hidden = true;
        if (editorBinaryHost) editorBinaryHost.hidden = false;
        renderBinaryPreview(session, session.activeFile, entry);
      } else if (entry) {
        revokeBinaryPreviewUrl(session);
        if (editorBinaryHost) editorBinaryHost.hidden = true;
        if (editorAuxHost) editorAuxHost.hidden = false;
        mountAuxTextEditor(session, session.activeFile, entry);
      }
    }

    renderTabs();
    renderFileList(session.collab.listFiles());
  }

  function closeTab(filename) {
    const session = activeSession;
    if (!session || filename === DEFAULT_MAIN_FILE) return;
    const idx = session.openTabs.indexOf(filename);
    if (idx === -1) return;
    session.openTabs.splice(idx, 1);
    if (session.activeFile === filename) {
      const next = session.openTabs[Math.max(0, idx - 1)] || DEFAULT_MAIN_FILE;
      openFile(next);
    } else {
      renderTabs();
    }
  }

  function jumpToLine(filename, lineNumber) {
    const session = activeSession;
    if (!session) return;
    const targetFile =
      filename && (filename === DEFAULT_MAIN_FILE || session.collab.getFile(filename))
        ? filename
        : DEFAULT_MAIN_FILE;
    openFile(targetFile);

    const view = targetFile === DEFAULT_MAIN_FILE ? session.mainEditorView : session.auxEditorView;
    if (!view || !lineNumber || lineNumber < 1) return;

    const clamped = Math.min(Math.max(1, lineNumber), view.state.doc.lines);
    const lineInfo = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: 'center' }),
    });
    view.focus();
  }

  // --- Tabs Renderer ---
  function renderTabs() {
    if (!editorTabsEl) return;
    editorTabsEl.textContent = '';
    const session = activeSession;
    if (!session) return;

    for (const tabName of session.openTabs) {
      const tab = document.createElement('div');
      tab.className = `editor-tab${tabName === session.activeFile ? ' is-active' : ''}`;
      tab.role = 'tab';
      tab.setAttribute('aria-selected', String(tabName === session.activeFile));
      tab.addEventListener('click', () => openFile(tabName));

      const label = document.createElement('span');
      label.textContent = tabName;
      tab.appendChild(label);

      if (tabName !== DEFAULT_MAIN_FILE) {
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'editor-tab-close';
        closeBtn.title = `Close ${tabName}`;
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          closeTab(tabName);
        });
        tab.appendChild(closeBtn);
      }

      editorTabsEl.appendChild(tab);
    }
  }

  // --- Explorer File Tree Renderer ---
  function renderFileList(files) {
    if (!fileListEl) return;
    fileListEl.textContent = '';
    const session = activeSession;
    if (!session) return;

    const allFiles = [
      { name: DEFAULT_MAIN_FILE, type: 'text', isMain: true, size: session.collab.mainText.length },
      ...files.map((f) => ({ ...f, isMain: false })),
    ];

    if (fileCountBadgeEl) {
      fileCountBadgeEl.textContent = String(allFiles.length);
    }

    for (const file of allFiles) {
      const li = document.createElement('li');
      li.className = `file-row${file.name === session.activeFile ? ' is-active' : ''}`;
      li.role = 'option';
      li.setAttribute('aria-selected', String(file.name === session.activeFile));

      const mainWrap = document.createElement('div');
      mainWrap.className = 'file-row-main';

      const sigil = document.createElement('span');
      if (file.type === 'binary') {
        sigil.className = 'file-sigil file-sigil--binary';
        sigil.textContent = '@';
      } else if (file.name.endsWith('.tex')) {
        sigil.className = 'file-sigil file-sigil--tex';
        sigil.textContent = '#';
      } else {
        sigil.className = 'file-sigil file-sigil--text';
        sigil.textContent = '#';
      }
      mainWrap.appendChild(sigil);

      if (!file.isMain && session.renamingFile === file.name) {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'file-rename-input';
        input.value = file.name;
        input.addEventListener('click', (e) => e.stopPropagation());
        const commitRename = () => {
          if (activeSession !== session) return;
          const nextName = input.value.trim();
          session.renamingFile = null;
          if (nextName && nextName !== file.name) {
            try {
              const wasActive = session.activeFile === file.name;
              const tabIdx = session.openTabs.indexOf(file.name);
              session.collab.renameFile(file.name, nextName);
              if (tabIdx !== -1) session.openTabs[tabIdx] = nextName;
              if (wasActive) {
                session.activeFile = nextName;
                openFile(nextName);
              } else {
                renderTabs();
                renderFileList(session.collab.listFiles());
              }
              showToast(`Renamed to ${nextName}`, 'info');
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'Rename failed', 'error');
              renderFileList(session.collab.listFiles());
            }
          } else {
            renderFileList(session.collab.listFiles());
          }
        };
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitRename();
          } else if (e.key === 'Escape') {
            session.renamingFile = null;
            renderFileList(session.collab.listFiles());
          }
        });
        input.addEventListener('blur', commitRename);
        mainWrap.appendChild(input);
        queueMicrotask(() => {
          input.focus();
          input.select();
        });
      } else {
        const nameSpan = document.createElement('span');
        nameSpan.className = 'file-name';
        nameSpan.textContent = file.name;
        nameSpan.title = file.name;
        mainWrap.appendChild(nameSpan);
      }

      li.appendChild(mainWrap);

      if (file.type === 'binary' && typeof file.size === 'number') {
        const metaSpan = document.createElement('span');
        metaSpan.className = 'file-meta';
        metaSpan.textContent = formatBytes(file.size);
        li.appendChild(metaSpan);
      }

      if (!file.isMain && session.renamingFile !== file.name) {
        const actions = document.createElement('div');
        actions.className = 'file-row-actions';

        const renameBtn = document.createElement('button');
        renameBtn.type = 'button';
        renameBtn.className = 'file-action-btn';
        renameBtn.title = `Rename ${file.name}`;
        renameBtn.textContent = '✎';
        renameBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          session.renamingFile = file.name;
          renderFileList(session.collab.listFiles());
        });

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'file-action-btn file-action-btn--delete';
        deleteBtn.title = `Delete ${file.name}`;
        deleteBtn.textContent = '×';
        deleteBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          session.collab.deleteFile(file.name);
          closeTab(file.name);
          showToast(`Deleted ${file.name}`, 'info');
        });

        actions.append(renameBtn, deleteBtn);
        li.appendChild(actions);
      }

      li.addEventListener('click', () => {
        if (session.renamingFile) return;
        openFile(file.name);
      });

      fileListEl.appendChild(li);
    }
  }

  // --- Problems / Output Drawer Helpers ---
  function setDrawerExpanded(expanded) {
    drawerExpanded = Boolean(expanded);
    if (outputDrawerEl) {
      outputDrawerEl.dataset.expanded = String(drawerExpanded);
    }
    if (outputDrawerHeaderEl) {
      outputDrawerHeaderEl.setAttribute('aria-expanded', String(drawerExpanded));
    }
    if (outputDrawerBodyEl) {
      outputDrawerBodyEl.hidden = !drawerExpanded;
    }
    if (drawerChevronEl) {
      drawerChevronEl.textContent = drawerExpanded ? 'v' : '>';
    }
  }

  function setDrawerMode(mode) {
    drawerMode = mode === 'log' ? 'log' : 'problems';
    drawerTabProblemsBtn?.classList.toggle('is-active', drawerMode === 'problems');
    drawerTabLogBtn?.classList.toggle('is-active', drawerMode === 'log');
    if (diagnosticsListEl) diagnosticsListEl.hidden = drawerMode !== 'problems';
    if (rawLogOutputEl) rawLogOutputEl.hidden = drawerMode !== 'log';
  }

  function setDrawerSummary(variant, badgeText, summaryText) {
    if (drawerBadgeEl) {
      drawerBadgeEl.className = `drawer-badge drawer-badge--${variant}`;
      drawerBadgeEl.textContent = badgeText;
    }
    if (drawerSummaryEl) {
      drawerSummaryEl.textContent = summaryText;
    }
  }

  function renderCompileDiagnostics(result) {
    if (rawLogOutputEl) {
      rawLogOutputEl.textContent = result.log || '(No compiler output)';
    }
    if (!diagnosticsListEl) return;
    diagnosticsListEl.textContent = '';

    const diagnostics = Array.isArray(result.diagnostics) ? result.diagnostics : [];
    if (diagnostics.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'diagnostic-empty';
      empty.textContent = result.ok
        ? 'No errors or warnings reported by pdflatex.'
        : 'Compilation failed without structured diagnostics. Switch to RAW LOG for details.';
      diagnosticsListEl.appendChild(empty);
      return;
    }

    for (const diag of diagnostics) {
      const li = document.createElement('li');
      const hasLine = typeof diag.line === 'number' && diag.line > 0;
      li.className = `diagnostic-row${hasLine ? ' is-clickable' : ''}`;

      const sev = document.createElement('span');
      const sevType =
        diag.severity === 'error' || diag.severity === 'warning' ? diag.severity : 'info';
      sev.className = `diagnostic-severity diagnostic-severity--${sevType}`;
      sev.textContent = sevType === 'warning' ? 'WARN' : sevType === 'error' ? 'ERR' : 'INFO';

      const loc = document.createElement('span');
      loc.className = 'diagnostic-loc';
      const fileLabel = diag.file || DEFAULT_MAIN_FILE;
      loc.textContent = hasLine ? `${fileLabel}:${diag.line}` : fileLabel;

      const msg = document.createElement('span');
      msg.className = 'diagnostic-msg';
      msg.textContent = diag.message || diag.raw || '';

      li.append(sev, loc, msg);

      if (hasLine) {
        li.title = `Jump to ${fileLabel} line ${diag.line}`;
        li.addEventListener('click', () => jumpToLine(fileLabel, diag.line));
      }

      diagnosticsListEl.appendChild(li);
    }
  }

  // --- File Upload Handler (with 2MB binary enforcement) ---
  async function handleFileUploads(fileList) {
    const session = activeSession;
    if (!session || !fileList || fileList.length === 0) return;
    let addedCount = 0;

    for (const file of Array.from(fileList)) {
      if (activeSession !== session) return;

      if (file.name === DEFAULT_MAIN_FILE) {
        const text = await file.text();
        if (activeSession !== session) return;
        session.collab.ydoc.transact(() => {
          session.collab.mainText.delete(0, session.collab.mainText.length);
          session.collab.mainText.insert(0, text);
        });
        openFile(DEFAULT_MAIN_FILE);
        showToast(`Replaced ${DEFAULT_MAIN_FILE} contents`, 'info');
        continue;
      }

      try {
        if (isTextUpload(file)) {
          const text = await file.text();
          if (activeSession !== session) return;
          session.collab.setFile(file.name, {
            type: 'text',
            content: text,
            mimeType: file.type || 'text/plain',
          });
          addedCount += 1;
        } else {
          if (file.size > MAX_BINARY_FILE_BYTES) {
            showToast(
              `Skipped "${file.name}": exceeds 2MB binary limit (${formatBytes(file.size)}).`,
              'error',
              4500
            );
            continue;
          }
          const buf = await file.arrayBuffer();
          if (activeSession !== session) return;
          session.collab.setFile(file.name, {
            type: 'binary',
            content: new Uint8Array(buf),
            mimeType: file.type || 'application/octet-stream',
          });
          addedCount += 1;
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : `Failed to upload ${file.name}`, 'error', 4500);
      }
    }

    if (addedCount > 0) {
      showToast(`Added ${addedCount} file${addedCount === 1 ? '' : 's'} to project`, 'success');
    }
  }

  // --- Activity Bar & Sidebar Toggle ---
  function setSidebarState(panel) {
    if (!sidebarCollapsed && activeSidebarPanel === panel) {
      sidebarCollapsed = true;
    } else {
      sidebarCollapsed = false;
      activeSidebarPanel = panel;
    }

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

  // --- Settings Panel Controls ---
  function renderSettingsUserControls() {
    const session = activeSession;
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
        if (activeSession !== session) return;
        session.collab.setLocalUser({ color });
        renderSettingsUserControls();
      });
      colorSwatchesEl.appendChild(btn);
    }
  }

  // ============================================================================
  // ROOM SESSION LIFECYCLE & ROUTING (Frontpage <-> Collaborative Editor)
  // ============================================================================

  function unmountRoomSession() {
    const session = activeSession;
    if (!session) return;

    // Persist any unsaved debounced edits in auxiliary text editors before tearing down
    flushAuxEditorSave(session);
    activeSession = null;

    session.unsubFiles?.();
    session.unsubPeers?.();
    session.unsubConnection?.();

    if (session.auxSyncTimer !== null) {
      clearTimeout(session.auxSyncTimer);
      session.auxSyncTimer = null;
    }
    if (session.auxEditorView) {
      session.auxEditorView.destroy();
      session.auxEditorView = null;
    }
    if (session.binaryPreviewUrl) {
      URL.revokeObjectURL(session.binaryPreviewUrl);
      session.binaryPreviewUrl = null;
    }

    session.mainEditorView.destroy();
    session.collab.destroy();

    if (editorMainHost) {
      editorMainHost.textContent = '';
      editorMainHost.hidden = false;
    }
    if (editorAuxHost) {
      editorAuxHost.textContent = '';
      editorAuxHost.hidden = true;
    }
    if (editorBinaryHost) {
      editorBinaryHost.textContent = '';
      editorBinaryHost.hidden = true;
    }
    if (editorTabsEl) editorTabsEl.textContent = '';
    if (fileListEl) fileListEl.textContent = '';
    if (peersAvatarsEl) peersAvatarsEl.textContent = '';
    if (newFileForm) newFileForm.hidden = true;

    resetPdfPreview();
    resetOutputDrawer();
    if (!compiler.isCompiling()) {
      resetCompileButtons();
    }
  }

  function showFrontpage() {
    unmountRoomSession();

    if (appShellEl) appShellEl.hidden = true;
    if (frontpageEl) frontpageEl.hidden = false;
    document.body.classList.remove('view-editor');
    document.body.classList.add('view-frontpage');
    document.title = APP_DEFAULT_TITLE;
    clearJoinError();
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

    /** @type {NonNullable<typeof activeSession>} */
    const session = {
      roomId: collab.roomId,
      collab,
      mainEditorView: null,
      auxEditorView: null,
      auxSyncTimer: null,
      lastAuxWritten: { file: null, content: null },
      binaryPreviewUrl: null,
      openTabs: [DEFAULT_MAIN_FILE],
      activeFile: DEFAULT_MAIN_FILE,
      renamingFile: null,
      pdfBytes: null,
      unsubFiles: null,
      unsubPeers: null,
      unsubConnection: null,
    };

    if (editorMainHost) {
      editorMainHost.textContent = '';
      editorMainHost.hidden = false;
    }
    if (editorAuxHost) editorAuxHost.hidden = true;
    if (editorBinaryHost) editorBinaryHost.hidden = true;

    session.mainEditorView = new EditorView({
      state: EditorState.create({
        doc: collab.mainText.toString(),
        extensions: [
          ...buildBaseEditorExtensions(true, (view) => {
            if (activeSession === session && session.activeFile === DEFAULT_MAIN_FILE) {
              updateCursorStatus(view);
            }
          }),
          keymap.of([...yUndoManagerKeymap, ...foldKeymap, ...defaultKeymap, indentWithTab]),
          yCollab(collab.mainText, collab.awareness, { undoManager: collab.undoManager }),
        ],
      }),
      parent: editorMainHost,
    });

    activeSession = session;

    // Update Room ID badges
    if (roomBadgeEl) roomBadgeEl.textContent = `ROOM: #${collab.roomId}`;
    if (settingsRoomIdEl) settingsRoomIdEl.textContent = `#${collab.roomId}`;
    if (statusActiveFileEl) statusActiveFileEl.textContent = DEFAULT_MAIN_FILE;

    resetPdfPreview();
    resetOutputDrawer();
    if (!compiler.isCompiling()) {
      resetCompileButtons();
    }

    // Observe Collaborative State (filesMap, peers, connection)
    session.unsubFiles = collab.observeFiles((files) => {
      if (activeSession !== session) return;
      const existingNames = new Set([DEFAULT_MAIN_FILE, ...files.map((f) => f.name)]);

      // Remove tabs for files deleted by remote peers
      session.openTabs = session.openTabs.filter((name) => existingNames.has(name));
      if (!session.openTabs.includes(DEFAULT_MAIN_FILE)) {
        session.openTabs.unshift(DEFAULT_MAIN_FILE);
      }

      if (!existingNames.has(session.activeFile)) {
        openFile(DEFAULT_MAIN_FILE);
        return;
      }

      // Sync currently open auxiliary file if updated by a remote peer
      if (session.activeFile !== DEFAULT_MAIN_FILE) {
        const entry = collab.getFile(session.activeFile);
        if (entry && entry.type === 'text' && session.auxEditorView) {
          const remoteText = String(entry.content ?? '');
          const localText = session.auxEditorView.state.doc.toString();
          if (remoteText !== localText) {
            const cursorPos = Math.min(
              session.auxEditorView.state.selection.main.head,
              remoteText.length
            );
            session.lastAuxWritten = { file: session.activeFile, content: remoteText };
            session.auxEditorView.dispatch({
              changes: { from: 0, to: localText.length, insert: remoteText },
              selection: { anchor: cursorPos },
            });
          }
        } else if (entry && entry.type === 'binary') {
          renderBinaryPreview(session, session.activeFile, entry);
        }
      }

      renderTabs();
      renderFileList(files);
    });

    session.unsubPeers = collab.observePeers((peers) => {
      if (activeSession !== session) return;
      renderPeers(peers);
    });

    session.unsubConnection = collab.observeConnection((status) => {
      if (activeSession !== session) return;
      renderConnectionStatus(status);
    });

    // Initial Room Render
    renderSettingsUserControls();
    renderTabs();
    renderFileList(collab.listFiles());
    renderPeers(collab.getPeers());
    renderConnectionStatus(collab.getConnectionStatus());
    renderWasmStatus();
    updateCursorStatus(session.mainEditorView);

    // Lazily warm up WASM worker on first room entry (reused across subsequent room switches)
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

  // ============================================================================
  // STATIC EVENT BINDINGS (Registered Once in bootstrap)
  // ============================================================================

  // --- Frontpage Actions ---
  createRoomBtn?.addEventListener('click', navigateToCreateRoom);
  headerCreateRoomBtn?.addEventListener('click', navigateToCreateRoom);

  joinRoomInput?.addEventListener('input', () => {
    if (joinRoomErrorEl && !joinRoomErrorEl.hidden) {
      clearJoinError();
    }
  });

  joinRoomForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = joinRoomInput?.value || '';
    if (!raw.trim()) {
      setJoinError('Enter a room ID (e.g. room-a1b2c3d4) or paste a shared room URL.');
      joinRoomInput?.focus();
      return;
    }

    const normalized = normalizeRoomInput(raw);
    if (!normalized) {
      setJoinError('Invalid room ID or URL. Expected room-xxxxxxxx, #room-xxxxxxxx, or a full invite link.');
      joinRoomInput?.focus();
      return;
    }

    clearJoinError();
    if (joinRoomInput) joinRoomInput.value = '';
    navigateToExistingRoom(normalized);
  });

  // --- Brand Home Navigation (Editor Top Bar -> Frontpage) ---
  brandHomeBtn?.addEventListener('click', navigateToFrontpage);

  // --- Browser Back / Forward & Direct Hash Navigation ---
  window.addEventListener('popstate', syncViewWithLocation);
  window.addEventListener('hashchange', syncViewWithLocation);

  // --- Activity Bar & Sidebar Controls ---
  activityFilesBtn?.addEventListener('click', () => setSidebarState('files'));
  activityRoomBtn?.addEventListener('click', () => {
    setSidebarState('room');
    if (!sidebarCollapsed && activeSidebarPanel === 'room') {
      queryServiceWorkerCache();
    }
  });

  userNameInput?.addEventListener('input', () => {
    if (!activeSession) return;
    const val = userNameInput.value.trim();
    if (val) {
      activeSession.collab.setLocalUser({ name: val });
    }
  });

  borderWeightControlsEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-border]');
    if (!btn) return;
    const width = btn.dataset.border;
    document.documentElement.style.setProperty('--border-width', width);
    borderWeightControlsEl.querySelectorAll('.seg-btn').forEach((el) => {
      el.classList.toggle('is-active', el === btn);
    });
  });

  refreshCacheBtn?.addEventListener('click', () => queryServiceWorkerCache());
  clearCacheBtn?.addEventListener('click', () => clearServiceWorkerCache());

  // --- Invite / Copy URL ---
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

  // --- Compile & Global Ctrl+Enter / Cmd+Enter (only when Editor session is active) ---
  compileBtn?.addEventListener('click', runManualCompile);
  placeholderCompileBtn?.addEventListener('click', runManualCompile);

  window.addEventListener('keydown', (e) => {
    if (!activeSession) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      runManualCompile();
    }
  });

  // --- Export ZIP ---
  exportBtn?.addEventListener('click', async () => {
    const session = activeSession;
    if (!session) return;
    flushAuxEditorSave(session);
    try {
      const result = await exportProjectZip({
        filesMap: session.collab.filesMap,
        mainTex: session.collab.mainText.toString(),
        pdfBytes: session.pdfBytes,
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

  // --- New File & Upload Controls ---
  newFileBtn?.addEventListener('click', () => {
    if (!activeSession || !newFileForm) return;
    newFileForm.hidden = false;
    newFileInput.value = '';
    newFileInput.focus();
  });

  cancelNewFileBtn?.addEventListener('click', () => {
    if (newFileForm) newFileForm.hidden = true;
  });

  newFileForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const session = activeSession;
    if (!session) return;
    const rawName = newFileInput?.value.trim() || '';
    if (!rawName) return;
    try {
      if (session.collab.getFile(rawName)) {
        showToast(`"${rawName}" already exists.`, 'warn');
        return;
      }
      const starter = rawName.endsWith('.bib')
        ? '@article{example2026,\n  author  = {Author, A.},\n  title   = {Sample Reference},\n  journal = {Journal of LaTeX},\n  year    = {2026}\n}\n'
        : rawName.endsWith('.tex')
        ? `% ${rawName}\n`
        : '';
      session.collab.setFile(rawName, {
        type: 'text',
        content: starter,
        mimeType: 'text/plain',
      });
      newFileForm.hidden = true;
      openFile(rawName);
      showToast(`Created ${rawName}`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Invalid filename', 'error');
    }
  });

  uploadFileBtn?.addEventListener('click', () => {
    if (!activeSession) return;
    fileUploadInput?.click();
  });

  fileUploadInput?.addEventListener('change', async () => {
    await handleFileUploads(fileUploadInput.files);
    fileUploadInput.value = '';
  });

  // Drag & Drop onto Explorer Sidebar
  sidebarEl?.addEventListener('dragover', (e) => {
    if (!activeSession) return;
    e.preventDefault();
    sidebarEl.classList.add('is-drag-over');
  });

  sidebarEl?.addEventListener('dragleave', (e) => {
    if (!sidebarEl.contains(e.relatedTarget)) {
      sidebarEl.classList.remove('is-drag-over');
    }
  });

  sidebarEl?.addEventListener('drop', async (e) => {
    if (!activeSession) return;
    e.preventDefault();
    sidebarEl.classList.remove('is-drag-over');
    if (e.dataTransfer?.files?.length) {
      await handleFileUploads(e.dataTransfer.files);
    }
  });

  // --- Drawer Toggle & Tabs ---
  outputDrawerHeaderEl?.addEventListener('click', (e) => {
    if (e.target.closest('.drawer-mode-btn')) return;
    setDrawerExpanded(!drawerExpanded);
  });

  outputDrawerHeaderEl?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setDrawerExpanded(!drawerExpanded);
    }
  });

  drawerTabProblemsBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setDrawerMode('problems');
    if (!drawerExpanded) setDrawerExpanded(true);
  });

  drawerTabLogBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setDrawerMode('log');
    if (!drawerExpanded) setDrawerExpanded(true);
  });

  // --- Initial Route Resolution ---
  syncViewWithLocation();

  // --- Cleanup ---
  window.addEventListener('beforeunload', () => {
    unmountRoomSession();
    compiler.destroy();
  });
}

bootstrap();
