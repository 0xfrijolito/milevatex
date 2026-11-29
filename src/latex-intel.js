/**
 * Pure JavaScript LaTeX static intelligence & authoring helpers.
 *
 * Zero DOM or browser dependencies so all analyzers can run identically in
 * browsers, Web Workers, and Node.js unit tests.
 */

const HEADING_LEVELS = Object.freeze({
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
});

const STRUCTURAL_WRAPPER_ENVS = new Set([
  'document',
  'center',
  'flushleft',
  'flushright',
  'minipage',
  'quote',
  'quotation',
  'abstract',
]);

const MATH_AND_SKIP_ENVS = [
  'equation',
  'equation\\*',
  'align',
  'align\\*',
  'gather',
  'gather\\*',
  'multline',
  'multline\\*',
  'eqnarray',
  'eqnarray\\*',
  'flalign',
  'flalign\\*',
  'alignat',
  'alignat\\*',
  'displaymath',
  'math',
  'comment',
];

const MATH_ENV_BLOCK_RE = new RegExp(
  `\\\\begin\\{(${MATH_AND_SKIP_ENVS.join('|')})\\}[\\s\\S]*?\\\\end\\{\\1\\}`,
  'g'
);

/**
 * Strips a trailing unescaped `%` comment from a single LaTeX line.
 * Preserves escaped `\%` sequences (while recognizing `\\%` as newline + comment).
 *
 * @param {string} line
 * @returns {string}
 */
function stripLatexComment(line) {
  if (typeof line !== 'string' || !line.includes('%')) {
    return typeof line === 'string' ? line : '';
  }
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '%') continue;
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) {
      backslashes++;
    }
    if (backslashes % 2 === 0) {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Reads a balanced `{...}` group starting at `openBraceIdx`, respecting escaped braces.
 *
 * @param {string} str
 * @param {number} openBraceIdx
 * @returns {{ content: string, endIdx: number, closed: boolean }}
 */
function readBalancedBraces(str, openBraceIdx) {
  if (str[openBraceIdx] !== '{') {
    return { content: '', endIdx: openBraceIdx, closed: false };
  }
  let depth = 1;
  let i = openBraceIdx + 1;
  while (i < str.length && depth > 0) {
    const ch = str[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return {
          content: str.slice(openBraceIdx + 1, i),
          endIdx: i + 1,
          closed: true,
        };
      }
    }
    i++;
  }
  return {
    content: str.slice(openBraceIdx + 1),
    endIdx: str.length,
    closed: false,
  };
}

/**
 * Cleans a LaTeX heading or caption title by unwrapping common inline formatting
 * macros (`\textbf{...}`, `\emph{...}`, etc.) for readable UI display.
 *
 * @param {string} raw
 * @returns {string}
 */
