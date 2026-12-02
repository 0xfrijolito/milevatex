/**
 * Curated catalog of 12 high-impact LaTeX packages bundled natively in
 * MilevaTeX's BusyTeX WebAssembly TeX Live 2023 environment (Dashboard -> Explorer -> Packages Útiles).
 *
 * Zero DOM or browser dependencies so it can be imported safely across UI views and Node tests.
 */

export const PACKAGE_CATEGORIES = Object.freeze([
  'All',
  'Math',
  'Graphics',
  'Tables',
  'Typography',
  'Layout',
  'Bibliography',
]);

/**
 * @typedef {object} UsefulLatexPackage
 * @property {string} id
 * @property {string} name
 * @property {string} packageName
 * @property {'Math' | 'Graphics' | 'Tables' | 'Typography' | 'Layout' | 'Bibliography'} category
 * @property {string} badge
 * @property {boolean} bundled
 * @property {string} usepackage
 * @property {string} description
 * @property {string} snippet
 * @property {readonly string[]} tags
 * @property {string} mainFile
 * @property {Readonly<Record<string, string>>} starterFiles
 * @property {Readonly<Record<string, string>>} files
 */

/**
 * Helper to deeply freeze each curated package entry while exposing `files` as an
 * alias of `starterFiles` for seamless compatibility with template seeding helpers.
 *
 * @param {Omit<UsefulLatexPackage, 'files' | 'mainFile'> & { mainFile?: string }} def
 * @returns {Readonly<UsefulLatexPackage>}
 */
function definePackage(def) {
  const starterFiles = Object.freeze({ ...def.starterFiles });
  return Object.freeze({
    ...def,
    tags: Object.freeze([...(def.tags || [])]),
    mainFile: def.mainFile || 'main.tex',
    starterFiles,
    files: starterFiles,
  });
}

