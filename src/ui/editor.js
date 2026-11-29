import {
  Compartment,
  EditorState,
  Prec,
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  GutterMarker,
  drawSelection,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import {
  defaultKeymap,
  indentWithTab,
} from '@codemirror/commands';
import {
  HighlightStyle,
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import {
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
} from '@codemirror/search';
import { tags } from '@lezer/highlight';
import { latex } from 'codemirror-lang-latex';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { DEFAULT_MAIN_FILE } from '../collaboration.js';
import {
  LATEX_EXTENSIONS,
  formatBytes,
  getFileExtension,
  isImageFile,
} from './utils.js';

/**
 * Custom Solarized Light syntax highlighting:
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

/**
 * Official Solarized Dark syntax highlighting:
 * - Comments: #586e75 (Base01)
 * - Keywords/headings: #859900 (Green)
 * - Math/braces: #268bd2 (Blue)
 * - Strings: #2aa198 (Cyan)
 */
const solarizedDarkHighlight = HighlightStyle.define([
  { tag: tags.comment, color: '#586e75', fontStyle: 'italic' },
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
  { tag: tags.meta, color: '#93a1a1' },
  { tag: tags.strong, color: '#eee8d5', fontWeight: '700' },
  { tag: tags.emphasis, color: '#eee8d5', fontStyle: 'italic' },
  { tag: tags.monospace, color: '#2aa198' },
  { tag: tags.invalid, color: '#dc322f', textDecoration: 'underline' },
  { tag: tags.content, color: '#839496' },
]);

const solarizedDarkEditorTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: '#002b36',
      color: '#839496',
    },
    '.cm-content': {
      caretColor: '#93a1a1',
      padding: '10px 0',
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: '#93a1a1',
      borderLeftWidth: '2px',
    },
    '.cm-gutters': {
      backgroundColor: '#073642',
      color: '#586e75',
    },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: '#073642',
    },
    '.cm-matchingBracket, .cm-nonmatchingBracket': {
      backgroundColor: '#0d3f4d',
      outline: '1px solid #268bd2',
    },
  },
  { dark: true }
);

function getThemeExtensions(resolvedTheme) {
  if (resolvedTheme === 'dark') {
    return [solarizedDarkEditorTheme, syntaxHighlighting(solarizedDarkHighlight)];
  }
  return [solarizedLightEditorTheme, syntaxHighlighting(solarizedLightHighlight)];
}

// --- Inline Diagnostic Line Markers (Line Tint + Gutter Badges) ---

class DiagnosticGutterMarker extends GutterMarker {
  constructor(severity, tooltip) {
    super();
    this.severity = severity;
    this.tooltip = tooltip;
  }

  eq(other) {
    return (
      other instanceof DiagnosticGutterMarker &&
      other.severity === this.severity &&
      other.tooltip === this.tooltip
    );
  }

  toDOM() {
    const el = document.createElement('span');
    el.className = `cm-diag-marker cm-diag-marker--${this.severity}`;
    el.textContent = this.severity === 'error' ? '!' : 'W';
    if (this.tooltip) {
      el.title = this.tooltip;
    }
    return el;
  }
}

const setDiagnosticsEffect = StateEffect.define();