function cleanHeadingTitle(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw;

  // Prefer plain-text second argument of \texorpdfstring{tex}{plain}
  text = text.replace(/\\texorpdfstring\s*\{[^{}]*\}\s*\{([^{}]*)\}/g, '$1');

  // Remove embedded labels, footnotes, and index markers inside headings
  text = text.replace(/\\(?:label|index|footnote)\s*\{[^{}]*\}/g, '');

  // Iteratively unwrap common inline formatting commands
  const formattingRe =
    /\\(?:textbf|textit|emph|texttt|textsc|textrm|textsf|textnormal|underline|mbox|text|mathrm|mathbf|mathit|mathsf|mathcal|mathbb|operatorname)\*?\s*\{([^{}]*)\}/g;
  for (let pass = 0; pass < 4; pass++) {
    const next = text.replace(formattingRe, '$1');
    if (next === text) break;
    text = next;
  }

  // Decode common LaTeX display macros and escaped symbols
  text = text
    .replace(/\\LaTeX\b/g, 'LaTeX')
    .replace(/\\TeX\b/g, 'TeX')
    .replace(/\\\\/g, ' ')
    .replace(/~/g, ' ')
    .replace(/\\([%&$#_])/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return text;
}

/**
 * Parses LaTeX sectioning commands (`\part`, `\chapter`, `\section`, `\subsection`,
 * `\subsubsection` and their starred variants) into a flat document outline with
 * 1-based line numbers.
 *
 * @param {string} text
 * @param {string} [filename='main.tex']
 * @returns {Array<{ level: number, command: string, title: string, line: number, file: string }>}
 */
export function parseDocumentOutline(text, filename = 'main.tex') {
  if (typeof text !== 'string' || !text) return [];

  const file = typeof filename === 'string' && filename.trim() ? filename.trim() : 'main.tex';
  const lines = text.split(/\r?\n/);
  /** @type {Array<{ level: number, command: string, title: string, line: number, file: string }>} */
  const outline = [];

  const headingPrefixRe =
    /\\(part|chapter|section|subsection|subsubsection)\*?\s*(?:\[([^\]]*)\])?\s*\{/g;

  for (let idx = 0; idx < lines.length; idx++) {
    const code = stripLatexComment(lines[idx]);
    if (!code || !code.includes('\\')) continue;

    headingPrefixRe.lastIndex = 0;
    let match;
    while ((match = headingPrefixRe.exec(code)) !== null) {
      const command = match[1].toLowerCase();
      const shortTitle = match[2] || '';
      const openBraceIdx = match.index + match[0].length - 1;
      const { content, endIdx, closed } = readBalancedBraces(code, openBraceIdx);
      if (!closed && !content.trim()) continue;

      const cleaned = cleanHeadingTitle(content) || cleanHeadingTitle(shortTitle) || content.trim();
      if (!cleaned) continue;

      outline.push({
        level: HEADING_LEVELS[command],
        command,
        title: cleaned,
        line: idx + 1,
        file,
      });

      headingPrefixRe.lastIndex = endIdx;
    }
  }

  return outline;
}

/**
 * Normalizes a `filesMap` input (plain object, `Map`, or array of `{ name, type, content }`)
 * into a sorted array of `{ file, content }` `.tex` entries.
 *
 * @param {Record<string, any> | Map<string, any> | Array<any> | null | undefined} filesMap
 * @param {string} mainTex
 * @returns {Array<{ file: string, content: string }>}
 */
function collectTexSources(filesMap, mainTex) {
  /** @type {Map<string, string>} */
  const texMap = new Map();

  const addEntry = (name, raw) => {
    if (typeof name !== 'string' || !name.trim()) return;
    if (!/\.tex$/i.test(name)) return;
    if (typeof raw === 'string') {
      texMap.set(name, raw);
      return;
    }
    if (raw && typeof raw === 'object' && raw.type !== 'binary' && typeof raw.content === 'string') {
      texMap.set(name, raw.content);
    }
  };

  if (filesMap instanceof Map) {
    for (const [name, entry] of filesMap.entries()) {
      addEntry(name, entry);
    }
  } else if (Array.isArray(filesMap)) {
    for (const entry of filesMap) {
      if (entry && typeof entry.name === 'string') {
        addEntry(entry.name, entry);
      }
    }
  } else if (filesMap && typeof filesMap === 'object') {
    for (const [name, entry] of Object.entries(filesMap)) {
      addEntry(name, entry);
    }
  }

  if (typeof mainTex === 'string' && mainTex.length > 0) {
    texMap.set('main.tex', mainTex);
  }

  /** @type {Array<{ file: string, content: string }>} */
  const ordered = [];
  if (texMap.has('main.tex')) {
    ordered.push({ file: 'main.tex', content: texMap.get('main.tex') || '' });
    texMap.delete('main.tex');
  }
  const restNames = Array.from(texMap.keys()).sort((a, b) => a.localeCompare(b));
  for (const name of restNames) {
    ordered.push({ file: name, content: texMap.get(name) || '' });
  }
  return ordered;
}

/**
 * Extracts all `\label{...}` declarations across `mainTex` and all `.tex` files in `filesMap`,
 * recording file name, 1-based line number, and the nearest enclosing environment or heading.
 *
 * @param {Record<string, any> | Map<string, any> | Array<any> | null | undefined} filesMap
 * @param {string} [mainTex='']
 * @returns {Array<{ label: string, file: string, line: number, context: string }>}
 */
export function extractProjectLabels(filesMap, mainTex = '') {
  const sources = collectTexSources(filesMap, typeof mainTex === 'string' ? mainTex : '');
  /** @type {Array<{ label: string, file: string, line: number, context: string }>} */
  const labels = [];

  const tokenRe =
    /\\(begin|end)\s*\{([^}\s]+)\}|\\(part|chapter|section|subsection|subsubsection)\*?\s*(?:\[[^\]]*\])?\s*\{|\\caption\*?\s*(?:\[[^\]]*\])?\s*\{|\\label\s*\{\s*([^}\s]+)\s*\}/g;

  for (const { file, content } of sources) {
    if (!content) continue;
    const lines = content.split(/\r?\n/);
    /** @type {Array<{ name: string, caption: string }>} */
    const envStack = [];
    let lastHeading = '';

    for (let idx = 0; idx < lines.length; idx++) {
      const code = stripLatexComment(lines[idx]);
      if (!code || !code.includes('\\')) continue;

      tokenRe.lastIndex = 0;
      let match;
      while ((match = tokenRe.exec(code)) !== null) {
        if (match[1] === 'begin') {
          const envName = match[2].replace(/\*$/, '');
          envStack.push({ name: envName, caption: '' });
        } else if (match[1] === 'end') {
          const envName = match[2].replace(/\*$/, '');
          for (let s = envStack.length - 1; s >= 0; s--) {
            if (envStack[s].name === envName) {
              envStack.splice(s, 1);
              break;
            }
          }
        } else if (match[3]) {
          const headingCmd = match[3].toLowerCase();
          const openBraceIdx = match.index + match[0].length - 1;
          const { content: rawTitle, endIdx } = readBalancedBraces(code, openBraceIdx);
          const title = cleanHeadingTitle(rawTitle);
          lastHeading = title ? `${headingCmd}: ${title}` : headingCmd;
          tokenRe.lastIndex = endIdx;
        } else if (match[4]) {
          const label = match[4].trim();
          if (!label) continue;

          let context = '';
          for (let s = envStack.length - 1; s >= 0; s--) {
            const env = envStack[s];
            if (!STRUCTURAL_WRAPPER_ENVS.has(env.name)) {
              context = env.caption ? `${env.name}: ${env.caption}` : env.name;
              break;
            }
          }
          if (!context) {
            context = lastHeading || 'document';
          }

          labels.push({
            label,
            file,
            line: idx + 1,
            context,
          });
        } else {
          // \caption{...}
          const openBraceIdx = match.index + match[0].length - 1;
          const { content: rawCaption, endIdx } = readBalancedBraces(code, openBraceIdx);
          const cleanedCaption = cleanHeadingTitle(rawCaption);
          if (cleanedCaption && envStack.length > 0) {
            for (let s = envStack.length - 1; s >= 0; s--) {
              if (!STRUCTURAL_WRAPPER_ENVS.has(envStack[s].name)) {
                envStack[s].caption = cleanedCaption;
                break;
              }
            }
          }
          tokenRe.lastIndex = endIdx;
        }
      }
    }
  }

  return labels;
}

/**
 * Counts approximate prose words and non-whitespace characters in a LaTeX document.
 * Strips `%` comments, document preamble before `\begin{document}`, math blocks,
 * `\begin`/`\end` tags, and LaTeX command names while keeping prose inside text arguments.
 *
 * @param {string} text
 * @returns {{ words: number, chars: number }}
 */
export function countLatexWords(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { words: 0, chars: 0 };
  }

  // 1. Strip line comments (preserving escaped \%)
  let body = text
    .split(/\r?\n/)
    .map((line) => stripLatexComment(line))
    .join('\n');

  // 2. Strip preamble before \begin{document} and trailing content after \end{document}
  const beginDocMatch = /\\begin\s*\{document\}/.exec(body);
  if (beginDocMatch) {
    body = body.slice(beginDocMatch.index + beginDocMatch[0].length);
  }
  const endDocMatch = /\\end\s*\{document\}/.exec(body);
  if (endDocMatch) {
    body = body.slice(0, endDocMatch.index);
  }

  // 3. Remove math & comment environments
  body = body.replace(MATH_ENV_BLOCK_RE, ' ');

  // 4. Remove display and inline math blocks ($$...$$, \[...\], \(...\), $...$)
  body = body.replace(/\$\$[\s\S]*?\$\$/g, ' ');
  body = body.replace(/\\\[[\s\S]*?\\\]/g, ' ');
  body = body.replace(/\\\([\s\S]*?\\\)/g, ' ');
  // Remove inline $...$ while ignoring escaped \$
  body = body.replace(/(?<!\\)\$((?:\\\$|[^$])*?)(?<!\\)\$/g, ' ');

  // 5. Strip non-prose commands whose arguments are keys, paths, or settings
  body = body.replace(
    /\\(?:label|ref|eqref|pageref|autoref|cref|Cref|vref|cite|citep|citet|autocite|textcite|parencite|nocite|bibliography|bibliographystyle|includegraphics|input|include|usepackage|documentclass|pagestyle|thispagestyle|vspace|hspace|url|color)\*?(?:\[[^\]]*\])*(?:\{[^{}]*\})*/g,
    ' '
  );
  body = body.replace(/\\(?:setlength|addtolength|definecolor)\*?(?:\{[^{}]*\}){1,3}/g, ' ');
  // Keep visible link/colored text in \href{url}{text} and \textcolor{color}{text}
  body = body.replace(/\\(?:href|textcolor)\*?(?:\[[^\]]*\])*\{[^{}]*\}/g, ' ');

  // 6. Strip \begin{env}[opt] and \end{env} tags
  body = body.replace(/\\begin\s*\{[^}]*\}(?:\[[^\]]*\])?/g, ' ');
  body = body.replace(/\\end\s*\{[^}]*\}/g, ' ');

  // 7. Decode escaped symbols and strip remaining LaTeX command names + optional args
  body = body
    .replace(/\\\\(?:\[[^\]]*\])?/g, ' ')
    .replace(/\\([%&$#_{}])/g, '$1')
    .replace(/~/g, ' ')
    .replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])*/g, ' ')
    .replace(/[{}]/g, ' ');

  const wordMatches = body.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu);
  const words = wordMatches ? wordMatches.length : 0;
  const chars = body.replace(/\s+/g, '').length;

  return { words, chars };
}

