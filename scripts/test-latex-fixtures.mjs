#!/usr/bin/env node
/**
 * Automated end-to-end test runner for Web LaTeX's client-side WASM pdflatex worker.
 *
 * Compiles:
 *   1. The default starter document (`DEFAULT_STARTER_LATEX` from `src/collaboration.js`)
 *   2. Every `.tex` fixture in `latex-test-files/`
 *   3. A multi-file project (`main.tex` + `sections/intro.tex` + `refs.bib` + `fig.png`)
 *      exercising `\input`, `\includegraphics`, and automatic BibTeX + multi-pass `pdflatex`
 *   4. An invalid-syntax negative test (asserts structured USER_SYNTAX failure)
 *
 * Exercises the actual `src/worker.js` Web Worker message protocol (`INIT`, `COMPILE`,
 * `STATUS`, `RESULT`) backed directly by local `public/wasm/*` assets (zero network/servers).
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { LATEX_TEMPLATES } from '../src/templates.js';
import { DEFAULT_PREVIEW_FILES } from '../src/ui/landing-preview.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const WASM_DIR = process.env.WASM_DIR
  ? path.resolve(process.env.WASM_DIR)
  : path.join(ROOT_DIR, 'public', 'wasm');
const FIXTURES_DIR = path.join(ROOT_DIR, 'latex-test-files');

const INVALID_SYNTAX_TEX = `\\documentclass{article}
\\begin{document}
Hello world.
\\thiscommanddoesnotexist{broken}
\\textbf{unclosed group
\\end{document}
`;

const MULTI_FILE_MAIN_TEX = `\\documentclass{article}
\\usepackage{graphicx}
\\begin{document}
\\section{Multi-File Integration Test}
\\input{sections/intro.tex}

\\begin{figure}[h]
\\centering
\\includegraphics[width=2cm]{fig.png}
\\caption{Embedded minimal 1x1 PNG asset.}
\\end{figure}

Additional citation check~\\cite{knuth1984}.

\\bibliographystyle{plain}
\\bibliography{refs}
\\end{document}
`;

const MULTI_FILE_INTRO_TEX = `This introductory section is loaded via \\texttt{\\string\\input\\{sections/intro.tex\\}} and cites~\\cite{knuth1984}.
`;

const MULTI_FILE_REFS_BIB = `@book{knuth1984,
  author    = {Donald E. Knuth},
  title     = {The {\\TeX}book},
  publisher = {Addison-Wesley},
  year      = {1984}
}
`;

/**
 * Compute standard IEEE 802.3 CRC-32 for PNG chunk checksums.
 *
 * @param {Uint8Array} bytes
 * @returns {number}
 */
function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Build a single PNG chunk (`length` + `type` + `data` + `crc32`).
 *
 * @param {string} type
 * @param {Uint8Array} data
 * @returns {Uint8Array}
 */
function createPngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const chunk = new Uint8Array(4 + 4 + data.byteLength + 4);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.byteLength, false);
  chunk.set(typeBytes, 4);
  chunk.set(data, 8);

  const crcInput = chunk.subarray(4, 8 + data.byteLength);
  view.setUint32(8 + data.byteLength, crc32(crcInput), false);
  return chunk;
}

/**
 * Generate a valid minimal 1x1 8-bit RGB PNG inline as a `Uint8Array`.
 *
 * @returns {Uint8Array}
 */
function createMinimalPngBytes() {
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // IHDR: 1x1, 8-bit depth, color type 2 (Truecolor RGB), deflate/filter/interlace = 0
  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, 1, false); // width = 1
  ihdrView.setUint32(4, 1, false); // height = 1
  ihdrData[8] = 8; // bit depth = 8
  ihdrData[9] = 2; // color type = RGB
  ihdrData[10] = 0; // compression = deflate
  ihdrData[11] = 0; // filter = adaptive
  ihdrData[12] = 0; // interlace = none

  // Raw scanline: filter byte 0 + 1 RGB pixel (#268bd2 Solarized blue)
  const rawScanline = Uint8Array.from([0x00, 0x26, 0x8b, 0xd2]);
  const compressedScanline = new Uint8Array(zlib.deflateSync(rawScanline));

  const ihdrChunk = createPngChunk('IHDR', ihdrData);
  const idatChunk = createPngChunk('IDAT', compressedScanline);
  const iendChunk = createPngChunk('IEND', new Uint8Array(0));

  const totalLen = signature.byteLength + ihdrChunk.byteLength + idatChunk.byteLength + iendChunk.byteLength;
  const png = new Uint8Array(totalLen);
  let offset = 0;
  for (const part of [signature, ihdrChunk, idatChunk, iendChunk]) {
    png.set(part, offset);
    offset += part.byteLength;
  }
  return png;
}

