import {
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
  history,
  historyKeymap,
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

export function createEditorController({
  elements,
  getActiveSession,
  onCompileShortcut,
  onSaveShortcut,
  onFileListRefresh,
}) {
  const {
    editorTabsEl,
    editorMainHost,
    editorAuxHost,
    editorBinaryHost,
    statusActiveFileEl,
    statusCursorEl,
  } = elements;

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
          keymap.of([...yUndoManagerKeymap, ...foldKeymap, ...defaultKeymap, indentWithTab]),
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

  function flushAuxEditorSave(session = getActiveSession()) {
    if (!session) return;
    if (session.auxSyncTimer !== null) {
      clearTimeout(session.auxSyncTimer);
      session.auxSyncTimer = null;
    }
    // When bound directly to a Y.Text via yCollab, edits are already synced in real time
    if (session.auxBoundToYjs) return;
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

  function destroyAuxEditor(session = getActiveSession()) {
    if (!session) return;
    flushAuxEditorSave(session);
    if (session.auxEditorView) {
      session.auxEditorView.destroy();
      session.auxEditorView = null;
    }
    session.auxBoundToYjs = false;
    if (editorAuxHost) editorAuxHost.textContent = '';
    session.lastAuxWritten = { file: null, content: null };
  }

  function revokeBinaryPreviewUrl(session = getActiveSession()) {
    if (!session) return;
    if (session.binaryPreviewUrl) {
      URL.revokeObjectURL(session.binaryPreviewUrl);
      session.binaryPreviewUrl = null;
    }
  }

  function mountAuxTextEditor(session, filename, entry) {
    destroyAuxEditor(session);
    const useLatex = LATEX_EXTENSIONS.has(getFileExtension(filename));

    // Defensively bind to Y.Text + Y.UndoManager when available from collaboration.js
    const yText =
      typeof session.collab.getFileText === 'function'
        ? session.collab.getFileText(filename)
        : null;

    if (yText) {
      const yUndoManager =
        typeof session.collab.getFileUndoManager === 'function'
          ? session.collab.getFileUndoManager(filename)
          : undefined;
      session.auxBoundToYjs = true;
      session.auxEditorView = new EditorView({
        state: EditorState.create({
          doc: yText.toString(),
          extensions: [
            ...buildBaseEditorExtensions(useLatex, (view) => {
              if (getActiveSession() === session && session.activeFile === filename) {
                updateCursorStatus(view);
              }
            }),
            keymap.of([...yUndoManagerKeymap, ...foldKeymap, ...defaultKeymap, indentWithTab]),
            yCollab(
              yText,
              session.collab.awareness,
              yUndoManager ? { undoManager: yUndoManager } : undefined
            ),
          ],
        }),
        parent: editorAuxHost,
      });
    } else {
      // Fallback: debounced setFile sync when getFileText is not available
      const initialContent = String(entry.content ?? '');
      session.auxBoundToYjs = false;
      session.lastAuxWritten = { file: filename, content: initialContent };

      session.auxEditorView = new EditorView({
        state: EditorState.create({
          doc: initialContent,
          extensions: [
            ...buildBaseEditorExtensions(useLatex, (view) => {
              if (getActiveSession() === session && session.activeFile === filename) {
                updateCursorStatus(view);
              }
            }),
            history(),
            keymap.of([...historyKeymap, ...foldKeymap, ...defaultKeymap, indentWithTab]),
            EditorView.updateListener.of((update) => {
              if (!update.docChanged || getActiveSession() !== session) return;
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
                if (getActiveSession() !== session) return;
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
    }

    if (session.lastDiagnostics?.length) {
      applyDiagnosticsToView(session.auxEditorView, filename, session.lastDiagnostics);
    }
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

  function renderTabs() {
    if (!editorTabsEl) return;
    editorTabsEl.textContent = '';
    const session = getActiveSession();
    if (!session) return;

    for (const tabName of session.openTabs) {
      const tab = document.createElement('div');
      tab.className = `editor-tab${tabName === session.activeFile ? ' is-active' : ''}`;
      tab.role = 'tab';
      tab.tabIndex = 0;
      tab.setAttribute('aria-selected', String(tabName === session.activeFile));
      tab.addEventListener('click', () => openFile(tabName));
      tab.addEventListener('keydown', (e) => {
        if (e.target !== tab) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openFile(tabName);
        }
      });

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

  function openFile(filename) {
    const session = getActiveSession();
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

  function syncRemoteAuxFile(session, entry) {
    if (!session || session.activeFile === DEFAULT_MAIN_FILE || !entry) return;
    if (entry.type === 'text' && session.auxEditorView) {
      // Skip manual text replacement if already bound to Y.Text via yCollab
      if (session.auxBoundToYjs) return;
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
    } else if (entry.type === 'binary') {
      renderBinaryPreview(session, session.activeFile, entry);
    }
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
    updateCursorStatus,
    applyDiagnostics,
    syncRemoteAuxFile,
    cleanupDom,
  };
}