/**
 * Generates a clean `booktabs`-formatted LaTeX table snippet.
 *
 * @param {number} [rows=3] - Number of body rows (clamped to 1..20)
 * @param {number} [cols=3] - Number of columns (clamped to 1..12)
 * @returns {string}
 */
export function buildBooktabsTableSnippet(rows = 3, cols = 3) {
  const numRows = Math.min(Math.max(1, Math.floor(Number(rows) || 3)), 20);
  const numCols = Math.min(Math.max(1, Math.floor(Number(cols) || 3)), 12);

  const colSpec = numCols === 1 ? 'l' : `l${'c'.repeat(numCols - 1)}`;
  const headerCells = Array.from({ length: numCols }, (_, c) => `Header ${c + 1}`).join(' & ');

  const bodyLines = Array.from({ length: numRows }, (_, r) => {
    const cells = Array.from({ length: numCols }, (_, c) => `Row ${r + 1}, Col ${c + 1}`).join(' & ');
    return `    ${cells} \\\\`;
  });

  return [
    '\\begin{table}[htbp]',
    '  \\centering',
    '  \\caption{Table caption}',
    '  \\label{tab:example}',
    `  \\begin{tabular}{${colSpec}}`,
    '    \\toprule',
    `    ${headerCells} \\\\`,
    '    \\midrule',
    ...bodyLines,
    '    \\bottomrule',
    '  \\end{tabular}',
    '\\end{table}',
  ].join('\n');
}