/**
 * Verify PDF binary header (`%PDF-`) and trailer (`%%EOF`) with realistic size.
 *
 * @param {Uint8Array | null} pdfBytes
 * @param {number} minBytes
 * @returns {{ valid: boolean, reason?: string }}
 */
function validatePdfBytes(pdfBytes, minBytes) {
  if (!(pdfBytes instanceof Uint8Array)) {
    return { valid: false, reason: 'pdfBytes is not a Uint8Array' };
  }
  if (pdfBytes.byteLength < minBytes) {
    return { valid: false, reason: `PDF too small (${pdfBytes.byteLength} B < ${minBytes} B)` };
  }
  const header = Buffer.from(pdfBytes.subarray(0, 5)).toString('ascii');
  if (header !== '%PDF-') {
    return { valid: false, reason: `Invalid PDF header: ${JSON.stringify(header)}` };
  }
  const tailSlice = pdfBytes.subarray(Math.max(0, pdfBytes.byteLength - 128));
  const tail = Buffer.from(tailSlice).toString('ascii');
  if (!tail.includes('%%EOF')) {
    return { valid: false, reason: 'Missing %%EOF trailer in PDF output' };
  }
  return { valid: true };
}

/**
 * Format byte size cleanly for table output.
 *
 * @param {number} bytes
 * @returns {string}
 */
function formatBytes(bytes) {
  if (bytes == null) return '-';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Load `DEFAULT_STARTER_LATEX` directly from `src/collaboration.js` without requiring
 * browser WebRTC globals.
 *
 * @returns {Promise<string>}
 */
async function loadStarterLatex() {
  const collabPath = path.join(ROOT_DIR, 'src', 'collaboration.js');
  const source = fs.readFileSync(collabPath, 'utf8');
  const match = source.match(/export const DEFAULT_STARTER_LATEX\s*=\s*`([\s\S]*?)`;/);
  if (!match) {
    throw new Error('Could not extract DEFAULT_STARTER_LATEX from src/collaboration.js');
  }
  // Evaluate JS template literal escapes cleanly (\\ -> \)
  return new Function(`return \`${match[1]}\`;`)();
}

/**
 * Create an in-process Worker harness that imports the real `src/worker.js`
 * and serves `/wasm/*` exclusively from `public/wasm/`.
 */
async function createWorkerHarness() {
  const messageListeners = [];
  const fetchedUrls = [];
  let pendingInit = null;
  const pendingCompiles = new Map();

  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    fetchedUrls.push(u.pathname);
    if (!u.pathname.startsWith('/wasm/')) {
      return new Response('Forbidden outside /wasm/', { status: 403 });
    }
    const rel = u.pathname.slice('/wasm/'.length);
    const fullPath = path.join(WASM_DIR, rel);
    if (!fullPath.startsWith(WASM_DIR + path.sep) || !fs.existsSync(fullPath)) {
      return new Response('Not found', { status: 404 });
    }
    const buf = fs.readFileSync(fullPath);
    const contentType = rel.endsWith('.wasm')
      ? 'application/wasm'
      : rel.endsWith('.js')
        ? 'application/javascript'
        : 'application/octet-stream';
    return new Response(buf, {
      status: 200,
      headers: { 'content-type': contentType },
    });
  };

  globalThis.self = {
    location: { href: 'http://localhost/src/worker.js' },
    addEventListener(type, fn) {
      if (type === 'message') {
        messageListeners.push(fn);
      }
    },
    postMessage(data) {
      if (data?.type === 'STATUS' && pendingInit) {
        if (data.stage === 'ready') {
          const { resolve } = pendingInit;
          pendingInit = null;
          resolve(data);
        } else if (data.stage === 'error') {
          const { reject } = pendingInit;
          pendingInit = null;
          reject(new Error(data.message || 'Worker initialization failed'));
        }
      } else if (data?.type === 'RESULT' && pendingCompiles.has(data.requestId)) {
        const { resolve } = pendingCompiles.get(data.requestId);
        pendingCompiles.delete(data.requestId);
        resolve(data);
      }
    },
  };

  await import(new URL('../src/worker.js', import.meta.url).href);

  const dispatch = (msg) => {
    for (const listener of messageListeners) {
      listener({ data: msg });
    }
  };

  let reqSeq = 0;

  return {
    fetchedUrls,
    async init() {
      const start = performance.now();
      const status = await new Promise((resolve, reject) => {
        pendingInit = { resolve, reject };
        dispatch({ type: 'INIT', wasmBaseUrl: 'http://localhost/wasm/' });
      });
      return { status, durationMs: Math.round(performance.now() - start) };
    },
    /**
     * Compile either a single-file TeX string or a full multi-file snapshot map.
     *
     * @param {string} mainFile
     * @param {string | Record<string, { type: 'text' | 'binary', content: string | Uint8Array }>} contentOrFiles
     */
    async compile(mainFile, contentOrFiles) {
      const requestId = `fixture-${++reqSeq}`;
      const files =
        typeof contentOrFiles === 'string'
          ? { [mainFile]: { type: 'text', content: contentOrFiles } }
          : contentOrFiles;
      return new Promise((resolve) => {
        pendingCompiles.set(requestId, { resolve });
        dispatch({
          type: 'COMPILE',
          requestId,
          mainFile,
          files,
        });
      });
    },
  };
}

