// @ts-check
/**
 * Interactive LaTeX-to-iframe landing preview module.
 *
 * Pure-JS, zero-dependency, XSS-safe LaTeX renderer + interactive split-pane
 * controller for the landing page FIG. 1 showcase.
 * Strictly Solarized8 Light (16 colors, zero box-shadow) and 100% CSP-safe
 * (zero <script> tags inside the rendered iframe srcdoc).
 */

/** @typedef {Record<string, string>} PreviewFileMap */

/**
 * Default realistic mathematical LaTeX project matching MilevaTeX's
 * "Spectral Stability on Bounded Domains" showcase.
 *
 * @type {Readonly<PreviewFileMap>}
 */
export const DEFAULT_PREVIEW_FILES = Object.freeze({
  'main.tex': [
    '\\documentclass[11pt]{article}',
    '\\usepackage{amsmath,amssymb,amsthm,booktabs}',
    '\\newtheorem{theorem}{Theorem}',
    '\\title{Spectral Stability on Bounded Domains}',
    '\\author{E. Lindqvist \\and R. Morales}',
    '\\date{November 2026}',
    '',
    '\\begin{document}',
    '\\maketitle',
    '',
    '\\section{Introduction}',
    '\\label{sec:intro}',
    'We investigate \\textbf{spectral stability} for elliptic operators on smooth',
    'bounded domains following the classical framework of~\\cite{minkowski1907}',
    'and modern variational theory~\\cite{evans2010}. Our goal is an explicit',
    '\\emph{a priori} energy bound that carries directly to finite-element meshes.',
    '',
    '\\section{Variational Formulation}',
    '\\label{sec:variational}',
    'Consider a compact Riemannian manifold $(M, g)$ as in~\\cite{minkowski1907}.',
    'For every smooth field $u \\in C^\\infty_c(M)$:',
    '\\begin{equation}',
    '  \\label{eq:energy}',
    '  \\mathcal{E}[u] = \\int_M \\left(\\tfrac{1}{2}|\\nabla u|^2 - f u\\right) dV_g',
    '\\end{equation}',
    '% Auto-completed from refs.bib & project labels',
    'By Theorem~\\ref{thm:coercive}, the minimizer $u^\\star \\in H^1_0(M)$ is unique',
    'and satisfies the Euler--Lagrange equation $-\\Delta_g u^\\star = f$.',
    '',
    '\\input{sections/proof.tex}',
    '',
    '\\section{Numerical Convergence}',
    '\\label{sec:convergence}',
    'Discretizing~\\eqref{eq:energy} with piecewise-linear elements~\\cite{strang1973}',
    'recovers optimal second-order accuracy in the $L^2(M)$ norm:',
    '',
    '\\begin{table}[h]',
    '  \\centering',
    '  \\caption{Finite-element convergence for the model domain.}',
    '  \\label{tab:convergence}',
    '  \\begin{tabular}{lcc}',
    '    \\toprule',
    '    Mesh $h$ & $L^2$ Error & Rate \\\\',
    '    \\midrule',
    '    0.250 & $1.42 \\times 10^{-2}$ & --- \\\\',
    '    0.125 & $3.58 \\times 10^{-3}$ & 1.99 \\\\',
    '    0.0625 & $8.96 \\times 10^{-4}$ & 2.00 \\\\',
    '    \\bottomrule',
    '  \\end{tabular}',
    '\\end{table}',
    '',
    'Table~\\ref{tab:convergence} confirms quadratic convergence across all refinements.',
    '',
    '\\bibliographystyle{plain}',
    '\\bibliography{refs}',
    '\\end{document}',
  ].join('\n'),

  'sections/proof.tex': [
    '\\section{Stability Bounds}',
    '\\label{sec:stability}',
    '',
    '\\subsection{Coercivity Estimate}',
    '\\label{sec:coercivity}',
    'Let $\\lambda_1(M) > 0$ denote the first Dirichlet eigenvalue of $-\\Delta_g$.',
    '',
    '\\begin{theorem}',
    '  \\label{thm:coercive}',
    '  For any forcing term $f \\in L^2(M)$ and any $u \\in H^1_0(M)$, the',
    '  energy functional~\\eqref{eq:energy} satisfies the coercive bound',
    '  \\[',
    '    \\mathcal{E}[u] \\geq \\frac{\\lambda_1(M)}{4} \\|u\\|_{L^2}^2 - \\frac{1}{\\lambda_1(M)} \\|f\\|_{L^2}^2.',
    '  \\]',
    '\\end{theorem}',
    '',
    '\\begin{proof}',
    '  Combining the Poincar\\\'e inequality $\\|\\nabla u\\|_{L^2}^2 \\geq \\lambda_1(M)\\|u\\|_{L^2}^2$',
    '  with Young\'s inequality yields the spectral gap estimate for any $\\varepsilon > 0$:',
    '  \\begin{equation}',
    '    \\label{eq:spectral-sum}',
    '    \\|u\\|_{H^1}^2 = \\sum_{k=1}^{\\infty} (1 + \\lambda_k) |c_k|^2 \\leq \\sqrt{1 + \\alpha^2}\\,\\|f\\|_{L^2}^2.',
    '  \\end{equation}',
    '  Setting $\\varepsilon = \\lambda_1(M)/2$ completes the argument~\\cite{evans2010}.',
    '\\end{proof}',
  ].join('\n'),

  'refs.bib': [
    '@article{minkowski1907,',
    '  author = {Hermann Minkowski},',
    '  title = {Diophantische Approximationen und Geometrie der Zahlen},',
    '  journal = {Mathematische Annalen},',
    '  year = {1907},',
    '  volume = {64},',
    '  pages = {1--42}',
    '}',
    '',
    '@book{evans2010,',
    '  author = {Lawrence C. Evans},',
    '  title = {Partial Differential Equations},',
    '  publisher = {American Mathematical Society},',
    '  edition = {2nd},',
    '  year = {2010}',
    '}',
    '',
    '@book{strang1973,',
    '  author = {Gilbert Strang and George J. Fix},',
    '  title = {An Analysis of the Finite Element Method},',
    '  publisher = {Prentice-Hall},',
    '  year = {1973}',
    '}',
  ].join('\n'),
});

const FILE_ORDER_PRIORITY = ['main.tex', 'sections/proof.tex', 'refs.bib'];
const PREVIEW_DEBOUNCE_MS = 180;

// ============================================================================
// HTML Escaping & Utility Helpers
// ============================================================================

/**
 * Escapes all HTML metacharacters so raw user input can never inject markup.
 *
 * @param {string} value
 * @returns {string}
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Sanitizes an arbitrary identifier into a safe HTML id fragment.
 *
 * @param {string} raw
 * @returns {string}
 */
function sanitizeDomId(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'ref';
}

/**
 * Normalizes the `files` argument into a plain filename -> string map.
 *
 * @param {PreviewFileMap | Map<string, string> | string | null | undefined} files
 * @returns {PreviewFileMap}
 */
function normalizeFiles(files) {
  if (!files) return { ...DEFAULT_PREVIEW_FILES };
  if (typeof files === 'string') {
    return { 'main.tex': files };
  }
  /** @type {PreviewFileMap} */
  const out = {};
  if (files instanceof Map) {
    for (const [k, v] of files.entries()) {
      if (typeof k === 'string') out[k] = String(v ?? '');
    }
    return out;
  }
  if (typeof files === 'object') {
    for (const [k, v] of Object.entries(files)) {
      out[k] = String(v ?? '');
    }
  }
  return out;
}

/**
 * Strips LaTeX comments (`%...`) from a single line while preserving `\%`.
 *
 * @param {string} line
 * @returns {string}
 */
function stripLatexComment(line) {
  let out = '';
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      out += ch + line[i + 1];
      i += 1;
      continue;
    }
    if (ch === '%') {
      break;
    }
    out += ch;
  }
  return out;
}

/**
 * Reads a balanced `{...}` group starting at `startIndex` (which must be `{`).
 * Returns `{ content, endIndex }` where `endIndex` is the index right after `}`.
 *
 * @param {string} text
 * @param {number} startIndex
 * @returns {{ content: string, endIndex: number } | null}
 */
function readBracedGroup(text, startIndex) {
  if (startIndex < 0 || text[startIndex] !== '{') return null;
  let depth = 0;
  for (let i = startIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i += 1;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return {
          content: text.slice(startIndex + 1, i),
          endIndex: i + 1,
        };
      }
    }
  }
  return {
    content: text.slice(startIndex + 1),
    endIndex: text.length,
  };
}

/**
 * Reads an optional `[...]` argument starting at `startIndex` (skipping spaces).
 *
 * @param {string} text
 * @param {number} startIndex
 * @returns {{ content: string, endIndex: number } | null}
 */
function readOptionalBracket(text, startIndex) {
  let i = startIndex;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  if (text[i] !== '[') return null;
  let depth = 0;
  for (let j = i; j < text.length; j += 1) {
    const ch = text[j];
    if (ch === '\\' && j + 1 < text.length) {
      j += 1;
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return { content: text.slice(i + 1, j), endIndex: j + 1 };
      }
    }
  }
  return null;
}

/**
 * Skips whitespace starting at `index`.
 *
 * @param {string} text
 * @param {number} index
 * @returns {number}
 */
function skipSpaces(text, index) {
  let i = index;
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1;
  return i;
}

// ============================================================================
// BibTeX Parser
// ============================================================================

/**
 * @typedef {{
 *   key: string,
 *   type: string,
 *   fields: Record<string, string>,
 *   sourceFile: string,
 *   sourceLine: number
 * }} BibEntry
 */

/**
 * Unwraps protective BibTeX braces and formats basic accents on escaped text.
 *
 * @param {string} raw
 * @returns {string}
 */
function cleanBibFieldValue(raw) {
  let s = String(raw ?? '').trim();
  // Replace LaTeX accents before stripping protective braces
  s = replaceLatexAccents(s);
  s = s.replace(/--/g, '\u2013');
  s = s.replace(/[{}]/g, '');
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Parses BibTeX entries from all `.bib` files in `files`, recording file & line.
 *
 * @param {PreviewFileMap} files
 * @returns {Map<string, BibEntry>}
 */
function parseBibFiles(files) {
  /** @type {Map<string, BibEntry>} */
  const entries = new Map();
  const bibNames = Object.keys(files)
    .filter((name) => name.toLowerCase().endsWith('.bib'))
    .sort((a, b) => (a === 'refs.bib' ? -1 : b === 'refs.bib' ? 1 : a.localeCompare(b)));

  for (const fileName of bibNames) {
    const content = files[fileName] || '';
    const entryHeaderRe = /@([a-zA-Z]+)\s*\{\s*([^,\s}]+)\s*,/g;
    /** @type {RegExpExecArray | null} */
    let match;
    while ((match = entryHeaderRe.exec(content)) !== null) {
      const type = match[1].toLowerCase();
      if (type === 'comment' || type === 'preamble' || type === 'string') continue;
      const key = match[2].trim();
      const braceStart = content.indexOf('{', match.index);
      const group = readBracedGroup(content, braceStart);
      if (!group) continue;

      const beforeText = content.slice(0, match.index);
      const sourceLine = beforeText.split('\n').length;

      const bodyStartInGroup = match[0].length - (braceStart - match.index);
      const body = group.content.slice(Math.max(0, bodyStartInGroup - 1));
      /** @type {Record<string, string>} */
      const fields = {};

      let idx = 0;
      while (idx < body.length) {
        while (idx < body.length && /[\s,]/.test(body[idx])) idx += 1;
        if (idx >= body.length) break;
        const eqIdx = body.indexOf('=', idx);
        if (eqIdx === -1) break;
        const fieldName = body.slice(idx, eqIdx).trim().toLowerCase();
        idx = eqIdx + 1;
        while (idx < body.length && /\s/.test(body[idx])) idx += 1;
        if (idx >= body.length) break;

        let rawVal = '';
        if (body[idx] === '{') {
          const valGroup = readBracedGroup(body, idx);
          if (valGroup) {
            rawVal = valGroup.content;
            idx = valGroup.endIndex;
          } else {
            break;
          }
        } else if (body[idx] === '"') {
          let j = idx + 1;
          while (j < body.length) {
            if (body[j] === '\\' && j + 1 < body.length) {
              j += 2;
              continue;
            }
            if (body[j] === '"') break;
            j += 1;
          }
          rawVal = body.slice(idx + 1, j);
          idx = j + 1;
        } else {
          let j = idx;
          while (j < body.length && body[j] !== ',' && body[j] !== '\n') j += 1;
          rawVal = body.slice(idx, j).trim();
          idx = j;
        }
        if (fieldName && /^[a-z0-9_-]+$/i.test(fieldName)) {
          fields[fieldName] = cleanBibFieldValue(rawVal);
        }
      }

      if (!entries.has(key)) {
        entries.set(key, {
          key,
          type,
          fields,
          sourceFile: fileName,
          sourceLine,
        });
      }
      entryHeaderRe.lastIndex = group.endIndex;
    }
  }
  return entries;
}

/**
 * Formats a parsed BibTeX entry into escaped academic HTML.
 *
 * @param {BibEntry} entry
 * @returns {string}
 */
function formatBibEntryHtml(entry) {
  const f = entry.fields;
  const parts = [];
  if (f.author) {
    const authors = f.author.replace(/\s+and\s+/gi, ' & ');
    parts.push(`<span class="bib-author">${escapeHtml(authors)}</span>.`);
  }
  if (f.title) {
    if (entry.type === 'book') {
      parts.push(`<em class="bib-title">${escapeHtml(f.title)}</em>.`);
    } else {
      parts.push(`<span class="bib-title">&ldquo;${escapeHtml(f.title)}.&rdquo;</span>`);
    }
  }
  if (f.journal) {
    let journalStr = `<em>${escapeHtml(f.journal)}</em>`;
    if (f.volume) journalStr += ` <strong>${escapeHtml(f.volume)}</strong>`;
    if (f.pages) journalStr += `, pp.&nbsp;${escapeHtml(f.pages)}`;
    parts.push(`${journalStr}.`);
  } else if (f.booktitle) {
    parts.push(`In <em>${escapeHtml(f.booktitle)}</em>.`);
  } else if (f.publisher) {
    let pubStr = escapeHtml(f.publisher);
    if (f.edition) pubStr += `, ${escapeHtml(f.edition)} ed.`;
    parts.push(`${pubStr}.`);
  }
  if (f.year) {
    parts.push(`<span class="bib-year">(${escapeHtml(f.year)})</span>.`);
  }
  if (parts.length === 0) {
    return escapeHtml(entry.key);
  }
  return parts.join(' ');
}

// ============================================================================
// Multi-file Expansion & Outline Extraction
// ============================================================================

/**
 * @typedef {{ text: string, file: string, line: number }} SourceLine
 */

/**
 * Resolves a `\input{...}` target against available project files.
 *
 * @param {string} target
 * @param {PreviewFileMap} files
 * @returns {string | null}
 */
function resolveInputFile(target, files) {
  const cleaned = target.trim().replace(/^\.\//, '');
  if (Object.prototype.hasOwnProperty.call(files, cleaned)) return cleaned;
  if (!cleaned.endsWith('.tex') && Object.prototype.hasOwnProperty.call(files, `${cleaned}.tex`)) {
    return `${cleaned}.tex`;
  }
  return null;
}

/**
 * Chooses the entry `.tex` file to render.
 *
 * @param {PreviewFileMap} files
 * @param {string | undefined} activeFile
 * @returns {string}
 */
function chooseRootTexFile(files, activeFile) {
  if (Object.prototype.hasOwnProperty.call(files, 'main.tex')) {
    return 'main.tex';
  }
  if (activeFile && activeFile.endsWith('.tex') && Object.prototype.hasOwnProperty.call(files, activeFile)) {
    return activeFile;
  }
  const firstTex = Object.keys(files).find((k) => k.endsWith('.tex'));
  return firstTex || Object.keys(files)[0] || 'main.tex';
}

/**
 * Expands a root `.tex` file and its `\input` / `\include` dependencies into
 * an ordered array of `{ text, file, line }` source lines.
 *
 * @param {PreviewFileMap} files
 * @param {string} rootFile
 * @param {Set<string>} [stack]
 * @returns {SourceLine[]}
 */
function expandSourceLines(files, rootFile, stack = new Set()) {
  if (stack.has(rootFile) || !Object.prototype.hasOwnProperty.call(files, rootFile)) {
    return [];
  }
  const nextStack = new Set(stack);
  nextStack.add(rootFile);

  const rawLines = String(files[rootFile] ?? '').replace(/\r\n?/g, '\n').split('\n');
  /** @type {SourceLine[]} */
  const out = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const rawLine = rawLines[i];
    const stripped = stripLatexComment(rawLine);
    const inputMatch = stripped.match(/^\s*\\(?:input|include)\{([^}]+)\}\s*$/);
    if (inputMatch) {
      const target = resolveInputFile(inputMatch[1], files);
      if (target && !nextStack.has(target)) {
        out.push(...expandSourceLines(files, target, nextStack));
        continue;
      }
    }
    out.push({
      text: stripped,
      file: rootFile,
      line: i + 1,
    });
  }
  return out;
}