/**
 * Curated groups of classic LaTeX math symbols & structures for the toolbar palette.
 *
 * @type {ReadonlyArray<{ id: string, label: string, items: ReadonlyArray<{ label: string, insert: string, title: string }> }>}
 */
export const MATH_SYMBOL_GROUPS = Object.freeze([
  Object.freeze({
    id: 'greek',
    label: 'Greek',
    items: Object.freeze([
      { label: 'α', insert: '\\alpha', title: 'alpha (\\alpha)' },
      { label: 'β', insert: '\\beta', title: 'beta (\\beta)' },
      { label: 'γ', insert: '\\gamma', title: 'gamma (\\gamma)' },
      { label: 'δ', insert: '\\delta', title: 'delta (\\delta)' },
      { label: 'ε', insert: '\\varepsilon', title: 'varepsilon (\\varepsilon)' },
      { label: 'θ', insert: '\\theta', title: 'theta (\\theta)' },
      { label: 'λ', insert: '\\lambda', title: 'lambda (\\lambda)' },
      { label: 'μ', insert: '\\mu', title: 'mu (\\mu)' },
      { label: 'π', insert: '\\pi', title: 'pi (\\pi)' },
      { label: 'ρ', insert: '\\rho', title: 'rho (\\rho)' },
      { label: 'σ', insert: '\\sigma', title: 'sigma (\\sigma)' },
      { label: 'τ', insert: '\\tau', title: 'tau (\\tau)' },
      { label: 'φ', insert: '\\varphi', title: 'varphi (\\varphi)' },
      { label: 'ω', insert: '\\omega', title: 'omega (\\omega)' },
      { label: 'Γ', insert: '\\Gamma', title: 'Gamma (\\Gamma)' },
      { label: 'Δ', insert: '\\Delta', title: 'Delta (\\Delta)' },
      { label: 'Θ', insert: '\\Theta', title: 'Theta (\\Theta)' },
      { label: 'Λ', insert: '\\Lambda', title: 'Lambda (\\Lambda)' },
      { label: 'Σ', insert: '\\Sigma', title: 'Sigma (\\Sigma)' },
      { label: 'Ω', insert: '\\Omega', title: 'Omega (\\Omega)' },
    ]),
  }),
  Object.freeze({
    id: 'operators',
    label: 'Operators',
    items: Object.freeze([
      { label: '∑', insert: '\\sum_{i=1}^{n}', title: 'Summation (\\sum_{i=1}^{n})' },
      { label: '∏', insert: '\\prod_{i=1}^{n}', title: 'Product (\\prod_{i=1}^{n})' },
      { label: '∫', insert: '\\int_{a}^{b}', title: 'Integral (\\int_{a}^{b})' },
      { label: '∮', insert: '\\oint', title: 'Contour integral (\\oint)' },
      { label: 'lim', insert: '\\lim_{x \\to \\infty}', title: 'Limit (\\lim_{x \\to \\infty})' },
      { label: '∂', insert: '\\partial', title: 'Partial derivative (\\partial)' },
      { label: '∇', insert: '\\nabla', title: 'Nabla / gradient (\\nabla)' },
      { label: '±', insert: '\\pm', title: 'Plus-minus (\\pm)' },
      { label: '×', insert: '\\times', title: 'Times (\\times)' },
      { label: '·', insert: '\\cdot', title: 'Center dot (\\cdot)' },
      { label: '÷', insert: '\\div', title: 'Division (\\div)' },
      { label: '∘', insert: '\\circ', title: 'Composition (\\circ)' },
      { label: '⊗', insert: '\\otimes', title: 'Tensor product (\\otimes)' },
      { label: '⊕', insert: '\\oplus', title: 'Direct sum (\\oplus)' },
      { label: '∞', insert: '\\infty', title: 'Infinity (\\infty)' },
      { label: '…', insert: '\\dots', title: 'Ellipsis (\\dots)' },
    ]),
  }),
  Object.freeze({
    id: 'relations',
    label: 'Relations',
    items: Object.freeze([
      { label: '≤', insert: '\\le', title: 'Less than or equal (\\le)' },
      { label: '≥', insert: '\\ge', title: 'Greater than or equal (\\ge)' },
      { label: '≠', insert: '\\neq', title: 'Not equal (\\neq)' },
      { label: '≈', insert: '\\approx', title: 'Approximately equal (\\approx)' },
      { label: '≡', insert: '\\equiv', title: 'Equivalent (\\equiv)' },
      { label: '∼', insert: '\\sim', title: 'Similar / distributed as (\\sim)' },
      { label: '≃', insert: '\\simeq', title: 'Asymptotically equal (\\simeq)' },
      { label: '∝', insert: '\\propto', title: 'Proportional to (\\propto)' },
      { label: '≪', insert: '\\ll', title: 'Much less than (\\ll)' },
      { label: '≫', insert: '\\gg', title: 'Much greater than (\\gg)' },
      { label: '→', insert: '\\to', title: 'Right arrow (\\to)' },
      { label: '↦', insert: '\\mapsto', title: 'Maps to (\\mapsto)' },
      { label: '⇒', insert: '\\implies', title: 'Implies (\\implies)' },
      { label: '⇔', insert: '\\iff', title: 'If and only if (\\iff)' },
      { label: '⊥', insert: '\\perp', title: 'Perpendicular (\\perp)' },
      { label: '∥', insert: '\\parallel', title: 'Parallel (\\parallel)' },
    ]),
  }),
  Object.freeze({
    id: 'sets',
    label: 'Sets & Logic',
    items: Object.freeze([
      { label: 'ℝ', insert: '\\mathbb{R}', title: 'Real numbers (\\mathbb{R})' },
      { label: 'ℕ', insert: '\\mathbb{N}', title: 'Natural numbers (\\mathbb{N})' },
      { label: 'ℤ', insert: '\\mathbb{Z}', title: 'Integers (\\mathbb{Z})' },
      { label: 'ℚ', insert: '\\mathbb{Q}', title: 'Rational numbers (\\mathbb{Q})' },
      { label: 'ℂ', insert: '\\mathbb{C}', title: 'Complex numbers (\\mathbb{C})' },
      { label: '𝔼', insert: '\\mathbb{E}', title: 'Expectation (\\mathbb{E})' },
      { label: '∈', insert: '\\in', title: 'Element of (\\in)' },
      { label: '∉', insert: '\\notin', title: 'Not an element of (\\notin)' },
      { label: '⊂', insert: '\\subset', title: 'Subset (\\subset)' },
      { label: '⊆', insert: '\\subseteq', title: 'Subset or equal (\\subseteq)' },
      { label: '∪', insert: '\\cup', title: 'Union (\\cup)' },
      { label: '∩', insert: '\\cap', title: 'Intersection (\\cap)' },
      { label: '∅', insert: '\\emptyset', title: 'Empty set (\\emptyset)' },
      { label: '∀', insert: '\\forall', title: 'For all (\\forall)' },
      { label: '∃', insert: '\\exists', title: 'There exists (\\exists)' },
      { label: '¬', insert: '\\neg', title: 'Logical not (\\neg)' },
      { label: '∧', insert: '\\land', title: 'Logical and (\\land)' },
      { label: '∨', insert: '\\lor', title: 'Logical or (\\lor)' },
    ]),
  }),
  Object.freeze({
    id: 'structures',
    label: 'Structures',
    items: Object.freeze([
      { label: 'frac', insert: '\\frac{a}{b}', title: 'Fraction (\\frac{a}{b})' },
      { label: 'sqrt', insert: '\\sqrt{x}', title: 'Square root (\\sqrt{x})' },
      { label: 'xⁿ', insert: 'x^{n}', title: 'Superscript (x^{n})' },
      { label: 'xᵢ', insert: 'x_{i}', title: 'Subscript (x_{i})' },
      { label: 'vec', insert: '\\vec{v}', title: 'Vector (\\vec{v})' },
      { label: 'hat', insert: '\\hat{x}', title: 'Hat accent (\\hat{x})' },
      { label: 'bar', insert: '\\bar{x}', title: 'Bar accent (\\bar{x})' },
      { label: 'norm', insert: '\\left\\| x \\right\\|', title: 'Norm (\\left\\| x \\right\\|)' },
      { label: 'binom', insert: '\\binom{n}{k}', title: 'Binomial coefficient (\\binom{n}{k})' },
      {
        label: 'matrix',
        insert: '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}',
        title: '2x2 parenthesized matrix',
      },
      {
        label: 'cases',
        insert: '\\begin{cases} x & \\text{if } x \\ge 0 \\\\ -x & \\text{if } x < 0 \\end{cases}',
        title: 'Piecewise cases',
      },
      {
        label: 'align',
        insert: '\\begin{align}\n  a &= b + c \\\\\n  d &= e + f\n\\end{align}',
        title: 'Aligned equations',
      },
    ]),
  }),
]);