async function main() {
  if (!fs.existsSync(FIXTURES_DIR)) {
    console.error(`ERROR: Fixture directory not found: ${FIXTURES_DIR}`);
    process.exit(1);
  }

  const texFixtures = fs
    .readdirSync(FIXTURES_DIR)
    .filter((name) => name.endsWith('.tex'))
    .sort();

  if (texFixtures.length === 0) {
    console.error(`ERROR: No .tex fixtures found in ${FIXTURES_DIR}`);
    process.exit(1);
  }

  const starterLatex = await loadStarterLatex();
  const worker = await createWorkerHarness();

  console.log('Initializing BusyTeX WASM worker from local public/wasm/* ...');
  const { durationMs: initMs } = await worker.init();
  console.log(`Worker ready in ${initMs} ms (assets fetched: ${worker.fetchedUrls.join(', ')})\n`);

  const testCases = [
    {
      label: '[starter] main.tex',
      mainFile: 'main.tex',
      content: starterLatex,
      expectSuccess: true,
      minPdfBytes: 10_000,
    },
    {
      label: '[landing-preview] DEFAULT_PREVIEW_FILES',
      mainFile: 'main.tex',
      files: Object.fromEntries(
        Object.entries(DEFAULT_PREVIEW_FILES).map(([name, content]) => [
          name,
          { type: 'text', content },
        ])
      ),
      expectSuccess: true,
      assertNoBibtexFailure: true,
      minPdfBytes: 10_000,
    },
    ...LATEX_TEMPLATES.map((tpl) => {
      const files = {};
      for (const [name, content] of Object.entries(tpl.files)) {
        files[name] = { type: 'text', content };
      }
      const hasBib = Object.keys(tpl.files).some((n) => /\.bib$/i.test(n));
      return {
        label: `[template] ${tpl.id}`,
        mainFile: tpl.mainFile || 'main.tex',
        files,
        expectSuccess: true,
        assertNoBibtexFailure: hasBib,
        minPdfBytes: 8_000,
      };
    }),
    ...texFixtures.map((filename) => ({
      label: filename,
      mainFile: filename,
      content: fs.readFileSync(path.join(FIXTURES_DIR, filename), 'utf8'),
      expectSuccess: true,
      minPdfBytes: 50_000,
    })),
    {
      label: '[multi-file] main.tex + chapter + bib + png',
      mainFile: 'main.tex',
      files: {
        'main.tex': { type: 'text', content: MULTI_FILE_MAIN_TEX },
        'sections/intro.tex': { type: 'text', content: MULTI_FILE_INTRO_TEX },
        'refs.bib': { type: 'text', content: MULTI_FILE_REFS_BIB },
        'fig.png': { type: 'binary', content: createMinimalPngBytes() },
      },
      expectSuccess: true,
      assertNoBibtexFailure: true,
      minPdfBytes: 10_000,
    },
    {
      label: '[negative] invalid_syntax.tex',
      mainFile: 'invalid_syntax.tex',
      content: INVALID_SYNTAX_TEX,
      expectSuccess: false,
      minPdfBytes: 0,
    },
  ];

  const BIBTEX_FAILURE_RE = /BibTeX pass failed|BibTeX pass skipped|Citation .* undefined/i;
  const rows = [];
  let failedCount = 0;

  for (const tc of testCases) {
    const res = await worker.compile(tc.mainFile, tc.files ?? tc.content);
    const diagnostics = res.diagnostics || [];
    const errors = diagnostics.filter((d) => d.severity === 'error');
    const warnings = diagnostics.filter((d) => d.severity === 'warning');
    const missing = res.missingPackages || [];
    const pdfSize = res.pdfBytes instanceof Uint8Array ? res.pdfBytes.byteLength : null;

    const failures = [];

    if (tc.expectSuccess) {
      if (res.ok !== true) {
        failures.push(`expected ok=true, got ok=${res.ok}`);
      }
      if (res.errorType !== null) {
        failures.push(`expected errorType=null, got ${JSON.stringify(res.errorType)}`);
      }
      if (errors.length > 0) {
        failures.push(`expected 0 errors, got ${errors.length} (${errors[0].message})`);
      }
      if (missing.length > 0) {
        failures.push(`missingPackages=${JSON.stringify(missing)}`);
      }
      const pdfCheck = validatePdfBytes(res.pdfBytes, tc.minPdfBytes);
      if (!pdfCheck.valid) {
        failures.push(pdfCheck.reason);
      }
    } else {
      if (res.ok !== false) {
        failures.push(`expected ok=false for invalid syntax, got ok=${res.ok}`);
      }
      if (res.errorType !== 'USER_SYNTAX') {
        failures.push(`expected errorType='USER_SYNTAX', got ${JSON.stringify(res.errorType)}`);
      }
      if (res.pdfBytes !== null) {
        failures.push(`expected pdfBytes=null on syntax error`);
      }
      if (errors.length === 0) {
        failures.push(`expected at least 1 parsed error diagnostic`);
      }
    }

    if (tc.assertNoBibtexFailure) {
      const bibtexFailures = diagnostics.filter((d) =>
        BIBTEX_FAILURE_RE.test(String(d?.message ?? ''))
      );
      if (bibtexFailures.length > 0) {
        failures.push(
          `BibTeX/citation regression detected (${bibtexFailures.length}): ${bibtexFailures.map((d) => d.message).join('; ')}`
        );
      }
    }

    const passed = failures.length === 0;
    if (!passed) failedCount++;

    rows.push({
      label: tc.label,
      durationMs: res.durationMs,
      pdfSize,
      warnings: warnings.length,
      errors: errors.length,
      missing: missing.length,
      status: passed ? 'PASS' : 'FAIL',
      failures,
      firstErrors: errors.slice(0, 5),
    });
  }

  // Print clear per-file table
  const nameCol = Math.max(46, ...rows.map((r) => r.label.length + 2));
  const header =
    'Fixture'.padEnd(nameCol) +
    'Time'.padStart(9) +
    'PDF Size'.padStart(12) +
    'Warnings'.padStart(10) +
    'Errors'.padStart(8) +
    'Status'.padStart(8);
  console.log(header);
  console.log('-'.repeat(header.length));

  for (const r of rows) {
    console.log(
      r.label.padEnd(nameCol) +
        `${r.durationMs} ms`.padStart(9) +
        formatBytes(r.pdfSize).padStart(12) +
        String(r.warnings).padStart(10) +
        String(r.errors).padStart(8) +
        r.status.padStart(8)
    );
    if (r.status === 'FAIL') {
      for (const reason of r.failures) {
        console.log(`    ! ${reason}`);
      }
      for (const err of r.firstErrors) {
        console.log(`    > [${err.file}:${err.line ?? '?'}] ${err.message}`);
      }
    }
  }

  console.log('-'.repeat(header.length));
  console.log(
    `Summary: ${rows.length - failedCount}/${rows.length} passed (${LATEX_TEMPLATES.length} templates + ${texFixtures.length} geometry chapters + starter doc + multi-file/bib/png + negative test)`
  );

  if (failedCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Unhandled test runner error:', err);
  process.exit(1);
});