/**
 * @typedef {{
 *   level: 1 | 2 | 3,
 *   number: string,
 *   title: string,
 *   file: string,
 *   line: number
 * }} OutlineItem
 */

/**
 * Extracts clickable section/subsection outline items in document order.
 *
 * @param {PreviewFileMap | Map<string, string> | string} filesInput
 * @returns {OutlineItem[]}
 */
export function extractLatexOutline(filesInput) {
  const files = normalizeFiles(filesInput);
  const root = chooseRootTexFile(files, undefined);
  const lines = expandSourceLines(files, root);

  /** @type {OutlineItem[]} */
  const items = [];
  let sec = 0;
  let sub = 0;
  let subsub = 0;

  for (const entry of lines) {
    const m = entry.text.match(/\\(section|subsection|subsubsection)(\*)?\s*\{/);
    if (!m || m.index == null) continue;
    const cmd = m[1];
    const starred = Boolean(m[2]);
    const bracePos = entry.text.indexOf('{', m.index);
    const group = readBracedGroup(entry.text, bracePos);
    if (!group) continue;

    /** @type {1 | 2 | 3} */
    let level = 1;
    let num = '';
    if (cmd === 'section') {
      level = 1;
      if (!starred) {
        sec += 1;
        sub = 0;
        subsub = 0;
        num = `${sec}.`;
      }
    } else if (cmd === 'subsection') {
      level = 2;
      if (!starred) {
        sub += 1;
        subsub = 0;
        num = `${sec}.${sub}`;
      }
    } else {
      level = 3;
      if (!starred) {
        subsub += 1;
        num = `${sec}.${sub}.${subsub}`;
      }
    }

    const plainTitle = group.content
      .replace(/\\(?:textbf|textit|emph|texttt|textsc|mathrm)\{([^}]*)\}/g, '$1')
      .replace(/\$|\\/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    items.push({
      level,
      number: num,
      title: plainTitle || 'Untitled',
      file: entry.file,
      line: entry.line,
    });
  }

  return items;
}

// ============================================================================
// Typographic Math Renderer (operates on ALREADY HTML-escaped math strings)
// ============================================================================

/** @type {Record<string, string>} */
const MATH_SYMBOLS = {
  // Lowercase Greek
  alpha: '\u03b1',
  beta: '\u03b2',
  gamma: '\u03b3',
  delta: '\u03b4',
  epsilon: '\u03f5',
  varepsilon: '\u03b5',
  zeta: '\u03b6',
  eta: '\u03b7',
  theta: '\u03b8',
  vartheta: '\u03d1',
  iota: '\u03b9',
  kappa: '\u03ba',
  lambda: '\u03bb',
  mu: '\u03bc',
  nu: '\u03bd',
  xi: '\u03be',
  pi: '\u03c0',
  varpi: '\u03d6',
  rho: '\u03c1',
  varrho: '\u03f1',
  sigma: '\u03c3',
  varsigma: '\u03c2',
  tau: '\u03c4',
  upsilon: '\u03c5',
  phi: '\u03d5',
  varphi: '\u03c6',
  chi: '\u03c7',
  psi: '\u03c8',
  omega: '\u03c9',
  // Uppercase Greek
  Gamma: '\u0393',
  Delta: '\u0394',
  Theta: '\u0398',
  Lambda: '\u039b',
  Xi: '\u039e',
  Pi: '\u03a0',
  Sigma: '\u03a3',
  Upsilon: '\u03a5',
  Phi: '\u03a6',
  Psi: '\u03a8',
  Omega: '\u03a9',
  // Operators & calculus
  nabla: '\u2207',
  partial: '\u2202',
  infty: '\u221e',
  int: '<span class="math-bigop">\u222b</span>',
  iint: '<span class="math-bigop">\u222c</span>',
  iiint: '<span class="math-bigop">\u222d</span>',
  oint: '<span class="math-bigop">\u222e</span>',
  sum: '<span class="math-bigop">\u2211</span>',
  prod: '<span class="math-bigop">\u220f</span>',
  bigcup: '<span class="math-bigop">\u22c3</span>',
  bigcap: '<span class="math-bigop">\u22c2</span>',
  // Relations & arrows
  leq: ' \u2264 ',
  le: ' \u2264 ',
  geq: ' \u2265 ',
  ge: ' \u2265 ',
  neq: ' \u2260 ',
  ne: ' \u2260 ',
  approx: ' \u2248 ',
  equiv: ' \u2261 ',
  sim: ' \u223c ',
  simeq: ' \u2243 ',
  cong: ' \u2245 ',
  propto: ' \u221d ',
  ll: ' \u226a ',
  gg: ' \u226b ',
  in: ' \u2208 ',
  notin: ' \u2209 ',
  ni: ' \u220b ',
  subset: ' \u2282 ',
  subseteq: ' \u2286 ',
  supset: ' \u2283 ',
  supseteq: ' \u2287 ',
  cup: ' \u222a ',
  cap: ' \u2229 ',
  setminus: ' \u2216 ',
  emptyset: '\u2205',
  varnothing: '\u2205',
  forall: '\u2200',
  exists: '\u2203',
  neg: '\u00ac',
  wedge: ' \u2227 ',
  vee: ' \u2228 ',
  to: ' \u2192 ',
  rightarrow: ' \u2192 ',
  leftarrow: ' \u2190 ',
  leftrightarrow: ' \u2194 ',
  mapsto: ' \u21a6 ',
  Rightarrow: ' \u21d2 ',
  Leftarrow: ' \u21d0 ',
  Leftrightarrow: ' \u21d4 ',
  iff: ' \u27fa ',
  implies: ' \u27f9 ',
  // Binary & misc symbols
  times: ' \u00d7 ',
  cdot: ' \u00b7 ',
  cdots: '\u22ef',
  ldots: '\u2026',
  dots: '\u2026',
  vdots: '\u22ee',
  ddots: '\u22f1',
  pm: ' \u00b1 ',
  mp: ' \u2213 ',
  div: ' \u00f7 ',
  star: '\u22c6',
  ast: '\u2217',
  circ: '\u2218',
  bullet: '\u2022',
  oplus: ' \u2295 ',
  otimes: ' \u2297 ',
  perp: '\u22a5',
  parallel: '\u2225',
  mid: ' \u2223 ',
  langle: '\u27e8',
  rangle: '\u27e9',
  lceil: '\u2308',
  rceil: '\u2309',
  lfloor: '\u230a',
  rfloor: '\u230b',
  ell: '\u2113',
  hbar: '\u210f',
  Re: '\u211c',
  Im: '\u2111',
  aleph: '\u2135',
  prime: '\u2032',
  dagger: '\u2020',
  // Spacing
  quad: '&emsp;',
  qquad: '&emsp;&emsp;',
  enskip: '&ensp;',
  thinspace: '&thinsp;',
};

/** @type {Set<string>} */
const UPRIGHT_OPERATORS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan',
  'sinh', 'cosh', 'tanh', 'exp', 'log', 'ln', 'lg', 'lim', 'limsup', 'liminf',
  'sup', 'inf', 'max', 'min', 'arg', 'det', 'dim', 'ker', 'deg', 'gcd', 'hom',
  'Pr', 'tr', 'rank', 'span', 'diag', 'grad', 'curl', 'sgn', 'supp',
]);

/** @type {Record<string, string>} */
const MATHCAL_MAP = {
  A: '\ud835\udc9c', B: '\u212c', C: '\ud835\udc9e', D: '\ud835\udc9f',
  E: '\u2130', F: '\u2131', G: '\ud835\udca2', H: '\u210b',
  I: '\u2110', J: '\ud835\udca5', K: '\ud835\udca6', L: '\u2112',
  M: '\u2133', N: '\ud835\udca9', O: '\ud835\udcaa', P: '\ud835\udcab',
  Q: '\ud835\udcac', R: '\u211b', S: '\ud835\udcae', T: '\ud835\udcaf',
  U: '\ud835\udcb0', V: '\ud835\udcb1', W: '\ud835\udcb2', X: '\ud835\udcb3',
  Y: '\ud835\udcb4', Z: '\ud835\udcb5',
};

/** @type {Record<string, string>} */
const MATHBB_MAP = {
  A: '\ud835\udd38', B: '\ud835\udd39', C: '\u2102', D: '\ud835\udd3b',
  E: '\ud835\udd3c', F: '\ud835\udd3d', G: '\ud835\udd3e', H: '\u210d',
  I: '\ud835\udd40', J: '\ud835\udd41', K: '\ud835\udd42', L: '\ud835\udd43',
  M: '\ud835\udd44', N: '\u2115', O: '\ud835\udd46', P: '\u2119',
  Q: '\u211a', R: '\u211d', S: '\ud835\udd4a', T: '\ud835\udd4b',
  U: '\ud835\udd4c', V: '\ud835\udd4d', W: '\ud835\udd4e', X: '\ud835\udd4f',
  Y: '\ud835\udd50', Z: '\u2124',
};

/**
 * Converts calligraphic letters inside `\mathcal{...}`.
 *
 * @param {string} content
 * @returns {string}
 */
function toMathCal(content) {
  let out = '';
  for (const ch of content) {
    out += MATHCAL_MAP[ch] || ch;
  }
  return `<span class="math-cal">${out}</span>`;
}

/**
 * Converts blackboard-bold letters inside `\mathbb{...}`.
 *
 * @param {string} content
 * @returns {string}
 */
function toMathBb(content) {
  let out = '';
  for (const ch of content) {
    out += MATHBB_MAP[ch] || ch;
  }
  return `<span class="math-bb">${out}</span>`;
}

/**
 * Reads a single math argument (either `{...}` or a single `\cmd` or one char).
 * Operates on HTML-escaped math text.
 *
 * @param {string} expr
 * @param {number} startIndex
 * @returns {{ raw: string, endIndex: number }}
 */