/** @type {readonly Readonly<UsefulLatexPackage>[]} */
export const USEFUL_LATEX_PACKAGES = Object.freeze([
  definePackage({
    id: 'mathtools',
    name: 'amsmath + mathtools',
    packageName: 'mathtools',
    category: 'Math',
    badge: 'CORE MATH',
    bundled: true,
    usepackage: '\\usepackage{amsmath,amssymb,mathtools}',
    description:
      'Essential mathematical typesetting: multi-line aligned equations, matrices, cases, extensible arrows, and auto-scaling paired delimiters.',
    snippet: `\\DeclarePairedDelimiter{\\norm}{\\lVert}{\\rVert}
\\DeclarePairedDelimiter{\\inner}{\\langle}{\\rangle}

\\begin{align}
  \\norm{u + v}^2 &= \\norm{u}^2 + 2\\,\\text{Re}\\,\\inner{u, v} + \\norm{v}^2 \\\\
  f(x) &\\coloneqq \\begin{cases} x^2 \\sin(1/x), & x \\neq 0, \\\\ 0, & x = 0. \\end{cases}
\\end{align}`,
    tags: ['math', 'amsmath', 'amssymb', 'mathtools', 'align', 'equations', 'delimiters'],
    starterFiles: {
      'main.tex': `\\documentclass[11pt]{article}
\\usepackage[margin=2.4cm]{geometry}
\\usepackage{amsmath,amssymb,mathtools}

\\DeclarePairedDelimiter{\\abs}{\\lvert}{\\rvert}
\\DeclarePairedDelimiter{\\norm}{\\lVert}{\\rVert}
\\DeclarePairedDelimiter{\\inner}{\\langle}{\\rangle}

\\title{\\textbf{Mathematical Typesetting with \\texttt{amsmath} \\& \\texttt{mathtools}}}
\\author{MilevaTeX Package Showcase}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Paired Delimiters \\& Defined Operators}
Using \\verb|\\DeclarePairedDelimiter|, delimiters scale cleanly with their starred form:
\\[
  \\abs*{\\int_{a}^{b} f(x)\\,g(x)\\,dx}
  \\le \\norm*{f}_{L^2}\\,\\norm*{g}_{L^2},
  \\qquad
  \\inner*{\\sum_{k=1}^{n} c_k e_k, e_j} = c_j.
\\]

\\section{Multi-Line Aligned Equations \\& Piecewise Definitions}
\\begin{align}
  \\mathcal{L}(\\theta) &\\coloneqq \\frac{1}{2n}\\norm{X\\theta - y}_2^2 + \\frac{\\lambda}{2}\\norm{\\theta}_2^2, \\label{eq:ridge} \\\\
  \\nabla_{\\theta}\\mathcal{L}(\\theta^\\star) &= \\frac{1}{n}X^\\top(X\\theta^\\star - y) + \\lambda\\theta^\\star = 0.
\\end{align}
From Equation~\\eqref{eq:ridge}, the soft-thresholding operator acts coordinate-wise via:
\\[
  S_{\\tau}(z) \\coloneqq
  \\begin{dcases}
    z - \\tau, & \\text{if } z > \\tau, \\\\
    0,        & \\text{if } \\abs{z} \\le \\tau, \\\\
    z + \\tau, & \\text{if } z < -\\tau.
  \\end{dcases}
\\]

\\end{document}
`,
    },
  }),

  definePackage({
    id: 'amsthm',
    name: 'amsthm',
    packageName: 'amsthm',
    category: 'Math',
    badge: 'THEOREMS',
    bundled: true,
    usepackage: '\\usepackage{amsmath,amssymb,amsthm}',
    description:
      'Structured mathematical theorem, lemma, proposition, definition, and remark environments with automatic numbering and QED proof tombstones.',
    snippet: `\\newtheorem{theorem}{Theorem}[section]
\\newtheorem{lemma}[theorem]{Lemma}
\\theoremstyle{definition}
\\newtheorem{definition}[theorem]{Definition}

\\begin{theorem}[Cauchy--Schwarz]
  For all $u, v \\in V$, $|\\langle u, v \\rangle| \\le \\|u\\|\\,\\|v\\|$.
\\end{theorem}
\\begin{proof}
  Expand $\\|u - t v\\|^2 \\ge 0$ in $t$.
\\end{proof}`,
    tags: ['math', 'amsthm', 'theorem', 'lemma', 'proof', 'definition', 'qed'],
    starterFiles: {
      'main.tex': `\\documentclass[11pt]{article}
\\usepackage[margin=2.4cm]{geometry}
\\usepackage{amsmath,amssymb,amsthm}

\\theoremstyle{plain}
\\newtheorem{theorem}{Theorem}[section]
\\newtheorem{lemma}[theorem]{Lemma}
\\newtheorem{corollary}[theorem]{Corollary}

\\theoremstyle{definition}
\\newtheorem{definition}[theorem]{Definition}

\\theoremstyle{remark}
\\newtheorem*{remark}{Remark}

\\title{\\textbf{Theorems, Lemmas \\& Proofs with \\texttt{amsthm}}}
\\author{MilevaTeX Package Showcase}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Inner Product Spaces}

\\begin{definition}
Let $V$ be a real vector space equipped with an inner product $\\langle \\cdot, \\cdot \\rangle$ and induced norm $\\|v\\| = \\sqrt{\\langle v, v \\rangle}$.
\\end{definition}

\\begin{lemma}[Pythagorean Identity]\\label{lem:pythagoras}
If $\\langle u, v \\rangle = 0$, then $\\|u + v\\|^2 = \\|u\\|^2 + \\|v\\|^2$.
\\end{lemma}

\\begin{proof}
By bilinearity and symmetry, $\\|u + v\\|^2 = \\langle u + v, u + v \\rangle = \\|u\\|^2 + 2\\langle u, v \\rangle + \\|v\\|^2 = \\|u\\|^2 + \\|v\\|^2$.
\\end{proof}

\\begin{theorem}[Cauchy--Schwarz Inequality]
For all $u, v \\in V$, $|\\langle u, v \\rangle| \\le \\|u\\|\\,\\|v\\|$.
\\end{theorem}

\\begin{proof}
If $v = 0$ the inequality is trivial. Otherwise set $w = u - \\frac{\\langle u, v \\rangle}{\\|v\\|^2}v$, so $\\langle w, v \\rangle = 0$. Applying Lemma~\\ref{lem:pythagoras} to $u = w + \\frac{\\langle u, v \\rangle}{\\|v\\|^2}v$ yields
\\[
  \\|u\\|^2 = \\|w\\|^2 + \\frac{|\\langle u, v \\rangle|^2}{\\|v\\|^2} \\ge \\frac{|\\langle u, v \\rangle|^2}{\\|v\\|^2}. \\qedhere
\\]
\\end{proof}

\\begin{remark}
Notice how \\verb|\\qedhere| places the Halmos tombstone flush on the final displayed equation.
\\end{remark}

\\end{document}
`,
    },
  }),

  definePackage({
    id: 'tikz',
    name: 'tikz',
    packageName: 'tikz',
    category: 'Graphics',
    badge: 'DIAGRAMS',
    bundled: true,
    usepackage: '\\usepackage{tikz}\n\\usetikzlibrary{arrows.meta,positioning,calc}',
    description:
      'Programmable crisp vector graphics directly in LaTeX: commutative diagrams, finite automata, flowcharts, geometric figures, and coordinate plots.',
    snippet: `\\begin{tikzpicture}[node distance=2.4cm, >=Stealth, thick]
  \\node (U) {$U$};
  \\node[right=of U] (X) {$X \\times_Z Y$};
  \\node[below=of X] (Y) {$Y$};
  \\draw[->, dashed] (U) -- node[above] {$\\exists !\\, h$} (X);
  \\draw[->] (X) -- node[right] {$\\pi_2$} (Y);
  \\draw[->] (U) -- node[below left] {$g$} (Y);
\\end{tikzpicture}`,
    tags: ['graphics', 'tikz', 'pgf', 'diagrams', 'vector', 'arrows', 'commutative', 'flowchart'],
    starterFiles: {
      'main.tex': `\\documentclass[11pt]{article}
\\usepackage[margin=2.4cm]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{xcolor}
\\usepackage{tikz}
\\usetikzlibrary{arrows.meta,positioning,calc}

\\definecolor{solInk}{HTML}{073642}
\\definecolor{solPanel}{HTML}{EEE8D5}
\\definecolor{solBlue}{HTML}{268BD2}
\\definecolor{solCyan}{HTML}{2AA198}

\\title{\\textbf{Vector Diagrams \\& Commutative Squares with \\texttt{tikz}}}
\\author{MilevaTeX Package Showcase}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Universal Property Pullback Diagram}
\\begin{center}
\\begin{tikzpicture}[
  >=Stealth,
  node distance=2.4cm,
  obj/.style={font=\\large},
  arr/.style={->, line width=0.9pt, color=solInk}
]
  \\node[obj] (U) {$U$};
  \\node[obj, below right=1.5cm and 1.8cm of U] (P) {$X \\times_Z Y$};
  \\node[obj, right=2.6cm of P] (Y) {$Y$};
  \\node[obj, below=2.0cm of P] (X) {$X$};
  \\node[obj, right=2.6cm of X] (Z) {$Z$};

  \\draw[arr, dashed, color=solBlue] (U) -- node[above right] {$\\exists!\\,u$} (P);
  \\draw[arr, bend left=20] (U) to node[above] {$g$} (Y);
  \\draw[arr, bend right=20] (U) to node[left] {$f$} (X);
  \\draw[arr] (P) -- node[above] {$\\pi_Y$} (Y);
  \\draw[arr] (P) -- node[left] {$\\pi_X$} (X);
  \\draw[arr] (Y) -- node[right] {$q$} (Z);
  \\draw[arr] (X) -- node[below] {$p$} (Z);
\\end{tikzpicture}
\\end{center}

\\section{System Pipeline Block Diagram}
\\begin{center}
\\begin{tikzpicture}[
  >=Stealth,
  node distance=1.4cm,
  block/.style={
    draw=solInk,
    fill=solPanel,
    line width=1pt,
    minimum width=3.1cm,
    minimum height=1.1cm,
    align=center,
    font=\\small\\bfseries
  }
]
  \\node[block] (src) {LaTeX Source\\\\\\texttt{main.tex}};
  \\node[block, right=of src] (wasm) {BusyTeX Worker\\\\\\texttt{pdflatex.wasm}};
  \\node[block, right=of wasm, draw=solCyan] (pdf) {Vector Output\\\\\\texttt{main.pdf}};

  \\draw[->, line width=1.1pt, color=solBlue] (src) -- (wasm);
  \\draw[->, line width=1.1pt, color=solCyan] (wasm) -- (pdf);
\\end{tikzpicture}
\\end{center}

\\end{document}
`,
    },
  }),

  definePackage({
    id: 'tcolorbox',
    name: 'tcolorbox',
    packageName: 'tcolorbox',
    category: 'Layout',
    badge: 'CALLOUTS',
    bundled: true,
    usepackage: '\\usepackage{xcolor}\n\\usepackage{tcolorbox}',
    description:
      'Framed callouts, Solarized theorem boxes, problem statements, warnings, and summary cards with crisp borders and customizable headers.',
    snippet: `\\definecolor{solInk}{HTML}{073642}
\\definecolor{solBg}{HTML}{FDF6E3}
\\definecolor{solPanel}{HTML}{EEE8D5}

\\newtcolorbox{callout}[1]{
  colback=solBg, colframe=solInk,
  colbacktitle=solPanel, coltitle=solInk,
  fonttitle=\\bfseries, sharp corners, boxrule=1pt, title={#1}
}`,
    tags: ['layout', 'tcolorbox', 'boxes', 'callouts', 'theorems', 'pset', 'solarized'],
    starterFiles: {
      'main.tex': `\\documentclass[11pt]{article}
\\usepackage[margin=2.3cm]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{xcolor}
\\usepackage{tcolorbox}
\\tcbuselibrary{skins,breakable}

\\definecolor{solInk}{HTML}{073642}
\\definecolor{solBg}{HTML}{FDF6E3}
\\definecolor{solPanel}{HTML}{EEE8D5}
\\definecolor{solBlue}{HTML}{268BD2}
\\definecolor{solOrange}{HTML}{CB4B16}

\\newtcolorbox{theorembox}[1]{
  colback=solBg,
  colframe=solBlue,
  colbacktitle=solPanel,
  coltitle=solInk,
  fonttitle=\\bfseries,
  sharp corners,
  boxrule=1pt,
  title={#1}
}

\\newtcolorbox{warningbox}[1]{
  colback=solBg,
  colframe=solOrange,
  colbacktitle=solOrange!15!solBg,
  coltitle=solInk,
  fonttitle=\\bfseries,
  sharp corners,
  boxrule=1pt,
  title={#1}
}

\\title{\\textbf{Structured Theorem \\& Callout Boxes with \\texttt{tcolorbox}}}
\\author{MilevaTeX Package Showcase}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Solarized Academic Callouts}

\\begin{theorembox}{Theorem 1.1 (Fundamental Theorem of Calculus)}
Let $f : [a, b] \\to \\mathbb{R}$ be continuous, and define $F(x) = \\int_a^x f(t)\\,dt$. Then $F$ is differentiable on $(a, b)$ with $F'(x) = f(x)$, and
\\[
  \\int_a^b f(t)\\,dt = F(b) - F(a).
\\]
\\end{theorembox}

\\vspace{10pt}

\\begin{warningbox}{Convergence Hypothesis Check}
Interchanging a limit and an integral requires uniform convergence or a dominating integrable bound $g \\in L^1(\\mu)$ via Lebesgue's Dominated Convergence Theorem.
\\end{warningbox}

\\end{document}
`,
    },
  }),

  definePackage({
    id: 'booktabs',
    name: 'booktabs',
    packageName: 'booktabs',
    category: 'Tables',
    badge: 'TABLES',
    bundled: true,
    usepackage: '\\usepackage{booktabs}',
    description:
      'Publication-grade scientific tables with weighted horizontal rules (\\toprule, \\midrule, \\cmidrule, \\bottomrule) and clean vertical spacing — zero vertical bars.',
    snippet: `\\begin{tabular}{lrrr}
  \\toprule
  Model & Params (M) & Latency (ms) & Accuracy (\\%) \\\\
  \\midrule
  Baseline Linear & 1.2 & 0.8 & 88.4 \\\\
  Spectral Conv   & 8.6 & 3.1 & \\textbf{95.7} \\\\
  \\bottomrule
\\end{tabular}`,
    tags: ['tables', 'booktabs', 'tabular', 'toprule', 'midrule', 'bottomrule', 'benchmarks'],
    starterFiles: {
      'main.tex': `\\documentclass[11pt]{article}
\\usepackage[margin=2.4cm]{geometry}
\\usepackage{amsmath}
\\usepackage{booktabs}

\\title{\\textbf{Publication-Grade Tables with \\texttt{booktabs}}}
\\author{MilevaTeX Package Showcase}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Experimental Benchmark Table}
Table~\\ref{tab:solvers} demonstrates grouped column headers using \\verb|\\cmidrule(lr){...}| and clean numeric alignment without cluttered vertical rules.

\\begin{table}[htbp]
  \\centering
  \\caption{Comparison of iterative linear solvers on sparse symmetric positive-definite matrices.}
  \\label{tab:solvers}
  \\vspace{4pt}
  \\begin{tabular}{lrrrr}
    \\toprule
    & \\multicolumn{2}{c}{Grid $256 \\times 256$} & \\multicolumn{2}{c}{Grid $512 \\times 512$} \\\\
    \\cmidrule(lr){2-3} \\cmidrule(lr){4-5}
    Solver Method & Iterations & Time (ms) & Iterations & Time (ms) \\\\
    \\midrule
    Jacobi Relaxation        & 1420 & 184.2 & 5610 & 2910.5 \\\\
    Conjugate Gradient (CG)  &  198 &  26.4 &  394 &  211.8 \\\\
    IC(0)-Preconditioned CG  &   34 &   8.9 &   61 &   49.3 \\\\
    Algebraic Multigrid      &    9 & \\textbf{4.1} & 10 & \\textbf{18.7} \\\\
    \\bottomrule
  \\end{tabular}
\\end{table}

\\end{document}
`,
    },
  }),

  definePackage({
    id: 'microtype',
    name: 'microtype',
    packageName: 'microtype',
    category: 'Typography',
    badge: 'PROSE',
    bundled: true,
    usepackage: '\\usepackage[T1]{fontenc}\n\\usepackage{lmodern}\n\\usepackage{microtype}',
    description:
      'Subtle micro-typographic refinements for pdfLaTeX: margin kerning (character protrusion) and font expansion that dramatically reduce hyphenation and bad line breaks.',
    snippet: `\\usepackage[T1]{fontenc}
\\usepackage{lmodern}
\\usepackage[protrusion=true,expansion=true]{microtype}
% Optional small-caps tracking:
% \\textls[80]{\\textsc{Section Header}}`,
    tags: ['typography', 'microtype', 'protrusion', 'kerning', 'lmodern', 'prose', 'justification'],
    starterFiles: {
      'main.tex': `\\documentclass[11pt,twocolumn]{article}
\\usepackage[margin=2cm]{geometry}
\\usepackage[T1]{fontenc}
\\usepackage{lmodern}
\\usepackage[protrusion=true,expansion=true]{microtype}

\\title{\\textbf{Refined Prose Justification with \\texttt{microtype}}}
\\author{MilevaTeX Package Showcase}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Optical Margin Alignment}
Narrow two-column layouts often suffer from wide inter-word gaps or frequent end-of-line hyphens. Enabling \\texttt{microtype} activates optical character protrusion (punctuation hangs imperceptibly into the margin) and subtle glyph width expansion within $\\pm 2\\%$.

The result is uniform grey typographic color across paragraphs without manual line-break tuning. Notice how quotation marks, hyphens, and periods align optically along both the left and right edges of each column.

\\section{Letterspaced Small Caps}
The \\texttt{microtype} package also provides controlled letterspacing via \\verb|\\textls|:

\\begin{center}
  \\textls[100]{\\textsc{Optical Typography \\& Reproducible Science}}
\\end{center}

Pairing \\texttt{lmodern} with \\texttt{microtype} is a zero-effort upgrade for every article, thesis, or book manuscript.

\\end{document}
`,
    },
  }),

  definePackage({
    id: 'hyperref',
    name: 'hyperref',
    packageName: 'hyperref',
    category: 'Layout',
    badge: 'PDF LINKS',
    bundled: true,
    usepackage: '\\usepackage[colorlinks=true,linkcolor=blue,citecolor=blue,urlcolor=blue]{hyperref}',
    description:
      'Turns table of contents entries, cross-references, equations, citations, footnotes, and external URLs into interactive clickable PDF hyperlinks and bookmarks.',
    snippet: `\\usepackage{xcolor}
\\definecolor{linkBlue}{HTML}{268BD2}
\\usepackage[
  colorlinks=true,
  linkcolor=linkBlue,
  citecolor=linkBlue,
  urlcolor=linkBlue,
  pdftitle={Manuscript Title}
]{hyperref}`,
    tags: ['layout', 'hyperref', 'links', 'urls', 'bookmarks', 'toc', 'autoref', 'pdf'],
    starterFiles: {
      'main.tex': `\\documentclass[11pt]{article}
\\usepackage[margin=2.4cm]{geometry}
\\usepackage{amsmath}
\\usepackage{xcolor}
\\definecolor{solBlue}{HTML}{268BD2}
\\definecolor{solCyan}{HTML}{2AA198}
\\usepackage[
  colorlinks=true,
  linkcolor=solBlue,
  citecolor=solCyan,
  urlcolor=solBlue,
  pdftitle={Interactive PDF Cross-References with hyperref},
  pdfauthor={MilevaTeX}
]{hyperref}

\\title{\\textbf{Interactive PDF Links \\& Bookmarks with \\texttt{hyperref}}}
\\author{MilevaTeX Package Showcase}
\\date{\\today}

\\begin{document}
\\maketitle
\\tableofcontents
\\vspace{12pt}
\\hrule
\\vspace{12pt}

\\section{Automatic Cross-References}\\label{sec:xref}
With \\texttt{hyperref}, \\verb|\\autoref| automatically prefixes the target type:
\\begin{equation}\\label{eq:gaussian}
  \\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}.
\\end{equation}
Clicking \\autoref{sec:xref} or \\autoref{eq:gaussian} jumps directly to the anchored target in the PDF viewer.

\\section{External Web \\& Mailto Links}\\label{sec:external}
Use \\verb|\\href{url}{label}| for clean descriptive links such as the \\href{https://ctan.org/pkg/hyperref}{CTAN \\texttt{hyperref} documentation}, or \\verb|\\url{...}| for monospace URLs like \\url{https://milevatex.com}.

\\end{document}
`,
    },
  }),

  definePackage({
    id: 'geometry',
    name: 'geometry',
    packageName: 'geometry',
    category: 'Layout',
    badge: 'MARGINS',
    bundled: true,
    usepackage: '\\usepackage[a4paper,margin=2.5cm]{geometry}',
    description:
      'Flexible, exact control over paper size (A4, US Letter, custom 16:9 slides), page margins, binding offsets, headers/footers, and landscape orientation.',
    snippet: `\\usepackage[
  a4paper,
  top=2.4cm,
  bottom=2.6cm,
  inner=3.0cm,
  outer=2.2cm,
  headheight=14pt
]{geometry}`,
    tags: ['layout', 'geometry', 'margins', 'a4paper', 'letterpaper', 'landscape', 'page'],
    starterFiles: {
      'main.tex': `\\documentclass[11pt]{article}
\\usepackage[
  a4paper,
  top=2.4cm,
  bottom=2.6cm,
  left=2.5cm,
  right=2.5cm,
  headheight=14pt,
  includeheadfoot
]{geometry}
\\usepackage{booktabs}

\\title{\\textbf{Custom Page Dimensions \\& Margins with \\texttt{geometry}}}
\\author{MilevaTeX Package Showcase}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Configured Page Layout}
The \\texttt{geometry} package replaces manual \\verb|\\textwidth| and \\verb|\\oddsidemargin| calculations with declarative dimensions. You can also switch layouts mid-document with \\verb|\\newgeometry{...}| and \\verb|\\restoregeometry|.

\\begin{table}[htbp]
  \\centering
  \\begin{tabular}{lll}
    \\toprule
    Preset Use Case & Recommended Options & Paper \\\\
    \\midrule
    Standard Preprint & \\texttt{margin=2.5cm} & \\texttt{a4paper} / \\texttt{letterpaper} \\\\
    Bound Thesis      & \\texttt{inner=3.2cm, outer=2.2cm, top=2.5cm, bottom=2.8cm} & \\texttt{a4paper} \\\\
    Compact Resume    & \\texttt{margin=1.6cm} & \\texttt{a4paper} \\\\
    Widescreen Deck   & \\texttt{paperwidth=16cm, paperheight=9cm, margin=1.1cm} & Custom 16:9 \\\\
    \\bottomrule
  \\end{tabular}
\\end{table}

\\end{document}
`,
    },
  }),

  definePackage({
    id: 'xcolor',
    name: 'xcolor',
    packageName: 'xcolor',
    category: 'Graphics',
    badge: 'COLORS',
    bundled: true,
    usepackage: '\\usepackage[table]{xcolor}',
    description:
      'Define custom HTML hex, RGB, and CMYK color palettes, mix tints with `colorA!30!colorB` syntax, highlight math sub-expressions, and shade alternating table rows.',
    snippet: `\\definecolor{solInk}{HTML}{073642}
\\definecolor{solBlue}{HTML}{268BD2}
\\definecolor{solOrange}{HTML}{CB4B16}

% Inline color mixing & math highlighting:
\\[
  y = {\\color{solBlue} A x} + {\\color{solOrange} \\varepsilon}
\\]`,
    tags: ['graphics', 'xcolor', 'colors', 'hex', 'rgb', 'palette', 'rowcolors', 'solarized'],
    starterFiles: {
      'main.tex': `\\documentclass[11pt]{article}
\\usepackage[margin=2.4cm]{geometry}
\\usepackage{amsmath}
\\usepackage[table]{xcolor}
\\usepackage{booktabs}

\\definecolor{solInk}{HTML}{073642}
\\definecolor{solPanel}{HTML}{EEE8D5}
\\definecolor{solBlue}{HTML}{268BD2}
\\definecolor{solCyan}{HTML}{2AA198}
\\definecolor{solGreen}{HTML}{859900}
\\definecolor{solOrange}{HTML}{CB4B16}
\\definecolor{solMagenta}{HTML}{D33682}

\\newcommand{\\swatch}[2]{%
  \\fcolorbox{solInk}{#1}{\\rule{0pt}{8pt}\\rule{14pt}{0pt}}~\\texttt{#2}%
}

\\title{\\textbf{Custom Palettes, Color Mixing \\& Math Highlighting with \\texttt{xcolor}}}
\\author{MilevaTeX Package Showcase}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{HTML Hex Palette Swatches}
\\noindent
\\swatch{solBlue}{\\#268BD2} \\quad
\\swatch{solCyan}{\\#2AA198} \\quad
\\swatch{solGreen}{\\#859900} \\quad
\\swatch{solOrange}{\\#CB4B16} \\quad
\\swatch{solMagenta}{\\#D33682}

\\section{Pedagogical Equation Highlighting}
Color-coding individual terms makes derivations easier to follow in lecture notes and slides:
\\[
  \\underbrace{{\\color{solBlue} \\nabla \\cdot (\\kappa \\nabla u)}}_{\\text{diffusion}}
  + \\underbrace{{\\color{solCyan} \\mathbf{b} \\cdot \\nabla u}}_{\\text{advection}}
  = \\underbrace{{\\color{solOrange} f(x)}}_{\\text{source term}}.
\\]

\\section{Alternating Shaded Table Rows}
\\begin{center}
\\rowcolors{2}{solPanel!55}{white}
\\begin{tabular}{llr}
  \\toprule
  Token & Mix Expression & Contrast Role \\\\
  \\midrule
  Primary Ink    & \\texttt{solInk}            & Body copy \\& rules \\\\
  Tinted Surface & \\texttt{solBlue!15!white}  & Soft theorem fill \\\\
  Accent Alert   & \\texttt{solOrange!85!black}& Diagnostic emphasis \\\\
  \\bottomrule
\\end{tabular}
\\end{center}

\\end{document}
`,
    },
  }),

  definePackage({
    id: 'enumitem',
    name: 'enumitem',
    packageName: 'enumitem',
    category: 'Typography',
    badge: 'LISTS',
    bundled: true,
    usepackage: '\\usepackage{enumitem}',
    description:
      'Fine-grained control over itemize, enumerate, and description lists: custom `(a)`, `(i)` labels, compact vertical spacing, inline horizontal lists, and resumed numbering.',
    snippet: `\\begin{enumerate}[label=(\\alph*), itemsep=2pt, topsep=4pt]
  \\item Continuity on the closed interval $[a, b]$,
  \\item Differentiability on the open interval $(a, b)$.
\\end{enumerate}`,
    tags: ['typography', 'enumitem', 'lists', 'enumerate', 'itemize', 'description', 'compact'],
    starterFiles: {
      'main.tex': `\\documentclass[11pt]{article}
\\usepackage[margin=2.4cm]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage[inline]{enumitem}

\\title{\\textbf{Custom \\& Compact Lists with \\texttt{enumitem}}}
\\author{MilevaTeX Package Showcase}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Mathematical Equivalence Lists}
Theorem statements often enumerate equivalent conditions using Roman or alphabetic labels:
\\begin{enumerate}[label=\\textbf{(\\roman*)}, itemsep=3pt, topsep=6pt]
  \\item $A \\in \\mathbb{R}^{n \\times n}$ is symmetric positive-definite;
  \\item All eigenvalues of $A$ satisfy $\\lambda_k(A) > 0$;
  \\item $A$ admits a unique Cholesky factorization $A = L L^\\top$ with positive diagonal entries.
\\end{enumerate}

\\section{Inline Lists \\& Resumed Counters}
With the \\texttt{[inline]} option, \\verb|enumerate*| flows directly inside a sentence: we check
\\begin{enumerate*}[label=(\\alph*)]
  \\item well-posedness,
  \\item stability, and
  \\item convergence
\\end{enumerate*}
before discretizing.

\\section{Styled Description Glossaries}
\\begin{description}[style=nextline, font=\\bfseries, leftmargin=1.6em, itemsep=4pt]
  \\item[CRDT (Conflict-Free Replicated Data Type)] A data structure guaranteeing eventual consistency across concurrent peers without central coordination.
  \\item[SyncTeX] Bidirectional source-to-PDF line mapping generated during \\texttt{pdflatex} compilation.
\\end{description}

\\end{document}
`,
    },
  }),

  definePackage({
    id: 'babel-spanish',
    name: 'babel',
    packageName: 'babel',
    category: 'Typography',
    badge: 'ESPAÑOL / I18N',
    bundled: true,
    usepackage: '\\usepackage[T1]{fontenc}\n\\usepackage[spanish,es-nodecimaldot]{babel}',
    description:
      'Full Spanish & multilingual localization: automatic hyphenation rules, translated headings (Resumen, Índice, Cuadro, Figura, Referencias), and math decimal preservation.',
    snippet: `\\usepackage[utf8]{inputenc}
\\usepackage[T1]{fontenc}
\\usepackage[spanish,es-nodecimaldot]{babel}
% Keeps standard decimal point 3.14 in math mode while localizing
% headings, dates, and Spanish hyphenation rules!`,
    tags: [
      'typography',
      'babel',
      'spanish',
      'espanol',
      'español',
      'idioma',
      'i18n',
      'acentos',
      'utf8',
    ],
    starterFiles: {
      'main.tex': `\\documentclass[11pt,a4paper]{article}
\\usepackage[utf8]{inputenc}
\\usepackage[T1]{fontenc}
\\usepackage[spanish,es-nodecimaldot]{babel}
\\usepackage[margin=2.4cm]{geometry}
\\usepackage{lmodern}
\\usepackage{amsmath,amssymb,amsthm}

\\newtheorem{teorema}{Teorema}[section]
\\theoremstyle{definition}
\\newtheorem{definicion}[teorema]{Definición}

\\title{\\textbf{Tipografía Científica en Español con \\texttt{babel}}}
\\author{Demostración de Paquetes — MilevaTeX}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
Este documento muestra la configuración recomendada de \\texttt{babel} con la opción \\texttt{es-nodecimaldot}, que traduce automáticamente títulos como \\emph{Resumen}, \\emph{Índice} y \\emph{Referencias}, aplica las reglas de partición silábica del español y conserva el punto decimal estándar ($\\pi \\approx 3.14159$) en modo matemático.
\\end{abstract}

\\section{Espacios Métricos y Compacidad}

\\begin{definicion}
Un espacio métrico $(X, d)$ es \\emph{compacto} si todo recubrimiento abierto de $X$ admite un subrecubrimiento finito.
\\end{definicion}

\\begin{teorema}[Heine--Borel]
Un subconjunto $K \\subset \\mathbb{R}^n$ es compacto con respecto a la métrica euclídea si y sólo si $K$ es cerrado y acotado. Además, toda función continua $f : K \\to \\mathbb{R}$ alcanza su máximo y su mínimo absolutos:
\\[
  \\exists\\, x_{\\min}, x_{\\max} \\in K \\quad \\text{tales que} \\quad f(x_{\\min}) \\le f(x) \\le f(x_{\\max}), \\; \\forall\\, x \\in K.
\\]
\\end{teorema}

\\begin{proof}
La continuidad preserva la compacidad, por lo que $f(K)$ es un subconjunto compacto de $\\mathbb{R}$, y en consecuencia cerrado y acotado.
\\end{proof}

\\end{document}
`,
    },
  }),

  definePackage({
    id: 'natbib',
    name: 'BibTeX + natbib',
    packageName: 'natbib',
    category: 'Bibliography',
    badge: 'CITATIONS',
    bundled: true,
    usepackage: '\\usepackage[round,authoryear,sort&compress]{natbib}',
    description:
      'Flexible author-year and numeric citations powered by BibTeX: textual \\citet{key} ("Noether (1918)") and parenthetical \\citep{key} ("(Noether, 1918; Knuth, 1984)").',
    snippet: `% In preamble:
\\usepackage[round,authoryear]{natbib}

% In document body:
As shown by \\citet{noether1918invariante}, symmetries induce conservation laws
\\citep[see also][ch.~2]{knuth1984texbook}.

\\bibliographystyle{plainnat}
\\bibliography{refs}`,
    tags: [
      'bibliography',
      'natbib',
      'bibtex',
      'citations',
      'citet',
      'citep',
      'plainnat',
      'references',
    ],
    starterFiles: {
      'main.tex': `\\documentclass[11pt]{article}
\\usepackage[margin=2.4cm]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage[round,authoryear]{natbib}
\\usepackage[colorlinks=true,citecolor=blue,linkcolor=blue]{hyperref}

\\title{\\textbf{Author--Year Citations with BibTeX \\& \\texttt{natbib}}}
\\author{MilevaTeX Package Showcase}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Textual vs.\\ Parenthetical Citations}
The \\texttt{natbib} package distinguishes seamlessly between narrative citations and parenthetical references:
\\begin{itemize}
  \\item \\textbf{Textual (\\texttt{\\string\\citet}):} \\citet{noether1918invariante} proved that every differentiable symmetry of the action of a physical system has a corresponding conservation law.
  \\item \\textbf{Parenthetical (\\texttt{\\string\\citep}):} Modern digital mathematical typography descends directly from deterministic box-and-glue algorithms \\citep{knuth1984texbook,lamport1994latex}.
  \\item \\textbf{Pinpoint page notes:} You can attach prenotes and postnotes cleanly \\citep[e.g.,][ch.~3]{knuth1984texbook}.
\\end{itemize}

MilevaTeX's WebAssembly worker automatically detects \\texttt{.bib} files and runs \\texttt{bibtex} + multi-pass \\texttt{pdflatex} in one click.

\\bibliographystyle{plainnat}
\\bibliography{refs}

\\end{document}
`,
      'refs.bib': `@article{noether1918invariante,
  author  = {Noether, Emmy},
  title   = {Invariante {V}ariationsprobleme},
  journal = {Nachrichten von der Gesellschaft der Wissenschaften zu G{\\"o}ttingen},
  pages   = {235--257},
  year    = {1918}
}

@book{knuth1984texbook,
  author    = {Knuth, Donald E.},
  title     = {The {\\TeX}book},
  publisher = {Addison-Wesley},
  year      = {1984}
}

@book{lamport1994latex,
  author    = {Lamport, Leslie},
  title     = {{\\LaTeX}: A Document Preparation System},
  edition   = {2nd},
  publisher = {Addison-Wesley},
  year      = {1994}
}
`,
    },
  }),
]);