function normalizeDiagFilename(file) {
  if (!file || typeof file !== 'string') return DEFAULT_MAIN_FILE;
  return file.replace(/^\.\//, '').trim() || DEFAULT_MAIN_FILE;
}

function buildDiagnosticSets(doc, diagnostics) {
  if (!Array.isArray(diagnostics) || diagnostics.length === 0 || doc.lines === 0) {
    return {
      lineDecos: Decoration.none,
      gutterMarkers: RangeSet.empty,
    };
  }

  // Group diagnostics by line number; 'error' takes precedence over 'warning'
  /** @type {Map<number, { severity: 'error' | 'warning', messages: string[] }>} */
  const byLine = new Map();

  for (const diag of diagnostics) {
    if (!diag || typeof diag.line !== 'number' || diag.line < 1) continue;
    const sev = diag.severity === 'error' ? 'error' : diag.severity === 'warning' ? 'warning' : null;
    if (!sev) continue;

    const lineNum = Math.min(Math.max(1, Math.floor(diag.line)), doc.lines);
    const msg = diag.message || diag.raw || (sev === 'error' ? 'LaTeX error' : 'LaTeX warning');
    const existing = byLine.get(lineNum);
    if (!existing) {
      byLine.set(lineNum, { severity: sev, messages: [msg] });
    } else {
      if (sev === 'error') existing.severity = 'error';
      if (existing.messages.length < 4 && !existing.messages.includes(msg)) {
        existing.messages.push(msg);
      }
    }
  }

  const sortedLines = Array.from(byLine.keys()).sort((a, b) => a - b);
  const lineBuilder = new RangeSetBuilder();
  const gutterBuilder = new RangeSetBuilder();

  for (const lineNum of sortedLines) {
    const info = byLine.get(lineNum);
    const line = doc.line(lineNum);
    const tooltip = info.messages.join('\n');
    lineBuilder.add(
      line.from,
      line.from,
      Decoration.line({
        class: `cm-diag-line cm-diag-line--${info.severity}`,
        attributes: { title: tooltip },
      })
    );
    gutterBuilder.add(line.from, line.from, new DiagnosticGutterMarker(info.severity, tooltip));
  }

  return {
    lineDecos: lineBuilder.finish(),
    gutterMarkers: gutterBuilder.finish(),
  };
}

const diagnosticsField = StateField.define({
  create() {
    return {
      lineDecos: Decoration.none,
      gutterMarkers: RangeSet.empty,
    };
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setDiagnosticsEffect)) {
        return buildDiagnosticSets(tr.state.doc, effect.value);
      }
    }
    if (tr.docChanged) {
      return {
        lineDecos: value.lineDecos.map(tr.changes),
        gutterMarkers: value.gutterMarkers.map(tr.changes),
      };
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field, (val) => val.lineDecos),
});

const diagnosticsGutter = gutter({
  class: 'cm-diag-gutter',
  markers: (view) => view.state.field(diagnosticsField, false)?.gutterMarkers || RangeSet.empty,
  initialSpacer: () => new DiagnosticGutterMarker('warning', ''),
});

function groupRemotePeersByFile(peers) {
  /** @type {Map<string, Array<{ name: string, color: string }>>} */
  const map = new Map();
  if (!Array.isArray(peers)) return map;
  for (const peer of peers) {
    if (!peer || peer.isLocal || typeof peer.activeFile !== 'string' || !peer.activeFile) {
      continue;
    }
    const list = map.get(peer.activeFile);
    if (list) {
      list.push(peer);
    } else {
      map.set(peer.activeFile, [peer]);
    }
  }
  return map;
}