function readMathAtom(expr, startIndex) {
  const i = skipSpaces(expr, startIndex);
  if (i >= expr.length) return { raw: '', endIndex: i };
  if (expr[i] === '{') {
    const g = readBracedGroup(expr, i);
    if (g) return { raw: g.content, endIndex: g.endIndex };
  }
  if (expr[i] === '\\') {
    const cmdMatch = expr.slice(i + 1).match(/^[a-zA-Z]+|./);
    const len = cmdMatch ? 1 + cmdMatch[0].length : 1;
    return { raw: expr.slice(i, i + len), endIndex: i + len };
  }
  // Keep HTML entities intact as one atom
  if (expr[i] === '&') {
    const entMatch = expr.slice(i).match(/^&[a-zA-Z0-9#]+;/);
    if (entMatch) {
      return { raw: entMatch[0], endIndex: i + entMatch[0].length };
    }
  }
  return { raw: expr[i], endIndex: i + 1 };
}

/**
 * Renders HTML-escaped LaTeX math into clean typographic HTML.
 *
 * @param {string} escapedExpr
 * @param {{ display?: boolean }} [options]
 * @returns {string}
 */
function renderMath(escapedExpr, { display = false } = {}) {
  const expr = String(escapedExpr ?? '').trim();
  if (!expr) return '';

  let out = '';
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];

    // Preserve HTML entities such as &lt;, &gt;, &amp;
    if (ch === '&') {
      const ent = expr.slice(i).match(/^&[a-zA-Z0-9#]+;/);
      if (ent) {
        if (ent[0] === '&lt;' || ent[0] === '&gt;') {
          out += ` ${ent[0]} `;
        } else {
          out += ent[0];
        }
        i += ent[0].length;
        continue;
      }
    }

    // Commands
    if (ch === '\\') {
      const rest = expr.slice(i + 1);
      // Escaped single-char math symbols: \| \{ \} \, \; \: \! \  \% \_
      if (rest.startsWith('|')) {
        out += '\u2016';
        i += 2;
        continue;
      }
      if (rest.startsWith('{') || rest.startsWith('}')) {
        out += rest[0];
        i += 2;
        continue;
      }
      if (rest.startsWith(',') || rest.startsWith(':')) {
        out += '&thinsp;';
        i += 2;
        continue;
      }
      if (rest.startsWith(';') || rest.startsWith(' ')) {
        out += '&nbsp;';
        i += 2;
        continue;
      }
      if (rest.startsWith('!')) {
        i += 2;
        continue;
      }
      if (rest.startsWith('\\')) {
        out += '<br>';
        i += 2;
        continue;
      }
      if (rest.startsWith('%') || rest.startsWith('_') || rest.startsWith('$') || rest.startsWith('#')) {
        out += rest[0];
        i += 2;
        continue;
      }
      if (rest.startsWith('&amp;')) {
        out += '&amp;';
        i += 6;
        continue;
      }

      const cmdMatch = rest.match(/^([a-zA-Z]+)/);
      if (!cmdMatch) {
        i += 1;
        continue;
      }
      const cmd = cmdMatch[1];
      i += 1 + cmd.length;

      // Sizing delimiters \left / \right / \big / \Big / \bigg / \Bigg
      if (cmd === 'left' || cmd === 'right' || cmd === 'big' || cmd === 'Big' || cmd === 'bigg' || cmd === 'Bigg' || cmd === 'bigl' || cmd === 'bigr' || cmd === 'Bigl' || cmd === 'Bigr') {
        i = skipSpaces(expr, i);
        if (expr[i] === '.') {
          i += 1; // invisible delimiter
          continue;
        }
        if (expr.slice(i, i + 2) === '\\{') {
          out += '<span class="math-delim">{</span>';
          i += 2;
          continue;
        }
        if (expr.slice(i, i + 2) === '\\}') {
          out += '<span class="math-delim">}</span>';
          i += 2;
          continue;
        }
        if (expr.slice(i, i + 2) === '\\|') {
          out += '<span class="math-delim">\u2016</span>';
          i += 2;
          continue;
        }
        if (expr.slice(i, i + 7) === '\\langle') {
          out += '<span class="math-delim">\u27e8</span>';
          i += 7;
          continue;
        }
        if (expr.slice(i, i + 7) === '\\rangle') {
          out += '<span class="math-delim">\u27e9</span>';
          i += 7;
          continue;
        }
        if (i < expr.length) {
          out += `<span class="math-delim">${expr[i]}</span>`;
          i += 1;
        }
        continue;
      }

      // Fractions: \frac, \tfrac, \dfrac
      if (cmd === 'frac' || cmd === 'tfrac' || cmd === 'dfrac') {
        const numAtom = readMathAtom(expr, i);
        const denAtom = readMathAtom(expr, numAtom.endIndex);
        i = denAtom.endIndex;
        const numHtml = renderMath(numAtom.raw, { display: false });
        const denHtml = renderMath(denAtom.raw, { display: false });
        const cls = cmd === 'tfrac' || (!display && cmd === 'frac')
          ? 'math-frac math-frac--compact'
          : 'math-frac';
        out += `<span class="${cls}"><span class="math-num">${numHtml}</span><span class="math-den">${denHtml}</span></span>`;
        continue;
      }

      // Square root: \sqrt[n]{x} or \sqrt{x}
      if (cmd === 'sqrt') {
        const opt = readOptionalBracket(expr, i);
        if (opt) i = opt.endIndex;
        const radAtom = readMathAtom(expr, i);
        i = radAtom.endIndex;
        const rootHtml = opt ? `<sup class="math-root">${renderMath(opt.content, { display: false })}</sup>` : '';
        const radHtml = renderMath(radAtom.raw, { display: false });
        out += `<span class="math-sqrt">${rootHtml}<span class="math-sqrt-sym">\u221a</span><span class="math-radicand">${radHtml}</span></span>`;
        continue;
      }

      // Font & accent wrappers
      if (cmd === 'mathcal') {
        const atom = readMathAtom(expr, i);
        i = atom.endIndex;
        out += toMathCal(atom.raw);
        continue;
      }
      if (cmd === 'mathbb') {
        const atom = readMathAtom(expr, i);
        i = atom.endIndex;
        out += toMathBb(atom.raw);
        continue;
      }
      if (cmd === 'mathbf' || cmd === 'boldsymbol' || cmd === 'bm') {
        const atom = readMathAtom(expr, i);
        i = atom.endIndex;
        out += `<span class="math-bf">${renderMath(atom.raw, { display: false })}</span>`;
        continue;
      }
      if (cmd === 'mathrm' || cmd === 'operatorname') {
        const atom = readMathAtom(expr, i);
        i = atom.endIndex;
        out += `<span class="math-rm">${atom.raw}</span>`;
        continue;
      }
      if (cmd === 'text' || cmd === 'textrm' || cmd === 'mbox') {
        const atom = readMathAtom(expr, i);
        i = atom.endIndex;
        out += `<span class="math-text">${atom.raw}</span>`;
        continue;
      }
      if (cmd === 'overline' || cmd === 'bar') {
        const atom = readMathAtom(expr, i);
        i = atom.endIndex;
        out += `<span class="math-overline">${renderMath(atom.raw, { display: false })}</span>`;
        continue;
      }
      if (cmd === 'hat' || cmd === 'widehat') {
        const atom = readMathAtom(expr, i);
        i = atom.endIndex;
        out += `<span class="math-accent">${renderMath(atom.raw, { display: false })}\u0302</span>`;
        continue;
      }
      if (cmd === 'tilde' || cmd === 'widetilde') {
        const atom = readMathAtom(expr, i);
        i = atom.endIndex;
        out += `<span class="math-accent">${renderMath(atom.raw, { display: false })}\u0303</span>`;
        continue;
      }
      if (cmd === 'vec') {
        const atom = readMathAtom(expr, i);
        i = atom.endIndex;
        out += `<span class="math-accent">${renderMath(atom.raw, { display: false })}\u20d7</span>`;
        continue;
      }
      if (cmd === 'dot') {
        const atom = readMathAtom(expr, i);
        i = atom.endIndex;
        out += `<span class="math-accent">${renderMath(atom.raw, { display: false })}\u0307</span>`;
        continue;
      }
      if (cmd === 'label' || cmd === 'nonumber' || cmd === 'notag') {
        if (cmd === 'label') {
          const atom = readMathAtom(expr, i);
          i = atom.endIndex;
        }
        continue;
      }

      if (UPRIGHT_OPERATORS.has(cmd)) {
        out += `<span class="math-op-name">${cmd}</span>`;
        continue;
      }

      if (Object.prototype.hasOwnProperty.call(MATH_SYMBOLS, cmd)) {
        out += MATH_SYMBOLS[cmd];
        continue;
      }

      // Unknown command: render safely as upright text
      out += `<span class="math-rm">${cmd}</span>`;
      continue;
    }

    // Subscript / Superscript (including combined _a^b or ^b_a)
    if (ch === '^' || ch === '_') {
      /** @type {string | null} */
      let subHtml = null;
      /** @type {string | null} */
      let supHtml = null;

      while (i < expr.length && (expr[i] === '^' || expr[i] === '_')) {
        const kind = expr[i];
        const atom = readMathAtom(expr, i + 1);
        i = atom.endIndex;
        const rendered = renderMath(atom.raw, { display: false });
        if (kind === '_') subHtml = rendered;
        else supHtml = rendered;
        const peek = skipSpaces(expr, i);
        if (peek < expr.length && (expr[peek] === '^' || expr[peek] === '_')) {
          i = peek;
        } else {
          break;
        }
      }

      if (subHtml !== null && supHtml !== null) {
        out += `<span class="math-subsup"><sup class="math-sup">${supHtml}</sup><sub class="math-sub">${subHtml}</sub></span>`;
      } else if (supHtml !== null) {
        out += `<sup class="math-sup">${supHtml}</sup>`;
      } else if (subHtml !== null) {
        out += `<sub class="math-sub">${subHtml}</sub>`;
      }
      continue;
    }

    // Grouping braces inside math
    if (ch === '{') {
      const group = readBracedGroup(expr, i);
      if (group) {
        out += renderMath(group.content, { display });
        i = group.endIndex;
        continue;
      }
    }
    if (ch === '}') {
      i += 1;
      continue;
    }

    // Typographic minus & binary spacing
    if (ch === '-') {
      out += ' \u2212 ';
      i += 1;
      continue;
    }
    if (ch === '+' || ch === '=') {
      out += ` ${ch} `;
      i += 1;
      continue;
    }

    // Italicize single Latin math variables
    if (/[a-zA-Z]/.test(ch)) {
      out += `<var class="math-var">${ch}</var>`;
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

// ============================================================================
// Inline Text Renderer (operates on ALREADY HTML-escaped text)
// ============================================================================

/**
 * Replaces common LaTeX accent sequences (e.g. `\'e`, `\"a`) with Unicode.
 *
 * @param {string} text
 * @returns {string}
 */
function replaceLatexAccents(text) {
  /** @type {Record<string, Record<string, string>>} */
  const map = {
    "'": { a: '\u00e1', e: '\u00e9', i: '\u00ed', o: '\u00f3', u: '\u00fa', A: '\u00c1', E: '\u00c9', I: '\u00cd', O: '\u00d3', U: '\u00da' },
    '`': { a: '\u00e0', e: '\u00e8', i: '\u00ec', o: '\u00f2', u: '\u00f9' },
    '"': { a: '\u00e4', e: '\u00eb', i: '\u00ef', o: '\u00f6', u: '\u00fc', A: '\u00c4', O: '\u00d6', U: '\u00dc' },
    '^': { a: '\u00e2', e: '\u00ea', i: '\u00ee', o: '\u00f4', u: '\u00fb' },
    '~': { n: '\u00f1', a: '\u00e3', o: '\u00f5', N: '\u00d1' },
  };
  return text.replace(/\\(['"`^~])\{?([a-zA-Z])\}?/g, (full, acc, ch) => {
    return map[acc]?.[ch] || full;
  });
}

/**
 * @typedef {{
 *   labels: Map<string, string>,
 *   bibEntries: Map<string, BibEntry>,
 *   citeOrder: string[],
 *   citeNumbers: Map<string, number>
 * }} RenderContext
 */

/**
 * Registers citation keys in order of appearance and returns their numbers.
 *
 * @param {string} rawKeys
 * @param {RenderContext} ctx
 * @returns {Array<{ key: string, num: number | null }>}
 */
function resolveCitationKeys(rawKeys, ctx) {
  const keys = rawKeys
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  return keys.map((key) => {
    if (!ctx.bibEntries.has(key)) {
      return { key, num: null };
    }
    let num = ctx.citeNumbers.get(key);
    if (num == null) {
      ctx.citeOrder.push(key);
      num = ctx.citeOrder.length;
      ctx.citeNumbers.set(key, num);
    }
    return { key, num };
  });
}

/**
 * Renders an already-HTML-escaped LaTeX inline string into safe HTML.
 *
 * @param {string} escapedText
 * @param {RenderContext} ctx
 * @returns {string}
 */
function renderInlineLatex(escapedText, ctx) {
  // Handle accent commands on escaped text (note: \' became \&#39; and \" became \&quot;)
  let s = String(escapedText ?? '')
    .replace(/\\&#39;\{?([a-zA-Z])\}?/g, (m, ch) => replaceLatexAccents(`\\'${ch}`))
    .replace(/\\&quot;\{?([a-zA-Z])\}?/g, (m, ch) => replaceLatexAccents(`\\"${ch}`))
    .replace(/\\([`^~])\{?([a-zA-Z])\}?/g, (m, acc, ch) => replaceLatexAccents(`\\${acc}${ch}`));

  let out = '';
  let i = 0;

  while (i < s.length) {
    // Inline math $...$ (but not $$)
    if (s[i] === '$' && s[i + 1] !== '$') {
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === '\\' && j + 1 < s.length) {
          j += 2;
          continue;
        }
        if (s[j] === '$') break;
        j += 1;
      }
      if (j < s.length && s[j] === '$') {
        const inner = s.slice(i + 1, j);
        out += `<span class="math-inline">${renderMath(inner, { display: false })}</span>`;
        i = j + 1;
        continue;
      }
    }

    // Inline math \( ... \)
    if (s[i] === '\\' && s[i + 1] === '(') {
      const closeIdx = s.indexOf('\\)', i + 2);
      if (closeIdx !== -1) {
        const inner = s.slice(i + 2, closeIdx);
        out += `<span class="math-inline">${renderMath(inner, { display: false })}</span>`;
        i = closeIdx + 2;
        continue;
      }
    }

    // Commands
    if (s[i] === '\\') {
      const next = s.slice(i + 1);

      // Line break \\
      if (next.startsWith('\\')) {
        out += '<br>';
        i += 2;
        continue;
      }

      // Escaped special characters
      if (next.startsWith('&amp;')) {
        out += '&amp;';
        i += 6;
        continue;
      }
      if (/^[%$#_{}~]/.test(next)) {
        out += next[0];
        i += 2;
        continue;
      }
      if (next.startsWith(',')) {
        out += '&thinsp;';
        i += 2;
        continue;
      }
      if (next.startsWith(' ')) {
        out += '&nbsp;';
        i += 2;
        continue;
      }

      const cmdMatch = next.match(/^([a-zA-Z]+)(\*)?/);
      if (!cmdMatch) {
        out += '\\';
        i += 1;
        continue;
      }
      const cmd = cmdMatch[1];
      const afterCmd = i + 1 + cmdMatch[0].length;

      if (cmd === 'textbf' || cmd === 'mathbf') {
        const g = readBracedGroup(s, skipSpaces(s, afterCmd));
        if (g) {
          out += `<strong>${renderInlineLatex(g.content, ctx)}</strong>`;
          i = g.endIndex;
          continue;
        }
      }
      if (cmd === 'textit' || cmd === 'emph') {
        const g = readBracedGroup(s, skipSpaces(s, afterCmd));
        if (g) {
          out += `<em>${renderInlineLatex(g.content, ctx)}</em>`;
          i = g.endIndex;
          continue;
        }
      }
      if (cmd === 'texttt') {
        const g = readBracedGroup(s, skipSpaces(s, afterCmd));
        if (g) {
          out += `<code class="doc-code">${renderInlineLatex(g.content, ctx)}</code>`;
          i = g.endIndex;
          continue;
        }
      }
      if (cmd === 'textsc') {
        const g = readBracedGroup(s, skipSpaces(s, afterCmd));
        if (g) {
          out += `<span class="doc-smallcaps">${renderInlineLatex(g.content, ctx)}</span>`;
          i = g.endIndex;
          continue;
        }
      }
      if (cmd === 'underline') {
        const g = readBracedGroup(s, skipSpaces(s, afterCmd));
        if (g) {
          out += `<u>${renderInlineLatex(g.content, ctx)}</u>`;
          i = g.endIndex;
          continue;
        }
      }
      if (cmd === 'cite' || cmd === 'citep' || cmd === 'citet') {
        let pos = afterCmd;
        const opt = readOptionalBracket(s, pos);
        if (opt) pos = opt.endIndex;
        const g = readBracedGroup(s, skipSpaces(s, pos));
        if (g) {
          const resolved = resolveCitationKeys(g.content, ctx);
          const labels = resolved.map((r) => {
            if (r.num == null) {
              return `<span class="cite-missing" title="Unresolved citation">?</span>`;
            }
            return `<a class="cite-link" href="#bib-${sanitizeDomId(r.key)}">${r.num}</a>`;
          });
          const noteSuffix = opt ? `, ${renderInlineLatex(opt.content, ctx)}` : '';
          out += `<cite class="cite-ref">[${labels.join(', ')}${noteSuffix}]</cite>`;
          i = g.endIndex;
          continue;
        }
      }
      if (cmd === 'ref' || cmd === 'eqref' || cmd === 'pageref') {
        const g = readBracedGroup(s, skipSpaces(s, afterCmd));
        if (g) {
          const rawKey = g.content.trim().replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
          const val = ctx.labels.get(rawKey) ?? ctx.labels.get(g.content.trim());
          const displayVal = val
            ? cmd === 'eqref'
              ? `(${escapeHtml(val)})`
              : escapeHtml(val)
            : cmd === 'eqref'
              ? '(??)'
              : '??';
          const cls = val ? 'xref' : 'xref xref--missing';
          out += `<span class="${cls}" data-ref-key="${sanitizeDomId(rawKey)}">${displayVal}</span>`;
          i = g.endIndex;
          continue;
        }
      }
      if (cmd === 'label' || cmd === 'centering' || cmd === 'noindent' || cmd === 'smallskip' || cmd === 'medskip' || cmd === 'bigskip' || cmd === 'hfill') {
        if (cmd === 'label') {
          const g = readBracedGroup(s, skipSpaces(s, afterCmd));
          if (g) {
            i = g.endIndex;
            continue;
          }
        }
        i = afterCmd;
        continue;
      }
      if (cmd === 'footnote') {
        const g = readBracedGroup(s, skipSpaces(s, afterCmd));
        if (g) {
          out += `<span class="doc-footnote">(${renderInlineLatex(g.content, ctx)})</span>`;
          i = g.endIndex;
          continue;
        }
      }
      if (cmd === 'LaTeX') {
        out += 'LaTeX';
        i = afterCmd;
        continue;
      }
      if (cmd === 'TeX') {
        out += 'TeX';
        i = afterCmd;
        continue;
      }
      if (cmd === 'and') {
        out += '&amp;';
        i = afterCmd;
        continue;
      }
      if (cmd === 'today') {
        out += 'November 2026';
        i = afterCmd;
        continue;
      }

      // Skip unrecognized single-argument formatting commands gracefully
      const maybeGroup = readBracedGroup(s, skipSpaces(s, afterCmd));
      if (maybeGroup) {
        out += renderInlineLatex(maybeGroup.content, ctx);
        i = maybeGroup.endIndex;
        continue;
      }
      i = afterCmd;
      continue;
    }

    // Non-breaking space ~
    if (s[i] === '~') {
      out += '&nbsp;';
      i += 1;
      continue;
    }

    // Dashes & quotes
    if (s.startsWith('---', i)) {
      out += '&mdash;';
      i += 3;
      continue;
    }
    if (s.startsWith('--', i)) {
      out += '&ndash;';
      i += 2;
      continue;
    }
    if (s.startsWith('``', i)) {
      out += '&ldquo;';
      i += 2;
      continue;
    }
    if (s.startsWith('&#39;&#39;', i)) {
      out += '&rdquo;';
      i += 10;
      continue;
    }

    // Stray protective braces in prose
    if (s[i] === '{' || s[i] === '}') {
      i += 1;
      continue;
    }

    out += s[i];
    i += 1;
  }

  return out;
}

// ============================================================================
// Tabular / Booktabs Renderer
// ============================================================================

/**
 * Splits a tabular row string (HTML-escaped) into cells on unescaped `&amp;`.
 *
 * @param {string} escapedRow
 * @returns {string[]}
 */
function splitTabularCells(escapedRow) {
  /** @type {string[]} */
  const cells = [];
  let current = '';
  let braceDepth = 0;
  let inMath = false;

  for (let i = 0; i < escapedRow.length; i += 1) {
    const ch = escapedRow[i];
    if (ch === '\\' && escapedRow.startsWith('\\&amp;', i)) {
      current += '\\&amp;';
      i += 5;
      continue;
    }
    if (ch === '\\' && i + 1 < escapedRow.length) {
      current += ch + escapedRow[i + 1];
      i += 1;
      continue;
    }
    if (ch === '$') inMath = !inMath;
    if (ch === '{') braceDepth += 1;
    else if (ch === '}' && braceDepth > 0) braceDepth -= 1;

    if (!inMath && braceDepth === 0 && escapedRow.startsWith('&amp;', i)) {
      cells.push(current.trim());
      current = '';
      i += 4;
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Parses tabular column alignment spec like `{lcc}` or `{l|cr}`.
 *
 * @param {string} colSpec
 * @returns {Array<'left' | 'center' | 'right'>}
 */
function parseTabularAlignments(colSpec) {
  /** @type {Array<'left' | 'center' | 'right'>} */
  const aligns = [];
  for (const ch of String(colSpec ?? '')) {
    if (ch === 'l') aligns.push('left');
    else if (ch === 'c') aligns.push('center');
    else if (ch === 'r') aligns.push('right');
    else if (ch === 'p' || ch === 'm' || ch === 'b') aligns.push('left');
  }
  return aligns;
}

/**
 * Renders a `tabular` body (array of SourceLines) into a booktabs HTML table.
 *
 * @param {SourceLine[]} tabularLines
 * @param {string} colSpec
 * @param {RenderContext} ctx
 * @returns {string}
 */
function renderTabularHtml(tabularLines, colSpec, ctx) {
  const alignments = parseTabularAlignments(colSpec);
  /** @type {Array<{ cells: string[], file: string, line: number, isHeader: boolean }>} */
  const rows = [];
  let hasMidrule = false;
  let seenMidrule = false;

  for (const sl of tabularLines) {
    if (/\\midrule\b|\\hline\b/.test(sl.text)) {
      hasMidrule = true;
    }
  }

  for (const sl of tabularLines) {
    const trimmed = sl.text.trim();
    if (!trimmed) continue;
    if (/^\\(?:toprule|bottomrule|cmidrule(?:\([^)]*\))?\{[^}]*\}|cline\{[^}]*\})\s*$/.test(trimmed)) {
      continue;
    }
    if (/^\\(?:midrule|hline)\s*$/.test(trimmed)) {
      if (rows.length > 0 && !seenMidrule) {
        for (const r of rows) r.isHeader = true;
        seenMidrule = true;
      }
      continue;
    }

    // Strip inline booktabs rules & trailing \\
    const cleaned = trimmed
      .replace(/\\(?:toprule|midrule|bottomrule|hline)\b/g, '')
      .replace(/\\\\\s*(\[[^\]]*\])?\s*$/, '')
      .trim();
    if (!cleaned) continue;

    const escaped = escapeHtml(cleaned);
    const cells = splitTabularCells(escaped);
    rows.push({
      cells,
      file: sl.file,
      line: sl.line,
      isHeader: false,
    });
  }

  // If no \midrule/\hline appeared, keep all rows in tbody
  const headRows = hasMidrule ? rows.filter((r) => r.isHeader) : [];
  const bodyRows = hasMidrule ? rows.filter((r) => !r.isHeader) : rows;

  const renderRow = (
    /** @type {{ cells: string[], file: string, line: number }} */ row,
    /** @type {'th' | 'td'} */ tag,
  ) => {
    const cellsHtml = row.cells
      .map((cell, idx) => {
        const align = alignments[idx] || 'left';
        return `<${tag} style="text-align:${align}">${renderInlineLatex(cell, ctx)}</${tag}>`;
      })
      .join('');
    return `<tr data-source-file="${escapeHtml(row.file)}" data-source-line="${row.line}">${cellsHtml}</tr>`;
  };

  const theadHtml = headRows.length > 0
    ? `<thead>${headRows.map((r) => renderRow(r, 'th')).join('')}</thead>`
    : '';
  const tbodyHtml = `<tbody>${bodyRows.map((r) => renderRow(r, 'td')).join('')}</tbody>`;

  return `<table class="doc-booktabs">${theadHtml}${tbodyHtml}</table>`;
}

// ============================================================================
// Block Parser & Full Document Renderer
// ============================================================================

/** @type {Record<string, { label: string, italic: boolean }>} */
const THEOREM_ENVS = {
  theorem: { label: 'Theorem', italic: true },
  lemma: { label: 'Lemma', italic: true },
  proposition: { label: 'Proposition', italic: true },
  corollary: { label: 'Corollary', italic: true },
  definition: { label: 'Definition', italic: false },
  remark: { label: 'Remark', italic: false },
  example: { label: 'Example', italic: false },
};

/**
 * @typedef {{
 *   kind: string,
 *   file: string,
 *   line: number,
 *   endLine: number,
 *   level?: number,
 *   number?: string,
 *   title?: string,
 *   env?: string,
 *   body?: string,
 *   lines?: SourceLine[],
 *   children?: DocBlock[],
 *   colSpec?: string,
 *   caption?: string,
 *   tableNum?: number,
 *   eqNum?: number | null,
 *   items?: Array<{ text: string, file: string, line: number }>,
 *   ordered?: boolean
 * }} DocBlock
 */

/**
 * @typedef {{
 *   secNum: number,
 *   subNum: number,
 *   subsubNum: number,
 *   eqNum: number,
 *   tableNum: number,
 *   thmCounters: Record<string, number>,
 *   lastRefValue: string,
 *   labels: Map<string, string>,
 *   hasBibliographyCmd: boolean,
 *   hasMaketitle: boolean
 * }} ParseState
 */

/**
 * Extracts preamble metadata (`\title`, `\author`, `\date`) and body lines.
 *
 * @param {SourceLine[]} allLines
 */
function splitPreambleAndBody(allLines) {
  /** @type {{ title: string, titleFile: string, titleLine: number, author: string, date: string }} */
  const meta = {
    title: '',
    titleFile: allLines[0]?.file || 'main.tex',
    titleLine: 1,
    author: '',
    date: '',
  };

  const beginDocIdx = allLines.findIndex((l) => /\\begin\{document\}/.test(l.text));
  const endDocIdx = allLines.findIndex((l) => /\\end\{document\}/.test(l.text));

  const preambleLines = beginDocIdx >= 0 ? allLines.slice(0, beginDocIdx) : [];
  if (beginDocIdx >= 0) {
    const beforeBegin = allLines[beginDocIdx].text.replace(/\\begin\{document\}[\s\S]*$/, '').trim();
    if (beforeBegin) {
      preambleLines.push({ ...allLines[beginDocIdx], text: beforeBegin });
    }
  }
  /** @type {SourceLine[]} */
  let bodyLines;
  if (beginDocIdx >= 0) {
    const endIdx = endDocIdx >= beginDocIdx ? endDocIdx : allLines.length;
    bodyLines = [];
    const beginLine = allLines[beginDocIdx];
    const afterBegin = beginLine.text.replace(/^[\s\S]*?\\begin\{document\}/, '');
    if (endDocIdx === beginDocIdx) {
      const inner = afterBegin.replace(/\\end\{document\}[\s\S]*$/, '').trim();
      if (inner) bodyLines.push({ ...beginLine, text: inner });
    } else {
      if (afterBegin.trim()) bodyLines.push({ ...beginLine, text: afterBegin });
      for (let idx = beginDocIdx + 1; idx < endIdx; idx += 1) {
        bodyLines.push(allLines[idx]);
      }
      if (endDocIdx > beginDocIdx) {
        const endLine = allLines[endDocIdx];
        const beforeEnd = endLine.text.replace(/\\end\{document\}[\s\S]*$/, '').trim();
        if (beforeEnd) bodyLines.push({ ...endLine, text: beforeEnd });
      }
    }
  } else {
    bodyLines = allLines;
  }

  // Scan preamble (and top of body if user puts \title after \begin{document})
  const metaSearchLines = preambleLines.length > 0 ? preambleLines : bodyLines.slice(0, 15);
  for (const sl of metaSearchLines) {
    for (const cmd of ['title', 'author', 'date']) {
      const m = sl.text.match(new RegExp(`\\\\${cmd}\\s*\\{`));
      if (m && m.index != null) {
        const g = readBracedGroup(sl.text, sl.text.indexOf('{', m.index));
        if (g) {
          if (cmd === 'title') {
            meta.title = g.content;
            meta.titleFile = sl.file;
            meta.titleLine = sl.line;
          } else if (cmd === 'author') {
            meta.author = g.content;
          } else if (cmd === 'date') {
            meta.date = g.content;
          }
        }
      }
    }
  }

  return { meta, bodyLines };
}

/**
 * Parses document body lines into structured blocks and collects `\label` targets.
 *
 * @param {SourceLine[]} bodyLines
 * @param {ParseState} [sharedState]
 * @returns {{ blocks: DocBlock[], labels: Map<string, string>, hasBibliographyCmd: boolean, hasMaketitle: boolean }}
 */
function parseBodyBlocks(bodyLines, sharedState) {
  /** @type {DocBlock[]} */
  const blocks = [];
  /** @type {ParseState} */
  const state = sharedState || {
    secNum: 0,
    subNum: 0,
    subsubNum: 0,
    eqNum: 0,
    tableNum: 0,
    thmCounters: {},
    lastRefValue: '',
    labels: new Map(),
    hasBibliographyCmd: false,
    hasMaketitle: false,
  };

  /**
   * Records all `\label{...}` occurrences in a text snippet against `value`.
   *
   * @param {string} text
   * @param {string} value
   */
  const recordLabels = (text, value) => {
    if (!value) return;
    const re = /\\label\{([^}]+)\}/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      state.labels.set(m[1].trim(), value);
    }
  };

  /** @type {SourceLine[]} */
  let paraBuffer = [];

  const flushParagraph = () => {
    if (paraBuffer.length === 0) return;
    const joined = paraBuffer.map((l) => l.text.trim()).filter(Boolean).join(' ');
    const first = paraBuffer[0];
    const last = paraBuffer[paraBuffer.length - 1];
    paraBuffer = [];
    if (!joined) return;
    recordLabels(joined, state.lastRefValue);
    // Skip lines that contained ONLY \label{...}
    const withoutLabels = joined.replace(/\\label\{[^}]+\}/g, '').trim();
    if (!withoutLabels) return;
    blocks.push({
      kind: 'paragraph',
      file: first.file,
      line: first.line,
      endLine: last.line,
      body: joined,
    });
  };

  let i = 0;
  while (i < bodyLines.length) {
    const sl = bodyLines[i];
    const trimmed = sl.text.trim();

    if (!trimmed) {
      flushParagraph();
      i += 1;
      continue;
    }

    if (/^\\maketitle\b/.test(trimmed)) {
      flushParagraph();
      state.hasMaketitle = true;
      blocks.push({ kind: 'maketitle', file: sl.file, line: sl.line, endLine: sl.line });
      const afterMaketitle = trimmed.replace(/^\\maketitle\b\s*/, '');
      if (afterMaketitle) {
        paraBuffer.push({ ...sl, text: afterMaketitle });
      }
      i += 1;
      continue;
    }

    if (/^\\(?:bibliography|printbibliography)\b/.test(trimmed)) {
      flushParagraph();
      state.hasBibliographyCmd = true;
      blocks.push({ kind: 'bibliography', file: sl.file, line: sl.line, endLine: sl.line });
      i += 1;
      continue;
    }

    if (/^\\bibliographystyle\b/.test(trimmed)) {
      i += 1;
      continue;
    }

    // Pure \label{...} line attaches to preceding section/equation/theorem
    if (/^\\label\{[^}]+\}\s*$/.test(trimmed)) {
      recordLabels(trimmed, state.lastRefValue);
      i += 1;
      continue;
    }

    // Sections
    const secMatch = trimmed.match(/^\\(section|subsection|subsubsection)(\*)?\s*\{/);
    if (secMatch) {
      flushParagraph();
      const cmd = secMatch[1];
      const starred = Boolean(secMatch[2]);
      const braceIdx = trimmed.indexOf('{');
      const group = readBracedGroup(trimmed, braceIdx);
      const title = group ? group.content : '';
      let numStr = '';
      let level = 1;
      if (cmd === 'section') {
        level = 1;
        if (!starred) {
          state.secNum += 1;
          state.subNum = 0;
          state.subsubNum = 0;
          numStr = String(state.secNum);
        }
      } else if (cmd === 'subsection') {
        level = 2;
        if (!starred) {
          state.subNum += 1;
          state.subsubNum = 0;
          numStr = `${state.secNum}.${state.subNum}`;
        }
      } else {
        level = 3;
        if (!starred) {
          state.subsubNum += 1;
          numStr = `${state.secNum}.${state.subNum}.${state.subsubNum}`;
        }
      }
      if (numStr) state.lastRefValue = numStr;
      if (group) {
        recordLabels(trimmed.slice(group.endIndex), state.lastRefValue);
      }
      blocks.push({
        kind: 'heading',
        level,
        number: numStr,
        title,
        file: sl.file,
        line: sl.line,
        endLine: sl.line,
      });
      i += 1;
      continue;
    }

    // Display math \[ ... \]
    if (trimmed.startsWith('\\[')) {
      flushParagraph();
      const startFile = sl.file;
      const startLine = sl.line;
      let mathParts = [];
      let endLine = sl.line;
      const afterOpen = trimmed.slice(2);
      const sameLineClose = afterOpen.indexOf('\\]');
      if (sameLineClose !== -1) {
        mathParts.push(afterOpen.slice(0, sameLineClose));
        i += 1;
      } else {
        if (afterOpen.trim()) mathParts.push(afterOpen);
        i += 1;
        while (i < bodyLines.length) {
          const cur = bodyLines[i];
          endLine = cur.line;
          const closeIdx = cur.text.indexOf('\\]');
          if (closeIdx !== -1) {
            const beforeClose = cur.text.slice(0, closeIdx);
            if (beforeClose.trim()) mathParts.push(beforeClose);
            i += 1;
            break;
          }
          mathParts.push(cur.text);
          i += 1;
        }
      }
      blocks.push({
        kind: 'equation',
        file: startFile,
        line: startLine,
        endLine,
        body: mathParts.join('\n').trim(),
        eqNum: null,
      });
      continue;
    }

    // Display math $$ ... $$
    if (trimmed.startsWith('$$')) {
      flushParagraph();
      const startFile = sl.file;
      const startLine = sl.line;
      let endLine = sl.line;
      const rest = trimmed.slice(2);
      const sameLineClose = rest.indexOf('$$');
      let bodyStr = '';
      if (sameLineClose !== -1) {
        bodyStr = rest.slice(0, sameLineClose);
        i += 1;
      } else {
        const parts = rest.trim() ? [rest] : [];
        i += 1;
        while (i < bodyLines.length) {
          const cur = bodyLines[i];
          endLine = cur.line;
          const idx = cur.text.indexOf('$$');
          if (idx !== -1) {
            const before = cur.text.slice(0, idx);
            if (before.trim()) parts.push(before);
            i += 1;
            break;
          }
          parts.push(cur.text);
          i += 1;
        }
        bodyStr = parts.join('\n');
      }
      blocks.push({
        kind: 'equation',
        file: startFile,
        line: startLine,
        endLine,
        body: bodyStr.trim(),
        eqNum: null,
      });
      continue;
    }

    // Environments \begin{...}
    const envMatch = trimmed.match(/^\\begin\{([a-zA-Z*]+)\}(.*)$/);
    if (envMatch) {
      const envName = envMatch[1];
      const envRest = envMatch[2] || '';
      flushParagraph();

      const startFile = sl.file;
      const startLine = sl.line;
      let endLine = sl.line;
      /** @type {SourceLine[]} */
      const envLines = [];

      const endTag = `\\end{${envName}}`;
      const sameLineEnd = envRest.indexOf(endTag);
      if (sameLineEnd !== -1) {
        const inner = envRest.slice(0, sameLineEnd).trim();
        if (inner) envLines.push({ text: inner, file: sl.file, line: sl.line });
        i += 1;
      } else {
        if (envRest.trim()) {
          envLines.push({ text: envRest.trim(), file: sl.file, line: sl.line });
        }
        i += 1;
        let depth = 1;
        while (i < bodyLines.length) {
          const cur = bodyLines[i];
          endLine = cur.line;
          if (cur.text.includes(`\\begin{${envName}}`)) depth += 1;
          if (cur.text.includes(endTag)) {
            depth -= 1;
            if (depth === 0) {
              const beforeEnd = cur.text.slice(0, cur.text.indexOf(endTag)).trim();
              if (beforeEnd) envLines.push({ text: beforeEnd, file: cur.file, line: cur.line });
              i += 1;
              break;
            }
          }
          envLines.push(cur);
          i += 1;
        }
      }

      // Equation / align
      if (envName === 'equation' || envName === 'equation*' || envName === 'align' || envName === 'align*') {
        const numbered = !envName.endsWith('*');
        let assignedNum = null;
        if (numbered) {
          state.eqNum += 1;
          assignedNum = state.eqNum;
          state.lastRefValue = String(state.eqNum);
        }
        const joined = envLines.map((l) => l.text).join('\n');
        if (assignedNum != null) {
          recordLabels(joined, String(assignedNum));
        }
        // Highlight the actual math content line for SyncTeX if available
        const contentLine = envLines.find((l) => {
          const t = l.text.trim();
          return t && !/^\\label\{[^}]+\}$/.test(t);
        });
        blocks.push({
          kind: envName.startsWith('align') ? 'align' : 'equation',
          file: contentLine ? contentLine.file : startFile,
          line: contentLine ? contentLine.line : startLine,
          endLine,
          body: joined.trim(),
          eqNum: assignedNum,
        });
        continue;
      }

      // Table wrapper containing tabular
      if (envName === 'table' || envName === 'table*') {
        state.tableNum += 1;
        const myTableNum = state.tableNum;
        state.lastRefValue = String(myTableNum);
        let caption = '';
        let colSpec = 'lcc';
        /** @type {SourceLine[]} */
        const tabLines = [];
        let insideTabular = false;

        for (const el of envLines) {
          recordLabels(el.text, String(myTableNum));
          const capMatch = el.text.match(/\\caption\s*\{/);
          if (capMatch && capMatch.index != null) {
            const g = readBracedGroup(el.text, el.text.indexOf('{', capMatch.index));
            if (g) caption = g.content;
          }
          const tabBegin = el.text.match(/\\begin\{tabular\}\s*\{([^}]*)\}/);
          if (tabBegin) {
            insideTabular = true;
            colSpec = tabBegin[1];
            continue;
          }
          if (el.text.includes('\\end{tabular}')) {
            insideTabular = false;
            continue;
          }
          if (insideTabular) {
            tabLines.push(el);
          }
        }

        blocks.push({
          kind: 'table',
          file: startFile,
          line: startLine,
          endLine,
          caption,
          tableNum: myTableNum,
          colSpec,
          lines: tabLines,
        });
        continue;
      }

      // Bare tabular outside table
      if (envName === 'tabular') {
        let colSpec = 'lcc';
        const specMatch = envRest.match(/^\s*\{([^}]*)\}/);
        if (specMatch) {
          colSpec = specMatch[1];
          if (envLines.length > 0 && envLines[0].line === startLine) {
            envLines.shift();
          }
        }
        blocks.push({
          kind: 'table',
          file: startFile,
          line: startLine,
          endLine,
          caption: '',
          colSpec,
          lines: envLines,
        });
        continue;
      }

      // Lists
      if (envName === 'itemize' || envName === 'enumerate') {
        /** @type {Array<{ text: string, file: string, line: number }>} */
        const listItems = [];
        for (const el of envLines) {
          const itemMatch = el.text.match(/^\s*\\item(?:\[[^\]]*\])?\s*(.*)$/);
          if (itemMatch) {
            listItems.push({ text: itemMatch[1], file: el.file, line: el.line });
          } else if (listItems.length > 0 && el.text.trim()) {
            listItems[listItems.length - 1].text += ` ${el.text.trim()}`;
          }
        }
        blocks.push({
          kind: 'list',
          ordered: envName === 'enumerate',
          items: listItems,
          file: startFile,
          line: startLine,
          endLine,
        });
        continue;
      }

      // Abstract
      if (envName === 'abstract') {
        blocks.push({
          kind: 'abstract',
          file: startFile,
          line: startLine,
          endLine,
          body: envLines.map((l) => l.text.trim()).filter(Boolean).join(' '),
        });
        continue;
      }

      // Proof
      if (envName === 'proof') {
        const subParsed = parseBodyBlocks(envLines, state);
        blocks.push({
          kind: 'proof',
          file: startFile,
          line: startLine,
          endLine,
          children: subParsed.blocks,
        });
        continue;
      }

      // Theorem-like environments
      if (Object.prototype.hasOwnProperty.call(THEOREM_ENVS, envName)) {
        state.thmCounters[envName] = (state.thmCounters[envName] || 0) + 1;
        const myNum = String(state.thmCounters[envName]);
        state.lastRefValue = myNum;
        const joined = envLines.map((l) => l.text).join('\n');
        recordLabels(joined, myNum);
        const subParsed = parseBodyBlocks(envLines, state);
        blocks.push({
          kind: 'theorem',
          env: envName,
          number: myNum,
          file: startFile,
          line: startLine,
          endLine,
          children: subParsed.blocks,
        });
        continue;
      }

      // Fallback: treat inner lines as regular body
      const nested = parseBodyBlocks(envLines, state);
      blocks.push(...nested.blocks);
      continue;
    }

    paraBuffer.push(sl);
    i += 1;
  }

  flushParagraph();
  return {
    blocks,
    labels: state.labels,
    hasBibliographyCmd: state.hasBibliographyCmd,
    hasMaketitle: state.hasMaketitle,
  };
}

/**
 * Renders parsed blocks into HTML fragments.
 *
 * @param {DocBlock[]} blocks
 * @param {RenderContext} ctx
 * @param {{ title: string, titleFile: string, titleLine: number, author: string, date: string }} meta
 * @param {{ activeFile?: string, highlightLine?: number, isNested?: boolean }} highlight
 * @returns {string}
 */
function renderBlocksHtml(blocks, ctx, meta, highlight) {
  /** @type {string[]} */
  const parts = [];

  const renderTitleBlock = () => {
    if (!meta.title && !meta.author) return '';
    const titleHtml = meta.title
      ? `<h1 class="doc-title" data-source-file="${escapeHtml(meta.titleFile)}" data-source-line="${meta.titleLine}">${renderInlineLatex(escapeHtml(meta.title), ctx)}</h1>`
      : '';
    const authorHtml = meta.author
      ? `<div class="doc-authors">${renderInlineLatex(escapeHtml(meta.author), ctx)}</div>`
      : '';
    const dateHtml = meta.date
      ? `<div class="doc-date">${renderInlineLatex(escapeHtml(meta.date), ctx)}</div>`
      : '';
    return `<header class="doc-header">${titleHtml}${authorHtml}${dateHtml}</header>`;
  };

  const renderReferencesBlock = () => {
    if (ctx.citeOrder.length === 0) return '';
    const items = ctx.citeOrder
      .map((key, idx) => {
        const entry = ctx.bibEntries.get(key);
        if (!entry) return '';
        return (
          `<li id="bib-${sanitizeDomId(key)}" class="bib-item" ` +
          `data-source-file="${escapeHtml(entry.sourceFile)}" data-source-line="${entry.sourceLine}">` +
          `<span class="bib-num">[${idx + 1}]</span>` +
          `<span class="bib-body">${formatBibEntryHtml(entry)}</span>` +
          `</li>`
        );
      })
      .filter(Boolean)
      .join('');
    if (!items) return '';
    return `<section class="doc-references"><h2 class="doc-h2 doc-h2--refs">References</h2><ol class="bib-list">${items}</ol></section>`;
  };

  let renderedTitle = false;
  let renderedRefs = false;

  for (const block of blocks) {
    if (block.kind === 'maketitle') {
      if (!renderedTitle) {
        parts.push(renderTitleBlock());
        renderedTitle = true;
      }
      continue;
    }

    if (block.kind === 'bibliography') {
      parts.push(renderReferencesBlock());
      renderedRefs = true;
      continue;
    }

    const attrs = `data-source-file="${escapeHtml(block.file)}" data-source-line="${block.line}"`;

    if (block.kind === 'heading') {
      const tag = block.level === 1 ? 'h2' : block.level === 2 ? 'h3' : 'h4';
      const cls = block.level === 1 ? 'doc-h2' : block.level === 2 ? 'doc-h3' : 'doc-h4';
      const prefix = block.number ? `<span class="doc-sec-num">${escapeHtml(block.number)}${block.level === 1 ? '.' : ''}</span> ` : '';
      parts.push(`<${tag} class="${cls}" ${attrs}>${prefix}${renderInlineLatex(escapeHtml(block.title || ''), ctx)}</${tag}>`);
      continue;
    }

    if (block.kind === 'paragraph') {
      parts.push(`<p class="doc-p" ${attrs}>${renderInlineLatex(escapeHtml(block.body || ''), ctx)}</p>`);
      continue;
    }

    if (block.kind === 'equation') {
      const cleaned = (block.body || '').replace(/\\label\{[^}]+\}/g, '').trim();
      const mathHtml = renderMath(escapeHtml(cleaned), { display: true });
      const numHtml = block.eqNum != null ? `<span class="doc-eq-num">(${block.eqNum})</span>` : '';
      const cls = block.eqNum != null ? 'doc-eq' : 'doc-eq doc-eq--unnumbered';
      parts.push(`<div class="${cls}" ${attrs}><span class="doc-eq-body">${mathHtml}</span>${numHtml}</div>`);
      continue;
    }

    if (block.kind === 'align') {
      const cleaned = (block.body || '').replace(/\\label\{[^}]+\}/g, '').trim();
      const rows = cleaned.split(/\\\\/).map((r) => r.trim()).filter(Boolean);
      const rowsHtml = rows
        .map((r) => `<div class="doc-align-row">${renderMath(escapeHtml(r.replace(/&/g, ' ')), { display: true })}</div>`)
        .join('');
      const numHtml = block.eqNum != null ? `<span class="doc-eq-num">(${block.eqNum})</span>` : '';
      parts.push(`<div class="doc-eq" ${attrs}><div class="doc-eq-body">${rowsHtml}</div>${numHtml}</div>`);
      continue;
    }

    if (block.kind === 'table') {
      const tableHtml = renderTabularHtml(block.lines || [], block.colSpec || 'lcc', ctx);
      const captionHtml = block.caption
        ? `<figcaption class="doc-table-caption"><strong>Table ${block.tableNum || 1}:</strong> ${renderInlineLatex(escapeHtml(block.caption), ctx)}</figcaption>`
        : '';
      parts.push(`<figure class="doc-table-wrap" ${attrs}>${captionHtml}${tableHtml}</figure>`);
      continue;
    }

    if (block.kind === 'list') {
      const tag = block.ordered ? 'ol' : 'ul';
      const itemsHtml = (block.items || [])
        .map(
          (item) =>
            `<li data-source-file="${escapeHtml(item.file)}" data-source-line="${item.line}">${renderInlineLatex(escapeHtml(item.text), ctx)}</li>`,
        )
        .join('');
      parts.push(`<${tag} class="doc-list" ${attrs}>${itemsHtml}</${tag}>`);
      continue;
    }

    if (block.kind === 'abstract') {
      parts.push(
        `<div class="doc-abstract" ${attrs}><div class="doc-abstract-label">Abstract</div><p class="doc-p">${renderInlineLatex(escapeHtml(block.body || ''), ctx)}</p></div>`,
      );
      continue;
    }

    if (block.kind === 'theorem') {
      const info = THEOREM_ENVS[block.env || 'theorem'] || { label: 'Theorem', italic: true };
      const innerHtml = renderBlocksHtml(
        block.children || [],
        ctx,
        { title: '', titleFile: '', titleLine: 1, author: '', date: '' },
        { isNested: true },
      );
      const bodyCls = info.italic ? 'doc-thm-body is-italic' : 'doc-thm-body';
      parts.push(
        `<div class="doc-theorem" ${attrs}><div class="doc-thm-head">${escapeHtml(info.label)} ${escapeHtml(block.number || '')}.</div><div class="${bodyCls}">${innerHtml}</div></div>`,
      );
      continue;
    }

    if (block.kind === 'proof') {
      const innerHtml = renderBlocksHtml(
        block.children || [],
        ctx,
        { title: '', titleFile: '', titleLine: 1, author: '', date: '' },
        { isNested: true },
      );
      parts.push(
        `<div class="doc-proof" ${attrs}><span class="doc-proof-label">Proof.</span> ${innerHtml}<span class="doc-qed" aria-label="Q.E.D.">&#x25a1;</span></div>`,
      );
      continue;
    }
  }

  if (!highlight.isNested) {
    if (!renderedTitle && (meta.title || meta.author)) {
      parts.unshift(renderTitleBlock());
    }
    if (!renderedRefs && ctx.citeOrder.length > 0) {
      parts.push(renderReferencesBlock());
    }
  }

  let html = parts.join('\n');

  // Apply SyncTeX highlight class if highlightLine was requested at top level
  if (highlight.activeFile && typeof highlight.highlightLine === 'number' && highlight.highlightLine > 0) {
    html = applySyncTeXHighlightToHtml(html, highlight.activeFile, highlight.highlightLine);
  }

  return html;
}

/**
 * Adds `is-synctex` to the closest matching `[data-source-file][data-source-line]`
 * element in the rendered HTML string.
 *
 * @param {string} html
 * @param {string} activeFile
 * @param {number} highlightLine
 * @returns {string}
 */
function applySyncTeXHighlightToHtml(html, activeFile, highlightLine) {
  const escapedFile = escapeHtml(activeFile);
  const tagRe = /<([a-z0-9]+)\b([^>]*\bdata-source-file="([^"]*)"[^>]*\bdata-source-line="(\d+)"[^>]*)>/gi;

  /** @type {Array<{ index: number, full: string, tag: string, attrs: string, line: number }>} */
  const candidates = [];
  let match;
  while ((match = tagRe.exec(html)) !== null) {
    if (match[3] !== escapedFile) continue;
    candidates.push({
      index: match.index,
      full: match[0],
      tag: match[1],
      attrs: match[2],
      line: Number(match[4]),
    });
  }
  if (candidates.length === 0) return html;

  // Prefer the closest candidate with line <= highlightLine; otherwise nearest overall
  let best = candidates[0];
  let bestScore = Infinity;
  for (const c of candidates) {
    const diff = highlightLine - c.line;
    const score = diff >= 0 ? diff : Math.abs(diff) + 10000;
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }

  let updatedTag;
  if (/\bclass="([^"]*)"/.test(best.attrs)) {
    updatedTag = `<${best.tag}${best.attrs.replace(/\bclass="([^"]*)"/, 'class="$1 is-synctex"')}>`;
  } else {
    updatedTag = `<${best.tag} class="is-synctex"${best.attrs}>`;
  }

  return html.slice(0, best.index) + updatedTag + html.slice(best.index + best.full.length);
}

/**
 * Solarized8 Light print stylesheet embedded inside the iframe srcdoc.
 * Strictly Solarized8 Light 16-color palette, ZERO box-shadow, ZERO script.
 */
const IFRAME_PRINT_CSS = `
:root {
  --sol-base3: #fdf6e3;
  --sol-base2: #eee8d5;
  --sol-base1: #93a1a1;
  --sol-base0: #839496;
  --sol-base00: #657b83;
  --sol-base01: #586e75;
  --sol-base02: #073642;
  --sol-base03: #002b36;
  --sol-blue: #268bd2;
  --sol-cyan: #2aa198;
  --sol-green: #859900;
  --sol-yellow: #b58900;
  --sol-orange: #cb4b16;
  --sol-red: #dc322f;
  --font-serif: 'Charter', 'Bitstream Charter', 'Iowan Old Style', 'Palatino Linotype', Georgia, Cambria, serif;
  --font-mono: 'JetBrains Mono', 'Fira Code', ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--sol-base1);
  color: var(--sol-base03);
  font-family: var(--font-serif);
  font-size: 13px;
  line-height: 1.56;
  -webkit-font-smoothing: antialiased;
}
.doc-canvas {
  padding: 12px 14px;
  min-height: 100vh;
}
.doc-sheet {
  background: var(--sol-base3);
  border: 1px solid var(--sol-base01);
  padding: 18px 22px 24px;
  max-width: 680px;
  margin: 0 auto;
}
.doc-folio {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sol-base01);
  border-bottom: 1px solid rgba(7, 54, 66, 0.24);
  padding-bottom: 6px;
  margin-bottom: 14px;
}
.doc-header {
  text-align: center;
  margin-bottom: 14px;
}
.doc-title {
  margin: 0 0 4px;
  font-size: 16.5px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--sol-base03);
}
.doc-authors {
  font-size: 11.5px;
  font-style: italic;
  color: var(--sol-base01);
}
.doc-date {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--sol-base01);
  margin-top: 2px;
}
.doc-h2 {
  margin: 15px 0 6px;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--sol-base03);
  border-bottom: 1px solid rgba(7, 54, 66, 0.14);
  padding-bottom: 2px;
}
.doc-h3 {
  margin: 11px 0 4px;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--sol-base02);
}
.doc-h4 {
  margin: 9px 0 3px;
  font-size: 12px;
  font-weight: 700;
  font-style: italic;
  color: var(--sol-base02);
}
.doc-sec-num {
  color: var(--sol-base01);
  font-variant-numeric: tabular-nums;
}
.doc-p {
  margin: 0 0 8px;
  color: var(--sol-base02);
  text-align: justify;
  hyphens: auto;
}
.doc-abstract {
  margin: 10px 14px 12px;
  padding: 8px 12px;
  background: var(--sol-base2);
  border-left: 2px solid var(--sol-base01);
}
.doc-abstract-label {
  font-family: var(--font-mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sol-base01);
  margin-bottom: 3px;
}
.doc-eq {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 9px 0;
  padding: 7px 10px;
  background: rgba(238, 232, 213, 0.55);
  border-left: 2px solid rgba(7, 54, 66, 0.24);
  font-size: 13.5px;
  color: var(--sol-base03);
  overflow-x: auto;
}
.doc-eq--unnumbered {
  justify-content: center;
}
.doc-eq-body {
  flex: 1;
  text-align: center;
  line-height: 1.65;
}
.doc-eq-num {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--sol-base01);
  flex-shrink: 0;
}
.doc-align-row {
  margin: 2px 0;
}
.math-inline {
  font-family: var(--font-serif);
  color: var(--sol-base03);
  white-space: nowrap;
}
.math-var {
  font-style: italic;
}
.math-rm, .math-text, .math-op-name {
  font-style: normal;
}
.math-bf {
  font-weight: 700;
  font-style: normal;
}
.math-cal {
  font-style: normal;
  font-size: 1.05em;
}
.math-bb {
  font-style: normal;
}
.math-bigop {
  font-size: 1.28em;
  vertical-align: -0.06em;
  margin-right: 1px;
}
.math-delim {
  font-size: 1.12em;
  font-style: normal;
  padding: 0 1px;
}
.math-frac {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  vertical-align: middle;
  margin: 0 2px;
  line-height: 1.08;
  font-size: 0.88em;
}
.math-frac--compact {
  font-size: 0.78em;
}
.math-num {
  padding: 0 3px 1px;
  border-bottom: 1px solid var(--sol-base03);
}
.math-den {
  padding: 1px 3px 0;
}
.math-sqrt {
  display: inline-flex;
  align-items: baseline;
}
.math-root {
  font-size: 0.65em;
  margin-right: -2px;
}
.math-sqrt-sym {
  font-size: 1.06em;
  line-height: 1;
}
.math-radicand {
  border-top: 1px solid var(--sol-base03);
  padding: 0 2px;
  line-height: 1.18;
}
.math-overline {
  border-top: 1px solid var(--sol-base03);
  padding-top: 1px;
}
.math-sup, .math-sub {
  font-size: 0.72em;
  line-height: 0;
}
.math-subsup {
  display: inline-flex;
  flex-direction: column;
  vertical-align: middle;
  font-size: 0.72em;
  line-height: 1.05;
  margin: 0 1px;
  text-align: left;
}
.math-subsup sup, .math-subsup sub {
  position: static;
  font-size: 1em;
  line-height: 1.05;
  vertical-align: baseline;
}
.doc-table-wrap {
  margin: 11px 0;
}
.doc-table-caption {
  font-size: 11px;
  color: var(--sol-base01);
  margin-bottom: 5px;
  text-align: center;
}
.doc-booktabs {
  width: 100%;
  border-collapse: collapse;
  font-size: 11.5px;
  border-top: 1.5px solid var(--sol-base03);
  border-bottom: 1.5px solid var(--sol-base03);
}
.doc-booktabs th {
  font-weight: 700;
  color: var(--sol-base03);
  padding: 4px 8px;
  border-bottom: 1px solid var(--sol-base02);
  background: rgba(238, 232, 213, 0.45);
}
.doc-booktabs td {
  padding: 3.5px 8px;
  color: var(--sol-base02);
  font-variant-numeric: tabular-nums;
}
.doc-theorem {
  margin: 10px 0;
  padding: 8px 11px;
  background: var(--sol-base2);
  border-left: 3px solid var(--sol-blue);
}
.doc-thm-head {
  font-weight: 700;
  color: var(--sol-base03);
  margin-bottom: 3px;
}
.doc-thm-body.is-italic {
  font-style: italic;
}
.doc-thm-body .doc-p:last-child,
.doc-proof .doc-p:last-child {
  margin-bottom: 0;
}
.doc-proof {
  margin: 8px 0 10px;
  padding-left: 10px;
  border-left: 2px solid rgba(7, 54, 66, 0.2);
  color: var(--sol-base02);
}
.doc-proof-label {
  font-style: italic;
  font-weight: 700;
  color: var(--sol-base03);
}
.doc-qed {
  display: inline-block;
  float: right;
  font-style: normal;
  color: var(--sol-base01);
}
.doc-list {
  margin: 6px 0 9px;
  padding-left: 20px;
  color: var(--sol-base02);
}
.doc-list li {
  margin-bottom: 3px;
}
.doc-code {
  font-family: var(--font-mono);
  font-size: 0.88em;
  background: var(--sol-base2);
  padding: 0 3px;
  border-radius: 2px;
}
.doc-smallcaps {
  font-variant: small-caps;
}
.doc-footnote {
  font-size: 0.85em;
  color: var(--sol-base01);
}
.cite-ref {
  font-style: normal;
  color: var(--sol-blue);
  font-weight: 600;
}
.cite-link {
  color: inherit;
  text-decoration: none;
}
.cite-link:hover {
  text-decoration: underline;
}
.cite-missing, .xref--missing {
  color: var(--sol-red);
  font-weight: 700;
}
.xref {
  color: var(--sol-blue);
  font-weight: 600;
}
.doc-references {
  margin-top: 16px;
  padding-top: 8px;
  border-top: 1px solid rgba(7, 54, 66, 0.24);
}
.doc-h2--refs {
  border-bottom: none;
  margin-top: 0;
}
.bib-list {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  font-size: 11px;
  line-height: 1.48;
  color: var(--sol-base02);
}
.bib-item {
  display: flex;
  gap: 7px;
  margin-bottom: 5px;
  padding: 2px 4px;
  border-radius: 2px;
}
.bib-num {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  color: var(--sol-base01);
  flex-shrink: 0;
}
[data-source-line] {
  cursor: pointer;
  transition: background-color 120ms ease;
}
[data-source-line]:hover {
  background: rgba(38, 139, 210, 0.08);
}
.is-synctex {
  background: rgba(42, 161, 152, 0.16) !important;
  border-left: 3px solid var(--sol-cyan) !important;
  padding-left: 7px;
}
tr.is-synctex td, tr.is-synctex th {
  background: rgba(42, 161, 152, 0.16) !important;
}
`;

/**
 * Pure-JS, zero-dependency, XSS-safe LaTeX-to-HTML document renderer.
 * Produces a complete self-contained HTML string with Solarized8 Light print
 * styling and zero `<script>` tags (100% CSP-safe for `<iframe sandbox="allow-same-origin">`).
 *
 * @param {PreviewFileMap | Map<string, string> | string} filesInput
 * @param {{ activeFile?: string, highlightLine?: number }} [options]
 * @returns {string}
 */
export function renderLatexPreviewHtml(filesInput, { activeFile, highlightLine } = {}) {
  const files = normalizeFiles(filesInput);
  const rootFile = chooseRootTexFile(files, activeFile);
  const allLines = expandSourceLines(files, rootFile);

  const { meta, bodyLines } = splitPreambleAndBody(allLines);
  const parsed = parseBodyBlocks(bodyLines);
  const bibEntries = parseBibFiles(files);

  /** @type {RenderContext} */
  const ctx = {
    labels: parsed.labels,
    bibEntries,
    citeOrder: [],
    citeNumbers: new Map(),
  };

  const renderedBody = renderBlocksHtml(parsed.blocks, ctx, meta, {
    activeFile: activeFile || rootFile,
    highlightLine,
  });

  const folioTitle = (meta.title || 'SPECTRAL STABILITY')
    .replace(/\\[a-zA-Z]+\{([^}]*)\}/g, '$1')
    .replace(/[$\\{}]/g, '')
    .trim()
    .slice(0, 32)
    .toUpperCase();

  const safeTitle = escapeHtml(meta.title || 'MilevaTeX Live Preview');

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    `<title>${safeTitle}</title>`,
    `<style>${IFRAME_PRINT_CSS}</style>`,
    '</head>',
    '<body>',
    '<main class="doc-canvas">',
    '<article class="doc-sheet">',
    `<div class="doc-folio"><span>${escapeHtml(folioTitle)}</span><span>LIVE PREVIEW · SOLARIZED8 LIGHT</span></div>`,
    renderedBody || '<p class="doc-p">Start typing LaTeX on the left to see live typeset output.</p>',
    '</article>',
    '</main>',
    '</body>',
    '</html>',
  ].join('\n');
}

// ============================================================================
// Interactive Landing Preview Controller
// ============================================================================

/**
 * Counts approximate prose/source words across all `.tex` files in the project.
 *
 * @param {PreviewFileMap} files
 * @returns {number}
 */
function countProjectWords(files) {
  let total = 0;
  for (const [name, content] of Object.entries(files)) {
    if (!name.endsWith('.tex')) continue;
    const cleaned = String(content ?? '')
      .replace(/%.*$/gm, ' ')
      .replace(/\\[a-zA-Z]+\*?/g, ' ')
      .replace(/[{}[\]$_^\\&~]/g, ' ');
    const tokens = cleaned.match(/[A-Za-z0-9]+/g);
    if (tokens) total += tokens.length;
  }
  return total;
}

/**
 * Returns 1-based `{ line, col }` for a selection index inside `text`.
 *
 * @param {string} text
 * @param {number} index
 * @returns {{ line: number, col: number }}
 */
function getLineColFromIndex(text, index) {
  const safeIdx = Math.max(0, Math.min(index, text.length));
  const before = text.slice(0, safeIdx);
  const lines = before.split('\n');
  return {
    line: lines.length,
    col: lines[lines.length - 1].length + 1,
  };
}

/**
 * Returns the character start/end offsets for a 1-based line number inside `text`.
 *
 * @param {string} text
 * @param {number} targetLine
 * @returns {{ start: number, end: number }}
 */
function getOffsetsForLine(text, targetLine) {
  const lines = text.split('\n');
  const clamped = Math.max(1, Math.min(targetLine, lines.length));
  let offset = 0;
  for (let i = 0; i < clamped - 1; i += 1) {
    offset += lines[i].length + 1;
  }
  return {
    start: offset,
    end: offset + lines[clamped - 1].length,
  };
}

/**
 * Sorts project filenames so `main.tex`, `sections/proof.tex`, `refs.bib` come first.
 *
 * @param {PreviewFileMap} files
 * @returns {string[]}
 */
function getOrderedFileNames(files) {
  return Object.keys(files).sort((a, b) => {
    const ai = FILE_ORDER_PRIORITY.indexOf(a);
    const bi = FILE_ORDER_PRIORITY.indexOf(b);
    if (ai !== -1 && bi !== -1) return ai - bi;
    if (ai !== -1) return -1;
    if (bi !== -1) return 1;
    return a.localeCompare(b);
  });
}

/**
 * Hydrates the `.fp-mock-window` inside `container` into a fully interactive
 * split-pane LaTeX editor + live sandboxed iframe preview with bidirectional SyncTeX.
 *
 * @param {{
 *   container: Element | null | undefined,
 *   onOpenInEditor?: (files: PreviewFileMap) => void
 * }} options
 */
export function createLandingPreviewController({ container, onOpenInEditor } = { container: null }) {
  const noop = {
    destroy() {},
    getFiles() {
      return { ...DEFAULT_PREVIEW_FILES };
    },
    setActiveFile() {},
    renderNow() {},
    syncToPreview() {},
    reset() {},
  };

  if (!container || typeof document === 'undefined') {
    return noop;
  }

  const mockWindow = container.classList.contains('fp-mock-window')
    ? container
    : container.querySelector('.fp-mock-window');
  if (!mockWindow) {
    return noop;
  }

  /** @type {PreviewFileMap} */
  let files = { ...DEFAULT_PREVIEW_FILES };
  let activeFile = 'main.tex';
  let syncedFile = 'main.tex';
  let syncedLine = 24;
  let lastRenderMs = 1;
  let pendingSyncScroll = false;
  let preserveIframeScrollTop = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let debounceTimer = null;
  let destroyed = false;

  // Make interactive preview accessible to keyboard & screen readers
  mockWindow.removeAttribute('aria-hidden');
  mockWindow.classList.add('is-interactive');
  mockWindow.setAttribute('role', 'region');
  mockWindow.setAttribute('aria-label', 'Interactive live LaTeX preview');

  // Build hydrated DOM structure using the exact .fp-mock-* hooks
  mockWindow.innerHTML = '';

  // 1. Topbar
  const topbar = document.createElement('div');
  topbar.className = 'fp-mock-topbar';

  const topbarLeft = document.createElement('div');
  topbarLeft.className = 'fp-mock-topbar-left';

  const brand = document.createElement('span');
  brand.className = 'fp-mock-brand';
  brand.textContent = 'MILEVATEX';

  const roomPill = document.createElement('span');
  roomPill.className = 'fp-mock-pill';
  roomPill.textContent = '#demo-7f4a9c2e';

  const e2ePill = document.createElement('span');
  e2ePill.className = 'fp-mock-pill fp-mock-pill--cyan';
  e2ePill.textContent = 'E2E';

  const activeTabEl = document.createElement('span');
  activeTabEl.className = 'fp-mock-tab';
  activeTabEl.textContent = activeFile;

  topbarLeft.append(brand, roomPill, e2ePill, activeTabEl);

  const topbarRight = document.createElement('div');
  topbarRight.className = 'fp-mock-topbar-right';

  const statusPill = document.createElement('span');
  statusPill.className = 'fp-mock-pill fp-mock-pill--green';
  statusPill.textContent = '✓ Live · 1ms';

  const syncBtn = document.createElement('button');
  syncBtn.type = 'button';
  syncBtn.className = 'fp-mock-pill fp-mock-btn fp-mock-action-btn';
  syncBtn.dataset.previewAction = 'sync';
  syncBtn.dataset.action = 'sync';
  syncBtn.textContent = 'Sync → PDF';
  syncBtn.title = 'Highlight and scroll preview to current cursor line (Ctrl+Enter)';

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'fp-mock-pill fp-mock-btn fp-mock-action-btn';
  resetBtn.dataset.previewAction = 'reset';
  resetBtn.dataset.action = 'reset';
  resetBtn.textContent = 'Reset';
  resetBtn.title = 'Restore default example files';

  const openEditorBtn = document.createElement('button');
  openEditorBtn.type = 'button';
  openEditorBtn.className = 'fp-mock-pill fp-mock-btn fp-mock-action-btn fp-mock-action-btn--primary';
  openEditorBtn.dataset.previewAction = 'open';
  openEditorBtn.dataset.action = 'open-editor';
  openEditorBtn.textContent = 'Open in Editor →';
  openEditorBtn.title = 'Create a real collaborative room with these files';

  topbarRight.append(statusPill, syncBtn, resetBtn, openEditorBtn);
  topbar.append(topbarLeft, topbarRight);

  // 2. Main 3-pane grid
  const panes = document.createElement('div');
  panes.className = 'fp-mock-panes';

  // Sidebar: Files + dynamic Outline
  const sidebar = document.createElement('aside');
  sidebar.className = 'fp-mock-sidebar';
  sidebar.setAttribute('aria-label', 'Project files and document outline');

  const filesGroup = document.createElement('div');
  filesGroup.className = 'fp-mock-side-group';
  const filesHeading = document.createElement('div');
  filesHeading.className = 'fp-mock-side-heading';
  filesHeading.textContent = 'FILES';
  const filesListEl = document.createElement('div');
  filesListEl.className = 'fp-mock-file-list';
  filesGroup.append(filesHeading, filesListEl);

  const outlineGroup = document.createElement('div');
  outlineGroup.className = 'fp-mock-side-group';
  const outlineHeading = document.createElement('div');
  outlineHeading.className = 'fp-mock-side-heading';
  outlineHeading.textContent = 'OUTLINE';
  const outlineListEl = document.createElement('div');
  outlineListEl.className = 'fp-mock-outline-list';
  outlineGroup.append(outlineHeading, outlineListEl);

  sidebar.append(filesGroup, outlineGroup);

  // Code editor pane: synced gutter + textarea
  const editorPane = document.createElement('div');
  editorPane.className = 'fp-mock-editor is-interactive';

  const gutterEl = document.createElement('div');
  gutterEl.className = 'fp-mock-gutter';
  gutterEl.setAttribute('aria-hidden', 'true');

  const textarea = document.createElement('textarea');
  textarea.className = 'fp-mock-textarea';
  textarea.spellcheck = false;
  textarea.autocomplete = 'off';
  textarea.setAttribute('autocorrect', 'off');
  textarea.setAttribute('autocapitalize', 'off');
  textarea.setAttribute('wrap', 'off');
  textarea.setAttribute('aria-label', 'Editable LaTeX source');
  textarea.value = files[activeFile] || '';

  editorPane.append(gutterEl, textarea);

  // Preview pane: sandboxed iframe
  const previewPane = document.createElement('div');
  previewPane.className = 'fp-mock-preview is-interactive';

  const iframe = document.createElement('iframe');
  iframe.className = 'fp-mock-iframe';
  iframe.setAttribute('sandbox', 'allow-same-origin');
  iframe.setAttribute('title', 'Live typeset LaTeX preview');

  previewPane.append(iframe);
  panes.append(sidebar, editorPane, previewPane);

  // 3. Status bar
  const statusbar = document.createElement('div');
  statusbar.className = 'fp-mock-statusbar';
  const statusLeftEl = document.createElement('span');
  const statusRightEl = document.createElement('span');
  statusRightEl.textContent = 'Click preview to sync · Ctrl+Enter · Solarized8 Light';
  statusbar.append(statusLeftEl, statusRightEl);

  mockWindow.append(topbar, panes, statusbar);

  // --------------------------------------------------------------------------
  // Rendering & UI Sync Helpers
  // --------------------------------------------------------------------------

  /**
   * Updates the synced line-number gutter to match textarea lines & active line.
   */
  function updateGutter() {
    const content = textarea.value;
    const lineCount = Math.max(1, content.split('\n').length);
    const { line: cursorLine } = getLineColFromIndex(content, textarea.selectionStart);

    const frag = document.createDocumentFragment();
    for (let ln = 1; ln <= lineCount; ln += 1) {
      const row = document.createElement('div');
      row.className = 'fp-mock-gutter-ln';
      if (ln === cursorLine) row.classList.add('is-active');
      if (activeFile === syncedFile && ln === syncedLine) row.classList.add('is-synctex');
      row.textContent = String(ln);
      frag.append(row);
    }
    gutterEl.innerHTML = '';
    gutterEl.append(frag);
    gutterEl.scrollTop = textarea.scrollTop;
  }

  /**
   * Updates the status bar with file, cursor position, word count, and optional note.
   *
   * @param {string} [note]
   */
  function updateStatusBar(note) {
    const { line, col } = getLineColFromIndex(textarea.value, textarea.selectionStart);
    const words = countProjectWords(files);
    const wordLabel = `${words.toLocaleString('en-US')} ${words === 1 ? 'word' : 'words'}`;
    const suffix = note ? note : 'SyncTeX ready';
    statusLeftEl.textContent = `${activeFile} · Ln ${line}, Col ${col} · ${wordLabel} · ${suffix}`;
  }

  /**
   * Re-renders the Explorer file list.
   */
  function renderFileList() {
    const names = getOrderedFileNames(files);
    const frag = document.createDocumentFragment();
    for (const name of names) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fp-mock-tree-row';
      btn.dataset.file = name;
      if (name === activeFile) {
        btn.classList.add('is-active');
        btn.setAttribute('aria-current', 'true');
      }

      const labelSpan = document.createElement('span');
      labelSpan.textContent = name;
      btn.append(labelSpan);

      if (name === 'main.tex') {
        const dot = document.createElement('span');
        dot.className = 'fp-mock-dot fp-mock-dot--blue';
        btn.append(dot);
      } else if (name === 'sections/proof.tex') {
        const dot = document.createElement('span');
        dot.className = 'fp-mock-dot fp-mock-dot--orange';
        btn.append(dot);
      }

      frag.append(btn);
    }
    filesListEl.innerHTML = '';
    filesListEl.append(frag);
  }

  /**
   * Re-renders the dynamic Outline from `\section` / `\subsection`.
   */
  function renderOutline() {
    const items = extractLatexOutline(files);
    const { line: cursorLine } = getLineColFromIndex(textarea.value, textarea.selectionStart);

    // Find current active outline entry in activeFile
    let currentIdx = -1;
    for (let idx = 0; idx < items.length; idx += 1) {
      if (items[idx].file === activeFile && items[idx].line <= cursorLine) {
        currentIdx = idx;
      }
    }

    const frag = document.createDocumentFragment();
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'fp-mock-outline-row';
      empty.textContent = 'No sections yet';
      frag.append(empty);
    } else {
      items.forEach((item, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fp-mock-outline-row';
        if (item.level > 1) btn.classList.add('fp-mock-outline-row--sub');
        if (idx === currentIdx) btn.classList.add('is-current');
        btn.dataset.file = item.file;
        btn.dataset.line = String(item.line);
        btn.textContent = item.number ? `${item.number} ${item.title}` : item.title;
        frag.append(btn);
      });
    }

    outlineListEl.innerHTML = '';
    outlineListEl.append(frag);
  }

  /**
   * Highlights and optionally scrolls to the matching source block inside the iframe.
   *
   * @param {string} targetFile
   * @param {number} targetLine
   * @param {{ scroll?: boolean }} [opts]
   * @returns {boolean}
   */
  function highlightInsideIframe(targetFile, targetLine, { scroll = true } = {}) {
    const doc = iframe.contentDocument;
    if (!doc) return false;

    const allTagged = Array.from(doc.querySelectorAll('[data-source-file][data-source-line]'));
    for (const el of allTagged) {
      el.classList.remove('is-synctex');
    }

    const matching = allTagged.filter((el) => el.getAttribute('data-source-file') === targetFile);
    if (matching.length === 0) return false;

    let best = matching[0];
    let bestScore = Infinity;
    for (const el of matching) {
      const ln = Number(el.getAttribute('data-source-line') || 0);
      const diff = targetLine - ln;
      const score = diff >= 0 ? diff : Math.abs(diff) + 10000;
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }

    best.classList.add('is-synctex');
    if (scroll && typeof best.scrollIntoView === 'function') {
      best.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    return true;
  }

  /**
   * Jumps the textarea cursor & scroll to a given file and 1-based line number.
   *
   * @param {string} targetFile
   * @param {number} targetLine
   * @param {{ focus?: boolean, statusNote?: string }} [opts]
   */
  function jumpEditorToLine(targetFile, targetLine, { focus = true, statusNote } = {}) {
    if (Object.prototype.hasOwnProperty.call(files, targetFile) && targetFile !== activeFile) {
      setActiveFile(targetFile);
    }
    const content = textarea.value;
    const { start, end } = getOffsetsForLine(content, targetLine);
    syncedFile = activeFile;
    syncedLine = targetLine;

    if (focus) textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(start, end);

    // Scroll textarea to center target line cleanly
    const computed = typeof window !== 'undefined' && window.getComputedStyle
      ? window.getComputedStyle(textarea)
      : null;
    const lineHeight = computed ? parseFloat(computed.lineHeight) || 20 : 20;
    const targetTop = Math.max(0, (targetLine - 1) * lineHeight - textarea.clientHeight * 0.35);
    textarea.scrollTop = targetTop;
    gutterEl.scrollTop = textarea.scrollTop;

    updateGutter();
    renderOutline();
    updateStatusBar(statusNote);
  }

  /**
   * Switches the active file in the code editor.
   *
   * @param {string} fileName
   */
  function setActiveFile(fileName) {
    if (!Object.prototype.hasOwnProperty.call(files, fileName)) return;
    files[activeFile] = textarea.value;
    activeFile = fileName;
    activeTabEl.textContent = activeFile;
    textarea.value = files[activeFile] || '';
    textarea.scrollTop = 0;
    textarea.setSelectionRange(0, 0);
    renderFileList();
    updateGutter();
    renderOutline();
    updateStatusBar();
  }

  /**
   * Renders the current files into the iframe via `srcdoc`.
   *
   * @param {{ scrollToSync?: boolean }} [opts]
   */
  function renderNow({ scrollToSync = false } = {}) {
    if (destroyed) return;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }

    // Preserve scroll position when re-rendering during typing
    if (!scrollToSync && iframe.contentWindow) {
      try {
        preserveIframeScrollTop = iframe.contentWindow.scrollY || 0;
      } catch {
        preserveIframeScrollTop = 0;
      }
    }

    pendingSyncScroll = scrollToSync;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const html = renderLatexPreviewHtml(files, {
      activeFile: syncedFile,
      highlightLine: syncedLine,
    });
    const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0));
    lastRenderMs = elapsed;
    statusPill.textContent = `✓ Live · ${lastRenderMs}ms`;

    iframe.srcdoc = html;
    renderOutline();
    updateStatusBar();
  }

  /**
   * Schedules a debounced 180ms re-render.
   */
  function scheduleRender() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      renderNow({ scrollToSync: false });
    }, PREVIEW_DEBOUNCE_MS);
  }

  /**
   * Syncs the current editor cursor line to the preview iframe.
   */
  function syncToPreview() {
    files[activeFile] = textarea.value;
    const { line } = getLineColFromIndex(textarea.value, textarea.selectionStart);
    syncedFile = activeFile;
    syncedLine = line;
    updateGutter();

    if (debounceTimer) {
      renderNow({ scrollToSync: true });
      updateStatusBar(`Synced → Preview (${activeFile}:${line})`);
      return;
    }

    const found = highlightInsideIframe(syncedFile, syncedLine, { scroll: true });
    if (!found) {
      renderNow({ scrollToSync: true });
    }
    updateStatusBar(`Synced → Preview (${activeFile}:${line})`);
  }

  /**
   * Restores `DEFAULT_PREVIEW_FILES` and re-renders cleanly.
   */
  function reset() {
    files = { ...DEFAULT_PREVIEW_FILES };
    activeFile = 'main.tex';
    syncedFile = 'main.tex';
    syncedLine = 24;
    activeTabEl.textContent = activeFile;
    textarea.value = files[activeFile];
    textarea.scrollTop = 0;
    textarea.setSelectionRange(0, 0);
    renderFileList();
    updateGutter();
    renderNow({ scrollToSync: false });
    updateStatusBar('Reset to default example');
  }

  // --------------------------------------------------------------------------
  // Event Listeners
  // --------------------------------------------------------------------------

  const handleIframeLoad = () => {
    if (destroyed) return;
    const doc = iframe.contentDocument;
    if (!doc) return;

    if (pendingSyncScroll) {
      pendingSyncScroll = false;
      highlightInsideIframe(syncedFile, syncedLine, { scroll: true });
    } else if (preserveIframeScrollTop > 0 && iframe.contentWindow) {
      try {
        iframe.contentWindow.scrollTo(0, preserveIframeScrollTop);
      } catch {
        // ignore
      }
    }

    // Reverse SyncTeX: clicking any rendered block jumps editor to file & line
    doc.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;

      // Clicking a citation link [1] jumps to the corresponding refs.bib entry
      const citeLink = target.closest('a.cite-link');
      if (citeLink) {
        event.preventDefault();
        const href = citeLink.getAttribute('href') || '';
        if (href.startsWith('#')) {
          const bibEl = doc.getElementById(href.slice(1));
          const bibFile = bibEl?.getAttribute('data-source-file') || '';
          const bibLine = Number(bibEl?.getAttribute('data-source-line') || 0);
          if (bibEl && bibFile && Number.isFinite(bibLine) && bibLine >= 1) {
            highlightInsideIframe(bibFile, bibLine, { scroll: true });
            jumpEditorToLine(bibFile, bibLine, {
              focus: true,
              statusNote: `Synced ← Citation (${bibFile}:${bibLine})`,
            });
            return;
          }
        }
      }

      const tagged = target.closest('[data-source-file][data-source-line]');
      if (!tagged) return;

      const file = tagged.getAttribute('data-source-file') || '';
      const line = Number(tagged.getAttribute('data-source-line') || 0);
      if (!file || !Number.isFinite(line) || line < 1) return;

      highlightInsideIframe(file, line, { scroll: false });
      jumpEditorToLine(file, line, {
        focus: true,
        statusNote: `Synced ← Preview (${file}:${line})`,
      });
    });
  };

  const handleTextareaInput = () => {
    files[activeFile] = textarea.value;
    updateGutter();
    renderOutline();
    updateStatusBar();
    scheduleRender();
  };

  const handleTextareaScroll = () => {
    gutterEl.scrollTop = textarea.scrollTop;
  };

  const handleCursorMove = () => {
    updateGutter();
    renderOutline();
    updateStatusBar();
  };

  /**
   * @param {KeyboardEvent} event
   */
  const handleTextareaKeydown = (event) => {
    // Ctrl+Enter / Cmd+Enter forces immediate re-render + SyncTeX scroll
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      files[activeFile] = textarea.value;
      const { line } = getLineColFromIndex(textarea.value, textarea.selectionStart);
      syncedFile = activeFile;
      syncedLine = line;
      renderNow({ scrollToSync: true });
      updateStatusBar(`Synced → Preview (${activeFile}:${line})`);
      return;
    }

    // Tab inserts 2 spaces; Shift+Tab removes up to 2 leading spaces
    if (event.key === 'Tab') {
      event.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const val = textarea.value;

      if (event.shiftKey) {
        const lineStart = val.lastIndexOf('\n', start - 1) + 1;
        const prefix = val.slice(lineStart, lineStart + 2);
        const removeCount = prefix === '  ' ? 2 : prefix.startsWith(' ') ? 1 : 0;
        if (removeCount > 0) {
          textarea.value = val.slice(0, lineStart) + val.slice(lineStart + removeCount);
          const nextStart = Math.max(lineStart, start - removeCount);
          const nextEnd = Math.max(nextStart, end - removeCount);
          textarea.setSelectionRange(nextStart, nextEnd);
          handleTextareaInput();
        }
        return;
      }

      textarea.value = `${val.slice(0, start)}  ${val.slice(end)}`;
      textarea.setSelectionRange(start + 2, start + 2);
      handleTextareaInput();
    }
  };

  /**
   * @param {MouseEvent} event
   */
  const handleSidebarClick = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const fileBtn = target.closest('.fp-mock-tree-row');
    if (fileBtn && fileBtn.getAttribute('data-file')) {
      const targetFile = fileBtn.getAttribute('data-file') || '';
      setActiveFile(targetFile);
      return;
    }

    const outlineBtn = target.closest('.fp-mock-outline-row');
    if (outlineBtn && outlineBtn.getAttribute('data-file') && outlineBtn.getAttribute('data-line')) {
      const targetFile = outlineBtn.getAttribute('data-file') || '';
      const targetLine = Number(outlineBtn.getAttribute('data-line') || 1);
      jumpEditorToLine(targetFile, targetLine, {
        focus: true,
        statusNote: `Jumped to ${targetFile}:${targetLine}`,
      });
      highlightInsideIframe(targetFile, targetLine, { scroll: true });
    }
  };

  const handleSyncClick = () => syncToPreview();
  const handleResetClick = () => reset();
  const handleOpenInEditorClick = () => {
    files[activeFile] = textarea.value;
    if (typeof onOpenInEditor === 'function') {
      onOpenInEditor({ ...files });
    }
  };

  iframe.addEventListener('load', handleIframeLoad);
  textarea.addEventListener('input', handleTextareaInput);
  textarea.addEventListener('scroll', handleTextareaScroll);
  textarea.addEventListener('keydown', handleTextareaKeydown);
  textarea.addEventListener('click', handleCursorMove);
  textarea.addEventListener('keyup', handleCursorMove);
  sidebar.addEventListener('click', handleSidebarClick);
  syncBtn.addEventListener('click', handleSyncClick);
  resetBtn.addEventListener('click', handleResetClick);
  openEditorBtn.addEventListener('click', handleOpenInEditorClick);

  // Initial render
  renderFileList();
  updateGutter();
  renderNow({ scrollToSync: false });

  return {
    destroy() {
      destroyed = true;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      iframe.removeEventListener('load', handleIframeLoad);
      textarea.removeEventListener('input', handleTextareaInput);
      textarea.removeEventListener('scroll', handleTextareaScroll);
      textarea.removeEventListener('keydown', handleTextareaKeydown);
      textarea.removeEventListener('click', handleCursorMove);
      textarea.removeEventListener('keyup', handleCursorMove);
      sidebar.removeEventListener('click', handleSidebarClick);
      syncBtn.removeEventListener('click', handleSyncClick);
      resetBtn.removeEventListener('click', handleResetClick);
      openEditorBtn.removeEventListener('click', handleOpenInEditorClick);
    },
    getFiles() {
      files[activeFile] = textarea.value;
      return { ...files };
    },
    setActiveFile,
    renderNow: () => renderNow({ scrollToSync: false }),
    syncToPreview,
    reset,
  };
}