/**
 * Look up a curated LaTeX package by its unique ID (or canonical `packageName`).
 *
 * @param {string} id
 * @returns {Readonly<UsefulLatexPackage> | undefined}
 */
export function getPackageById(id) {
  if (!id || typeof id !== 'string') return undefined;
  const normalized = id.trim().toLowerCase();
  if (!normalized) return undefined;
  return (
    USEFUL_LATEX_PACKAGES.find((pkg) => pkg.id === normalized) ||
    USEFUL_LATEX_PACKAGES.find((pkg) => pkg.packageName.toLowerCase() === normalized)
  );
}

/**
 * Filter curated LaTeX packages by category and search query.
 * Supports `{ category, query }` options object (primary) as well as `(query, category)` positional strings.
 *
 * @param {{ category?: string, query?: string } | string} [options]
 * @param {string} [positionalCategory='All']
 * @returns {Readonly<UsefulLatexPackage>[]}
 */
export function filterPackages(options = {}, positionalCategory = 'All') {
  let category = 'All';
  let query = '';

  if (typeof options === 'string') {
    query = options;
    category = typeof positionalCategory === 'string' && positionalCategory ? positionalCategory : 'All';
  } else if (options && typeof options === 'object') {
    category = typeof options.category === 'string' && options.category ? options.category : 'All';
    query = typeof options.query === 'string' ? options.query : '';
  }

  const normalizedCategory = category.trim() || 'All';
  const normalizedQuery = query.trim().toLowerCase();

  return USEFUL_LATEX_PACKAGES.filter((pkg) => {
    if (
      normalizedCategory !== 'All' &&
      pkg.category.toLowerCase() !== normalizedCategory.toLowerCase()
    ) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    const haystack = [
      pkg.id,
      pkg.name,
      pkg.packageName,
      pkg.category,
      pkg.badge,
      pkg.usepackage,
      pkg.description,
      pkg.tags.join(' '),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}
