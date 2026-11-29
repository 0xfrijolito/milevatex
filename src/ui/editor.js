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
import { autocompletion } from '@codemirror/autocomplete';
import { tags } from '@lezer/highlight';
import { latex } from 'codemirror-lang-latex';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { parseBibtexEntries } from '../citations.js';
import { DEFAULT_MAIN_FILE } from '../collaboration.js';
import { extractProjectLabels } from '../latex-intel.js';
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

const PASTE_IMAGE_MIME_RE = /^image\/(?:png|jpeg|webp|gif)$/i;

function hasUnescapedPercent(text) {
  if (typeof text !== 'string' || !text.includes('%')) return false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '%') continue;
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && text[j] === '\\'; j--) {
      backslashes++;
    }
    if (backslashes % 2 === 0) return true;
  }
  return false;
}

function getCommaArgFrom(cursorPos, rawArgs) {
  const lastComma = rawArgs.lastIndexOf(',');
  const tail = lastComma >= 0 ? rawArgs.slice(lastComma + 1) : rawArgs;
  const leadingWs = tail.length - tail.trimStart().length;
  return cursorPos - (tail.length - leadingWs);
}

/**
 * Toggles LaTeX `% ` line comments across all lines touched by the active selection(s).
 * Uncomments if every non-empty selected line starts with `%`, otherwise prefixes `% `.
 *
 * @param {EditorView} view
 * @returns {boolean}
 */
export function toggleLatexComment(view) {
  if (!view?.state) return false;
  const doc = view.state.doc;
  /** @type {Set<number>} */
  const lineNumbersSet = new Set();

  for (const range of view.state.selection.ranges) {
    const startLine = doc.lineAt(range.from).number;
    let endLine = doc.lineAt(range.to).number;
    if (range.to > range.from && range.to === doc.line(endLine).from && endLine > startLine) {
      endLine -= 1;
    }
    for (let ln = startLine; ln <= endLine; ln++) {
      lineNumbersSet.add(ln);
    }
  }

  const lineNums = Array.from(lineNumbersSet).sort((a, b) => a - b);
  if (lineNums.length === 0) return false;

  const lines = lineNums.map((ln) => doc.line(ln));
  const nonEmptyLines = lines.filter((line) => line.text.trim().length > 0);
  const shouldUncomment =
    nonEmptyLines.length > 0 && nonEmptyLines.every((line) => /^\s*%/.test(line.text));

  /** @type {Array<{ from: number, to: number, insert: string }>} */
  const changes = [];
  if (shouldUncomment) {
    for (const line of lines) {
      const m = /^(\s*)%( ?)/.exec(line.text);
      if (m) {
        const start = line.from + m[1].length;
        const end = start + 1 + m[2].length;
        changes.push({ from: start, to: end, insert: '' });
      }
    }
  } else {
    for (const line of lines) {
      changes.push({ from: line.from, to: line.from, insert: '% ' });
    }
  }

  if (changes.length === 0) return false;
  view.dispatch({
    changes,
    userEvent: 'input',
  });
  return true;
}

/**
 * Creates a CodeMirror 6 `CompletionSource` providing project-aware LaTeX completions
 * for `\cite{...}`, `\ref{...}`, `\includegraphics{...}`, `\input{...}`, and `\bibliography{...}`.
 *
 * Workspace indices (`\cite`, `\ref`, figures, `.tex` inputs, `.bib` stems) are memoized
 * per collaboration handle and invalidated automatically via `ydoc` transactions so typing
 * does not re-scan or re-parse unchanged workspace files on every keystroke.
 *
 * @param {() => any} getActiveSession
 */
