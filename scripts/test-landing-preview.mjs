import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PREVIEW_FILES,
  renderLatexPreviewHtml,
  extractLatexOutline,
  createLandingPreviewController,
} from '../src/ui/landing-preview.js';

describe('DEFAULT_PREVIEW_FILES', () => {
  it('provides main.tex, sections/proof.tex, and refs.bib matching the showcase', () => {
    assert.ok(Object.isFrozen(DEFAULT_PREVIEW_FILES));
    assert.equal(typeof DEFAULT_PREVIEW_FILES['main.tex'], 'string');
    assert.equal(typeof DEFAULT_PREVIEW_FILES['sections/proof.tex'], 'string');
    assert.equal(typeof DEFAULT_PREVIEW_FILES['refs.bib'], 'string');

    const main = DEFAULT_PREVIEW_FILES['main.tex'];
    assert.match(main, /\\title\{Spectral Stability on Bounded Domains\}/);
    assert.match(main, /\\author\{E\. Lindqvist \\and R\. Morales\}/);
    assert.match(main, /\\section\{Variational Formulation\}/);
    assert.match(main, /\\label\{sec:variational\}/);
    assert.match(main, /\\cite\{minkowski1907\}/);
    assert.match(main, /\\begin\{equation\}[\s\S]*\\end\{equation\}/);
    assert.match(main, /\\begin\{tabular\}\{lcc\}[\s\S]*\\toprule[\s\S]*\\midrule[\s\S]*\\bottomrule/);
  });
});