export function createEditorController({
  elements,
  getActiveSession,
  onCompileShortcut,
  onSaveShortcut,
  onFileListRefresh,
  onActiveFileChange,
  initialTheme,
}) {
  const {
    editorTabsEl,
    editorMainHost,
    editorAuxHost,
    editorBinaryHost,
    statusActiveFileEl,
    statusCursorEl,
  } = elements;

  const themeCompartment = new Compartment();

  function detectInitialTheme() {
    if (initialTheme === 'dark' || initialTheme === 'light') {
      return initialTheme;
    }
    if (typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'dark') {
      return 'dark';
    }
    return 'light';
  }

  let currentTheme = detectInitialTheme();

  function setTheme(resolvedTheme) {
    currentTheme = resolvedTheme === 'dark' ? 'dark' : 'light';
    const effect = themeCompartment.reconfigure(getThemeExtensions(currentTheme));
    const session = getActiveSession();
    if (session?.mainEditorView) {
      session.mainEditorView.dispatch({ effects: effect });
    }
    if (session?.auxEditorView) {
      session.auxEditorView.dispatch({ effects: effect });
    }
  }

  function updateCursorStatus(view) {
    if (!statusCursorEl || !view) return;
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    const col = head - line.from + 1;
    statusCursorEl.textContent = `Ln ${line.number}, Col ${col}`;
  }

  const editorShortcutsKeymap = Prec.highest(
    keymap.of([
      {
        key: 'Mod-Enter',
        run: () => {
          onCompileShortcut();
          return true;
        },
      },
      {
        key: 'Mod-s',
        run: () => {
          onSaveShortcut();
          return true;
        },
      },
      {
        key: 'Mod-h',
        run: openSearchPanel,
        preventDefault: true,
      },
    ])
  );

  function buildBaseEditorExtensions(useLatexMode, onSelectionChange) {
    const exts = [
      editorShortcutsKeymap,
      diagnosticsField,
      diagnosticsGutter,
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      foldGutter(),
      drawSelection(),
      rectangularSelection(),
      indentOnInput(),
      bracketMatching(),
      search({ top: true }),
      highlightSelectionMatches(),
      EditorView.lineWrapping,
      themeCompartment.of(getThemeExtensions(currentTheme)),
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

  function applyDiagnosticsToView(view, filename, allDiagnostics) {
    if (!view) return;
    const target = normalizeDiagFilename(filename);
    const matching = Array.isArray(allDiagnostics)
      ? allDiagnostics.filter((d) => normalizeDiagFilename(d.file) === target)
      : [];
    view.dispatch({
      effects: setDiagnosticsEffect.of(matching),
    });
  }

  function applyDiagnostics(session, diagnostics) {
    if (!session) return;
    session.lastDiagnostics = Array.isArray(diagnostics) ? diagnostics : [];
    applyDiagnosticsToView(session.mainEditorView, DEFAULT_MAIN_FILE, session.lastDiagnostics);
    if (session.auxEditorView && session.activeFile && session.activeFile !== DEFAULT_MAIN_FILE) {
      applyDiagnosticsToView(session.auxEditorView, session.activeFile, session.lastDiagnostics);
    }
  }

  function createMainEditor(session) {
    if (editorMainHost) {
      editorMainHost.textContent = '';
      editorMainHost.hidden = false;
    }
    if (editorAuxHost) editorAuxHost.hidden = true;
    if (editorBinaryHost) editorBinaryHost.hidden = true;

    const view = new EditorView({
      state: EditorState.create({
        doc: session.collab.mainText.toString(),
        extensions: [
          ...buildBaseEditorExtensions(true, (v) => {
            if (getActiveSession() === session && session.activeFile === DEFAULT_MAIN_FILE) {
              updateCursorStatus(v);
            }
          }),
          keymap.of([
            ...yUndoManagerKeymap,
            ...searchKeymap,
            ...foldKeymap,
            ...defaultKeymap,
            indentWithTab,
          ]),
          yCollab(session.collab.mainText, session.collab.awareness, {
            undoManager: session.collab.undoManager,
          }),
        ],
      }),
      parent: editorMainHost,
    });

    session.mainEditorView = view;
    return view;
  }

  // All text files bind directly to Y.Text via yCollab; kept as a no-op for API compatibility.
  function flushAuxEditorSave() {}

  function saveAuxTabState(session) {
    if (!session?.auxEditorView) return;
    const file = session.auxEditorFile;
    if (!file || file === DEFAULT_MAIN_FILE) return;
    if (!session.collab.getFile(file)) return;
    if (!(session.tabViewStates instanceof Map)) {
      session.tabViewStates = new Map();
    }
    const sel = session.auxEditorView.state.selection.main;
    const scroller = session.auxEditorView.scrollDOM;
    session.tabViewStates.set(file, {
      anchor: sel.anchor,
      head: sel.head,
      scrollTop: scroller ? scroller.scrollTop : 0,
      scrollLeft: scroller ? scroller.scrollLeft : 0,
    });
  }

  function destroyAuxEditor(session = getActiveSession()) {
    if (!session) return;
    saveAuxTabState(session);
    if (session.auxEditorView) {
      session.auxEditorView.destroy();
      session.auxEditorView = null;
    }
    session.auxEditorFile = null;
    if (editorAuxHost) editorAuxHost.textContent = '';
  }

  function revokeBinaryPreviewUrl(session = getActiveSession()) {
    if (!session) return;
    if (session.binaryPreviewUrl) {
      URL.revokeObjectURL(session.binaryPreviewUrl);
      session.binaryPreviewUrl = null;
    }
  }

  function mountAuxTextEditor(session, filename, { restoreScroll = true } = {}) {
    destroyAuxEditor(session);
    const useLatex = LATEX_EXTENSIONS.has(getFileExtension(filename));

    const yText =
      typeof session.collab.getFileText === 'function'
        ? session.collab.getFileText(filename)
        : null;
    if (!yText) return;

    const yUndoManager =
      typeof session.collab.getFileUndoManager === 'function'
        ? session.collab.getFileUndoManager(filename)
        : undefined;

    const view = new EditorView({
      state: EditorState.create({
        doc: yText.toString(),
        extensions: [
          ...buildBaseEditorExtensions(useLatex, (v) => {
            if (getActiveSession() === session && session.activeFile === filename) {
              updateCursorStatus(v);
            }
          }),
          keymap.of([
            ...yUndoManagerKeymap,
            ...searchKeymap,
            ...foldKeymap,
            ...defaultKeymap,
            indentWithTab,
          ]),
          yCollab(
            yText,
            session.collab.awareness,
            yUndoManager ? { undoManager: yUndoManager } : undefined
          ),
        ],
      }),
      parent: editorAuxHost,
    });

    session.auxEditorView = view;
    session.auxEditorFile = filename;

    if (session.lastDiagnostics?.length) {
      applyDiagnosticsToView(view, filename, session.lastDiagnostics);
    }

    const savedState =
      restoreScroll && session.tabViewStates instanceof Map
        ? session.tabViewStates.get(filename)
        : null;

    if (savedState) {
      const docLen = view.state.doc.length;
      const anchor = Math.min(Math.max(0, savedState.anchor ?? 0), docLen);
      const head = Math.min(Math.max(0, savedState.head ?? anchor), docLen);
      view.dispatch({
        selection: { anchor, head },
      });
      const targetTop = Number.isFinite(savedState.scrollTop) ? savedState.scrollTop : 0;
      const targetLeft = Number.isFinite(savedState.scrollLeft) ? savedState.scrollLeft : 0;
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (session.auxEditorView !== view || !view.scrollDOM) return;
          view.scrollDOM.scrollTop = targetTop;
          view.scrollDOM.scrollLeft = targetLeft;
        });
      } else if (view.scrollDOM) {
        view.scrollDOM.scrollTop = targetTop;
        view.scrollDOM.scrollLeft = targetLeft;
      }
    }

    updateCursorStatus(view);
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

  function renderTabs(peers = null) {
    if (!editorTabsEl) return;
    const previouslyFocusedFile =
      document.activeElement?.classList?.contains('editor-tab-btn')
        ? document.activeElement.dataset.tabFile
        : null;

    editorTabsEl.textContent = '';
    const session = getActiveSession();
    if (!session) return;

    const peerList = Array.isArray(peers) ? peers : session.collab.getPeers?.() || [];
    const peersByFile = groupRemotePeersByFile(peerList);

    for (const tabName of session.openTabs) {
      const isActive = tabName === session.activeFile;
      const tab = document.createElement('div');
      tab.className = `editor-tab${isActive ? ' is-active' : ''}`;

      const tabBtn = document.createElement('button');
      tabBtn.type = 'button';
      tabBtn.className = 'editor-tab-btn';
      tabBtn.setAttribute('role', 'tab');
      tabBtn.setAttribute('aria-selected', String(isActive));
      tabBtn.tabIndex = isActive ? 0 : -1;
      tabBtn.dataset.tabFile = tabName;
      tabBtn.addEventListener('click', () => openFile(tabName));
      tabBtn.addEventListener('keydown', (e) => {
        if (
          e.key !== 'ArrowLeft' &&
          e.key !== 'ArrowRight' &&
          e.key !== 'Home' &&
          e.key !== 'End'
        ) {
          return;
        }
        const buttons = Array.from(editorTabsEl.querySelectorAll('.editor-tab-btn'));
        if (buttons.length === 0) return;
        const idx = buttons.indexOf(tabBtn);
        if (idx === -1) return;
        e.preventDefault();
        let nextIdx = idx;
        if (e.key === 'ArrowRight') nextIdx = (idx + 1) % buttons.length;
        else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + buttons.length) % buttons.length;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = buttons.length - 1;
        buttons[nextIdx].focus();
      });

      const label = document.createElement('span');
      label.className = 'editor-tab-label';
      label.textContent = tabName;
      tabBtn.appendChild(label);

      const filePeers = peersByFile.get(tabName);
      if (filePeers && filePeers.length > 0) {
        const dotsWrap = document.createElement('span');
        dotsWrap.className = 'peer-presence-dots';
        dotsWrap.setAttribute('aria-hidden', 'true');
        for (const peer of filePeers.slice(0, 4)) {
          const dot = document.createElement('span');
          dot.className = 'peer-presence-dot';
          dot.style.backgroundColor = peer.color;
          dot.title = `${peer.name} is viewing ${tabName}`;
          dotsWrap.appendChild(dot);
        }
        tabBtn.appendChild(dotsWrap);
        tabBtn.title = `${tabName} — ${filePeers.map((p) => p.name).join(', ')}`;
      } else {
        tabBtn.title = tabName;
      }

      tab.appendChild(tabBtn);

      if (tabName !== DEFAULT_MAIN_FILE) {
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'editor-tab-close';
        closeBtn.title = `Close ${tabName}`;
        closeBtn.setAttribute('aria-label', `Close ${tabName}`);
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          closeTab(tabName);
        });
        tab.appendChild(closeBtn);
      }

      editorTabsEl.appendChild(tab);
    }

    if (previouslyFocusedFile) {
      const targetBtn = Array.from(editorTabsEl.querySelectorAll('.editor-tab-btn')).find(
        (btn) => btn.dataset.tabFile === previouslyFocusedFile
      );
      if (targetBtn) {
        targetBtn.focus();
      }
    }
  }

  function openFile(filename, { restoreScroll = true } = {}) {
    const session = getActiveSession();
    if (!session) return;

    if (filename !== DEFAULT_MAIN_FILE && !session.collab.getFile(filename)) {
      filename = DEFAULT_MAIN_FILE;
    }

    const prevActiveFile = session.activeFile;
    const prevAuxEditorFile = session.auxEditorFile;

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
        if (!session.auxEditorView || session.auxEditorFile !== session.activeFile) {
          mountAuxTextEditor(session, session.activeFile, { restoreScroll });
        } else {
          updateCursorStatus(session.auxEditorView);
        }
      }
    }

    const didChangeFile =
      prevActiveFile !== session.activeFile ||
      (session.activeFile !== DEFAULT_MAIN_FILE && prevAuxEditorFile !== session.activeFile);
    if (didChangeFile) {
      onActiveFileChange?.(session.activeFile);
    }

    renderTabs();
    onFileListRefresh(session.collab.listFiles());
  }

  function closeTab(filename) {
    const session = getActiveSession();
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
    const session = getActiveSession();
    if (!session) return;
    const normalized = normalizeDiagFilename(filename);
    const targetFile =
      normalized && (normalized === DEFAULT_MAIN_FILE || session.collab.getFile(normalized))
        ? normalized
        : DEFAULT_MAIN_FILE;
    openFile(targetFile, { restoreScroll: false });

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

  function syncRemoteAuxFile(session, entry) {
    if (!session || session.activeFile === DEFAULT_MAIN_FILE || !entry) return;
    if (entry.type === 'binary') {
      renderBinaryPreview(session, session.activeFile, entry);
    }
  }

  function insertAtCursor(text) {
    const session = getActiveSession();
    if (!session || typeof text !== 'string' || !text) return false;
    const view =
      session.activeFile === DEFAULT_MAIN_FILE ? session.mainEditorView : session.auxEditorView;
    if (!view) return false;

    const { from, to } = view.state.selection.main;
    const nextPos = from + text.length;
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: nextPos },
      effects: EditorView.scrollIntoView(nextPos, { y: 'nearest' }),
    });
    view.focus();
    updateCursorStatus(view);
    return true;
  }

  function cleanupDom() {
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
  }

  return {
    createMainEditor,
    flushAuxEditorSave,
    destroyAuxEditor,
    revokeBinaryPreviewUrl,
    renderTabs,
    openFile,
    closeTab,
    jumpToLine,
    insertAtCursor,
    updateCursorStatus,
    applyDiagnostics,
    syncRemoteAuxFile,
    setTheme,
    cleanupDom,
  };
}
