import { DEFAULT_MAIN_FILE } from './collaboration.js';

/**
 * Classic LaTeX templates curated to compile 100% cleanly in the bundled
 * BusyTeX WebAssembly TeX Live environment (zero external packages required).
 *
 * @typedef {object} LatexTemplate
 * @property {string} id
 * @property {string} name
 * @property {'Academic' | 'Math' | 'Career' | 'Formal' | 'Slides'} category
 * @property {string} badge
 * @property {string} description
 * @property {string} mainFile
 * @property {string[]} tags
 * @property {Record<string, string>} files
 */

/** @type {readonly LatexTemplate[]} */
export const LATEX_TEMPLATES = Object.freeze([
  {
    id: 'academic-article',
    name: 'Academic Article',
    category: 'Academic',
    badge: '2-COL',
    description: 'Classic two-column scientific paper with abstract, equations, booktabs table, and BibTeX references.',
    mainFile: DEFAULT_MAIN_FILE,
    tags: ['article', 'twocolumn', 'bibtex', 'paper', 'paper'],
    files: {
      'main.tex': `\\documentclass[10pt,twocolumn]{article}
\\usepackage[margin=2cm]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{booktabs}
\\usepackage{hyperref}

\\title{\\textbf{A Concise Framework for Reproducible Collaborative Typesetting}}
\\author{
  Ada Lovelace\\thanks{Department of Mathematical Sciences, University of Example.}
  \\and
  Emmy Noether\\thanks{Institute for Applied Algebra.}
}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
We present a structured template for two-column academic articles compiled locally in the browser. It demonstrates standard sectioning, numbered equations, publication-grade tables via \\texttt{booktabs}, and automated BibTeX citations~\\cite{knuth1984texbook,lamport1994latex}.
\\end{abstract}

\\section{Introduction}
Reproducible scientific communication relies on clear typography and versionable plain-text sources. Since the introduction of \\TeX{}~\\cite{knuth1984texbook} and \\LaTeX{}~\\cite{lamport1994latex}, researchers have adopted declarative markup for mathematics, cross-references, and bibliographies.

\\section{Mathematical Formulation}
Consider a differentiable objective $f : \\mathbb{R}^n \\to \\mathbb{R}$ subject to quadratic regularization:
\\begin{equation}\\label{eq:objective}
  \\min_{x \\in \\mathbb{R}^n} \\; \\mathcal{L}(x) = \\frac{1}{2}\\|Ax - b\\|_2^2 + \\frac{\\lambda}{2}\\|x\\|_2^2,
\\end{equation}
where $\\lambda > 0$ controls conditioning. Setting $\\nabla \\mathcal{L}(x^*) = 0$ yields the normal equations $(A^\\top A + \\lambda I)x^* = A^\\top b$.

\\section{Experimental Summary}
Table~\\ref{tab:benchmarks} compares convergence across solver configurations referenced against Equation~\\eqref{eq:objective}.

\\begin{table}[h]
  \\centering
  \\caption{Representative convergence benchmarks.}
  \\label{tab:benchmarks}
  \\begin{tabular}{lrr}
    \\toprule
    Method & Iterations & Residual \\\\
    \\midrule
    Gradient Descent & 240 & $1.4 \\times 10^{-4}$ \\\\
    Conjugate Gradient & 38 & $3.1 \\times 10^{-8}$ \\\\
    Direct Cholesky & 1 & $2.2 \\times 10^{-16}$ \\\\
    \\bottomrule
  \\end{tabular}
\\end{table}

\\section{Conclusion}
Use the Citations sidebar to search DOIs and append entries directly into \\texttt{refs.bib}.

\\bibliographystyle{plain}
\\bibliography{refs}

\\end{document}
`,
      'refs.bib': `@book{knuth1984texbook,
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
  },
  {
    id: 'ams-math-paper',
    name: 'AMS Math Paper',
    category: 'Math',
    badge: 'AMSART',
    description: 'Pure mathematics preprint using amsart, theorem/lemma/proof environments, and amsplain bibliography.',
    mainFile: DEFAULT_MAIN_FILE,
    tags: ['amsart', 'math', 'theorem', 'proof', 'preprint'],
    files: {
      'main.tex': `\\documentclass[11pt]{amsart}
\\usepackage{amsmath,amssymb,amsthm,mathtools}
\\usepackage{hyperref}

\\newtheorem{theorem}{Theorem}[section]
\\newtheorem{lemma}[theorem]{Lemma}
\\newtheorem{proposition}[theorem]{Proposition}
\\theoremstyle{definition}
\\newtheorem{definition}[theorem]{Definition}
\\theoremstyle{remark}
\\newtheorem{remark}[theorem]{Remark}

\\DeclareMathOperator{\\Spec}{Spec}
\\newcommand{\\R}{\\mathbb{R}}
\\newcommand{\\C}{\\mathbb{C}}

\\title[Spectral Stability]{Spectral Stability of Compact Operators}
\\author{Emmy Noether}
\\address{Department of Mathematics, University of Example}
\\email{noether@example.edu}
\\date{\\today}

\\begin{document}

\\begin{abstract}
We outline a clean \\texttt{amsart} template featuring numbered theorem environments, custom math operators, and BibTeX integration~\\cite{rudin1976principles}.
\\end{abstract}

\\maketitle

\\section{Preliminaries}
Let $(H, \\langle \\cdot, \\cdot \\rangle)$ be a separable Hilbert space over $\\C$.

\\begin{definition}
A bounded linear operator $T : H \\to H$ is \\emph{compact} if the image of the closed unit ball has compact closure in $H$.
\\end{definition}

\\begin{lemma}\\label{lem:adjoint}
If $T : H \\to H$ is compact, then its Hilbert adjoint $T^*$ is also compact.
\\end{lemma}

\\begin{proof}
This follows directly from Schauder's theorem and the Riesz representation theorem; see~\\cite{rudin1976principles} for background on metric compactness.
\\end{proof}

\\section{Main Result}
\\begin{theorem}
Every self-adjoint compact operator $T$ on $H$ admits an orthonormal basis of eigenvectors with real eigenvalues converging to $0$.
\\end{theorem}

\\begin{proof}
By Lemma~\\ref{lem:adjoint}, $T = T^*$ is compact. Maximizing the Rayleigh quotient $x \\mapsto |\\langle Tx, x \\rangle|$ on the unit sphere yields an eigenvalue $\\lambda_1$ with $|\\lambda_1| = \\|T\\|$; iterating on orthogonal complements completes the argument.
\\end{proof}

\\begin{remark}
Add additional citations via the Citations sidebar (DOI lookup) and compile with \\texttt{Ctrl+Enter}.
\\end{remark}

\\bibliographystyle{amsplain}
\\bibliography{refs}

\\end{document}
`,
      'refs.bib': `@book{rudin1976principles,
  author    = {Rudin, Walter},
  title     = {Principles of Mathematical Analysis},
  edition   = {3rd},
  publisher = {McGraw-Hill},
  year      = {1976}
}
`,
    },
  },
  {
    id: 'thesis-report',
    name: 'Thesis / Report',
    category: 'Academic',
    badge: 'MULTI',
    description: 'Multi-file report with title page, table of contents, modular chapters/, and BibTeX.',
    mainFile: DEFAULT_MAIN_FILE,
    tags: ['report', 'thesis', 'chapters', 'multi-file', 'toc'],
    files: {
      'main.tex': `\\documentclass[11pt,a4paper]{report}
\\usepackage[margin=2.5cm]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{booktabs}
\\usepackage{hyperref}

\\title{\\textbf{Distributed Systems for Client-Side Computing}\\\\[0.5em]\\large Technical Report \\& Thesis Starter}
\\author{Your Name}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
This multi-file report demonstrates modular \\LaTeX{} organization using \\texttt{\\string\\input}, automatic table of contents generation, cross-chapter references, and BibTeX citations.
\\end{abstract}

\\tableofcontents

\\input{chapters/introduction.tex}
\\input{chapters/methodology.tex}

\\bibliographystyle{plain}
\\bibliography{refs}

\\end{document}
`,
      'chapters/introduction.tex': `\\chapter{Introduction}
\\label{ch:intro}

Modern web platforms enable full scientific tooling inside the browser sandbox without server-side execution. This chapter introduces the motivation and structure of the report, building on classic typesetting foundations~\\cite{knuth1984texbook}.

\\section{Objectives}
\\begin{itemize}
  \\item Organize large documents cleanly across multiple \\texttt{.tex} files.
  \\item Keep tables, equations, and references synchronized automatically.
  \\item Export the complete source tree and PDF in one archive.
\\end{itemize}
`,
      'chapters/methodology.tex': `\\chapter{Methodology}
\\label{ch:method}

Building on Chapter~\\ref{ch:intro}, we evaluate system latency and cache efficiency across repeated builds.

\\section{Metrics}
Let $T_{\\text{cold}}$ denote initial load latency and $T_{\\text{warm}}$ denote cached compilation time. The speedup ratio is
\\begin{equation}
  S = \\frac{T_{\\text{cold}}}{T_{\\text{warm}}}.
\\end{equation}

\\begin{table}[h]
  \\centering
  \\caption{Summary of experimental stages.}
  \\begin{tabular}{llc}
    \\toprule
    Stage & Description & Status \\\\
    \\midrule
    Phase 1 & Cold WASM initialization & Measured \\\\
    Phase 2 & Incremental MEMFS build & Measured \\\\
    \\bottomrule
  \\end{tabular}
\\end{table}
`,
      'refs.bib': `@book{knuth1984texbook,
  author    = {Knuth, Donald E.},
  title     = {The {\\TeX}book},
  publisher = {Addison-Wesley},
  year      = {1984}
}
`,
    },
  },
  {
    id: 'homework-pset',
    name: 'Homework / Problem Set',
    category: 'Math',
    badge: 'PSET',
    description: 'Clean course assignment with tcolorbox problem statements, enumitem parts, and proof blocks.',
    mainFile: DEFAULT_MAIN_FILE,
    tags: ['homework', 'pset', 'tcolorbox', 'assignment', 'math'],
    files: {
      'main.tex': `\\documentclass[11pt]{article}
\\usepackage[margin=2.2cm]{geometry}
\\usepackage{amsmath,amssymb,amsthm}
\\usepackage{enumitem}
\\usepackage{xcolor}
\\usepackage{tcolorbox}

\\definecolor{solInk}{HTML}{073642}
\\definecolor{solBg}{HTML}{FDF6E3}
\\definecolor{solPanel}{HTML}{EEE8D5}

\\newtcolorbox{problem}[1]{
  colback=solBg,
  colframe=solInk,
  colbacktitle=solPanel,
  coltitle=solInk,
  fonttitle=\\bfseries,
  title={#1},
  sharp corners,
  boxrule=1pt
}

\\begin{document}

\\noindent
{\\Large\\bfseries MATH 201 — Problem Set 4} \\hfill {\\bfseries Name:} Your Name \\\\
{\\small Department of Mathematics} \\hfill {\\small \\today}
\\vspace{4pt}
\\hrule
\\vspace{14pt}

\\begin{problem}{Problem 1: Convergence of Series}
Determine whether the following series converge or diverge, justifying each step:
\\begin{enumerate}[label=(\\alph*)]
  \\item $\\displaystyle \\sum_{n=1}^{\\infty} \\frac{n}{2^n}$
  \\item $\\displaystyle \\sum_{n=2}^{\\infty} \\frac{1}{n \\ln n}$
\\end{enumerate}
\\end{problem}

\\begin{proof}[Solution]
\\textbf{(a)} Apply the ratio test with $a_n = n / 2^n$:
\\[
  \\lim_{n \\to \\infty} \\frac{a_{n+1}}{a_n} = \\lim_{n \\to \\infty} \\frac{n+1}{2n} = \\frac{1}{2} < 1,
\\]
so the series converges absolutely.

\\textbf{(b)} Since $f(x) = \\frac{1}{x \\ln x}$ is positive and decreasing for $x \\ge 2$, the integral test gives
\\[
  \\int_2^{\\infty} \\frac{dx}{x \\ln x} = \\Big[\\ln(\\ln x)\\Big]_2^{\\infty} = +\\infty,
\\]
hence the series diverges.
\\end{proof}

\\vspace{8pt}

\\begin{problem}{Problem 2: Eigenvalues of Orthogonal Matrices}
Prove that every real eigenvalue $\\lambda$ of an orthogonal matrix $Q \\in O(n)$ satisfies $|\\lambda| = 1$.
\\end{problem}

\\begin{proof}[Solution]
Let $Qv = \\lambda v$ with $v \\neq 0$. Since $Q^\\top Q = I$,
\\[
  \\|v\\|_2^2 = \\|Qv\\|_2^2 = \\|\\lambda v\\|_2^2 = \\lambda^2 \\|v\\|_2^2.
\\]
Dividing by $\\|v\\|_2^2 > 0$ yields $\\lambda^2 = 1$, so $|\\lambda| = 1$.
\\end{proof}

\\end{document}
`,
    },
  },
  {
    id: 'academic-cv',
    name: 'Academic CV / Resume',
    category: 'Career',
    badge: 'CV',
    description: 'Single-page structured academic & engineering resume with clean typographic section dividers.',
    mainFile: DEFAULT_MAIN_FILE,
    tags: ['cv', 'resume', 'career', 'single-page'],
    files: {
      'main.tex': `\\documentclass[10.5pt,a4paper]{article}
\\usepackage[margin=1.8cm]{geometry}
\\usepackage{enumitem}
\\usepackage{xcolor}
\\usepackage{hyperref}

\\pagestyle{empty}
\\definecolor{accent}{HTML}{268BD2}
\\definecolor{ink}{HTML}{073642}
\\hypersetup{colorlinks=true,urlcolor=accent}

\\newcommand{\\cvsection}[1]{%
  \\vspace{10pt}%
  {\\large\\bfseries\\color{ink}\\MakeUppercase{#1}}\\par%
  \\vspace{2pt}\\hrule height 1pt\\vspace{6pt}%
}

\\newcommand{\\cventry}[4]{%
  \\noindent\\textbf{#1} \\hfill \\textit{#2}\\\\%
  \\textit{#3} \\hfill #4\\par\\vspace{3pt}%
}

\\begin{document}

\\begin{center}
  {\\LARGE\\bfseries\\color{ink} ALEXANDRA TURING}\\\\[4pt]
  San Francisco, CA \\textbullet{}
  \\href{mailto:alex@example.edu}{alex@example.edu} \\textbullet{}
  \\href{https://github.com/example}{github.com/example}
\\end{center}

\\cvsection{Education}
\\cventry{Ph.D. in Computer Science}{2022 -- Present}{University of Example}{GPA: 3.95 / 4.00}
\\begin{itemize}[leftmargin=1.4em,itemsep=1pt,topsep=1pt]
  \\item Thesis: \\emph{Client-Side WebAssembly Toolchains for Collaborative Scientific Publishing}.
  \\item Advisor: Prof. Grace Hopper.
\\end{itemize}

\\cventry{B.S. in Applied Mathematics}{2018 -- 2022}{Institute of Technology}{Summa Cum Laude}

\\cvsection{Experience}
\\cventry{Research Engineer Intern}{Summer 2025}{Open Science Lab}{Remote}
\\begin{itemize}[leftmargin=1.4em,itemsep=1pt,topsep=1pt]
  \\item Designed CRDT-based real-time editing sync over Cloudflare Durable Objects.
  \\item Reduced cold-start compilation latency by 42\\% via Service Worker asset caching.
\\end{itemize}

\\cventry{Graduate Teaching Assistant}{2023 -- 2025}{University of Example}{Algorithms \\& Compilers}
\\begin{itemize}[leftmargin=1.4em,itemsep=1pt,topsep=1pt]
  \\item Led weekly recitations for 90 students and authored automated grading harnesses.
\\end{itemize}

\\cvsection{Selected Publications}
\\begin{enumerate}[leftmargin=1.4em,itemsep=2pt,topsep=1pt]
  \\item A. Turing, G. Hopper. \\emph{Zero-Database Collaborative Document Pipelines}. Proceedings of Web Systems, 2025.
  \\item A. Turing. \\emph{Deterministic Typesetting in Browser Workers}. Journal of Open Tooling, 2024.
\\end{enumerate}

\\cvsection{Technical Skills}
\\noindent\\textbf{Languages:} JavaScript (ES2022+), TypeScript, Python, C/C++, \\LaTeX{}\\\\
\\textbf{Systems:} WebAssembly, Cloudflare Workers, Yjs CRDTs, Git, Linux

\\end{document}
`,
    },
  },
  {
    id: 'formal-letter',
    name: 'Formal Letter',
    category: 'Formal',
    badge: 'LETTER',
    description: 'Classic LaTeX letter class for cover letters, recommendation letters, and official correspondence.',
    mainFile: DEFAULT_MAIN_FILE,
    tags: ['letter', 'cover-letter', 'formal', 'correspondence'],
    files: {
      'main.tex': `\\documentclass[11pt]{letter}
\\usepackage[margin=2.5cm]{geometry}

\\address{
  Your Name\\\\
  Department of Computer Science\\\\
  123 University Avenue\\\\
  City, State 12345
}
\\signature{Your Name}
\\date{\\today}

\\begin{document}

\\begin{letter}{
  Admissions Committee\\\\
  Graduate School of Sciences\\\\
  456 Research Boulevard\\\\
  Metropolis, State 67890
}

\\opening{Dear Members of the Committee,}

I am writing to express my strong interest in the Graduate Research Fellowship in Computational Mathematics. Over the past three years, my work has focused on reproducible scientific software, real-time collaborative authoring tools, and numerical algorithms.

During my undergraduate research, I co-authored two papers on browser-native typesetting engines and mentored incoming students in mathematical writing with \\LaTeX{}. I am eager to bring this blend of theoretical rigor and practical systems engineering to your research group.

Thank you for your time and consideration. Please do not hesitate to contact me if you require any additional materials.

\\closing{Sincerely,}

\\encl{Curriculum Vitae\\\\Academic Transcript}

\\end{letter}

\\end{document}
`,
    },
  },
  {
    id: 'presentation-slides',
    name: 'Widescreen Slides (16:9)',
    category: 'Slides',
    badge: '16:9',
    description: 'Clean 16:9 landscape presentation deck with title slide, equations, and TikZ diagram (zero Beamer bloat).',
    mainFile: DEFAULT_MAIN_FILE,
    tags: ['slides', 'presentation', '16:9', 'tikz', 'deck'],
    files: {
      'main.tex': `\\documentclass[12pt]{article}
\\usepackage[paperwidth=16cm,paperheight=9cm,margin=1.1cm]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{xcolor}
\\usepackage{tcolorbox}
\\usepackage{tikz}
\\usetikzlibrary{positioning}
\\usepackage{enumitem}

\\pagestyle{empty}
\\definecolor{bgSlide}{HTML}{FDF6E3}
\\definecolor{panelSlide}{HTML}{EEE8D5}
\\definecolor{inkSlide}{HTML}{073642}
\\definecolor{blueSlide}{HTML}{268BD2}
\\definecolor{greenSlide}{HTML}{859900}

\\pagecolor{bgSlide}
\\color{inkSlide}
\\renewcommand{\\familydefault}{\\sfdefault}

\\newcommand{\\slideheader}[1]{%
  \\noindent{\\Large\\bfseries\\color{inkSlide} #1}\\par%
  \\vspace{3pt}{\\color{blueSlide}\\hrule height 1.5pt}\\vspace{10pt}%
}

\\begin{document}

% --- SLIDE 1: TITLE ---
\\vspace*{\\fill}
\\begin{tcolorbox}[
  colback=panelSlide,
  colframe=inkSlide,
  sharp corners,
  boxrule=1.5pt,
  left=14pt,right=14pt,top=14pt,bottom=14pt
]
  {\\Huge\\bfseries Collaborative \\LaTeX{} in WASM}\\\\[8pt]
  {\\large Real-Time CRDT Editing \\& Browser-Native \\texttt{pdflatex}}\\\\[14pt]
  {\\normalsize Your Name \\quad\\textbullet{}\\quad \\today}
\\end{tcolorbox}
\\vspace*{\\fill}
\\newpage

% --- SLIDE 2: KEY IDEAS ---
\\slideheader{1. Core Architecture}
\\begin{itemize}[itemsep=8pt,leftmargin=1.4em]
  \\item \\textbf{CRDT Synchronization:} Conflict-free editing via \\texttt{Yjs} over ephemeral edge WebSockets.
  \\item \\textbf{Client-Side Compiler:} Full \\texttt{pdflatex} + \\texttt{bibtex8} running inside an isolated Web Worker.
  \\item \\textbf{Zero Lock-In:} Offline IndexedDB recovery and one-click \\texttt{.zip} export.
\\end{itemize}
\\vspace{8pt}
\\begin{tcolorbox}[colback=panelSlide,colframe=greenSlide,sharp corners,boxrule=1pt]
  \\centering
  $e^{i\\pi} + 1 = 0 \\qquad \\text{and} \\qquad \\displaystyle\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}$
\\end{tcolorbox}
\\newpage

% --- SLIDE 3: TIKZ PIPELINE DIAGRAM ---
\\slideheader{2. Compilation Pipeline}
\\vspace{6pt}
\\begin{center}
\\begin{tikzpicture}[
  node distance=1.4cm,
  box/.style={draw=inkSlide,line width=1.2pt,fill=panelSlide,minimum width=3.1cm,minimum height=1.2cm,align=center,font=\\bfseries\\small},
  arr/.style={->,line width=1.2pt,color=blueSlide}
]
  \\node[box] (ed) {CodeMirror 6\\\\+ Yjs Doc};
  \\node[box, right=of ed] (wk) {Web Worker\\\\BusyTeX WASM};
  \\node[box, right=of wk] (pdf) {Native PDF\\\\Blob Preview};
  \\draw[arr] (ed) -- (wk);
  \\draw[arr] (wk) -- (pdf);
\\end{tikzpicture}
\\end{center}
\\vspace{10pt}
\\centering
{\\small Press \\texttt{Ctrl+Enter} to recompile any slide change locally.}

\\end{document}
`,
    },
  },
]);

export const TEMPLATE_CATEGORIES = Object.freeze(['All', 'Academic', 'Math', 'Career', 'Formal', 'Slides']);

/**
 * Look up a template by its unique ID.
 * @param {string} id
 * @returns {LatexTemplate | undefined}
 */
export function getTemplateById(id) {
  if (!id || typeof id !== 'string') return undefined;
  return LATEX_TEMPLATES.find((t) => t.id === id);
}

/**
 * Filter templates by search query and category.
 * @param {string} [query='']
 * @param {string} [category='All']
 * @returns {LatexTemplate[]}
 */
export function filterTemplates(query = '', category = 'All') {
  const q = String(query || '').trim().toLowerCase();
  const cat = String(category || 'All');
  return LATEX_TEMPLATES.filter((t) => {
    if (cat !== 'All' && t.category !== cat) {
      return false;
    }
    if (!q) return true;
    const haystack = `${t.name} ${t.category} ${t.badge} ${t.description} ${t.tags.join(' ')} ${Object.keys(t.files).join(' ')}`.toLowerCase();
    return haystack.includes(q);
  });
}

/**
 * Minimal prefix/suffix diff replacement on a Y.Text inside an active transaction.
 * @param {import('yjs').Text} ytext
 * @param {string} nextContent
 */
function replaceYTextMinimal(ytext, nextContent) {
  const current = ytext.toString();
  if (current === nextContent) return;
  let start = 0;
  const minLen = Math.min(current.length, nextContent.length);
  while (start < minLen && current.charCodeAt(start) === nextContent.charCodeAt(start)) {
    start++;
  }
  let curEnd = current.length;
  let nextEnd = nextContent.length;
  while (curEnd > start && nextEnd > start && current.charCodeAt(curEnd - 1) === nextContent.charCodeAt(nextEnd - 1)) {
    curEnd--;
    nextEnd--;
  }
  if (curEnd > start) {
    ytext.delete(start, curEnd - start);
  }
  if (nextEnd > start) {
    ytext.insert(start, nextContent.slice(start, nextEnd));
  }
}

/**
 * Apply a template to an active collaboration session.
 * Updates `main.tex` and creates/updates all template auxiliary files.
 *
 * @param {import('./collaboration.js').CollaborationHandle} collab
 * @param {LatexTemplate} template
 * @param {{ clearExistingAux?: boolean }} [options]
 * @returns {{ mainFile: string, fileCount: number, files: string[] }}
 */
export function applyTemplateToCollab(collab, template, options = {}) {
  if (!collab || !template || !template.files) {
    throw new Error('Valid collaboration session and template are required.');
  }

  const clearExistingAux = Boolean(options.clearExistingAux);
  const templateFiles = Object.entries(template.files);
  const mainContent = template.files[DEFAULT_MAIN_FILE] ?? '';

  if (clearExistingAux) {
    for (const existing of collab.listFiles()) {
      if (!(existing.name in template.files)) {
        collab.deleteFile(existing.name);
      }
    }
  }

  collab.ydoc.transact(() => {
    replaceYTextMinimal(collab.mainText, mainContent);
    const metaMap = collab.ydoc.getMap('_meta');
    metaMap.set('seeded', true);
  }, 'template');

  const written = [DEFAULT_MAIN_FILE];
  for (const [name, content] of templateFiles) {
    if (name === DEFAULT_MAIN_FILE) continue;
    const normalized = collab.setFile(name, {
      type: 'text',
      content,
      mimeType: 'text/plain',
    });
    written.push(normalized);
  }

  return {
    mainFile: template.mainFile || DEFAULT_MAIN_FILE,
    fileCount: written.length,
    files: written,
  };
}