describe('renderLatexPreviewHtml', () => {
  it('produces CSP-safe, Solarized8 Light HTML with zero <script> and zero box-shadow', () => {
    const html = renderLatexPreviewHtml(DEFAULT_PREVIEW_FILES);
    assert.ok(html.startsWith('<!doctype html>'));
    assert.ok(html.includes('<style>'));
    assert.equal(/<script\b/i.test(html), false, 'Output HTML must contain zero <script> tags');
    assert.equal(/box-shadow/i.test(html), false, 'Output CSS must contain zero box-shadow');
    assert.ok(html.includes('#fdf6e3'), 'Uses Solarized8 Light base3');
    assert.ok(html.includes('#073642'), 'Uses Solarized8 Light base02');
    assert.ok(html.includes('#2aa198'), 'Uses Solarized8 Light cyan');
  });

  it('strictly escapes raw HTML / XSS payloads across all input surfaces', () => {
    const xssFiles = {
      'main.tex': [
        '\\title{<script>alert("t")</script> Safe Title}',
        '\\author{<img src=x onerror=alert(1)>}',
        '\\begin{document}',
        '\\maketitle',
        '\\section{<b>Bold</b> <svg/onload=alert(2)>}',
        'Paragraph with <iframe src="javascript:alert(3)"></iframe> and \\textbf{<script>x</script>}.',
        'Inline math $<img src=x onerror=alert(4)> + x$.',
        'Cite \\cite{"><script>alert(5)</script>,evilbib} and ref \\ref{"><img onerror=alert(6)>}.',
        '\\begin{equation}',
        '  \\text{<script>alert(7)</script>} + y',
        '\\end{equation}',
        '\\begin{tabular}{lc}',
        '  \\toprule',
        '  <script>alert(8)</script> & Val \\\\',
        '  \\midrule',
        '  <img src=x onerror=alert(9)> & 42 \\\\',
        '  \\bottomrule',
        '\\end{tabular}',
        '\\bibliography{refs}',
        '\\end{document}',
      ].join('\n'),
      'refs.bib': [
        '@article{evilbib,',
        '  author = {<script>alert(10)</script>},',
        '  title = {<img src=x onerror=alert(11)>},',
        '  journal = {Journal <svg onload=alert(12)>},',
        '  year = {2026}',
        '}',
      ].join('\n'),
    };

    const html = renderLatexPreviewHtml(xssFiles);
    assert.equal(/<script\b/i.test(html), false);
    assert.equal(/<img\b/i.test(html), false);
    assert.equal(/<svg\b/i.test(html), false);
    assert.equal(/<iframe\b/i.test(html), false);
    assert.equal(/<[^>]*\bon(?:error|load|click)\s*=/i.test(html), false);
    assert.ok(html.includes('&lt;script&gt;alert(&quot;t&quot;)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));

    // Malicious filename attribute injection check
    const evilNameHtml = renderLatexPreviewHtml(
      { '"><script>alert(99)</script>.tex': '\\section{Hi}' },
      { activeFile: '"><script>alert(99)</script>.tex', highlightLine: 1 },
    );
    assert.equal(/<script\b/i.test(evilNameHtml), false);
    assert.ok(evilNameHtml.includes('data-source-file="&quot;&gt;&lt;script&gt;alert(99)&lt;/script&gt;.tex"'));
  });

  it('renders document headings, inline formatting, cross-references, and multi-file \\input', () => {
    const html = renderLatexPreviewHtml(DEFAULT_PREVIEW_FILES);
    assert.ok(html.includes('Spectral Stability on Bounded Domains'));
    assert.ok(html.includes('E. Lindqvist &amp; R. Morales'));
    assert.ok(html.includes('<strong>spectral stability</strong>'));
    assert.ok(html.includes('<em>a priori</em>'));
    assert.ok(html.includes('1.</span> Introduction'));
    assert.ok(html.includes('2.</span> Variational Formulation'));
    assert.ok(html.includes('3.</span> Stability Bounds'));
    assert.ok(html.includes('3.1</span> Coercivity Estimate'));
    assert.ok(html.includes('4.</span> Numerical Convergence'));

    // Cross-references resolved cleanly
    assert.ok(html.includes('data-ref-key="thm-coercive">1</span>'));
    assert.ok(html.includes('data-ref-key="eq-energy">(1)</span>'));
    assert.ok(html.includes('data-ref-key="tab-convergence">1</span>'));

    // Sequential equation numbers across main.tex (1) and sections/proof.tex (2)
    assert.ok(html.includes('<span class="doc-eq-num">(1)</span>'));
    assert.ok(html.includes('<span class="doc-eq-num">(2)</span>'));
  });

  it('renders display and inline typographic math constructs cleanly', () => {
    const html = renderLatexPreviewHtml(DEFAULT_PREVIEW_FILES);
    // \mathcal{E} -> ℰ
    assert.ok(html.includes('\u2130'), 'Renders \\mathcal{E}');
    // \int -> ∫
    assert.ok(html.includes('\u222b'), 'Renders \\int');
    // \sum -> ∑
    assert.ok(html.includes('\u2211'), 'Renders \\sum');
    // \nabla -> ∇
    assert.ok(html.includes('\u2207'), 'Renders \\nabla');
    // \frac / \tfrac -> .math-frac
    assert.ok(html.includes('class="math-frac math-frac--compact"'));
    assert.ok(html.includes('class="math-frac"'));
    // \left( / \right) -> .math-delim
    assert.ok(html.includes('<span class="math-delim">(</span>'));
    assert.ok(html.includes('<span class="math-delim">)</span>'));
    // \sqrt -> √
    assert.ok(html.includes('\u221a'), 'Renders \\sqrt');
    // Greek symbols: \lambda, \varepsilon, \alpha, \Delta
    assert.ok(html.includes('\u03bb'), 'Renders \\lambda');
    assert.ok(html.includes('\u03b5'), 'Renders \\varepsilon');
    assert.ok(html.includes('\u03b1'), 'Renders \\alpha');
    assert.ok(html.includes('\u0394'), 'Renders \\Delta');
    // Superscripts / subscripts
    assert.ok(html.includes('<sup class="math-sup">'));
    assert.ok(html.includes('<sub class="math-sub">'));
    // Unnumbered display math \[ ... \] from sections/proof.tex
    assert.ok(html.includes('class="doc-eq doc-eq--unnumbered"'));
  });

  it('resolves BibTeX citations to [1], [2], [3] and renders a single References list', () => {
    const html = renderLatexPreviewHtml(DEFAULT_PREVIEW_FILES);
    assert.ok(html.includes('href="#bib-minkowski1907">1</a>'));
    assert.ok(html.includes('href="#bib-evans2010">2</a>'));
    assert.ok(html.includes('href="#bib-strang1973">3</a>'));
    assert.ok(html.includes('Hermann Minkowski'));
    assert.ok(html.includes('Lawrence C. Evans'));
    assert.ok(html.includes('Gilbert Strang &amp; George J. Fix'));

    // Ensure References section is emitted only ONCE (not inside nested theorem/proof)
    const refMatches = html.match(/class="doc-references"/g) || [];
    assert.equal(refMatches.length, 1);

    // Missing citation key shows [?]
    const missingCiteHtml = renderLatexPreviewHtml({
      'main.tex': '\\begin{document}See \\cite{doesnotexist}.\\end{document}',
      'refs.bib': '',
    });
    assert.ok(missingCiteHtml.includes('class="cite-missing"'));
  });

  it('renders booktabs tabular tables with thead, tbody, alignments, and cell formatting', () => {
    const html = renderLatexPreviewHtml(DEFAULT_PREVIEW_FILES);
    assert.ok(html.includes('<table class="doc-booktabs">'));
    assert.ok(html.includes('<thead>'));
    assert.ok(html.includes('<tbody>'));
    assert.ok(html.includes('<th style="text-align:left">Mesh <span class="math-inline"><var class="math-var">h</var></span></th>'));
    assert.ok(html.includes('<th style="text-align:center"><span class="math-inline"><var class="math-var">L</var><sup class="math-sup">2</sup></span> Error</th>'));
    assert.ok(html.includes('<td style="text-align:center">&mdash;</td>'));
    assert.ok(html.includes('<td style="text-align:center">1.99</td>'));
    assert.ok(html.includes('Table 1:'));
  });

  it('tags blocks with data-source-file and data-source-line and highlights SyncTeX target', () => {
    const htmlMain = renderLatexPreviewHtml(DEFAULT_PREVIEW_FILES, {
      activeFile: 'main.tex',
      highlightLine: 24,
    });
    assert.ok(
      htmlMain.includes('class="doc-eq is-synctex" data-source-file="main.tex" data-source-line="24"'),
      'Highlights equation block in main.tex on line 24',
    );

    const htmlProof = renderLatexPreviewHtml(DEFAULT_PREVIEW_FILES, {
      activeFile: 'sections/proof.tex',
      highlightLine: 22,
    });
    assert.ok(
      htmlProof.includes('class="doc-eq is-synctex" data-source-file="sections/proof.tex" data-source-line="22"'),
      'Highlights equation block in sections/proof.tex on line 22',
    );

    const htmlBib = renderLatexPreviewHtml(DEFAULT_PREVIEW_FILES, {
      activeFile: 'refs.bib',
      highlightLine: 1,
    });
    assert.ok(
      htmlBib.includes('class="bib-item is-synctex" data-source-file="refs.bib" data-source-line="1"'),
      'Highlights BibTeX entry in refs.bib on line 1',
    );
  });
});

describe('extractLatexOutline', () => {
  it('extracts ordered sections and subsections across main.tex and \\input files', () => {
    const outline = extractLatexOutline(DEFAULT_PREVIEW_FILES);
    assert.equal(outline.length, 5);
    assert.deepEqual(
      outline.map((item) => ({
        level: item.level,
        number: item.number,
        title: item.title,
        file: item.file,
      })),
      [
        { level: 1, number: '1.', title: 'Introduction', file: 'main.tex' },
        { level: 1, number: '2.', title: 'Variational Formulation', file: 'main.tex' },
        { level: 1, number: '3.', title: 'Stability Bounds', file: 'sections/proof.tex' },
        { level: 2, number: '3.1', title: 'Coercivity Estimate', file: 'sections/proof.tex' },
        { level: 1, number: '4.', title: 'Numerical Convergence', file: 'main.tex' },
      ],
    );
    assert.ok(outline.every((item) => item.line >= 1));
  });
});

describe('createLandingPreviewController', () => {
  it('returns a safe no-op controller when container is missing or in non-DOM environments', () => {
    const ctrl = createLandingPreviewController({ container: null });
    assert.equal(typeof ctrl.destroy, 'function');
    assert.equal(typeof ctrl.getFiles, 'function');
    assert.deepEqual(ctrl.getFiles(), DEFAULT_PREVIEW_FILES);
    assert.doesNotThrow(() => {
      ctrl.renderNow();
      ctrl.syncToPreview();
      ctrl.reset();
      ctrl.destroy();
    });
  });

  it('hydrates .fp-mock-window with interactive Explorer, Outline, textarea, iframe, Reset, and Open in Editor', () => {
    class MockElement {
      constructor(tag) {
        this.tagName = tag.toUpperCase();
        this.className = '';
        this.dataset = {};
        this.attributes = new Map();
        this.children = [];
        this.parentNode = null;
        this.listeners = new Map();
        this._textContent = '';
        this.value = '';
        this.selectionStart = 0;
        this.selectionEnd = 0;
        this.scrollTop = 0;
        this.clientHeight = 260;
        this.srcdoc = '';
        this.contentDocument = null;
        this.contentWindow = null;
        const self = this;
        this.classList = {
          add(...cls) {
            const set = new Set(self.className.split(/\s+/).filter(Boolean));
            cls.forEach((c) => set.add(c));
            self.className = [...set].join(' ');
          },
          remove(...cls) {
            const set = new Set(self.className.split(/\s+/).filter(Boolean));
            cls.forEach((c) => set.delete(c));
            self.className = [...set].join(' ');
          },
          contains(c) {
            return self.className.split(/\s+/).includes(c);
          },
        };
      }
      set textContent(v) {
        this._textContent = String(v ?? '');
        this.children = [];
      }
      get textContent() {
        if (this.children.length === 0) return this._textContent;
        return this.children.map((c) => c.textContent).join('');
      }
      set innerHTML(_v) {
        this._textContent = '';
        this.children = [];
      }
      setAttribute(k, v) {
        this.attributes.set(k, String(v));
      }
      getAttribute(k) {
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          if (camel in this.dataset) return this.dataset[camel];
        }
        return this.attributes.get(k) ?? null;
      }
      removeAttribute(k) {
        this.attributes.delete(k);
      }
      append(...nodes) {
        for (const n of nodes) {
          if (n && n.isFragment) {
            this.append(...n.children);
          } else if (n) {
            n.parentNode = this;
            this.children.push(n);
          }
        }
      }
      addEventListener(type, fn) {
        const list = this.listeners.get(type) || [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      removeEventListener(type, fn) {
        const list = this.listeners.get(type) || [];
        this.listeners.set(type, list.filter((f) => f !== fn));
      }
      dispatchEvent(event) {
        const list = this.listeners.get(event.type) || [];
        for (const fn of list) fn(event);
      }
      focus() {}
      setSelectionRange(s, e) {
        this.selectionStart = s;
        this.selectionEnd = e;
      }
      closest(sel) {
        let cur = this;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      }
      querySelector(sel) {
        for (const child of this.children) {
          if (matchesSelector(child, sel)) return child;
          const found = child.querySelector?.(sel);
          if (found) return found;
        }
        return null;
      }
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const child of node.children || []) {
            if (matchesSelector(child, sel)) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      }
    }

    function matchesSelector(el, sel) {
      if (sel.startsWith('.')) {
        return el.classList?.contains(sel.slice(1));
      }
      if (sel.startsWith('[')) {
        const m = sel.match(/^\[([a-z-]+)="([^"]+)"\]$/);
        if (m) return el.getAttribute(m[1]) === m[2];
      }
      return el.tagName === sel.toUpperCase();
    }

    const prevDoc = globalThis.document;
    const prevElement = globalThis.Element;
    globalThis.Element = MockElement;
    globalThis.document = {
      createElement: (tag) => new MockElement(tag),
      createDocumentFragment: () => ({ isFragment: true, children: [], append(...n) { this.children.push(...n); } }),
    };

    try {
      const container = new MockElement('figure');
      const mockWin = new MockElement('div');
      mockWin.className = 'fp-mock-window';
      mockWin.setAttribute('aria-hidden', 'true');
      container.append(mockWin);

      let openedFiles = null;
      const ctrl = createLandingPreviewController({
        container,
        onOpenInEditor: (f) => {
          openedFiles = f;
        },
      });

      assert.equal(mockWin.getAttribute('aria-hidden'), null);
      const textarea = mockWin.querySelector('.fp-mock-textarea');
      const gutter = mockWin.querySelector('.fp-mock-gutter');
      const iframe = mockWin.querySelector('.fp-mock-iframe');
      assert.ok(textarea, 'Has .fp-mock-textarea');
      assert.ok(gutter, 'Has .fp-mock-gutter');
      assert.ok(iframe, 'Has .fp-mock-iframe');
      assert.equal(iframe.getAttribute('sandbox'), 'allow-same-origin');
      assert.ok(iframe.srcdoc.includes('Spectral Stability on Bounded Domains'));

      const fileButtons = mockWin.querySelectorAll('.fp-mock-tree-row');
      assert.equal(fileButtons.length, 3);
      const outlineButtons = mockWin.querySelectorAll('.fp-mock-outline-row');
      assert.equal(outlineButtons.length, 5);

      // Switch file to sections/proof.tex
      ctrl.setActiveFile('sections/proof.tex');
      assert.ok(textarea.value.includes('\\section{Stability Bounds}'));

      // Tab inserts 2 spaces
      textarea.setSelectionRange(0, 0);
      textarea.dispatchEvent({
        type: 'keydown',
        key: 'Tab',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        preventDefault() {},
      });
      assert.ok(textarea.value.startsWith('  \\section{Stability Bounds}'));

      // Ctrl+Enter forces immediate re-render into iframe.srcdoc
      textarea.value = '\\section{Edited Live Section}';
      textarea.dispatchEvent({
        type: 'keydown',
        key: 'Enter',
        ctrlKey: true,
        metaKey: false,
        preventDefault() {},
      });
      assert.ok(iframe.srcdoc.includes('Edited Live Section'));

      // Open in Editor passes current edited files
      const openBtn = mockWin.querySelector('[data-preview-action="open"]');
      assert.ok(openBtn, 'Has [data-preview-action="open"] button');
      openBtn.dispatchEvent({ type: 'click' });
      assert.ok(openedFiles);
      assert.equal(openedFiles['sections/proof.tex'], '\\section{Edited Live Section}');

      // Reset restores DEFAULT_PREVIEW_FILES
      const resetBtn = mockWin.querySelector('[data-preview-action="reset"]');
      assert.ok(resetBtn, 'Has [data-preview-action="reset"] button');
      resetBtn.dispatchEvent({ type: 'click' });
      assert.deepEqual(ctrl.getFiles(), DEFAULT_PREVIEW_FILES);

      ctrl.destroy();
    } finally {
      globalThis.document = prevDoc;
      globalThis.Element = prevElement;
    }
  });
});