export function createLatexProjectCompletions(getActiveSession) {
  const citeRe =
    /\\(?:cite|citep|citet|autocite|textcite|parencite|nocite)\*?(?:\[[^\]]*\])*\{([^}]*)$/;
  const refRe = /\\(?:ref|eqref|pageref|autoref|cref|Cref|vref)\*?\s*\{([^}]*)$/;
  const graphicsRe = /\\includegraphics\*?(?:\[[^\]]*\])*\{([^}]*)$/;
  const inputRe = /\\(?:input|include)\s*\{([^}]*)$/;
  const bibRe = /\\bibliography\s*\{([^}]*)$/;

  /** @type {WeakMap<object, any>} */
  const collabCacheMap = new WeakMap();

  function getCollabCacheState(collab) {
    let state = collabCacheMap.get(collab);
    if (state) return state;

    state = {
      hasObservers: false,
      filesVersion: 0,
      bibVersion: 0,
      mainTexVersion: 0,
      auxTexVersion: 0,
      /** @type {Map<string, number>} */
      fileVersions: new Map(),
      citeCache: null,
      refCache: null,
      mainLabelsCache: null,
      auxTexNamesCache: null,
      /** @type {Map<string, { version: number, labels: Array<any> }>} */
      perFileLabels: new Map(),
      graphicsCache: null,
      inputCache: null,
      bibStemCache: null,
    };

    const ydoc = collab.ydoc;
    if (ydoc && typeof ydoc.on === 'function') {
      const bumpAllFiles = () => {
        state.filesVersion += 1;
        state.bibVersion += 1;
        state.auxTexVersion += 1;
        state.perFileLabels.clear();
        state.auxTexNamesCache = null;
      };

      const onAfterTransaction = (tr) => {
        if (!tr || !tr.changed || tr.changed.size === 0) return;

        // Fast path: editing main.tex only (most frequent keystroke path)
        if (tr.changed.size === 1 && collab.mainText && tr.changed.has(collab.mainText)) {
          state.mainTexVersion += 1;
          return;
        }

        if (collab.filesMap && tr.changed.has(collab.filesMap)) {
          bumpAllFiles();
        }

        if (collab.mainText && tr.changed.has(collab.mainText)) {
          state.mainTexVersion += 1;
        }

        if (ydoc.share && typeof ydoc.share.forEach === 'function') {
          ydoc.share.forEach((sharedType, key) => {
            if (!tr.changed.has(sharedType)) return;
            if (key === 'files') {
              if (!collab.filesMap || !tr.changed.has(collab.filesMap)) {
                bumpAllFiles();
              }
            } else if (key === DEFAULT_MAIN_FILE) {
              if (!collab.mainText || !tr.changed.has(collab.mainText)) {
                state.mainTexVersion += 1;
              }
            } else if (key.startsWith('file:')) {
              const fname = key.slice(5);
              state.fileVersions.set(fname, (state.fileVersions.get(fname) || 0) + 1);
              if (/\.bib$/i.test(fname)) {
                state.bibVersion += 1;
              } else if (/\.tex$/i.test(fname)) {
                state.auxTexVersion += 1;
              }
            }
          });
        } else {
          // Fallback for minimal ydoc mocks without .share
          bumpAllFiles();
          state.mainTexVersion += 1;
        }
      };

      ydoc.on('afterTransaction', onAfterTransaction);
      ydoc.on('destroy', () => {
        ydoc.off?.('afterTransaction', onAfterTransaction);
      });
      state.hasObservers = true;
    }

    collabCacheMap.set(collab, state);
    return state;
  }

  function readAuxTextContent(collab, name, rawEntry) {
    if (typeof collab.getFileText === 'function') {
      const ytext = collab.getFileText(name);
      if (ytext && typeof ytext.toString === 'function') {
        return ytext.toString();
      }
    }
    if (rawEntry && typeof rawEntry.content === 'string') {
      return rawEntry.content;
    }
    const resolved = collab.getFile?.(name);
    return resolved && resolved.type !== 'binary' ? String(resolved.content ?? '') : '';
  }

  function getCiteOptions(collab, state) {
    if (state.hasObservers && state.citeCache && state.citeCache.version === state.bibVersion) {
      return state.citeCache.options;
    }

    const seenKeys = new Set();
    const options = [];

    if (collab.filesMap && typeof collab.filesMap.forEach === 'function') {
      /** @type {Array<{ name: string, entry: any }>} */
      const bibEntries = [];
      collab.filesMap.forEach((entry, name) => {
        if (!entry || entry.type === 'binary' || !/\.bib$/i.test(name)) return;
        bibEntries.push({ name, entry });
      });
      bibEntries.sort((a, b) => a.name.localeCompare(b.name));
      for (const { name, entry } of bibEntries) {
        const content = readAuxTextContent(collab, name, entry);
        const entries = parseBibtexEntries(content);
        for (const parsed of entries) {
          if (!parsed.key || seenKeys.has(parsed.key)) continue;
          seenKeys.add(parsed.key);
          options.push({
            label: parsed.key,
            type: 'constant',
            detail: parsed.year || name,
            info: parsed.title || parsed.author || name,
          });
        }
      }
    } else {
      const files = collab.listFiles?.() || [];
      for (const file of files) {
        if (!file || file.type === 'binary' || !/\.bib$/i.test(file.name)) continue;
        const entries = parseBibtexEntries(String(file.content ?? ''));
        for (const entry of entries) {
          if (!entry.key || seenKeys.has(entry.key)) continue;
          seenKeys.add(entry.key);
          options.push({
            label: entry.key,
            type: 'constant',
            detail: entry.year || file.name,
            info: entry.title || entry.author || file.name,
          });
        }
      }
    }

    if (state.hasObservers) {
      state.citeCache = { version: state.bibVersion, options };
    }
    return options;
  }

  function getRefOptions(collab, state) {
    if (
      state.hasObservers &&
      state.refCache &&
      state.refCache.filesVersion === state.filesVersion &&
      state.refCache.mainTexVersion === state.mainTexVersion &&
      state.refCache.auxTexVersion === state.auxTexVersion
    ) {
      return state.refCache.options;
    }

    let mainLabels;
    if (
      state.hasObservers &&
      state.mainLabelsCache &&
      state.mainLabelsCache.version === state.mainTexVersion
    ) {
      mainLabels = state.mainLabelsCache.labels;
    } else {
      const mainTex = collab.mainText?.toString?.() || '';
      mainLabels = mainTex ? extractProjectLabels(null, mainTex) : [];
      if (state.hasObservers) {
        state.mainLabelsCache = { version: state.mainTexVersion, labels: mainLabels };
      }
    }

    const auxLabels = [];
    if (collab.filesMap && typeof collab.filesMap.forEach === 'function') {
      let auxTexNames;
      if (
        state.hasObservers &&
        state.auxTexNamesCache &&
        state.auxTexNamesCache.version === state.filesVersion
      ) {
        auxTexNames = state.auxTexNamesCache.names;
      } else {
        auxTexNames = [];
        collab.filesMap.forEach((entry, name) => {
          if (
            !entry ||
            entry.type === 'binary' ||
            name === DEFAULT_MAIN_FILE ||
            !/\.tex$/i.test(name)
          ) {
            return;
          }
          auxTexNames.push(name);
        });
        auxTexNames.sort((a, b) => a.localeCompare(b));
        if (state.hasObservers) {
          state.auxTexNamesCache = { version: state.filesVersion, names: auxTexNames };
        }
      }

      for (const name of auxTexNames) {
        const fileVer = state.fileVersions.get(name) || 0;
        const cached = state.hasObservers ? state.perFileLabels.get(name) : null;
        if (cached && cached.version === fileVer) {
          for (const lbl of cached.labels) auxLabels.push(lbl);
          continue;
        }
        const content = readAuxTextContent(collab, name, collab.filesMap.get(name));
        const parsed = content
          ? extractProjectLabels([{ name, type: 'text', content }], '')
          : [];
        if (state.hasObservers) {
          state.perFileLabels.set(name, { version: fileVer, labels: parsed });
        }
        for (const lbl of parsed) auxLabels.push(lbl);
      }
    } else {
      const files = collab.listFiles?.() || [];
      const extracted = extractProjectLabels(files, '');
      for (const lbl of extracted) auxLabels.push(lbl);
    }

    const seenLabels = new Set();
    const options = [];
    for (const item of [...mainLabels, ...auxLabels]) {
      if (!item.label || seenLabels.has(item.label)) continue;
      seenLabels.add(item.label);
      options.push({
        label: item.label,
        type: 'variable',
        detail: `${item.file}:${item.line}`,
        info: item.context || `${item.file}:${item.line}`,
      });
    }

    if (state.hasObservers) {
      state.refCache = {
        filesVersion: state.filesVersion,
        mainTexVersion: state.mainTexVersion,
        auxTexVersion: state.auxTexVersion,
        options,
      };
    }
    return options;
  }

  function getGraphicsOptions(collab, state) {
    if (
      state.hasObservers &&
      state.graphicsCache &&
      state.graphicsCache.version === state.filesVersion
    ) {
      return state.graphicsCache.options;
    }

    const options = [];
    const pushIfAsset = (name, file) => {
      if (!file || !name) return;
      const isAsset =
        (file.type === 'binary' &&
          (isImageFile(name, file.mimeType) || /\.(?:pdf|eps)$/i.test(name))) ||
        isImageFile(name, file.mimeType);
      if (!isAsset) return;
      const byteSize =
        typeof file.size === 'number'
          ? file.size
          : file.content instanceof Uint8Array
          ? file.content.byteLength
          : null;
      options.push({
        label: name,
        type: 'text',
        detail: typeof byteSize === 'number' ? formatBytes(byteSize) : 'image',
        info: file.mimeType || 'Project figure asset',
      });
    };

    if (collab.filesMap && typeof collab.filesMap.forEach === 'function') {
      const entries = [];
      collab.filesMap.forEach((entry, name) => entries.push([name, entry]));
      entries.sort((a, b) => a[0].localeCompare(b[0]));
      for (const [name, entry] of entries) {
        pushIfAsset(name, entry);
      }
    } else {
      const files = collab.listFiles?.() || [];
      for (const file of files) {
        pushIfAsset(file?.name, file);
      }
    }

    if (state.hasObservers) {
      state.graphicsCache = { version: state.filesVersion, options };
    }
    return options;
  }

  function getInputOptions(collab, state) {
    if (
      state.hasObservers &&
      state.inputCache &&
      state.inputCache.version === state.filesVersion
    ) {
      return state.inputCache.options;
    }

    const options = [];
    const pushIfTex = (name, file) => {
      if (!file || file.type === 'binary' || !/\.tex$/i.test(name) || name === DEFAULT_MAIN_FILE) {
        return;
      }
      options.push({
        label: name,
        type: 'text',
        detail: 'TeX file',
        info: `Include ${name}`,
      });
    };

    if (collab.filesMap && typeof collab.filesMap.forEach === 'function') {
      const entries = [];
      collab.filesMap.forEach((entry, name) => entries.push([name, entry]));
      entries.sort((a, b) => a[0].localeCompare(b[0]));
      for (const [name, entry] of entries) {
        pushIfTex(name, entry);
      }
    } else {
      const files = collab.listFiles?.() || [];
      for (const file of files) {
        pushIfTex(file?.name, file);
      }
    }

    if (state.hasObservers) {
      state.inputCache = { version: state.filesVersion, options };
    }
    return options;
  }

  function getBibStemOptions(collab, state) {
    if (
      state.hasObservers &&
      state.bibStemCache &&
      state.bibStemCache.version === state.filesVersion
    ) {
      return state.bibStemCache.options;
    }

    const seenStems = new Set();
    const options = [];
    const pushIfBib = (name, file) => {
      if (!file || file.type === 'binary' || !/\.bib$/i.test(name)) return;
      const stem = name.replace(/\.bib$/i, '');
      if (!stem || seenStems.has(stem)) return;
      seenStems.add(stem);
      options.push({
        label: stem,
        type: 'namespace',
        detail: name,
        info: `Bibliography file (${name})`,
      });
    };

    if (collab.filesMap && typeof collab.filesMap.forEach === 'function') {
      const entries = [];
      collab.filesMap.forEach((entry, name) => entries.push([name, entry]));
      entries.sort((a, b) => a[0].localeCompare(b[0]));
      for (const [name, entry] of entries) {
        pushIfBib(name, entry);
      }
    } else {
      const files = collab.listFiles?.() || [];
      for (const file of files) {
        pushIfBib(file?.name, file);
      }
    }

    if (state.hasObservers) {
      state.bibStemCache = { version: state.filesVersion, options };
    }
    return options;
  }

  return function latexProjectCompletions(context) {
    const session = getActiveSession?.();
    const collab = session?.collab;
    if (!collab) return null;

    const line = context.state.doc.lineAt(context.pos);
    const textBefore = line.text.slice(0, context.pos - line.from);
    if (!textBefore || hasUnescapedPercent(textBefore)) return null;

    const state = getCollabCacheState(collab);

    // 1. BibTeX citation keys (\cite{...}, comma-separated multi-cite)
    const citeMatch = citeRe.exec(textBefore);
    if (citeMatch) {
      const options = getCiteOptions(collab, state);
      if (options.length === 0) return null;
      return {
        from: getCommaArgFrom(context.pos, citeMatch[1]),
        options,
        validFor: /^[^},\s]*$/,
      };
    }

    // 2. Project \label{...} cross-references (\ref, \eqref, \cref, etc.)
    const refMatch = refRe.exec(textBefore);
    if (refMatch) {
      const options = getRefOptions(collab, state);
      if (options.length === 0) return null;
      return {
        from: getCommaArgFrom(context.pos, refMatch[1]),
        options,
        validFor: /^[^},\s]*$/,
      };
    }

    // 3. Project image & PDF assets (\includegraphics{...})
    const graphicsMatch = graphicsRe.exec(textBefore);
    if (graphicsMatch) {
      const options = getGraphicsOptions(collab, state);
      if (options.length === 0) return null;
      const rawArgs = graphicsMatch[1];
      const leadingWs = rawArgs.length - rawArgs.trimStart().length;
      return {
        from: context.pos - (rawArgs.length - leadingWs),
        options,
        validFor: /^[^}]*$/,
      };
    }

    // 4. Auxiliary .tex files (\input{...}, \include{...})
    const inputMatch = inputRe.exec(textBefore);
    if (inputMatch) {
      const options = getInputOptions(collab, state);
      if (options.length === 0) return null;
      const rawArgs = inputMatch[1];
      const leadingWs = rawArgs.length - rawArgs.trimStart().length;
      return {
        from: context.pos - (rawArgs.length - leadingWs),
        options,
        validFor: /^[^}]*$/,
      };
    }

    // 5. Bibliography .bib stems (\bibliography{...})
    const bibMatch = bibRe.exec(textBefore);
    if (bibMatch) {
      const options = getBibStemOptions(collab, state);
      if (options.length === 0) return null;
      return {
        from: getCommaArgFrom(context.pos, bibMatch[1]),
        options,
        validFor: /^[^},\s]*$/,
      };
    }

    return null;
  };
}

export function createEditorController({
  elements,
  getActiveSession,
  onCompileShortcut,
  onSaveShortcut,
  onFileListRefresh,
  onActiveFileChange,
  onPasteImage,
  onDocChange,
  initialTheme,
  initialWordWrap,
  initialSpellcheck,
  initialFontSize,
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
  const wordWrapCompartment = new Compartment();
  const spellcheckCompartment = new Compartment();
  const latexProjectCompletions = createLatexProjectCompletions(getActiveSession);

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
  let currentWordWrap = initialWordWrap !== undefined ? Boolean(initialWordWrap) : true;
  let currentSpellcheck = initialSpellcheck !== undefined ? Boolean(initialSpellcheck) : false;
  let lastReportedDocFile = null;
  let lastReportedDocLine = null;

  function getWordWrapExtension(enabled) {
    return enabled ? EditorView.lineWrapping : [];
  }

  function getSpellcheckExtension(enabled) {
    return EditorView.contentAttributes.of({ spellcheck: enabled ? 'true' : 'false' });
  }

  function dispatchCompartmentEffect(effect) {
    const session = getActiveSession();
    if (session?.mainEditorView) {
      session.mainEditorView.dispatch({ effects: effect });
    }
    if (session?.auxEditorView) {
      session.auxEditorView.dispatch({ effects: effect });
    }
  }

  function setTheme(resolvedTheme) {
    currentTheme = resolvedTheme === 'dark' ? 'dark' : 'light';
    dispatchCompartmentEffect(themeCompartment.reconfigure(getThemeExtensions(currentTheme)));
  }

  function setWordWrap(enabled) {
    currentWordWrap = Boolean(enabled);
    dispatchCompartmentEffect(
      wordWrapCompartment.reconfigure(getWordWrapExtension(currentWordWrap))
    );
  }

  function setSpellcheck(enabled) {
    currentSpellcheck = Boolean(enabled);
    dispatchCompartmentEffect(
      spellcheckCompartment.reconfigure(getSpellcheckExtension(currentSpellcheck))
    );
  }

  function setFontSize(sizeCss) {
    if (typeof sizeCss !== 'string' || !sizeCss.trim()) return;
    if (typeof document !== 'undefined' && document.documentElement?.style) {
      document.documentElement.style.setProperty('--editor-font-size', sizeCss.trim());
    }
    const session = getActiveSession();
    session?.mainEditorView?.requestMeasure?.();
    session?.auxEditorView?.requestMeasure?.();
  }

  if (typeof initialFontSize === 'string' && initialFontSize.trim()) {
    setFontSize(initialFontSize);
  }

  function getActiveEditorView(session = getActiveSession()) {
    if (!session) return null;
    if (session.activeFile === DEFAULT_MAIN_FILE) {
      return session.mainEditorView || null;
    }
    if (session.auxEditorView && session.auxEditorFile === session.activeFile) {
      return session.auxEditorView;
    }
    return null;
  }

  function notifyDocChange(view, file, docChanged = false) {
    if (typeof onDocChange !== 'function') return;
    if (!view) {
      lastReportedDocFile = file;
      lastReportedDocLine = null;
      onDocChange({ text: '', file, line: 1, docChanged: Boolean(docChanged) });
      return;
    }
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head).number;
    if (!docChanged && file === lastReportedDocFile && line === lastReportedDocLine) {
      return;
    }
    lastReportedDocFile = file;
    lastReportedDocLine = line;
    onDocChange({
      text: view.state.doc.toString(),
      file,
      line,
      docChanged: Boolean(docChanged),
    });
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
      {
        key: 'Mod-/',
        run: toggleLatexComment,
        preventDefault: true,
      },
    ])
  );

  function buildBaseEditorExtensions(useLatexMode, onViewUpdate) {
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
      wordWrapCompartment.of(getWordWrapExtension(currentWordWrap)),
      spellcheckCompartment.of(getSpellcheckExtension(currentSpellcheck)),
      themeCompartment.of(getThemeExtensions(currentTheme)),
      EditorView.domEventHandlers({
        paste(event, view) {
          const items = event.clipboardData?.items;
          if (!items || !items.length) return false;
          for (const item of Array.from(items)) {
            if (item.kind === 'file' && PASTE_IMAGE_MIME_RE.test(item.type)) {
              const file = item.getAsFile();
              if (file) {
                event.preventDefault();
                onPasteImage?.(file, view);
                return true;
              }
            }
          }
          return false;
        },
      }),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet || update.docChanged) {
          onViewUpdate(update.view, update.docChanged);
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
        }),
        EditorState.languageData.of(() => [{ autocomplete: latexProjectCompletions }]),
        autocompletion()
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
          ...buildBaseEditorExtensions(true, (v, docChanged) => {
            if (getActiveSession() === session && session.activeFile === DEFAULT_MAIN_FILE) {
              updateCursorStatus(v);
              notifyDocChange(v, DEFAULT_MAIN_FILE, docChanged);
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
    notifyDocChange(view, DEFAULT_MAIN_FILE, false);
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
          ...buildBaseEditorExtensions(useLatex, (v, docChanged) => {
            if (getActiveSession() === session && session.activeFile === filename) {
              updateCursorStatus(v);
              notifyDocChange(v, filename, docChanged);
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
    notifyDocChange(view, filename, false);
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
      notifyDocChange(session.mainEditorView, DEFAULT_MAIN_FILE, false);
    } else {
      const entry = session.collab.getFile(session.activeFile);
      if (editorMainHost) editorMainHost.hidden = true;
      if (entry && entry.type === 'binary') {
        destroyAuxEditor(session);
        if (editorAuxHost) editorAuxHost.hidden = true;
        if (editorBinaryHost) editorBinaryHost.hidden = false;
        renderBinaryPreview(session, session.activeFile, entry);
        notifyDocChange(null, session.activeFile, false);
      } else if (entry) {
        revokeBinaryPreviewUrl(session);
        if (editorBinaryHost) editorBinaryHost.hidden = true;
        if (editorAuxHost) editorAuxHost.hidden = false;
        if (!session.auxEditorView || session.auxEditorFile !== session.activeFile) {
          mountAuxTextEditor(session, session.activeFile, { restoreScroll });
        } else {
          updateCursorStatus(session.auxEditorView);
          notifyDocChange(session.auxEditorView, session.activeFile, false);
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
    const view = getActiveEditorView(session);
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

  function wrapSelection(before, after = '', placeholder = '') {
    const view = getActiveEditorView();
    if (!view) return false;

    const prefix = String(before ?? '');
    const suffix = String(after ?? '');
    const fallback = String(placeholder ?? '');
    const { from, to } = view.state.selection.main;

    if (from !== to) {
      const selected = view.state.sliceDoc(from, to);
      const inserted = `${prefix}${selected}${suffix}`;
      const selStart = from + prefix.length;
      const selEnd = selStart + selected.length;
      view.dispatch({
        changes: { from, to, insert: inserted },
        selection: { anchor: selStart, head: selEnd },
        effects: EditorView.scrollIntoView(selEnd, { y: 'nearest' }),
      });
    } else {
      const inserted = `${prefix}${fallback}${suffix}`;
      const selStart = from + prefix.length;
      const selEnd = selStart + fallback.length;
      view.dispatch({
        changes: { from, to, insert: inserted },
        selection: { anchor: selStart, head: selEnd },
        effects: EditorView.scrollIntoView(selEnd, { y: 'nearest' }),
      });
    }

    view.focus();
    updateCursorStatus(view);
    return true;
  }

  function toggleLineComment() {
    const view = getActiveEditorView();
    if (!view) return false;
    const changed = toggleLatexComment(view);
    view.focus();
    updateCursorStatus(view);
    return changed;
  }

  function getCursorLocation() {
    const session = getActiveSession();
    const view = getActiveEditorView(session);
    if (!session || !view) return null;
    const head = view.state.selection.main.head;
    const lineObj = view.state.doc.lineAt(head);
    return {
      file: session.activeFile || DEFAULT_MAIN_FILE,
      line: lineObj.number,
      col: head - lineObj.from + 1,
    };
  }

  function getActiveDocText() {
    const session = getActiveSession();
    const view = getActiveEditorView(session);
    if (view) {
      return view.state.doc.toString();
    }
    if (session && session.activeFile === DEFAULT_MAIN_FILE) {
      return session.collab?.mainText?.toString?.() || '';
    }
    return '';
  }

  function cleanupDom() {
    lastReportedDocFile = null;
    lastReportedDocLine = null;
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
    wrapSelection,
    toggleLineComment,
    getCursorLocation,
    getActiveDocText,
    updateCursorStatus,
    applyDiagnostics,
    syncRemoteAuxFile,
    setTheme,
    setWordWrap,
    setSpellcheck,
    setFontSize,
    cleanupDom,
  };
}
