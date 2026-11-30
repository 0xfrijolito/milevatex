import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';
import JSZip from 'jszip';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';

import { parseLatexLog, classifyCompileError } from '../src/worker.js';
import {
  parseLatexLog as directParseLatexLog,
  classifyCompileError as directClassifyCompileError,
} from '../src/log-parser.js';
import { syncYTextContent } from '../src/yjs-utils.js';
import {
  resolveIdbFactory,
  openIdbDatabase,
  closeDbQuietly,
  idbGet,
  idbPut,
  idbDelete,
  idbClear,
  idbGetAllKeys,
} from '../src/idb-utils.js';
import {
  CloudflareWsProvider as DirectCloudflareWsProvider,
  WS_MSG_SYNC as DIRECT_WS_MSG_SYNC,
  buildWsRoomUrl as directBuildWsRoomUrl,
} from '../src/ws-provider.js';
import { formatRelativeTime, groupRemotePeersByFile } from '../src/ui/utils.js';
import { createLatexProjectCompletions } from '../src/ui/editor.js';
import { showConfirmModal } from '../src/ui/modal.js';
import { exportProjectZip } from '../src/exporter.js';
import {
  createIndexedDbPersistence,
  deletePersistedRoom,
  listPersistedRoomIds,
  clearAllPersistedRooms,
} from '../src/persistence.js';
import { createCompilerBridge } from '../src/compiler-bridge.js';
import {
  normalizeWasmBaseUrl,
  queryServiceWorkerCacheStatus,
  waitForServiceWorkerControl,
} from '../src/wasm-utils.js';
import {
  LATEX_TEMPLATES,
  getTemplateById,
  filterTemplates,
  applyTemplateToCollab,
} from '../src/templates.js';
import {
  normalizeDoi,
  generateCitationKey,
  formatBibtexEntry,
  parseBibtexEntries,
  appendBibtexEntry,
  lookupCitationByDoi,
  searchCitations,
} from '../src/citations.js';
import {
  generateRoomKey,
  parseRoomHashWithKey,
  formatRoomHash,
  deriveAesKey,
  encryptFrame,
  decryptFrame,
} from '../src/crypto.js';
import {
  saveRoomSnapshot,
  listRoomSnapshots,
  clearRoomSnapshots,
  clearAllRoomSnapshots,
  computeLineDiff,
  restoreSnapshotToCollab,
} from '../src/snapshots.js';
import { computeSnapshotSignature } from '../src/ui/history-comments.js';
import {
  parseSynctex,
  forwardSync,
  backwardSync,
} from '../src/synctex.js';
import {
  parseLsRIndex,
  createPackageResolver,
  getPackageCacheStats,
  clearPackageCache,
} from '../src/package-resolver.js';
import {
  parseDocumentOutline,
  extractProjectLabels,
  countLatexWords,
  buildBooktabsTableSnippet,
  MATH_SYMBOL_GROUPS,
} from '../src/latex-intel.js';
import {
  parseRecentRooms,
  serializeRecentRooms,
  resolveEncryptedRoomKeyInput,
  createFrontpageController,
} from '../src/ui/frontpage.js';
import {
  DEFAULT_PREVIEW_FILES,
  renderLatexPreviewHtml,
} from '../src/ui/landing-preview.js';
import {
  initCollaboration,
  normalizeRoomInput,
  parseRoomIdFromHash,
  normalizeFileName,
  validateFileEntry,
  CloudflareWsProvider,
  MAX_BINARY_FILE_BYTES,
  MAX_TEXT_FILE_BYTES,
  MAX_ROOM_TOTAL_BYTES,
  WS_MAX_FRAME_BYTES,
  WS_MAX_REASSEMBLED_BYTES,
  WS_MAX_CHUNKS,
  WS_MAX_INCOMING_CHUNKS,
  WS_MSG_CHUNK,
  WS_MSG_SYNC,
  WS_MSG_QUERY_AWARENESS,
  WS_MSG_ROOM_STATUS,
  WS_MSG_REGISTER_CLIENT,
  WS_MSG_PEER_LEFT,
  WS_MSG_PING,
  WS_MSG_PONG,
} from '../src/collaboration.js';

// Register a minimal ESM loader hook so `worker/index.js` can import `cloudflare:workers`
// under plain `node --test scripts/test-unit.mjs` with zero extra CLI flags.
const cloudflareWorkersLoaderHook = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') {
    return {
      shortCircuit: true,
      url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }',
    };
  }
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(cloudflareWorkersLoaderHook)}`);

const {
  default: workerEntrypoint,
  CollabRoom,
  ROOM_ID_PATTERN,
  MAX_PEERS_PER_ROOM,
  MAX_WS_PAYLOAD_BYTES,
  MAX_WS_MESSAGES_PER_SECOND,
  MAX_WS_BYTES_PER_SECOND,
  CONTENT_SECURITY_POLICY,
  SECURITY_HEADERS,
} = await import('../worker/index.js');

// ---------------------------------------------------------------------------
// 1. parseLatexLog (src/worker.js)
// ---------------------------------------------------------------------------

describe('parseLatexLog (src/worker.js)', () => {
  it('returns empty diagnostics for empty, null, or clean logs', () => {
    assert.deepEqual(parseLatexLog(''), {
      diagnostics: [],
      missingPackages: [],
      hasErrors: false,
      needsRerun: false,
      pageCount: null,
    });

    assert.deepEqual(parseLatexLog(null), {
      diagnostics: [],
      missingPackages: [],
      hasErrors: false,
      needsRerun: false,
      pageCount: null,
    });

    const cleanLog = `This is pdfTeX, Version 3.141592653-2.6-1.40.25
(./main.tex
LaTeX2e <2023-06-01>
(/texlive/texmf-dist/tex/latex/base/article.cls)
[1] (./main.aux) )
Output written on main.pdf (1 page, 12345 bytes).`;
    const res = parseLatexLog(cleanLog);
    assert.equal(res.hasErrors, false);
    assert.equal(res.needsRerun, false);
    assert.equal(res.pageCount, 1);
    assert.deepEqual(res.diagnostics, []);
    assert.deepEqual(res.missingPackages, []);
  });

  it('parses standard TeX ! errors with line numbers, snippets, and suppresses secondary fatal errors', () => {
    const log = `(./main.tex
! Undefined control sequence.
l.14 \\nonexistentmacro
                      {arg}
?
! Emergency stop.
l.14 \\nonexistentmacro
!  ==> Fatal error occurred, no output PDF file produced!`;

    const res = parseLatexLog(log, 'main.tex');
    assert.equal(res.hasErrors, true);
    assert.equal(res.diagnostics.length, 1);
    const [err] = res.diagnostics;
    assert.equal(err.severity, 'error');
    assert.equal(err.file, 'main.tex');
    assert.equal(err.line, 14);
    assert.match(err.message, /Undefined control sequence\./);
    assert.match(err.message, /\\nonexistentmacro/);
  });

  it('parses !pdfTeX errors', () => {
    const log = `!pdfTeX error: pdflatex (file foo.pfb): cannot open Type 1 font file for reading`;
    const res = parseLatexLog(log);
    assert.equal(res.hasErrors, true);
    assert.equal(res.diagnostics.length, 1);
    assert.equal(res.diagnostics[0].severity, 'error');
    assert.match(res.diagnostics[0].message, /pdfTeX error/);
  });

  it('parses file-line-error style diagnostics across .tex, .sty, .cls, and .bib files', () => {
    const log = `./sections/intro.tex:27: Missing $ inserted.
chapters/ch2.tex:105: Extra alignment tab has been changed to \\cr.
./macros/custom.sty:18: Undefined control sequence.
styles/thesis.cls:42: LaTeX Error: Option clash for package geometry.
./refs/library.bib:9: Misplaced alignment tab character &.`;

    const res = parseLatexLog(log);
    assert.equal(res.hasErrors, true);
    assert.equal(res.diagnostics.length, 5);

    assert.equal(res.diagnostics[0].file, 'sections/intro.tex');
    assert.equal(res.diagnostics[0].line, 27);
    assert.equal(res.diagnostics[0].severity, 'error');
    assert.equal(res.diagnostics[0].message, 'Missing $ inserted.');

    assert.equal(res.diagnostics[1].file, 'chapters/ch2.tex');
    assert.equal(res.diagnostics[1].line, 105);
    assert.equal(res.diagnostics[1].severity, 'error');
    assert.match(res.diagnostics[1].message, /Extra alignment tab/);

    assert.equal(res.diagnostics[2].file, 'macros/custom.sty');
    assert.equal(res.diagnostics[2].line, 18);
    assert.equal(res.diagnostics[2].severity, 'error');
    assert.equal(res.diagnostics[2].message, 'Undefined control sequence.');

    assert.equal(res.diagnostics[3].file, 'styles/thesis.cls');
    assert.equal(res.diagnostics[3].line, 42);
    assert.equal(res.diagnostics[3].severity, 'error');
    assert.match(res.diagnostics[3].message, /Option clash/);

    assert.equal(res.diagnostics[4].file, 'refs/library.bib');
    assert.equal(res.diagnostics[4].line, 9);
    assert.equal(res.diagnostics[4].severity, 'error');
    assert.match(res.diagnostics[4].message, /Misplaced alignment tab/);
  });

  it('parses LaTeX, Package, Class, and Overfull/Underfull box warnings', () => {
    const log = `(./main.tex
LaTeX Warning: Reference \`eq:euler' on page 1 undefined on input line 42.
Package hyperref Warning: Token not allowed in a PDF string (Unicode):
(hyperref)                removing \`\\mathshift' on input line 58.
Overfull \\hbox (12.34pt too wide) in paragraph at lines 70--75
Underfull \\vbox (badness 10000) has occurred while \\output is active`;

    const res = parseLatexLog(log);
    assert.equal(res.hasErrors, false);
    assert.equal(res.diagnostics.length, 4);

    assert.equal(res.diagnostics[0].severity, 'warning');
    assert.equal(res.diagnostics[0].line, 42);
    assert.match(res.diagnostics[0].message, /Reference `eq:euler'/);

    assert.equal(res.diagnostics[1].severity, 'warning');
    assert.equal(res.diagnostics[1].line, 58);
    assert.match(res.diagnostics[1].message, /Package hyperref Warning/);

    assert.equal(res.diagnostics[2].severity, 'warning');
    assert.equal(res.diagnostics[2].line, 70);
    assert.match(res.diagnostics[2].message, /Overfull \\hbox/);

    assert.equal(res.diagnostics[3].severity, 'warning');
    assert.equal(res.diagnostics[3].line, null);
    assert.match(res.diagnostics[3].message, /Underfull \\vbox/);
  });

  it('extracts missing packages from both "File ... not found" and "I can\'t find file" errors', () => {
    const log = `! LaTeX Error: File \`nonexistentpkg.sty' not found.
l.3 \\usepackage{nonexistentpkg}
! I can't find file \`missing_chapter.tex'.
l.10 \\input{missing_chapter}`;

    const res = parseLatexLog(log);
    assert.equal(res.hasErrors, true);
    assert.deepEqual(res.missingPackages.sort(), ['missing_chapter.tex', 'nonexistentpkg.sty']);
  });

  it('detects needsRerun cues for cross-references, citations, labels, longtable, biblatex, and PageLabels', () => {
    const rerunLogs = [
      `LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.`,
      `Package natbib Warning: Rerun to get citations right.`,
      `Package longtable Warning: Table widths have changed. Rerun LaTeX.`,
      `Package biblatex Warning: Please rerun LaTeX.`,
      `Package hyperref Warning: Rerun to get /PageLabels entry.`,
    ];
    for (const log of rerunLogs) {
      assert.equal(parseLatexLog(log).needsRerun, true, `Expected needsRerun=true for: ${log}`);
    }

    const logNoRerun = `LaTeX Warning: Unused global option(s): [draft].`;
    assert.equal(parseLatexLog(logNoRerun).needsRerun, false);
  });

  it('tracks nested project file stack while ignoring /texlive/ and /texmf/ system paths', () => {
    const log = `(./main.tex
(/texlive/texmf-dist/tex/latex/base/article.cls
(/texmf/texmf-dist/tex/latex/custom/overlay.sty)
)
(./chapters/ch1.tex
(/texlive/texmf-dist/tex/latex/amsmath/amsmath.sty
LaTeX Warning: Inside system sty should attribute to ch1 on input line 12.
)
! Undefined control sequence.
l.33 \\badcmdInCh1
)
LaTeX Warning: Back in main after ch1 closed on input line 99.
)`;

    const res = parseLatexLog(log, 'main.tex');
    assert.equal(res.diagnostics.length, 3);

    assert.equal(res.diagnostics[0].file, 'chapters/ch1.tex');
    assert.equal(res.diagnostics[0].line, 12);

    assert.equal(res.diagnostics[1].file, 'chapters/ch1.tex');
    assert.equal(res.diagnostics[1].line, 33);
    assert.equal(res.diagnostics[1].severity, 'error');

    assert.equal(res.diagnostics[2].file, 'main.tex');
    assert.equal(res.diagnostics[2].line, 99);
    assert.equal(res.diagnostics[2].severity, 'warning');
  });
});

// ---------------------------------------------------------------------------
// 2. exportProjectZip (src/exporter.js)
// ---------------------------------------------------------------------------

describe('exportProjectZip (src/exporter.js)', () => {
  async function loadZipFromResult(result) {
    const buf = await result.blob.arrayBuffer();
    return JSZip.loadAsync(buf);
  }

  it('sanitizes path traversal, Windows drive prefixes, backslashes, and null bytes', async () => {
    const filesMap = {
      '../../etc/passwd': { type: 'text', content: 'escaped' },
      'C:\\windows\\system32\\evil.tex': { type: 'text', content: 'drive' },
      '/leading/slash/section.tex': { type: 'text', content: 'leading' },
      'chapters/./sub/../clean.tex': { type: 'text', content: 'normalized' },
      'bad\0name.tex': { type: 'text', content: 'nullbyte' },
      '../../../': { type: 'text', content: 'empty-after-sanitize' },
    };

    const result = await exportProjectZip({
      filesMap,
      mainTex: '\\documentclass{article}',
      autoDownload: false,
    });

    const zip = await loadZipFromResult(result);
    const names = Object.values(zip.files)
      .filter((entry) => !entry.dir)
      .map((entry) => entry.name)
      .sort();

    for (const name of names) {
      assert.ok(!name.includes('..'), `Zip entry must not contain "..": ${name}`);
      assert.ok(!name.startsWith('/'), `Zip entry must not start with "/": ${name}`);
      assert.ok(!/^[a-zA-Z]:/.test(name), `Zip entry must not contain drive prefix: ${name}`);
      assert.ok(!name.includes('\0'), `Zip entry must not contain null byte: ${name}`);
    }

    assert.ok(names.includes('main.tex'));
    assert.ok(names.includes('etc/passwd'));
    assert.ok(names.includes('windows/system32/evil.tex'));
    assert.ok(names.includes('leading/slash/section.tex'));
    assert.ok(names.includes('chapters/clean.tex'));
    assert.ok(names.includes('badname.tex'));
    assert.equal(result.fileCount, names.length);
  });

  it('enforces main.tex precedence (explicit mainTex > filesMap["main.tex"] > empty string)', async () => {
    // 1. Explicit non-empty mainTex overrides filesMap['main.tex']
    const res1 = await exportProjectZip({
      filesMap: { 'main.tex': { type: 'text', content: 'stale from map' } },
      mainTex: 'fresh from editor',
      autoDownload: false,
    });
    const zip1 = await loadZipFromResult(res1);
    assert.equal(await zip1.file('main.tex').async('string'), 'fresh from editor');

    // 2. Empty mainTex falls back to filesMap['main.tex']
    const res2 = await exportProjectZip({
      filesMap: { 'main.tex': { type: 'text', content: 'fallback from map' } },
      mainTex: '',
      autoDownload: false,
    });
    const zip2 = await loadZipFromResult(res2);
    assert.equal(await zip2.file('main.tex').async('string'), 'fallback from map');

    // 3. Neither provided still produces an empty main.tex
    const res3 = await exportProjectZip({
      filesMap: null,
      mainTex: '',
      autoDownload: false,
    });
    const zip3 = await loadZipFromResult(res3);
    assert.equal(await zip3.file('main.tex').async('string'), '');
    assert.equal(res3.fileCount, 1);
  });

  it('preserves binary files byte-for-byte and supports Map inputs', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00]);
    const rawBuf = new Uint8Array([1, 2, 3, 4, 5]).buffer;

    const filesMap = new Map([
      ['figures/plot.png', { type: 'binary', content: pngBytes }],
      ['data/raw.bin', { type: 'binary', content: rawBuf }],
      ['refs.bib', { type: 'text', content: '@article{a, title={A}}' }],
    ]);

    const result = await exportProjectZip({
      filesMap,
      mainTex: '% main',
      filename: 'custom-export.zip',
      autoDownload: false,
    });

    assert.equal(result.filename, 'custom-export.zip');
    assert.equal(result.fileCount, 4);

    const zip = await loadZipFromResult(result);
    const outPng = await zip.file('figures/plot.png').async('uint8array');
    const outBin = await zip.file('data/raw.bin').async('uint8array');
    const outBib = await zip.file('refs.bib').async('string');

    assert.deepEqual(Array.from(outPng), Array.from(pngBytes));
    assert.deepEqual(Array.from(outBin), [1, 2, 3, 4, 5]);
    assert.equal(outBib, '@article{a, title={A}}');
  });

  it('includes compiled main.pdf when non-empty and overrides stale filesMap main.pdf', async () => {
    const fakePdf = new TextEncoder().encode('%PDF-1.5\n%compiled\n%%EOF');
    const stalePdf = new TextEncoder().encode('%PDF-1.0\n%stale');

    const resWithPdf = await exportProjectZip({
      filesMap: { 'main.pdf': { type: 'binary', content: stalePdf } },
      mainTex: '% main',
      pdfBytes: fakePdf,
      autoDownload: false,
    });
    const zipWithPdf = await loadZipFromResult(resWithPdf);
    const outPdf = await zipWithPdf.file('main.pdf').async('uint8array');
    assert.deepEqual(Array.from(outPdf), Array.from(fakePdf));
    assert.equal(resWithPdf.fileCount, 2);

    // When pdfBytes is null or empty, no main.pdf is added
    const resWithoutPdf = await exportProjectZip({
      filesMap: {},
      mainTex: '% main',
      pdfBytes: new Uint8Array(0),
      autoDownload: false,
    });
    const zipWithoutPdf = await loadZipFromResult(resWithoutPdf);
    assert.equal(zipWithoutPdf.file('main.pdf'), null);
    assert.equal(resWithoutPdf.fileCount, 1);
  });

  it('supports custom pdfFilename, overrides stale matching entry, and sanitizes traversal or empty names', async () => {
    const compiledPdf = new TextEncoder().encode('%PDF-1.7\n%chapter1-compiled\n%%EOF');
    const stalePdf = new TextEncoder().encode('%PDF-1.0\n%stale-chapter1');

    // 1. Custom pdfFilename writes under chapter1.pdf (not main.pdf) and overrides stale entry
    const resCustom = await exportProjectZip({
      filesMap: { 'chapter1.pdf': { type: 'binary', content: stalePdf } },
      mainTex: '% chapter 1',
      pdfBytes: compiledPdf,
      pdfFilename: 'chapter1.pdf',
      autoDownload: false,
    });
    const zipCustom = await loadZipFromResult(resCustom);
    assert.equal(zipCustom.file('main.pdf'), null);
    const outCustomPdf = await zipCustom.file('chapter1.pdf').async('uint8array');
    assert.deepEqual(Array.from(outCustomPdf), Array.from(compiledPdf));
    assert.equal(resCustom.fileCount, 2);

    // 2. Traversal path sanitizes safely to evil.pdf
    const resTraversal = await exportProjectZip({
      filesMap: {},
      mainTex: '% traversal check',
      pdfBytes: compiledPdf,
      pdfFilename: '../../evil.pdf',
      autoDownload: false,
    });
    const zipTraversal = await loadZipFromResult(resTraversal);
    assert.equal(zipTraversal.file('main.pdf'), null);
    assert.equal(zipTraversal.file('../../evil.pdf'), null);
    const outEvilPdf = await zipTraversal.file('evil.pdf').async('uint8array');
    assert.deepEqual(Array.from(outEvilPdf), Array.from(compiledPdf));
    for (const entry of Object.values(zipTraversal.files)) {
      assert.ok(!entry.name.includes('..'), `Zip entry must not contain "..": ${entry.name}`);
    }

    // 3. Empty or slash-only pdfFilename falls back to main.pdf
    for (const emptyPdfName of ['', '///']) {
      const resFallback = await exportProjectZip({
        filesMap: {},
        mainTex: '% fallback check',
        pdfBytes: compiledPdf,
        pdfFilename: emptyPdfName,
        autoDownload: false,
      });
      const zipFallback = await loadZipFromResult(resFallback);
      const outFallbackPdf = await zipFallback.file('main.pdf').async('uint8array');
      assert.deepEqual(Array.from(outFallbackPdf), Array.from(compiledPdf));
      assert.equal(resFallback.fileCount, 2);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. IndexedDB Persistence (src/persistence.js)
// ---------------------------------------------------------------------------

describe('IndexedDB persistence (src/persistence.js)', () => {
  /**
   * Minimal in-memory mock IDBFactory supporting open, upgrade, transaction,
   * objectStore, get, put, delete, and close.
   */
  function createMockIndexedDB() {
    /** @type {Map<string, Map<string, Map<string, any>>>} */
    const databases = new Map();

    const cloneRecord = (value) => {
      if (value && typeof value === 'object' && value.update instanceof Uint8Array) {
        return { ...value, update: new Uint8Array(value.update) };
      }
      return value;
    };

    const idbFactory = {
      _databases: databases,
      open(dbName) {
        const request = {
          result: null,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };

        queueMicrotask(() => {
          const isNew = !databases.has(dbName);
          if (isNew) {
            databases.set(dbName, new Map());
          }
          const stores = databases.get(dbName);
          let closed = false;

          const db = {
            onversionchange: null,
            objectStoreNames: {
              contains: (name) => stores.has(name),
            },
            createObjectStore(name) {
              if (!stores.has(name)) {
                stores.set(name, new Map());
              }
              return {};
            },
            transaction(storeName) {
              if (closed) {
                throw new Error('Database connection is closing');
              }
              if (!stores.has(storeName)) {
                throw new Error(`Object store "${storeName}" not found`);
              }
              const storeMap = stores.get(storeName);
              const tx = {
                error: null,
                oncomplete: null,
                onerror: null,
                onabort: null,
                objectStore(name) {
                  if (name !== storeName) {
                    throw new Error(`Object store "${name}" not in transaction`);
                  }
                  return {
                    get(key) {
                      const getReq = {
                        result: undefined,
                        error: null,
                        onsuccess: null,
                        onerror: null,
                      };
                      queueMicrotask(() => {
                        getReq.result = storeMap.has(key) ? cloneRecord(storeMap.get(key)) : undefined;
                        getReq.onsuccess?.({ target: getReq });
                        tx.oncomplete?.({ target: tx });
                      });
                      return getReq;
                    },
                    put(value, key) {
                      const putReq = {
                        result: key,
                        error: null,
                        onsuccess: null,
                        onerror: null,
                      };
                      storeMap.set(key, cloneRecord(value));
                      queueMicrotask(() => {
                        putReq.onsuccess?.({ target: putReq });
                        tx.oncomplete?.({ target: tx });
                      });
                      return putReq;
                    },
                    delete(key) {
                      const delReq = {
                        result: undefined,
                        error: null,
                        onsuccess: null,
                        onerror: null,
                      };
                      storeMap.delete(key);
                      queueMicrotask(() => {
                        delReq.onsuccess?.({ target: delReq });
                        tx.oncomplete?.({ target: tx });
                      });
                      return delReq;
                    },
                    getAllKeys() {
                      const keysReq = {
                        result: undefined,
                        error: null,
                        onsuccess: null,
                        onerror: null,
                      };
                      queueMicrotask(() => {
                        keysReq.result = Array.from(storeMap.keys());
                        keysReq.onsuccess?.({ target: keysReq });
                        tx.oncomplete?.({ target: tx });
                      });
                      return keysReq;
                    },
                    clear() {
                      const clearReq = {
                        result: undefined,
                        error: null,
                        onsuccess: null,
                        onerror: null,
                      };
                      storeMap.clear();
                      queueMicrotask(() => {
                        clearReq.onsuccess?.({ target: clearReq });
                        tx.oncomplete?.({ target: tx });
                      });
                      return clearReq;
                    },
                  };
                },
              };
              return tx;
            },
            close() {
              closed = true;
            },
          };

          request.result = db;
          if (isNew && typeof request.onupgradeneeded === 'function') {
            request.onupgradeneeded({ target: request });
          }
          if (typeof request.onsuccess === 'function') {
            request.onsuccess({ target: request });
          }
        });

        return request;
      },
    };

    return idbFactory;
  }

  it('persists Y.Doc updates and restores them into a fresh Y.Doc', async () => {
    const mockIdb = createMockIndexedDB();
    const roomId = 'room-persist01';

    const doc1 = new Y.Doc();
    const p1 = createIndexedDbPersistence(roomId, doc1, {
      indexedDB: mockIdb,
      debounceMs: 0,
    });

    try {
      assert.equal(p1.isAvailable, true);
      assert.deepEqual(await p1.whenSynced, { restored: false });

      doc1.getText('main.tex').insert(0, '\\section{Persisted}');
      doc1.getMap('files').set('refs.bib', { type: 'text', content: '@book{knuth}' });
      await p1.flush();
    } finally {
      p1.destroy();
      doc1.destroy();
    }

    const doc2 = new Y.Doc();
    const p2 = createIndexedDbPersistence(roomId, doc2, {
      indexedDB: mockIdb,
      debounceMs: 0,
    });

    try {
      assert.deepEqual(await p2.whenSynced, { restored: true });
      assert.equal(doc2.getText('main.tex').toString(), '\\section{Persisted}');
      assert.deepEqual(doc2.getMap('files').get('refs.bib'), {
        type: 'text',
        content: '@book{knuth}',
      });
    } finally {
      p2.destroy();
      doc2.destroy();
    }
  });

  it('deletePersistedRoom removes stored records and returns false cleanly when indexedDB is null', async () => {
    const mockIdb = createMockIndexedDB();
    const roomId = 'room-delete01';

    const doc1 = new Y.Doc();
    const p1 = createIndexedDbPersistence(roomId, doc1, {
      indexedDB: mockIdb,
      debounceMs: 0,
    });
    try {
      await p1.whenSynced;
      doc1.getText('main.tex').insert(0, 'temporary draft');
      await p1.flush();
    } finally {
      p1.destroy();
      doc1.destroy();
    }

    assert.equal(await deletePersistedRoom(roomId, { indexedDB: mockIdb }), true);

    // Restoring after deletion yields restored: false and empty doc
    const doc2 = new Y.Doc();
    const p2 = createIndexedDbPersistence(roomId, doc2, { indexedDB: mockIdb });
    try {
      assert.deepEqual(await p2.whenSynced, { restored: false });
      assert.equal(doc2.getText('main.tex').toString(), '');
    } finally {
      p2.destroy();
      doc2.destroy();
    }

    // Returns false cleanly when indexedDB is unavailable or roomId is empty
    assert.equal(await deletePersistedRoom(roomId, { indexedDB: null }), false);
    assert.equal(await deletePersistedRoom('', { indexedDB: mockIdb }), false);
  });

  it('degrades gracefully when indexedDB is null', async () => {
    const doc = new Y.Doc();
    const persistence = createIndexedDbPersistence('room-noidb01', doc, { indexedDB: null });

    try {
      assert.equal(persistence.isAvailable, false);
      assert.deepEqual(await persistence.whenSynced, { restored: false });
      await assert.doesNotReject(() => persistence.flush());
      await assert.doesNotReject(() => persistence.clear());
      assert.doesNotThrow(() => persistence.destroy());
    } finally {
      doc.destroy();
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Collaboration helpers, Y.Text multi-file editing & chunk hardening (src/collaboration.js)
// ---------------------------------------------------------------------------

describe('Room & file validation helpers (src/collaboration.js)', () => {
  it('parseRoomIdFromHash validates room hashes strictly', () => {
    assert.equal(parseRoomIdFromHash('#room-a1b2c3d4'), 'room-a1b2c3d4');
    assert.equal(parseRoomIdFromHash('room-a1b2c3d4'), 'room-a1b2c3d4');
    assert.equal(parseRoomIdFromHash('#My_Room-01  '), 'My_Room-01');

    // Invalid cases
    assert.equal(parseRoomIdFromHash(''), null);
    assert.equal(parseRoomIdFromHash('#'), null);
    assert.equal(parseRoomIdFromHash('#ab'), null); // < 3 chars
    assert.equal(parseRoomIdFromHash('#-leading-dash'), null);
    assert.equal(parseRoomIdFromHash('#room with spaces'), null);
    assert.equal(parseRoomIdFromHash('#room/slash'), null);
    assert.equal(parseRoomIdFromHash(`#${'a'.repeat(65)}`), null); // > 64 chars
  });

  it('normalizeRoomInput accepts raw IDs, #hashes, and full invite URLs with hashes', () => {
    assert.equal(normalizeRoomInput('room-1234abcd'), 'room-1234abcd');
    assert.equal(normalizeRoomInput('#room-1234abcd'), 'room-1234abcd');
    assert.equal(
      normalizeRoomInput('https://web-latex.example.workers.dev/#room-1234abcd'),
      'room-1234abcd'
    );
    assert.equal(
      normalizeRoomInput('http://localhost:5173/?ws=1#team_room-99'),
      'team_room-99'
    );

    // Rejects empty, URLs without hash, or invalid room IDs
    assert.equal(normalizeRoomInput(''), null);
    assert.equal(normalizeRoomInput('   '), null);
    assert.equal(normalizeRoomInput('https://web-latex.example.workers.dev/'), null);
    assert.equal(normalizeRoomInput('https://web-latex.example.workers.dev/#!!'), null);
  });

  it('normalizeFileName normalizes slashes and rejects traversal or empty names', () => {
    assert.equal(normalizeFileName('refs.bib'), 'refs.bib');
    assert.equal(normalizeFileName('  /sections\\ch1.tex  '), 'sections/ch1.tex');
    assert.equal(normalizeFileName('///images/fig1.png'), 'images/fig1.png');

    assert.throws(() => normalizeFileName(''), /empty/i);
    assert.throws(() => normalizeFileName('   '), /empty/i);
    assert.throws(() => normalizeFileName('../secret.tex'), /Invalid filename/);
    assert.throws(() => normalizeFileName('a/./b.tex'), /Invalid filename/);
    assert.throws(() => normalizeFileName('a//b.tex'), /Invalid filename/);
  });

  it('validateFileEntry enforces type, 2MB binary limit, and 2MB UTF-8 text limit', () => {
    // Valid text & binary entries
    assert.doesNotThrow(() => validateFileEntry({ type: 'text', content: 'hello' }));
    assert.doesNotThrow(() =>
      validateFileEntry({ type: 'text', content: 'a'.repeat(MAX_TEXT_FILE_BYTES) })
    );
    assert.doesNotThrow(() =>
      validateFileEntry({ type: 'binary', content: new Uint8Array(1024) })
    );
    assert.doesNotThrow(() =>
      validateFileEntry({ type: 'binary', content: new ArrayBuffer(128) })
    );
    assert.doesNotThrow(() =>
      validateFileEntry({ type: 'binary', content: new Uint8Array(MAX_BINARY_FILE_BYTES) })
    );

    // UTF-8 multi-byte text > MAX_TEXT_FILE_BYTES (code-unit length < 2 MiB, UTF-8 byte length > 2 MiB)
    // '€' is 1 UTF-16 code unit and 3 UTF-8 bytes.
    const multiByteOverLimit = '€'.repeat(Math.floor(MAX_TEXT_FILE_BYTES / 3) + 1);
    assert.ok(multiByteOverLimit.length < MAX_TEXT_FILE_BYTES);
    assert.throws(
      () => validateFileEntry({ type: 'text', content: multiByteOverLimit }),
      /Text file exceeds the 2MB limit/
    );

    // Invalid entries
    assert.throws(() => validateFileEntry(null), /Invalid file entry/);
    assert.throws(() => validateFileEntry({ type: 'other', content: '' }), /Invalid file entry/);
    assert.throws(
      () => validateFileEntry({ type: 'binary', content: 'not-binary' }),
      /Uint8Array/
    );
    assert.throws(
      () => validateFileEntry({ type: 'binary', content: new Uint8Array(MAX_BINARY_FILE_BYTES + 1) }),
      /2MB limit/
    );
  });

  it('initCollaboration manages Y.Text-backed multi-file edits, rename, delete, and ZIP export end-to-end', async () => {
    const collab = initCollaboration({
      roomId: 'room-test01',
      isNewRoom: true,
      wsBaseUrl: false,
      enableWebrtc: false,
      enablePersistence: false,
    });

    try {
      // 1. setFile normalizes path and stores Y.Text-backed metadata with empty raw content
      const normalized = collab.setFile('/sections\\ch1.tex', { type: 'text', content: 'v1' });
      assert.equal(normalized, 'sections/ch1.tex');

      const rawEntry = collab.filesMap.get('sections/ch1.tex');
      assert.ok(rawEntry);
      assert.equal(rawEntry.content, '');
      assert.equal(rawEntry.ytextBacked, true);

      const resolved = collab.getFile('/sections\\ch1.tex');
      assert.equal(resolved?.content, 'v1');

      // 2. Editing backing Y.Text updates getSnapshot() and flows end-to-end into exportProjectZip()
      const ytext = collab.getFileText('sections/ch1.tex');
      assert.ok(ytext instanceof Y.Text);
      ytext.insert(ytext.length, ' + collaborative edit');

      const snapshot = collab.getSnapshot();
      assert.equal(snapshot['sections/ch1.tex']?.content, 'v1 + collaborative edit');

      const zipResult = await exportProjectZip({
        filesMap: snapshot,
        mainTex: collab.mainText.toString(),
        autoDownload: false,
      });
      const zip = await JSZip.loadAsync(await zipResult.blob.arrayBuffer());
      assert.equal(await zip.file('sections/ch1.tex').async('string'), 'v1 + collaborative edit');
      assert.equal(await zip.file('main.tex').async('string'), collab.mainText.toString());

      // 3. renameFile normalizes paths, preserves edited Y.Text content, and cleans up old key
      const renamed = collab.renameFile('/sections\\ch1.tex', '/chapters/ch2.tex');
      assert.equal(renamed, 'chapters/ch2.tex');
      assert.equal(collab.filesMap.has('sections/ch1.tex'), false);
      assert.equal(collab.getFile('sections/ch1.tex'), undefined);
      assert.equal(collab.getFileText('sections/ch1.tex'), null);
      assert.equal(collab.ydoc.getText('file:sections/ch1.tex').toString(), '');
      assert.equal(collab.getFile('chapters/ch2.tex')?.content, 'v1 + collaborative edit');
      assert.equal(collab.getFileText('chapters/ch2.tex')?.toString(), 'v1 + collaborative edit');

      // 4. deleteFile removes the file, and invalid paths safely return undefined without throwing
      collab.deleteFile('/chapters/ch2.tex');
      assert.equal(collab.filesMap.has('chapters/ch2.tex'), false);
      assert.equal(collab.getFile('chapters/ch2.tex'), undefined);
      assert.equal(collab.getFile('../invalid'), undefined);
      assert.doesNotThrow(() => collab.deleteFile('../invalid'));
    } finally {
      collab.destroy();
    }
  });

  it('initCollaboration reports provider "local" when both wsBaseUrl and enableWebrtc are disabled', () => {
    const collab = initCollaboration({
      roomId: 'room-local01',
      isNewRoom: true,
      wsBaseUrl: false,
      enableWebrtc: false,
      enablePersistence: false,
    });

    try {
      const status = collab.getConnectionStatus();
      assert.equal(status.provider, 'local');
      assert.notEqual(status.provider, 'y-webrtc');
      assert.equal(status.transportMode, 'offline');
    } finally {
      collab.destroy();
    }
  });
});

describe('CloudflareWsProvider chunking (>512 KiB), reassembly & hardening', () => {
  /**
   * Minimal mock WebSocket that captures sent binary frames and allows
   * programmatic delivery of incoming frames without any real network sockets.
   */
  class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 1; // OPEN
      this.binaryType = 'arraybuffer';
      /** @type {Uint8Array[]} */
      this.sent = [];
      this._listeners = new Map();
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    send(data) {
      const copy = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data);
      this.sent.push(copy);
    }
    close() {
      this.readyState = 3;
    }
    emitOpen() {
      for (const fn of this._listeners.get('open') || []) fn({});
    }
    emitMessage(bytes) {
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      for (const fn of this._listeners.get('message') || []) fn({ data: buf });
    }
  }

  function buildChunkFrame(msgId, idx, total, payloadBytes) {
    const frame = new Uint8Array(9 + payloadBytes.byteLength);
    const view = new DataView(frame.buffer);
    frame[0] = WS_MSG_CHUNK;
    view.setUint32(1, msgId, false);
    view.setUint16(5, idx, false);
    view.setUint16(7, total, false);
    frame.set(payloadBytes, 9);
    return frame;
  }

  it('sends payloads <= 512 KiB as a single unchunked frame', () => {
    const doc = new Y.Doc();
    let socket = null;
    const provider = new CloudflareWsProvider('wss://example.test/ws/room-small01', doc, {
      WebSocket: class extends MockWebSocket {
        constructor(url) {
          super(url);
          socket = this;
        }
      },
    });

    try {
      socket.emitOpen();
      socket.sent.length = 0;

      const smallPayload = new Uint8Array(1024);
      smallPayload[0] = WS_MSG_SYNC;
      assert.equal(provider._sendRaw(smallPayload), true);
      assert.equal(socket.sent.length, 1);
      assert.equal(socket.sent[0].byteLength, 1024);
      assert.equal(socket.sent[0][0], WS_MSG_SYNC);
    } finally {
      provider.destroy();
      doc.destroy();
    }
  });

  it('chunks >512 KiB Yjs updates into <=512 KiB WS_MSG_CHUNK frames and reassembles them out of order', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    let sockA = null;
    let sockB = null;

    const providerA = new CloudflareWsProvider('wss://example.test/ws/room-chunk01', docA, {
      WebSocket: class extends MockWebSocket {
        constructor(url) {
          super(url);
          sockA = this;
        }
      },
    });
    const providerB = new CloudflareWsProvider('wss://example.test/ws/room-chunk01', docB, {
      WebSocket: class extends MockWebSocket {
        constructor(url) {
          super(url);
          sockB = this;
        }
      },
    });

    try {
      sockA.emitOpen();
      sockB.emitOpen();
      sockA.sent.length = 0;
      sockB.sent.length = 0;

      // Create a 1.2 MiB deterministic binary payload (> 2x WS_MAX_FRAME_BYTES)
      const binarySize = 1200 * 1024;
      const largeAsset = new Uint8Array(binarySize);
      for (let i = 0; i < binarySize; i++) {
        largeAsset[i] = (i * 31 + 17) & 0xff;
      }

      // Storing the asset in docA triggers a Yjs update > 512 KiB through providerA._sendRaw
      docA.getMap('files').set('figure.png', {
        type: 'binary',
        content: largeAsset,
        size: binarySize,
      });

      const chunkFrames = sockA.sent.filter((frame) => frame[0] === WS_MSG_CHUNK);
      assert.ok(
        chunkFrames.length >= 3,
        `Expected >= 3 chunk frames for 1.2 MiB payload, got ${chunkFrames.length}`
      );

      // Verify every emitted chunk respects the 512 KiB frame ceiling and header structure
      const expectedTotal = chunkFrames.length;
      const firstView = new DataView(
        chunkFrames[0].buffer,
        chunkFrames[0].byteOffset,
        chunkFrames[0].byteLength
      );
      const msgId = firstView.getUint32(1, false);

      chunkFrames.forEach((frame, expectedIdx) => {
        assert.ok(
          frame.byteLength <= WS_MAX_FRAME_BYTES,
          `Chunk ${expectedIdx} exceeded WS_MAX_FRAME_BYTES (${frame.byteLength} > ${WS_MAX_FRAME_BYTES})`
        );
        const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
        assert.equal(frame[0], WS_MSG_CHUNK);
        assert.equal(view.getUint32(1, false), msgId);
        assert.equal(view.getUint16(5, false), expectedIdx);
        assert.equal(view.getUint16(7, false), expectedTotal);
      });

      // Deliver chunks in reverse order (with an in-flight duplicate chunk) to providerB to test reassembly resilience
      const reversed = [...chunkFrames].reverse();
      reversed.splice(1, 0, reversed[0]); // duplicate first-arriving chunk before reassembly completes
      for (const frame of reversed) {
        sockB.emitMessage(frame);
      }

      // Verify docB received the exact byte-for-byte 1.2 MiB binary asset
      const received = docB.getMap('files').get('figure.png');
      assert.ok(received, 'Expected docB to receive reassembled binary file entry');
      assert.equal(received.type, 'binary');
      assert.equal(received.content.byteLength, binarySize);
      assert.equal(Buffer.compare(Buffer.from(received.content), Buffer.from(largeAsset)), 0);
      assert.equal(providerB._incomingChunks.size, 0, 'Chunk buffer should be cleared after reassembly');
    } finally {
      providerA.destroy();
      providerB.destroy();
      docA.destroy();
      docB.destroy();
    }
  });

  it('safely ignores truncated or malformed WS_MSG_CHUNK frames', () => {
    const doc = new Y.Doc();
    let sock = null;
    const provider = new CloudflareWsProvider('wss://example.test/ws/room-chunk02', doc, {
      WebSocket: class extends MockWebSocket {
        constructor(url) {
          super(url);
          sock = this;
        }
      },
    });

    try {
      sock.emitOpen();
      // Truncated header (< 9 bytes)
      assert.doesNotThrow(() => sock.emitMessage(new Uint8Array([WS_MSG_CHUNK, 0, 1, 2])));
      // Invalid idx >= total
      const badFrame = buildChunkFrame(42, 3, 2, new Uint8Array([1, 2, 3]));
      assert.doesNotThrow(() => sock.emitMessage(badFrame));
      assert.equal(provider._incomingChunks.size, 0);
    } finally {
      provider.destroy();
      doc.destroy();
    }
  });

  it('rejects oversized chunk headers/payloads and evicts oldest entry beyond WS_MAX_INCOMING_CHUNKS', () => {
    const doc = new Y.Doc();
    let sock = null;
    const provider = new CloudflareWsProvider('wss://example.test/ws/room-chunk03', doc, {
      WebSocket: class extends MockWebSocket {
        constructor(url) {
          super(url);
          sock = this;
        }
      },
    });

    try {
      sock.emitOpen();
      sock.sent.length = 0;

      // 1. Outgoing payload exceeding WS_MAX_REASSEMBLED_BYTES is rejected
      const tooLargeOutgoing = new Uint8Array(WS_MAX_REASSEMBLED_BYTES + 1);
      assert.equal(provider._sendRaw(tooLargeOutgoing), false);
      assert.equal(sock.sent.length, 0);

      // 2. Incoming chunk header declaring total > WS_MAX_CHUNKS is rejected
      const oversizedTotalFrame = buildChunkFrame(100, 0, WS_MAX_CHUNKS + 1, new Uint8Array([1, 2, 3]));
      sock.emitMessage(oversizedTotalFrame);
      assert.equal(provider._incomingChunks.size, 0);

      // 3. Incoming chunks whose cumulative size exceeds WS_MAX_REASSEMBLED_BYTES are dropped
      const halfPlusOne = Math.floor(WS_MAX_REASSEMBLED_BYTES / 2) + 1;
      sock.emitMessage(buildChunkFrame(200, 0, 2, new Uint8Array(halfPlusOne)));
      assert.equal(provider._incomingChunks.has(200), true);
      sock.emitMessage(buildChunkFrame(200, 1, 2, new Uint8Array(halfPlusOne)));
      assert.equal(provider._incomingChunks.has(200), false);

      // 4. Exceeding WS_MAX_INCOMING_CHUNKS concurrent messages evicts the oldest entry
      const baseTime = Date.now() - 10_000;
      for (let i = 1; i <= WS_MAX_INCOMING_CHUNKS; i++) {
        sock.emitMessage(buildChunkFrame(i, 0, 2, new Uint8Array([i])));
        // Assign strictly increasing timestamps so msgId=1 is unambiguously the oldest
        provider._incomingChunks.get(i).createdAt = baseTime + i * 100;
      }
      assert.equal(provider._incomingChunks.size, WS_MAX_INCOMING_CHUNKS);
      assert.equal(provider._incomingChunks.has(1), true);

      // Adding one more concurrent incomplete message must evict msgId=1
      const extraMsgId = WS_MAX_INCOMING_CHUNKS + 1;
      sock.emitMessage(buildChunkFrame(extraMsgId, 0, 2, new Uint8Array([99])));
      assert.equal(provider._incomingChunks.size, WS_MAX_INCOMING_CHUNKS);
      assert.equal(provider._incomingChunks.has(1), false);
      assert.equal(provider._incomingChunks.has(2), true);
      assert.equal(provider._incomingChunks.has(extraMsgId), true);
    } finally {
      provider.destroy();
      doc.destroy();
    }
  });
});

// ---------------------------------------------------------------------------
// 5. Compiler Bridge (src/compiler-bridge.js)
// ---------------------------------------------------------------------------

describe('createCompilerBridge (src/compiler-bridge.js)', () => {
  function withMockBrowserGlobals(workerHandlerFactory, fn) {
    const origWorker = globalThis.Worker;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;

    /** @type {MockCompilerWorker[]} */
    const workers = [];
    let blobSeq = 0;
    const createdUrls = [];
    const revokedUrls = [];

    class MockCompilerWorker {
      constructor(url, opts) {
        this.url = url;
        this.opts = opts;
        this.terminated = false;
        this.messages = [];
        this._listeners = new Map();
        this._timers = new Set();
        this.index = workers.length;
        workers.push(this);
        this._handler = workerHandlerFactory(this);
      }
      addEventListener(type, listener) {
        if (!this._listeners.has(type)) this._listeners.set(type, new Set());
        this._listeners.get(type).add(listener);
      }
      postMessage(msg) {
        if (this.terminated) return;
        this.messages.push(msg);
        this._handler(msg, this);
      }
      emitMessage(data) {
        if (this.terminated) return;
        for (const listener of this._listeners.get('message') || []) {
          listener({ data });
        }
      }
      schedule(ms, cb) {
        const t = setTimeout(() => {
          this._timers.delete(t);
          if (!this.terminated) cb();
        }, ms);
        this._timers.add(t);
        return t;
      }
      terminate() {
        this.terminated = true;
        for (const t of this._timers) clearTimeout(t);
        this._timers.clear();
      }
    }

    globalThis.Worker = MockCompilerWorker;
    URL.createObjectURL = () => {
      const url = `blob:mock-pdf-${++blobSeq}`;
      createdUrls.push(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      revokedUrls.push(url);
    };

    const cleanup = () => {
      for (const w of workers) w.terminate();
      if (origWorker === undefined) {
        delete globalThis.Worker;
      } else {
        globalThis.Worker = origWorker;
      }
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    };

    return Promise.resolve()
      .then(() => fn({ workers, createdUrls, revokedUrls }))
      .finally(cleanup);
  }

  it('waits for slow INIT without tripping compile timeout, then times out once COMPILE exceeds timeoutMs', async () => {
    const telemetryEvents = [];

    await withMockBrowserGlobals(
      () => (msg, w) => {
        if (msg.type === 'INIT') {
          // Intentionally slower than compile timeoutMs (50ms)
          w.schedule(110, () => {
            w.emitMessage({ type: 'STATUS', stage: 'ready', cached: false, message: 'Ready' });
          });
        }
        // Intentionally never reply to COMPILE so compile timeout triggers
      },
      async ({ workers }) => {
        const bridge = createCompilerBridge({
          onTelemetry: (ev) => telemetryEvents.push(ev),
        });

        try {
          const result = await bridge.compile(
            { 'main.tex': { type: 'text', content: '\\documentclass{article}' } },
            { timeoutMs: 50 }
          );

          assert.equal(workers.length, 1);
          // Prove INIT completed and COMPILE was actually dispatched before timing out
          assert.equal(workers[0].messages.some((m) => m.type === 'INIT'), true);
          assert.equal(workers[0].messages.some((m) => m.type === 'COMPILE'), true);
          assert.equal(workers[0].terminated, true);

          assert.equal(result.ok, false);
          assert.equal(result.timedOut, true);
          assert.equal(result.cancelled, false);
          assert.equal(result.errorType, 'SYSTEM_WASM');
          assert.equal(bridge.isCompiling(), false);
          assert.equal(telemetryEvents.length, 1);
          assert.equal(telemetryEvents[0].status, 'error');
          assert.equal(telemetryEvents[0].errorType, 'SYSTEM_WASM');
        } finally {
          bridge.destroy();
        }
      }
    );
  });

  it('cancel() aborts cleanly during init-wait and active compile, then recreates worker on next compile', async () => {
    const telemetryEvents = [];

    await withMockBrowserGlobals(
      (w) => (msg) => {
        if (w.index === 0) {
          // Worker 0 stalls during INIT
          return;
        }
        if (w.index === 1) {
          if (msg.type === 'INIT') {
            queueMicrotask(() => {
              w.emitMessage({ type: 'STATUS', stage: 'ready', cached: false, message: 'Ready' });
            });
          }
          // Worker 1 stalls during active COMPILE
          return;
        }
        // Worker 2 succeeds normally
        if (msg.type === 'INIT') {
          queueMicrotask(() => {
            w.emitMessage({ type: 'STATUS', stage: 'ready', cached: true, message: 'Ready' });
          });
        } else if (msg.type === 'COMPILE') {
          queueMicrotask(() => {
            w.emitMessage({
              type: 'RESULT',
              requestId: msg.requestId,
              ok: true,
              pdfBytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]),
              pageCount: 1,
              log: 'Output written on main.pdf (1 page).',
              diagnostics: [],
              durationMs: 25,
              missingPackages: [],
              errorType: null,
            });
          });
        }
      },
      async ({ workers }) => {
        const bridge = createCompilerBridge({
          onTelemetry: (ev) => telemetryEvents.push(ev),
        });

        try {
          // 1. Cancel during init-wait (worker 0)
          const pInitCancel = bridge.compile(
            { 'main.tex': { type: 'text', content: '% init-cancel' } },
            { timeoutMs: 5000 }
          );
          await new Promise((r) => setTimeout(r, 10));
          assert.equal(bridge.isCompiling(), true);
          assert.equal(workers.length, 1);
          assert.equal(workers[0].messages.some((m) => m.type === 'INIT'), true);
          assert.equal(workers[0].messages.some((m) => m.type === 'COMPILE'), false);

          assert.equal(bridge.cancel(), true);
          const initCancelRes = await pInitCancel;
          assert.equal(initCancelRes.ok, false);
          assert.equal(initCancelRes.cancelled, true);
          assert.equal(initCancelRes.timedOut, false);
          assert.equal(bridge.isCompiling(), false);
          assert.equal(workers[0].terminated, true);
          assert.equal(bridge.cancel(), false); // nothing active now

          // 2. Cancel during active compile (worker 1)
          const pCompileCancel = bridge.compile(
            { 'main.tex': { type: 'text', content: '% compile-cancel' } },
            { timeoutMs: 5000 }
          );
          await new Promise((r) => setTimeout(r, 15));
          assert.equal(bridge.isCompiling(), true);
          assert.equal(workers.length, 2);
          assert.equal(workers[1].messages.some((m) => m.type === 'COMPILE'), true);

          assert.equal(bridge.cancel(), true);
          const compileCancelRes = await pCompileCancel;
          assert.equal(compileCancelRes.ok, false);
          assert.equal(compileCancelRes.cancelled, true);
          assert.equal(compileCancelRes.timedOut, false);
          assert.equal(bridge.isCompiling(), false);
          assert.equal(workers[1].terminated, true);

          // Neither cancellation emits error telemetry
          assert.equal(telemetryEvents.length, 0);

          // 3. Subsequent compile spawns a fresh worker (worker 2) and succeeds
          const okRes = await bridge.compile(
            { 'main.tex': { type: 'text', content: '% ok' } },
            { timeoutMs: 5000 }
          );
          assert.equal(workers.length, 3);
          assert.equal(okRes.ok, true);
          assert.equal(okRes.cancelled, false);
          assert.equal(okRes.pageCount, 1);
          assert.equal(bridge.isCompiling(), false);
        } finally {
          bridge.destroy();
        }
      }
    );
  });

  it('clearLastPdf() revokes Blob URLs and clears cached PDF bytes and URL', async () => {
    const pdf1 = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
    const pdf2 = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x32]);
    let compileCount = 0;

    await withMockBrowserGlobals(
      () => (msg, w) => {
        if (msg.type === 'INIT') {
          queueMicrotask(() => {
            w.emitMessage({ type: 'STATUS', stage: 'ready', cached: true, message: 'Ready' });
          });
        } else if (msg.type === 'COMPILE') {
          const bytes = ++compileCount === 1 ? pdf1 : pdf2;
          queueMicrotask(() => {
            w.emitMessage({
              type: 'RESULT',
              requestId: msg.requestId,
              ok: true,
              pdfBytes: bytes,
              pageCount: compileCount,
              log: 'ok',
              diagnostics: [],
              durationMs: 12,
              missingPackages: [],
              errorType: null,
            });
          });
        }
      },
      async ({ createdUrls, revokedUrls }) => {
        const bridge = createCompilerBridge();
        try {
          const res1 = await bridge.compile({ 'main.tex': { type: 'text', content: 'v1' } });
          assert.equal(res1.ok, true);
          assert.equal(bridge.getLastPdfUrl(), 'blob:mock-pdf-1');
          assert.deepEqual(Array.from(bridge.getLastPdfBytes()), Array.from(pdf1));
          assert.deepEqual(revokedUrls, []);

          // Second compile revokes the first Blob URL before allocating the second
          const res2 = await bridge.compile({ 'main.tex': { type: 'text', content: 'v2' } });
          assert.equal(res2.ok, true);
          assert.equal(bridge.getLastPdfUrl(), 'blob:mock-pdf-2');
          assert.deepEqual(Array.from(bridge.getLastPdfBytes()), Array.from(pdf2));
          assert.deepEqual(createdUrls, ['blob:mock-pdf-1', 'blob:mock-pdf-2']);
          assert.deepEqual(revokedUrls, ['blob:mock-pdf-1']);

          // clearLastPdf() revokes current Blob URL and clears both URL and bytes
          bridge.clearLastPdf();
          assert.equal(bridge.getLastPdfUrl(), null);
          assert.equal(bridge.getLastPdfBytes(), null);
          assert.deepEqual(revokedUrls, ['blob:mock-pdf-1', 'blob:mock-pdf-2']);
        } finally {
          bridge.destroy();
        }
      }
    );
  });

  it('onTelemetry receives structured CompilerTelemetryEvent on success and error', async () => {
    const telemetryEvents = [];

    await withMockBrowserGlobals(
      () => (msg, w) => {
        if (msg.type === 'INIT') {
          queueMicrotask(() => {
            w.emitMessage({ type: 'STATUS', stage: 'ready', cached: true, message: 'Ready' });
          });
        } else if (msg.type === 'COMPILE') {
          const content = msg.files?.['main.tex']?.content || '';
          const shouldFail = content.includes('ERROR');
          queueMicrotask(() => {
            w.emitMessage({
              type: 'RESULT',
              requestId: msg.requestId,
              ok: !shouldFail,
              pdfBytes: shouldFail ? null : new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]),
              pageCount: shouldFail ? null : 2,
              log: shouldFail ? '! Undefined control sequence.' : 'ok',
              diagnostics: shouldFail
                ? [{ severity: 'error', file: 'main.tex', line: 1, message: 'Undefined control sequence.' }]
                : [],
              durationMs: shouldFail ? 19 : 44,
              missingPackages: shouldFail ? ['missingpkg.sty'] : [],
              errorType: shouldFail ? 'USER_SYNTAX' : null,
            });
          });
        }
      },
      async () => {
        const bridge = createCompilerBridge({
          onTelemetry: (ev) => telemetryEvents.push(ev),
        });

        try {
          const okRes = await bridge.compile({ 'main.tex': { type: 'text', content: 'OK' } });
          assert.equal(okRes.ok, true);

          const errRes = await bridge.compile({ 'main.tex': { type: 'text', content: 'ERROR' } });
          assert.equal(errRes.ok, false);

          assert.deepEqual(telemetryEvents, [
            {
              status: 'success',
              durationMs: 44,
              missingPackages: [],
              errorType: null,
            },
            {
              status: 'error',
              durationMs: 19,
              missingPackages: ['missingpkg.sty'],
              errorType: 'USER_SYNTAX',
            },
          ]);
        } finally {
          bridge.destroy();
        }
      }
    );
  });

  it('resets isReady on runtime STATUS error and waits for ready before dispatching next COMPILE', async () => {
    const statusEvents = [];
    let initCount = 0;

    await withMockBrowserGlobals(
      () => (msg, w) => {
        if (msg.type === 'INIT') {
          initCount += 1;
          if (initCount === 1) {
            queueMicrotask(() => {
              w.emitMessage({ type: 'STATUS', stage: 'ready', cached: false, message: 'Ready' });
            });
          }
          // On initCount === 2, hold ready until the test explicitly triggers recovery
        } else if (msg.type === 'COMPILE') {
          queueMicrotask(() => {
            w.emitMessage({
              type: 'RESULT',
              requestId: msg.requestId,
              ok: true,
              pdfBytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]),
              pageCount: 1,
              log: 'Output written on main.pdf (1 page).',
              diagnostics: [],
              durationMs: 18,
              missingPackages: [],
              errorType: null,
            });
          });
        }
      },
      async ({ workers }) => {
        const bridge = createCompilerBridge({
          onStatusChange: (ev) => statusEvents.push(ev),
        });

        try {
          // 1. Reach initial ready state
          await bridge.init();
          assert.equal(workers.length, 1);
          assert.equal(initCount, 1);

          // 2. Worker reports a runtime WASM trap error after already being ready
          workers[0].emitMessage({ type: 'STATUS', stage: 'error', message: 'WASM trap' });
          assert.equal(
            statusEvents.some((ev) => ev.stage === 'error' && ev.message === 'WASM trap'),
            true
          );

          // 3. Subsequent compile() must re-init and wait for STATUS ready before dispatching COMPILE
          const compilePromise = bridge.compile(
            { 'main.tex': { type: 'text', content: '% recover after WASM trap' } },
            { timeoutMs: 5000 }
          );

          // Allow async init() microtasks to run and post the second INIT
          await new Promise((r) => setTimeout(r, 15));
          assert.equal(bridge.isCompiling(), true);
          assert.equal(workers.length, 1);
          assert.equal(
            workers[0].messages.filter((m) => m.type === 'INIT').length,
            2,
            'Expected compile() to re-initialize worker after runtime error status'
          );
          assert.equal(
            workers[0].messages.filter((m) => m.type === 'COMPILE').length,
            0,
            'Expected COMPILE to wait until worker emits STATUS ready again'
          );

          // 4. Emit ready to complete recovery; COMPILE is now dispatched and succeeds cleanly
          workers[0].emitMessage({
            type: 'STATUS',
            stage: 'ready',
            cached: false,
            message: 'Recovered',
          });
          const result = await compilePromise;

          assert.equal(workers[0].messages.filter((m) => m.type === 'COMPILE').length, 1);
          assert.equal(result.ok, true);
          assert.equal(result.cancelled, false);
          assert.equal(result.timedOut, false);
          assert.equal(result.pageCount, 1);
          assert.equal(bridge.isCompiling(), false);
        } finally {
          bridge.destroy();
        }
      }
    );
  });
});

// ---------------------------------------------------------------------------
// 6. Cloudflare Worker Entrypoint & CollabRoom Durable Object (worker/index.js)
// ---------------------------------------------------------------------------

describe('Cloudflare Worker entrypoint & CollabRoom DO (worker/index.js)', () => {
  function createMockServerSocket() {
    let attachment = null;
    return {
      sent: [],
      closed: false,
      closeCode: null,
      closeReason: null,
      send(data) {
        this.sent.push(new Uint8Array(data));
      },
      close(code, reason) {
        this.closed = true;
        this.closeCode = code;
        this.closeReason = reason;
      },
      serializeAttachment(val) {
        attachment = structuredClone(val);
      },
      deserializeAttachment() {
        return attachment ? structuredClone(attachment) : null;
      },
    };
  }

  function createMockRoomContext(initialSockets = []) {
    const sockets = [...initialSockets];
    return {
      sockets,
      getWebSockets() {
        return sockets;
      },
      acceptWebSocket(ws) {
        sockets.push(ws);
      },
    };
  }

  it('GET /api/collab-health returns 200 JSON and rejects non-GET/HEAD methods', async () => {
    const env = {
      COLLAB_ROOM: { idFromName: () => 'id', get: () => ({ fetch: async () => new Response('ok') }) },
      ASSETS: { fetch: async () => new Response('asset') },
    };

    const res = await workerEntrypoint.fetch(new Request('https://app.example/api/collab-health'), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await res.json(), {
      ok: true,
      transport: 'cloudflare-durable-object-ws',
    });

    const postRes = await workerEntrypoint.fetch(
      new Request('https://app.example/api/collab-health', { method: 'POST' }),
      env
    );
    assert.equal(postRes.status, 405);
  });

  it('ROOM_ID_PATTERN rejects leading "-" and "_" room IDs with 400', async () => {
    assert.equal(ROOM_ID_PATTERN.test('-bad'), false);
    assert.equal(ROOM_ID_PATTERN.test('_bad'), false);
    assert.equal(ROOM_ID_PATTERN.test('room-ok1'), true);

    const env = {
      COLLAB_ROOM: { idFromName: () => 'id', get: () => ({ fetch: async () => new Response('ok') }) },
      ASSETS: { fetch: async () => new Response('asset') },
    };

    for (const badId of ['-bad', '_bad', 'ab']) {
      const res = await workerEntrypoint.fetch(
        new Request(`https://app.example/ws/${badId}`, { headers: { Upgrade: 'websocket' } }),
        env
      );
      assert.equal(res.status, 400, `Expected 400 for room ID "${badId}"`);
    }
  });

  it('ALLOWED_ORIGINS rejects missing/mismatched Origin (403) and allows matching Origin', async () => {
    let forwardedRoomId = null;
    const env = {
      ALLOWED_ORIGINS: 'https://latex.example.com/, https://staging.example.com',
      COLLAB_ROOM: {
        idFromName: (name) => {
          forwardedRoomId = name;
          return name;
        },
        get: () => ({
          fetch: async () => new Response('upgraded', { status: 200 }),
        }),
      },
      ASSETS: { fetch: async () => new Response('asset') },
    };

    // Missing Origin -> 403
    const missingOrigin = await workerEntrypoint.fetch(
      new Request('https://app.example/ws/room-origin1', {
        headers: { Upgrade: 'websocket' },
      }),
      env
    );
    assert.equal(missingOrigin.status, 403);

    // Mismatched Origin -> 403
    const wrongOrigin = await workerEntrypoint.fetch(
      new Request('https://app.example/ws/room-origin1', {
        headers: { Upgrade: 'websocket', Origin: 'https://evil.example.net' },
      }),
      env
    );
    assert.equal(wrongOrigin.status, 403);

    // Matching Origin (case-insensitive) -> forwarded to DO stub
    const okOrigin = await workerEntrypoint.fetch(
      new Request('https://app.example/ws/room-origin1', {
        headers: { Upgrade: 'websocket', Origin: 'HTTPS://LATEX.EXAMPLE.COM' },
      }),
      env
    );
    assert.equal(okOrigin.status, 200);
    assert.equal(forwardedRoomId, 'room-origin1');
  });

  it('CollabRoom enforces MAX_PEERS_PER_ROOM (429) and sends MSG_ROOM_STATUS on upgrade', async () => {
    const OrigWebSocketPair = globalThis.WebSocketPair;
    const OrigResponse = globalThis.Response;

    try {
      globalThis.WebSocketPair = class MockWebSocketPair {
        constructor() {
          this[0] = { role: 'client' };
          this[1] = createMockServerSocket();
        }
      };
      // Node's standard Response rejects status 101; Cloudflare Workers extends it with { status: 101, webSocket }.
      globalThis.Response = class CfResponse extends OrigResponse {
        constructor(body, init) {
          if (init?.status === 101) {
            return { status: 101, webSocket: init.webSocket, headers: new Headers(init.headers) };
          }
          super(body, init);
        }
      };

      // Under limit: upgrade succeeds with 101 and sends [MSG_ROOM_STATUS, otherPeerCount]
      const existingPeer = createMockServerSocket();
      const ctxOk = createMockRoomContext([existingPeer]);
      const roomOk = new CollabRoom(ctxOk, {});
      const upgradeRes = await roomOk.fetch(
        new Request('https://app.example/ws/room-limit1', { headers: { Upgrade: 'websocket' } })
      );
      assert.equal(upgradeRes.status, 101);
      assert.equal(ctxOk.sockets.length, 2);
      const acceptedSocket = ctxOk.sockets[1];
      assert.deepEqual(Array.from(acceptedSocket.sent[0]), [WS_MSG_ROOM_STATUS, 1]);

      // At MAX_PEERS_PER_ROOM: rejects with 429 + Retry-After
      const fullPeers = Array.from({ length: MAX_PEERS_PER_ROOM }, () => createMockServerSocket());
      const ctxFull = createMockRoomContext(fullPeers);
      const roomFull = new CollabRoom(ctxFull, {});
      const limitRes = await roomFull.fetch(
        new Request('https://app.example/ws/room-limit1', { headers: { Upgrade: 'websocket' } })
      );
      assert.equal(limitRes.status, 429);
      assert.equal(limitRes.headers.get('Retry-After'), '10');
    } finally {
      if (OrigWebSocketPair === undefined) {
        delete globalThis.WebSocketPair;
      } else {
        globalThis.WebSocketPair = OrigWebSocketPair;
      }
      globalThis.Response = OrigResponse;
    }
  });

  it('CollabRoom handles MSG_PING/MSG_PONG, MSG_REGISTER_CLIENT/MSG_PEER_LEFT, payload ceiling (1009), and rate limit (1008)', () => {
    const wsA = createMockServerSocket();
    const wsB = createMockServerSocket();
    const ctx = createMockRoomContext([wsA, wsB]);
    const room = new CollabRoom(ctx, {});

    // 1. MSG_PING -> MSG_PONG to sender only (not relayed to peers)
    room.webSocketMessage(wsA, new Uint8Array([WS_MSG_PING]));
    assert.equal(wsA.sent.length, 1);
    assert.deepEqual(Array.from(wsA.sent[0]), [WS_MSG_PONG]);
    assert.equal(wsB.sent.length, 0);

    // 2. MSG_REGISTER_CLIENT -> stored on attachment; webSocketClose broadcasts MSG_PEER_LEFT once
    const clientId = 0x12345678;
    const regFrame = new Uint8Array(5);
    regFrame[0] = WS_MSG_REGISTER_CLIENT;
    new DataView(regFrame.buffer).setUint32(1, clientId, false);
    room.webSocketMessage(wsA, regFrame);
    assert.deepEqual(wsA.deserializeAttachment(), { clientIds: [clientId] });

    // Relay MSG_SYNC to other peer
    const syncFrame = new Uint8Array([WS_MSG_SYNC, 1, 2, 3]);
    room.webSocketMessage(wsA, syncFrame);
    assert.equal(wsB.sent.length, 1);
    assert.deepEqual(Array.from(wsB.sent[0]), [WS_MSG_SYNC, 1, 2, 3]);

    wsB.sent.length = 0;
    room.webSocketClose(wsA, 1000, 'bye', true);
    assert.equal(wsB.sent.length, 1);
    assert.equal(wsB.sent[0][0], WS_MSG_PEER_LEFT);
    assert.equal(new DataView(wsB.sent[0].buffer).getUint32(1, false), clientId);

    // Subsequent webSocketError must not double-broadcast MSG_PEER_LEFT
    room.webSocketError(wsA, new Error('late error'));
    assert.equal(wsB.sent.length, 1);

    // 3. MAX_WS_PAYLOAD_BYTES exceeded -> closes socket with 1009 and does not relay
    const wsBig = createMockServerSocket();
    const ctxBig = createMockRoomContext([wsBig, wsB]);
    const roomBig = new CollabRoom(ctxBig, {});
    wsB.sent.length = 0;

    const oversized = new Uint8Array(MAX_WS_PAYLOAD_BYTES + 1);
    oversized[0] = WS_MSG_SYNC;
    roomBig.webSocketMessage(wsBig, oversized);
    assert.equal(wsBig.closed, true);
    assert.equal(wsBig.closeCode, 1009);
    assert.equal(wsB.sent.length, 0);

    // 4. MAX_WS_MESSAGES_PER_SECOND exceeded -> closes socket with 1008
    const wsFlood = createMockServerSocket();
    const ctxFlood = createMockRoomContext([wsFlood]);
    const roomFlood = new CollabRoom(ctxFlood, {});
    const ping = new Uint8Array([WS_MSG_PING]);

    for (let i = 0; i < MAX_WS_MESSAGES_PER_SECOND; i++) {
      roomFlood.webSocketMessage(wsFlood, ping);
    }
    assert.equal(wsFlood.closed, false);

    roomFlood.webSocketMessage(wsFlood, ping);
    assert.equal(wsFlood.closed, true);
    assert.equal(wsFlood.closeCode, 1008);
  });

  it('CollabRoom prevents clientId spoofing across sockets and enforces MAX_WS_BYTES_PER_SECOND (1008)', () => {
    const wsVictim = createMockServerSocket();
    const wsAttacker = createMockServerSocket();
    const wsObserver = createMockServerSocket();
    const ctx = createMockRoomContext([wsVictim, wsAttacker, wsObserver]);
    const room = new CollabRoom(ctx, {});

    const victimClientId = 0xdeadbeef;
    const regFrame = new Uint8Array(5);
    regFrame[0] = WS_MSG_REGISTER_CLIENT;
    new DataView(regFrame.buffer).setUint32(1, victimClientId, false);

    // Victim registers clientId first
    room.webSocketMessage(wsVictim, regFrame);
    assert.deepEqual(wsVictim.deserializeAttachment(), { clientIds: [victimClientId] });

    // Attacker tries to spoof victim's clientId -> rejected
    room.webSocketMessage(wsAttacker, regFrame);
    assert.deepEqual(wsAttacker.deserializeAttachment() ?? { clientIds: [] }, { clientIds: [] });

    // When attacker disconnects, observer must NOT receive MSG_PEER_LEFT for victim
    wsObserver.sent.length = 0;
    room.webSocketClose(wsAttacker, 1000, 'bye', true);
    assert.equal(wsObserver.sent.length, 0);

    // Per-socket byte-rate limit (> MAX_WS_BYTES_PER_SECOND closes with 1008)
    const wsHeavy = createMockServerSocket();
    const ctxHeavy = createMockRoomContext([wsHeavy]);
    const roomHeavy = new CollabRoom(ctxHeavy, {});
    const bigValidFrame = new Uint8Array(500 * 1024); // 500 KiB (< 600 KiB max frame)
    bigValidFrame[0] = WS_MSG_SYNC;

    const framesBeforeLimit = Math.floor(MAX_WS_BYTES_PER_SECOND / bigValidFrame.byteLength);
    for (let i = 0; i < framesBeforeLimit; i++) {
      roomHeavy.webSocketMessage(wsHeavy, bigValidFrame);
    }
    assert.equal(wsHeavy.closed, false);

    roomHeavy.webSocketMessage(wsHeavy, bigValidFrame);
    assert.equal(wsHeavy.closed, true);
    assert.equal(wsHeavy.closeCode, 1008);
  });

  it('Worker entrypoint attaches baseline security headers to ASSETS responses without overwriting existing ones', async () => {
    const env = {
      COLLAB_ROOM: { idFromName: () => 'id', get: () => ({ fetch: async () => new Response('ok') }) },
      ASSETS: {
        fetch: async () =>
          new Response('<html>ok</html>', {
            status: 200,
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'X-Frame-Options': 'DENY',
            },
          }),
      },
    };

    const res = await workerEntrypoint.fetch(new Request('https://app.example/'), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(res.headers.get('X-Frame-Options'), 'DENY'); // preserved existing header
    assert.equal(res.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
    assert.match(res.headers.get('Strict-Transport-Security') || '', /max-age=31536000/);
  });
});

// ---------------------------------------------------------------------------
// 7. Audit Hardening Regression Tests (Quota, Awareness, Persistence, WASM Utils)
// ---------------------------------------------------------------------------

describe('Audit hardening regressions (quota, awareness, persistence, wasm-utils)', () => {
  it('enforces MAX_ROOM_TOTAL_BYTES (6 MiB) with replace subtraction and tracks activeFile awareness', () => {
    const collab = initCollaboration({
      roomId: 'room-quota01',
      isNewRoom: true,
      wsBaseUrl: false,
      enableWebrtc: false,
      enablePersistence: false,
      initialMainTex: '% starter',
    });

    try {
      const twoMb = new Uint8Array(2 * 1024 * 1024);
      collab.setFile('img1.png', { type: 'binary', content: twoMb });
      collab.setFile('img2.png', { type: 'binary', content: twoMb });
      assert.ok(collab.getTotalProjectBytes() >= 4 * 1024 * 1024);

      // Replacing img2.png with another 2 MiB file must succeed (subtracts old size)
      assert.doesNotThrow(() => collab.setFile('img2.png', { type: 'binary', content: twoMb }));

      // Adding a third 2 MiB file pushes total past 6 MiB (4MB + mainText + 2MB > 6 MiB)
      assert.throws(
        () => collab.setFile('img3.png', { type: 'binary', content: twoMb }),
        /6\s*MB|6MB|room.*limit/i
      );

      // Active file awareness
      collab.setActiveFile('sections/intro.tex');
      const localPeer = collab.getPeers().find((p) => p.isLocal);
      assert.equal(localPeer?.activeFile, 'sections/intro.tex');
    } finally {
      collab.destroy();
    }
  });

  it('CloudflareWsProvider emits error on oversized payload, resets synced on disconnect, and halts reconnect on 1009', () => {
    const doc = new Y.Doc();
    let sock = null;
    const errors = [];

    class CloseMockWS {
      constructor(url) {
        this.url = url;
        this.readyState = 1;
        this.sent = [];
        this._listeners = new Map();
        sock = this;
      }
      addEventListener(type, fn) {
        if (!this._listeners.has(type)) this._listeners.set(type, new Set());
        this._listeners.get(type).add(fn);
      }
      send(data) {
        this.sent.push(new Uint8Array(data));
      }
      close() {
        this.readyState = 3;
      }
      emit(type, ev = {}) {
        for (const fn of this._listeners.get(type) || []) fn(ev);
      }
    }

    const provider = new CloudflareWsProvider('wss://example.test/ws/room-err01', doc, {
      WebSocket: CloseMockWS,
    });
    provider.on('error', (err) => errors.push(err));

    try {
      sock.emit('open');
      // Mark synced via room status (0 other peers)
      sock.emit('message', { data: new Uint8Array([WS_MSG_ROOM_STATUS, 0]).buffer });
      assert.equal(provider.synced, true);

      // Oversized payload emits PAYLOAD_TOO_LARGE
      const huge = new Uint8Array(WS_MAX_REASSEMBLED_BYTES + 10);
      assert.equal(provider._sendRaw(huge), false);
      assert.equal(errors.some((e) => e.code === 'PAYLOAD_TOO_LARGE'), true);

      // Disconnect with 1009 resets synced, emits fatal error, and does not schedule reconnect
      sock.emit('close', { code: 1009, reason: 'Message Too Big' });
      assert.equal(provider.synced, false);
      assert.equal(provider._reconnectTimer, null);
      assert.equal(errors.some((e) => e.code === '1009' && e.fatal === true), true);
    } finally {
      provider.destroy();
      doc.destroy();
    }
  });

  it('listPersistedRoomIds and clearAllPersistedRooms work cleanly against IndexedDB', async () => {
    const stores = new Map();
    const mockIdb = {
      open(dbName) {
        const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          const isNew = !stores.has(dbName);
          if (isNew) stores.set(dbName, new Map());
          const dbStores = stores.get(dbName);
          req.result = {
            objectStoreNames: { contains: (n) => dbStores.has(n) },
            createObjectStore(n) {
              if (!dbStores.has(n)) dbStores.set(n, new Map());
              return {};
            },
            transaction(storeName) {
              const map = dbStores.get(storeName);
              const tx = { oncomplete: null, onerror: null, onabort: null };
              tx.objectStore = () => ({
                get: (k) => {
                  const r = { result: undefined, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    r.result = map.get(k);
                    r.onsuccess?.({ target: r });
                    tx.oncomplete?.({ target: tx });
                  });
                  return r;
                },
                put: (v, k) => {
                  map.set(k, v);
                  const r = { result: k, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    r.onsuccess?.({ target: r });
                    tx.oncomplete?.({ target: tx });
                  });
                  return r;
                },
                getAllKeys: () => {
                  const r = { result: undefined, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    r.result = Array.from(map.keys());
                    r.onsuccess?.({ target: r });
                    tx.oncomplete?.({ target: tx });
                  });
                  return r;
                },
                clear: () => {
                  map.clear();
                  const r = { result: undefined, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    r.onsuccess?.({ target: r });
                    tx.oncomplete?.({ target: tx });
                  });
                  return r;
                },
              });
              return tx;
            },
            close() {},
          };
          if (isNew) req.onupgradeneeded?.({ target: req });
          req.onsuccess?.({ target: req });
        });
        return req;
      },
    };

    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const pA = createIndexedDbPersistence('room-a', docA, { indexedDB: mockIdb, debounceMs: 0 });
    const pB = createIndexedDbPersistence('room-b', docB, { indexedDB: mockIdb, debounceMs: 0 });
    try {
      await Promise.all([pA.whenSynced, pB.whenSynced]);
      docA.getText('main.tex').insert(0, 'A');
      docB.getText('main.tex').insert(0, 'B');
      await Promise.all([pA.flush(), pB.flush()]);

      const ids = (await listPersistedRoomIds({ indexedDB: mockIdb })).sort();
      assert.deepEqual(ids, ['room-a', 'room-b']);

      assert.equal(await clearAllPersistedRooms({ indexedDB: mockIdb }), true);
      assert.deepEqual(await listPersistedRoomIds({ indexedDB: mockIdb }), []);
    } finally {
      pA.destroy();
      pB.destroy();
      docA.destroy();
      docB.destroy();
    }
  });

  it('wasm-utils normalizes URLs across dev/prod worker paths and degrades cleanly in Node', async () => {
    assert.equal(
      normalizeWasmBaseUrl('https://pub.r2.dev/wasm'),
      'https://pub.r2.dev/wasm/'
    );
    assert.equal(
      normalizeWasmBaseUrl('./wasm/', 'https://app.example/src/worker.js'),
      'https://app.example/wasm/'
    );
    assert.equal(
      normalizeWasmBaseUrl('./wasm/', 'https://app.example/assets/worker-abc123.js'),
      'https://app.example/wasm/'
    );
    assert.equal(
      normalizeWasmBaseUrl('/custom/wasm', 'https://app.example/sub/page'),
      'https://app.example/custom/wasm/'
    );
    assert.equal(await queryServiceWorkerCacheStatus('./wasm/'), null);
    assert.equal(await waitForServiceWorkerControl(50), false);
  });
});

// ---------------------------------------------------------------------------
// 8. LaTeX Templates Catalog (src/templates.js)
// ---------------------------------------------------------------------------

describe('LaTeX Templates catalog (src/templates.js)', () => {
  it('provides classic templates with unique IDs, main.tex, and working filter/lookup', () => {
    assert.ok(LATEX_TEMPLATES.length >= 6);
    const ids = new Set();
    for (const tpl of LATEX_TEMPLATES) {
      assert.ok(tpl.id && !ids.has(tpl.id), `Duplicate or missing template id: ${tpl.id}`);
      ids.add(tpl.id);
      assert.ok(typeof tpl.files['main.tex'] === 'string' && tpl.files['main.tex'].includes('\\begin{document}'));
    }

    assert.equal(getTemplateById('academic-article')?.name, 'Academic Article');
    assert.equal(getTemplateById('nonexistent'), undefined);

    const mathTemplates = filterTemplates('', 'Math');
    assert.ok(mathTemplates.length >= 2);
    assert.ok(mathTemplates.every((t) => t.category === 'Math'));

    const bibMatches = filterTemplates('bibtex', 'All');
    assert.ok(bibMatches.some((t) => t.id === 'academic-article'));
  });

  it('applyTemplateToCollab populates main.tex and multi-file auxiliary entries cleanly', () => {
    const collab = initCollaboration({
      roomId: 'room-tpl01',
      isNewRoom: true,
      wsBaseUrl: false,
      enableWebrtc: false,
      enablePersistence: false,
    });

    try {
      const thesis = getTemplateById('thesis-report');
      assert.ok(thesis);
      const res = applyTemplateToCollab(collab, thesis);
      assert.equal(res.mainFile, 'main.tex');
      assert.equal(res.fileCount, 4);
      assert.match(collab.mainText.toString(), /\\documentclass\[11pt,a4paper\]\{report\}/);
      assert.match(collab.getFile('chapters/introduction.tex')?.content || '', /\\chapter\{Introduction\}/);
      assert.match(collab.getFile('refs.bib')?.content || '', /@book\{knuth1984texbook/);
    } finally {
      collab.destroy();
    }
  });
});

// ---------------------------------------------------------------------------
// 9. DOI Citation Lookup & BibTeX Helpers (src/citations.js)
// ---------------------------------------------------------------------------

describe('DOI citation lookup & BibTeX helpers (src/citations.js)', () => {
  it('normalizeDoi extracts clean DOIs from raw IDs, doi: prefixes, and https://doi.org URLs', () => {
    assert.equal(normalizeDoi('10.1145/3290605.3300233'), '10.1145/3290605.3300233');
    assert.equal(normalizeDoi('https://doi.org/10.1038/nature12373'), '10.1038/nature12373');
    assert.equal(normalizeDoi('http://dx.doi.org/10.1000/182.'), '10.1000/182');
    assert.equal(normalizeDoi('doi: 10.48550/arXiv.1706.03762;'), '10.48550/arXiv.1706.03762');
    assert.equal(normalizeDoi('attention is all you need'), null);
    assert.equal(normalizeDoi(''), null);
  });

  it('generates clean citation keys, escapes BibTeX values, parses .bib files, and deduplicates/disambiguates entries', () => {
    const key = generateCitationKey({
      authors: ['Vaswani, Ashish', 'Shazeer, Noam'],
      year: '2017',
      title: 'Attention Is All You Need',
    });
    assert.equal(key, 'vaswani2017attention');

    const bib = formatBibtexEntry({
      key,
      type: 'inproceedings',
      authors: ['Vaswani, Ashish', 'Shazeer, Noam'],
      title: 'Attention & Scaling: 100% Self-Attention',
      venue: 'NeurIPS',
      year: '2017',
      doi: '10.48550/arXiv.1706.03762',
    });
    assert.match(bib, /^@inproceedings\{vaswani2017attention,/);
    assert.match(bib, /Attention \\& Scaling: 100\\% Self-Attention/);
    assert.match(bib, /doi\s*=\s*\{10\.48550\/arXiv\.1706\.03762\}/);

    const parsed = parseBibtexEntries(bib);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].key, 'vaswani2017attention');
    assert.equal(parsed[0].doi, '10.48550/arXiv.1706.03762');

    // Duplicate DOI is skipped cleanly
    const dup = appendBibtexEntry(bib, {
      key: 'vaswani2017attention',
      title: 'Attention & Scaling: 100% Self-Attention',
      doi: '10.48550/arXiv.1706.03762',
      bibtex: bib,
    });
    assert.equal(dup.added, false);
    assert.equal(dup.duplicate, true);
    assert.equal(dup.key, 'vaswani2017attention');

    // Same key with different DOI is disambiguated with 'a' suffix
    const disambig = appendBibtexEntry(bib, {
      key: 'vaswani2017attention',
      title: 'Another Attention Paper',
      doi: '10.1000/different',
      bibtex: '@article{vaswani2017attention,\n  title = {Another Attention Paper},\n  doi = {10.1000/different}\n}',
    });
    assert.equal(disambig.added, true);
    assert.equal(disambig.key, 'vaswani2017attentiona');
    assert.equal(parseBibtexEntries(disambig.content).length, 2);
  });

  it('lookupCitationByDoi resolves via Crossref, falls back to DataCite, and searchCitations supports keyword queries', async () => {
    // 1. Crossref DOI hit
    const crossrefFetch = async (url) => {
      assert.match(url, /api\.crossref\.org\/works\/10\.1038%2Fnature12373/);
      return new Response(
        JSON.stringify({
          message: {
            DOI: '10.1038/nature12373',
            type: 'journal-article',
            title: ['A <i>Sample</i> Nature Paper'],
            author: [{ family: 'Curie', given: 'Marie' }],
            'container-title': ['Nature'],
            published: { 'date-parts': [[2013]] },
            volume: '500',
            page: '10-14',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const res1 = await lookupCitationByDoi('https://doi.org/10.1038/nature12373', {
      fetchFn: crossrefFetch,
    });
    assert.equal(res1.source, 'crossref');
    assert.equal(res1.key, 'curie2013sample');
    assert.equal(res1.title, 'A Sample Nature Paper');
    assert.equal(res1.type, 'article');
    assert.match(res1.bibtex, /pages\s*=\s*\{10--14\}/);

    // 2. Crossref 404 -> DataCite fallback hit
    const dataciteFetch = async (url) => {
      if (url.includes('api.crossref.org')) {
        return new Response('Not Found', { status: 404 });
      }
      assert.match(url, /api\.datacite\.org\/dois\//);
      return new Response(
        JSON.stringify({
          data: {
            attributes: {
              doi: '10.5281/zenodo.12345',
              titles: [{ title: 'Open Dataset Archive' }],
              creators: [{ familyName: 'Noether', givenName: 'Emmy' }],
              publicationYear: 2024,
              publisher: 'Zenodo',
              types: { bibtex: 'misc' },
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const res2 = await lookupCitationByDoi('10.5281/zenodo.12345', { fetchFn: dataciteFetch });
    assert.equal(res2.source, 'datacite');
    assert.equal(res2.key, 'noether2024open');
    assert.equal(res2.year, '2024');

    // 3. Keyword search via searchCitations
    const searchFetch = async (url) => {
      assert.match(url, /api\.crossref\.org\/works\?query=texbook/);
      return new Response(
        JSON.stringify({
          message: {
            items: [
              {
                DOI: '10.1000/texbook',
                type: 'book',
                title: ['The TeXbook'],
                author: [{ family: 'Knuth', given: 'Donald E.' }],
                issued: { 'date-parts': [[1984]] },
                publisher: 'Addison-Wesley',
              },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const searchRes = await searchCitations('texbook', { fetchFn: searchFetch });
    assert.equal(searchRes.mode, 'search');
    assert.equal(searchRes.results.length, 1);
    assert.equal(searchRes.results[0].key, 'knuth1984texbook');
  });
});

// ---------------------------------------------------------------------------
// 10. Pro-Editor Features (E2E Crypto, Comments, Snapshots, SyncTeX, CDN, Intel)
// ---------------------------------------------------------------------------

describe('E2E encryption & collaborative comments (src/crypto.js, src/collaboration.js)', () => {
  it('generates room keys, parses/formats #room!k= hashes, and encrypts/decrypts AES-GCM frames', async () => {
    const key = generateRoomKey();
    assert.ok(key.length >= 40);

    const hash = formatRoomHash('room-sec01', key);
    assert.deepEqual(parseRoomHashWithKey(hash), { roomId: 'room-sec01', key });
    assert.equal(parseRoomIdFromHash(hash), 'room-sec01');

    const aesKey = await deriveAesKey(key);
    const wrongKey = await deriveAesKey('different-passphrase');
    const plain = new TextEncoder().encode('secret latex theorem');
    const cipher = await encryptFrame(aesKey, plain);
    assert.ok(cipher.byteLength > plain.byteLength);

    const decrypted = await decryptFrame(aesKey, cipher);
    assert.deepEqual(Array.from(decrypted), Array.from(plain));
    assert.equal(await decryptFrame(wrongKey, cipher), null);
  });

  it('manages collaborative comments CRUD and resolve toggling via Y.Array', () => {
    const collab = initCollaboration({
      roomId: 'room-comments1',
      isNewRoom: true,
      wsBaseUrl: false,
      enableWebrtc: false,
      enablePersistence: false,
    });

    try {
      const seen = [];
      const unsub = collab.observeComments((items) => seen.push(items.length));
      const c = collab.addComment({ text: 'Check Lemma 2 proof', file: 'main.tex', line: 42 });
      assert.equal(c.text, 'Check Lemma 2 proof');
      assert.equal(c.file, 'main.tex');
      assert.equal(c.line, 42);
      assert.equal(c.resolved, false);
      assert.equal(collab.listComments().length, 1);

      collab.toggleResolveComment(c.id);
      assert.equal(collab.listComments()[0].resolved, true);

      collab.deleteComment(c.id);
      assert.equal(collab.listComments().length, 0);
      assert.ok(seen.length >= 3);
      unsub();
    } finally {
      collab.destroy();
    }
  });
});

describe('Snapshot diff & restore (src/snapshots.js)', () => {
  it('computes line diffs and restores multi-file snapshots cleanly into collab', () => {
    const diff = computeLineDiff('a\nb\nc', 'a\nx\nc\nd');
    assert.ok(diff.some((d) => d.type === 'del' && d.line === 'b'));
    assert.ok(diff.some((d) => d.type === 'add' && d.line === 'x'));
    assert.ok(diff.some((d) => d.type === 'add' && d.line === 'd'));

    const collab = initCollaboration({
      roomId: 'room-snap01',
      isNewRoom: true,
      wsBaseUrl: false,
      enableWebrtc: false,
      enablePersistence: false,
    });
    try {
      collab.setFile('extra.tex', { type: 'text', content: 'will be pruned' });
      const res = restoreSnapshotToCollab(collab, {
        files: {
          'main.tex': { type: 'text', content: '% restored main' },
          'refs.bib': { type: 'text', content: '@book{k, title={K}}' },
        },
      });
      assert.equal(res.fileCount, 2);
      assert.equal(collab.mainText.toString(), '% restored main');
      assert.equal(collab.getFile('refs.bib')?.content, '@book{k, title={K}}');
      assert.equal(collab.getFile('extra.tex'), undefined);
    } finally {
      collab.destroy();
    }
  });
});

describe('SyncTeX parser, Phase 2 TeX CDN resolver & LaTeX intelligence', () => {
  it('parses SyncTeX records for forwardSync and backwardSync', () => {
    const sampleSynctex = `SyncTeX Version:1
Input:1:/project/./main.tex
Input:2:/texlive/texmf-dist/tex/latex/base/article.cls
Input:3:/project/./chapters/ch1.tex
{1
h1,12:100,200:300,10,0
h1,25:100,400:300,10,0
}1
{2
h3,8:100,200:300,10,0
h3,20:100,400:300,10,0
}2`;
    const index = parseSynctex(sampleSynctex);
    assert.equal(forwardSync(index, 'main.tex', 15), 1);
    assert.equal(forwardSync(index, 'chapters/ch1.tex', 12), 2);
    assert.deepEqual(backwardSync(index, 2), { file: 'chapters/ch1.tex', line: 8 });
  });

  it('parses ls-R indexes and resolves dynamic TeX packages via CORS CDN', async () => {
    const lsr = parseLsRIndex('./tex/latex/siunitx:\nsiunitx.sty\n\n./tex/latex/cleveref:\ncleveref.sty\n');
    assert.equal(lsr.get('siunitx.sty'), 'tex/latex/siunitx/siunitx.sty');

    const mockFetch = async (url) => {
      if (url.endsWith('/ls-R')) {
        return new Response('./tex/latex/siunitx:\nsiunitx.sty\n', {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }
      if (url.endsWith('/tex/latex/siunitx/siunitx.sty')) {
        return new Response('\\ProvidesPackage{siunitx}', {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const resolver = createPackageResolver({
      cdnBaseUrl: 'https://cdn.example/texmf/',
      fetchFn: mockFetch,
      indexedDB: null,
    });
    const pkg = await resolver.resolve('siunitx.sty');
    assert.ok(pkg);
    assert.equal(new TextDecoder().decode(pkg.bytes), '\\ProvidesPackage{siunitx}');
    assert.equal(await resolver.resolve('../evil.sty'), null);
  });

  it('extracts outline, labels, prose word counts, booktabs tables, and math symbol groups', () => {
    const doc = `\\documentclass{article}
\\begin{document}
\\section{Introduction}
\\label{sec:intro}
Hello world with \\textbf{bold} text and $x^2 + y^2$. % ignored comment
\\subsection*{Details}
\\begin{equation}\\label{eq:one}
  a + b = c
\\end{equation}
\\end{document}`;

    const outline = parseDocumentOutline(doc, 'main.tex');
    assert.equal(outline.length, 2);
    assert.equal(outline[0].title, 'Introduction');
    assert.equal(outline[0].line, 3);
    assert.equal(outline[1].title, 'Details');

    const labels = extractProjectLabels({ 'ch1.tex': { type: 'text', content: '\\label{fig:plot}' } }, doc);
    assert.deepEqual(
      labels.map((l) => l.label).sort(),
      ['eq:one', 'fig:plot', 'sec:intro']
    );

    const counts = countLatexWords(doc);
    assert.ok(counts.words >= 5 && counts.words <= 10);

    const table = buildBooktabsTableSnippet(2, 3);
    assert.match(table, /\\toprule/);
    assert.match(table, /\\bottomrule/);
    assert.ok(Array.isArray(MATH_SYMBOL_GROUPS) && MATH_SYMBOL_GROUPS.length >= 4);
  });
});

// ---------------------------------------------------------------------------
// 11. P0 Bug Fix Regression Tests (Awareness Dedup, 6 MiB Sync Burst, SW Streaming, Encrypted Recent Rooms)
// ---------------------------------------------------------------------------

describe('P0 bug fix regressions', () => {
  it('ignores cursor-only awareness updates in observePeers/observeConnection while firing on activeFile, name/color, and peer count changes', () => {
    const collab = initCollaboration({
      roomId: 'room-p0aware1',
      isNewRoom: true,
      wsBaseUrl: false,
      enableWebrtc: false,
      enablePersistence: false,
    });

    const peerEvents = [];
    const connEvents = [];
    const unsubPeers = collab.observePeers((peers) => peerEvents.push(peers));
    const unsubConn = collab.observeConnection((status) => connEvents.push(status));

    try {
      // 1. Repeated cursor-only awareness changes (as emitted by y-codemirror.next on every keystroke)
      for (let pos = 0; pos < 10; pos++) {
        collab.awareness.setLocalStateField('cursor', { anchor: pos, head: pos });
      }
      assert.equal(peerEvents.length, 0, 'Cursor-only awareness updates must not trigger observePeers');
      assert.equal(
        connEvents.length,
        0,
        'Cursor-only awareness updates must not trigger observeConnection'
      );

      // 2. Changing activeFile fires observePeers once (and not observeConnection)
      collab.setActiveFile('sections/intro.tex');
      assert.equal(peerEvents.length, 1);
      assert.equal(peerEvents[0].find((p) => p.isLocal)?.activeFile, 'sections/intro.tex');
      assert.equal(connEvents.length, 0);

      // Re-setting the exact same activeFile does not re-fire
      collab.setActiveFile('sections/intro.tex');
      assert.equal(peerEvents.length, 1);

      // 3. Updating local user name/color fires observePeers
      collab.setLocalUser({ name: 'Ada Lovelace', color: '#268bd2' });
      assert.equal(peerEvents.length, 2);
      const updatedLocal = peerEvents[1].find((p) => p.isLocal);
      assert.equal(updatedLocal?.name, 'Ada Lovelace');
      assert.equal(updatedLocal?.color, '#268bd2');
      assert.equal(connEvents.length, 0);

      // 4. Remote peer joining triggers both observePeers and observeConnection (peerCount 1 -> 2)
      const remoteDoc = new Y.Doc();
      const remoteAwareness = new awarenessProtocol.Awareness(remoteDoc);
      try {
        remoteAwareness.setLocalStateField('user', {
          name: 'Emmy Noether',
          initials: 'EN',
          color: '#d33682',
        });
        remoteAwareness.setLocalStateField('activeFile', 'main.tex');
        const joinUpdate = awarenessProtocol.encodeAwarenessUpdate(remoteAwareness, [
          remoteAwareness.clientID,
        ]);
        awarenessProtocol.applyAwarenessUpdate(collab.awareness, joinUpdate, 'remote-test');

        assert.equal(peerEvents.length, 3);
        assert.equal(peerEvents[2].length, 2);
        assert.equal(connEvents.length, 1);
        assert.equal(connEvents[0].peerCount, 2);

        // Remote cursor-only update must NOT fire observePeers or observeConnection
        remoteAwareness.setLocalStateField('cursor', { anchor: 42, head: 50 });
        const cursorUpdate = awarenessProtocol.encodeAwarenessUpdate(remoteAwareness, [
          remoteAwareness.clientID,
        ]);
        awarenessProtocol.applyAwarenessUpdate(collab.awareness, cursorUpdate, 'remote-test');

        assert.equal(peerEvents.length, 3);
        assert.equal(connEvents.length, 1);
      } finally {
        remoteAwareness.destroy();
        remoteDoc.destroy();
      }
    } finally {
      unsubPeers();
      unsubConn();
      collab.destroy();
    }
  });

  it('allows a full 6 MiB initial SyncStep2 chunked burst through CollabRoom rate limits', () => {
    assert.equal(MAX_WS_BYTES_PER_SECOND, 10 * 1024 * 1024);

    function makeServerSock() {
      let attachment = null;
      return {
        sent: [],
        closed: false,
        closeCode: null,
        closeReason: null,
        send(data) {
          this.sent.push(new Uint8Array(data));
        },
        close(code, reason) {
          this.closed = true;
          this.closeCode = code;
          this.closeReason = reason;
        },
        serializeAttachment(val) {
          attachment = structuredClone(val);
        },
        deserializeAttachment() {
          return attachment ? structuredClone(attachment) : null;
        },
      };
    }

    const wsSender = makeServerSock();
    const wsReceiver = makeServerSock();
    const ctx = {
      sockets: [wsSender, wsReceiver],
      getWebSockets() {
        return this.sockets;
      },
      acceptWebSocket(ws) {
        this.sockets.push(ws);
      },
    };
    const room = new CollabRoom(ctx, {});

    // Simulate CloudflareWsProvider._sendRaw chunking a 6 MiB (MAX_ROOM_TOTAL_BYTES) payload
    const chunkPayloadBytes = WS_MAX_FRAME_BYTES - 9;
    const totalPayloadBytes = MAX_ROOM_TOTAL_BYTES; // 6 MiB
    const totalChunks = Math.ceil(totalPayloadBytes / chunkPayloadBytes);
    assert.ok(totalChunks >= 12 && totalChunks <= MAX_WS_MESSAGES_PER_SECOND);

    for (let idx = 0; idx < totalChunks; idx++) {
      const start = idx * chunkPayloadBytes;
      const end = Math.min(start + chunkPayloadBytes, totalPayloadBytes);
      const frame = new Uint8Array(9 + (end - start));
      const view = new DataView(frame.buffer);
      frame[0] = WS_MSG_CHUNK;
      view.setUint32(1, 0x00abcdef, false);
      view.setUint16(5, idx, false);
      view.setUint16(7, totalChunks, false);
      room.webSocketMessage(wsSender, frame);
    }

    assert.equal(wsSender.closed, false, '6 MiB sync burst must not trip 1008 rate limit');
    assert.equal(wsSender.closeCode, null);
    assert.equal(wsReceiver.sent.length, totalChunks, 'All 6 MiB chunks must be relayed intact');
  });

  it('streams /wasm/* responses immediately in public/sw.js and caches the full body on completion', async () => {
    const swSource = fs.readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
    const listeners = new Map();
    const cacheStore = new Map();
    const waitUntilPromises = [];

    const mockCache = {
      async match(key) {
        return cacheStore.get(key) || undefined;
      },
      async put(key, res) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        cacheStore.set(key, { status: res.status, headers: res.headers, bytes });
      },
      async delete(key) {
        cacheStore.delete(key);
      },
    };

    const chunk1 = new Uint8Array([1, 2, 3, 4]);
    const chunk2 = new Uint8Array([5, 6, 7, 8, 9]);
    let releaseSecondChunk;
    const secondChunkGate = new Promise((resolve) => {
      releaseSecondChunk = resolve;
    });

    const sandbox = {
      self: {
        location: { origin: 'https://app.example' },
        addEventListener(type, fn) {
          listeners.set(type, fn);
        },
        skipWaiting: async () => {},
        clients: { claim: async () => {} },
      },
      caches: {
        async open() {
          return mockCache;
        },
        async keys() {
          return [];
        },
      },
      fetch: async () => {
        const stream = new ReadableStream({
          async start(controller) {
            controller.enqueue(chunk1);
            await secondChunkGate;
            controller.enqueue(chunk2);
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            'content-type': 'application/wasm',
            'content-length': String(chunk1.byteLength + chunk2.byteLength),
            'access-control-allow-origin': '*',
          },
        });
      },
      Request,
      Response,
      Headers,
      ReadableStream,
      Blob,
      URL,
      Uint8Array,
      Promise,
    };

    vm.runInNewContext(swSource, sandbox, { filename: 'public/sw.js' });
    const fetchHandler = listeners.get('fetch');
    assert.equal(typeof fetchHandler, 'function');

    let respondedPromise = null;
    fetchHandler({
      request: new Request('https://app.example/wasm/busytex.wasm'),
      respondWith(p) {
        respondedPromise = p;
      },
      waitUntil(p) {
        waitUntilPromises.push(p);
      },
    });

    // Response must resolve immediately BEFORE the second network chunk arrives
    const streamedRes = await respondedPromise;
    assert.equal(streamedRes.status, 200);
    assert.equal(streamedRes.headers.get('content-type'), 'application/wasm');
    assert.equal(streamedRes.headers.get('access-control-allow-origin'), '*');
    assert.equal(streamedRes.headers.get('content-length'), '9');

    const reader = streamedRes.body.getReader();
    const firstRead = await reader.read();
    assert.equal(firstRead.done, false);
    assert.deepEqual(Array.from(firstRead.value), [1, 2, 3, 4]);
    assert.equal(
      cacheStore.has('https://app.example/wasm/busytex.wasm'),
      false,
      'Must not write incomplete response to CacheStorage mid-stream'
    );

    // Release remaining chunk and verify full stream + CacheStorage write
    releaseSecondChunk();
    const secondRead = await reader.read();
    assert.equal(secondRead.done, false);
    assert.deepEqual(Array.from(secondRead.value), [5, 6, 7, 8, 9]);
    const finalRead = await reader.read();
    assert.equal(finalRead.done, true);

    await Promise.all(waitUntilPromises);
    const cached = cacheStore.get('https://app.example/wasm/busytex.wasm');
    assert.ok(cached, 'Expected complete WASM response to be written to CacheStorage');
    assert.deepEqual(Array.from(cached.bytes), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.equal(cached.headers.get('content-length'), '9');
    assert.equal(cached.headers.get('access-control-allow-origin'), '*');
  });

  it('stores encrypted flag in recent rooms without persisting keys and validates inline key/link input', () => {
    const serialized = serializeRecentRooms([
      {
        roomId: 'room-secret01',
        lastVisited: 1700000000000,
        encrypted: true,
        key: 'SHOULD_NEVER_BE_STORED',
        encryptionKey: 'ALSO_STRIPPED',
      },
      {
        roomId: 'room-plain001',
        lastVisited: 1700000000001,
        encrypted: false,
      },
    ]);

    assert.equal(serialized.includes('SHOULD_NEVER_BE_STORED'), false);
    assert.equal(serialized.includes('ALSO_STRIPPED'), false);

    const parsed = parseRecentRooms(serialized);
    assert.deepEqual(parsed, [
      { roomId: 'room-secret01', lastVisited: 1700000000000, encrypted: true },
      { roomId: 'room-plain001', lastVisited: 1700000000001, encrypted: false },
    ]);

    // Legacy entries without `encrypted` default to false
    const legacy = parseRecentRooms(JSON.stringify([{ roomId: 'room-old00001', lastVisited: 123 }]));
    assert.deepEqual(legacy, [{ roomId: 'room-old00001', lastVisited: 123, encrypted: false }]);

    // Inline key / passphrase / full #room!k=... resolution
    assert.deepEqual(resolveEncryptedRoomKeyInput('room-secret01', 'my-passphrase'), {
      ok: true,
      roomId: 'room-secret01',
      key: 'my-passphrase',
    });
    assert.deepEqual(
      resolveEncryptedRoomKeyInput(
        'room-secret01',
        'https://web-latex.example/#room-secret01!k=AbCdEf123456'
      ),
      {
        ok: true,
        roomId: 'room-secret01',
        key: 'AbCdEf123456',
      }
    );
    assert.deepEqual(
      resolveEncryptedRoomKeyInput('room-secret01', '#room-secret01!k=XyZ987'),
      {
        ok: true,
        roomId: 'room-secret01',
        key: 'XyZ987',
      }
    );

    // Reject empty input, mismatched room links, and links missing !k=...
    assert.equal(resolveEncryptedRoomKeyInput('room-secret01', '   ').ok, false);
    const mismatch = resolveEncryptedRoomKeyInput(
      'room-secret01',
      'https://web-latex.example/#room-other99!k=Key123'
    );
    assert.equal(mismatch.ok, false);
    assert.match(mismatch.error, /room-other99/);

    const missingKeyLink = resolveEncryptedRoomKeyInput(
      'room-secret01',
      'https://web-latex.example/#room-secret01'
    );
    assert.equal(missingKeyLink.ok, false);
    assert.match(missingKeyLink.error, /!k=/);
  });
});

// ---------------------------------------------------------------------------
// 12. P1 Security, Data Integrity & Storage Hardening
// ---------------------------------------------------------------------------

describe('P1 security, data integrity & storage hardening', () => {
  function createSimpleMockIdb() {
    const dbs = new Map();
    return {
      _dbs: dbs,
      open(dbName) {
        const req = {
          result: null,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        queueMicrotask(() => {
          if (!dbs.has(dbName)) dbs.set(dbName, new Map());
          const stores = dbs.get(dbName);
          req.result = {
            objectStoreNames: { contains: (n) => stores.has(n) },
            createObjectStore(n) {
              if (!stores.has(n)) stores.set(n, new Map());
              return {};
            },
            transaction(storeName) {
              const map = stores.get(storeName);
              const tx = { error: null, oncomplete: null, onerror: null, onabort: null };
              tx.objectStore = () => ({
                get(key) {
                  const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    r.result = map.has(key) ? structuredClone(map.get(key)) : undefined;
                    r.onsuccess?.({ target: r });
                    tx.oncomplete?.({ target: tx });
                  });
                  return r;
                },
                put(val, key) {
                  const r = { result: key, error: null, onsuccess: null, onerror: null };
                  map.set(key, structuredClone(val));
                  queueMicrotask(() => {
                    r.onsuccess?.({ target: r });
                    tx.oncomplete?.({ target: tx });
                  });
                  return r;
                },
                delete(key) {
                  const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                  map.delete(key);
                  queueMicrotask(() => {
                    r.onsuccess?.({ target: r });
                    tx.oncomplete?.({ target: tx });
                  });
                  return r;
                },
                getAllKeys() {
                  const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    r.result = Array.from(map.keys());
                    r.onsuccess?.({ target: r });
                    tx.oncomplete?.({ target: tx });
                  });
                  return r;
                },
                clear() {
                  const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                  map.clear();
                  queueMicrotask(() => {
                    r.onsuccess?.({ target: r });
                    tx.oncomplete?.({ target: tx });
                  });
                  return r;
                },
              });
              return tx;
            },
            close() {},
          };
          req.onupgradeneeded?.({ target: req });
          req.onsuccess?.({ target: req });
        });
        return req;
      },
    };
  }

  it('derives room-scoped PBKDF2 v2 keys distinct per room while keeping legacy v1 compatibility', async () => {
    const passphrase = 'shared-human-passphrase';
    const keyRoomA1 = await deriveAesKey(passphrase, 'room-alpha1');
    const keyRoomA2 = await deriveAesKey(passphrase, 'room-alpha1');
    const keyRoomB = await deriveAesKey(passphrase, 'room-beta02');
    const keyLegacy = await deriveAesKey(passphrase);

    const plain = new TextEncoder().encode('\\section{Encrypted Proof}');
    const cipherA = await encryptFrame(keyRoomA1, plain);

    // Same passphrase + same roomId decrypts cleanly
    const decSameRoom = await decryptFrame(keyRoomA2, cipherA);
    assert.deepEqual(Array.from(decSameRoom), Array.from(plain));

    // Same passphrase in a different room or legacy unscoped key MUST NOT decrypt
    assert.equal(await decryptFrame(keyRoomB, cipherA), null);
    assert.equal(await decryptFrame(keyLegacy, cipherA), null);

    // Raw 256-bit generated keys remain compatible across callers
    const rawSecret = generateRoomKey();
    const rawKey1 = await deriveAesKey(rawSecret, 'room-alpha1');
    const rawKey2 = await deriveAesKey(rawSecret);
    const cipherRaw = await encryptFrame(rawKey1, plain);
    assert.deepEqual(Array.from(await decryptFrame(rawKey2, cipherRaw)), Array.from(plain));
  });

  it('clearRoomSnapshots and clearAllRoomSnapshots remove IndexedDB snapshots cleanly', async () => {
    const mockIdb = createSimpleMockIdb();

    await saveRoomSnapshot(
      'room-snap-a',
      { 'main.tex': { type: 'text', content: 'Doc A' } },
      { label: 'v1', indexedDB: mockIdb }
    );
    await saveRoomSnapshot(
      'room-snap-b',
      { 'main.tex': { type: 'text', content: 'Doc B' } },
      { label: 'v1', indexedDB: mockIdb }
    );

    assert.equal((await listRoomSnapshots('room-snap-a', { indexedDB: mockIdb })).length, 1);
    assert.equal((await listRoomSnapshots('room-snap-b', { indexedDB: mockIdb })).length, 1);

    assert.equal(await clearRoomSnapshots('room-snap-a', { indexedDB: mockIdb }), true);
    assert.equal((await listRoomSnapshots('room-snap-a', { indexedDB: mockIdb })).length, 0);
    assert.equal((await listRoomSnapshots('room-snap-b', { indexedDB: mockIdb })).length, 1);

    assert.equal(await clearAllRoomSnapshots({ indexedDB: mockIdb }), true);
    assert.equal((await listRoomSnapshots('room-snap-b', { indexedDB: mockIdb })).length, 0);
    assert.equal(await clearAllRoomSnapshots({ indexedDB: null }), false);
  });

  it('stores comments as Y.Map so concurrent toggleResolveComment never duplicates and supports legacy plain objects', () => {
    const peerA = initCollaboration({
      roomId: 'room-crdt-c1',
      isNewRoom: true,
      wsBaseUrl: false,
      enableWebrtc: false,
      enablePersistence: false,
    });
    const peerB = initCollaboration({
      roomId: 'room-crdt-c1',
      isNewRoom: false,
      wsBaseUrl: false,
      enableWebrtc: false,
      enablePersistence: false,
    });

    try {
      const added = peerA.addComment({ text: 'Verify Theorem 3', file: 'main.tex', line: 12 });
      assert.ok(peerA.commentsArray.get(0) instanceof Y.Map);

      // Sync initial state from A -> B
      Y.applyUpdate(peerB.ydoc, Y.encodeStateAsUpdate(peerA.ydoc));
      assert.equal(peerB.listComments().length, 1);
      assert.equal(peerB.listComments()[0].id, added.id);

      // Concurrent offline resolve on both A and B
      let bObservedCount = 0;
      const unsubB = peerB.observeComments(() => {
        bObservedCount += 1;
      });
      peerA.toggleResolveComment(added.id);
      peerB.toggleResolveComment(added.id);
      assert.equal(bObservedCount, 1);

      // Merge both ways: must converge to a SINGLE resolved comment with ZERO duplication
      const updA = Y.encodeStateAsUpdate(peerA.ydoc);
      const updB = Y.encodeStateAsUpdate(peerB.ydoc);
      Y.applyUpdate(peerB.ydoc, updA);
      Y.applyUpdate(peerA.ydoc, updB);

      const listA = peerA.listComments();
      const listB = peerB.listComments();
      assert.equal(listA.length, 1);
      assert.equal(listB.length, 1);
      assert.equal(listA[0].id, added.id);
      assert.equal(listA[0].resolved, true);
      assert.equal(listB[0].resolved, true);
      unsubB();

      // Legacy plain-object comment backwards compatibility
      peerA.commentsArray.push([
        {
          id: 'c-legacy-01',
          text: 'Legacy plain object comment',
          file: 'refs.bib',
          line: 4,
          author: 'Euler',
          initials: 'EU',
          color: '#268bd2',
          createdAt: 1700000000000,
          resolved: false,
        },
      ]);
      assert.equal(peerA.listComments().length, 2);
      const toggledLegacy = peerA.toggleResolveComment('c-legacy-01');
      assert.equal(toggledLegacy?.resolved, true);
      assert.equal(peerA.deleteComment('c-legacy-01'), true);
      assert.equal(peerA.listComments().length, 1);
    } finally {
      peerA.destroy();
      peerB.destroy();
    }
  });

  it('computeSnapshotSignature incorporates auxiliary text and binary files for auto-save dedup', () => {
    const base = {
      'main.tex': { type: 'text', content: '\\documentclass{article}' },
      'refs.bib': { type: 'text', content: '@book{a, title={Alpha}}' },
      'fig.png': { type: 'binary', content: new Uint8Array([1, 2, 3, 4]) },
    };
    const same = {
      'main.tex': { type: 'text', content: '\\documentclass{article}' },
      'refs.bib': { type: 'text', content: '@book{a, title={Alpha}}' },
      'fig.png': { type: 'binary', content: new Uint8Array([1, 2, 3, 4]) },
    };
    const auxEdited = {
      ...base,
      'refs.bib': { type: 'text', content: '@book{a, title={Beta}}' },
    };
    const binEdited = {
      ...base,
      'fig.png': { type: 'binary', content: new Uint8Array([1, 2, 3, 9]) },
    };

    const sigBase = computeSnapshotSignature('room-sig1', base);
    assert.equal(sigBase, computeSnapshotSignature('room-sig1', same));
    assert.notEqual(sigBase, computeSnapshotSignature('room-sig1', auxEdited));
    assert.notEqual(sigBase, computeSnapshotSignature('room-sig1', binEdited));
  });

  it('scopes TeX CDN package cache keys by CDN URL, returns clean stats, and sends CLEAR_PKG_CACHE to worker', async () => {
    const mockIdb = createSimpleMockIdb();

    const makeMockFetch = (tag) => async (url) => {
      if (url.endsWith('/ls-R')) {
        return new Response('./tex/latex/siunitx:\nsiunitx.sty\n', {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }
      if (url.endsWith('/tex/latex/siunitx/siunitx.sty')) {
        return new Response(`\\ProvidesPackage{siunitx}[${tag}]`, {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const resolverA = createPackageResolver({
      cdnBaseUrl: 'https://cdn-a.example/texmf/',
      fetchFn: makeMockFetch('CDN-A'),
      indexedDB: mockIdb,
    });
    const resolverB = createPackageResolver({
      cdnBaseUrl: 'http://[::1]:8080/texmf/',
      fetchFn: makeMockFetch('CDN-B'),
      indexedDB: mockIdb,
    });

    const firstA = await resolverA.resolve('siunitx.sty');
    assert.equal(firstA?.cached, false);
    assert.equal(new TextDecoder().decode(firstA.bytes), '\\ProvidesPackage{siunitx}[CDN-A]');

    // Switching CDN must NOT return CDN-A's cached bytes
    const firstB = await resolverB.resolve('siunitx.sty');
    assert.equal(firstB?.cached, false);
    assert.equal(new TextDecoder().decode(firstB.bytes), '\\ProvidesPackage{siunitx}[CDN-B]');

    // Re-resolving from CDN-A hits CDN-A's scoped cache
    const cachedA = await resolverA.resolve('siunitx.sty');
    assert.equal(cachedA?.cached, true);
    assert.equal(new TextDecoder().decode(cachedA.bytes), '\\ProvidesPackage{siunitx}[CDN-A]');

    // Stats return clean package names without CDN URL prefixes
    const stats = await getPackageCacheStats({ indexedDB: mockIdb });
    assert.deepEqual(stats, { count: 1, packages: ['siunitx.sty'] });

    assert.equal(await clearPackageCache({ indexedDB: mockIdb }), true);
    assert.deepEqual(await getPackageCacheStats({ indexedDB: mockIdb }), { count: 0, packages: [] });

    // CompilerBridge clearPackageCache posts CLEAR_PKG_CACHE when worker is active
    const OrigWorker = globalThis.Worker;
    const posted = [];
    try {
      globalThis.Worker = class PkgCacheMockWorker {
        addEventListener() {}
        postMessage(msg) {
          posted.push(msg);
        }
        terminate() {}
      };
      const bridge = createCompilerBridge({ wasmBaseUrl: './wasm/' });
      assert.equal(bridge.clearPackageCache(), false); // No worker spawned yet
      bridge.init().catch(() => {});
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(bridge.clearPackageCache(), true);
      assert.ok(posted.some((m) => m && m.type === 'CLEAR_PKG_CACHE'));
      bridge.destroy();
    } finally {
      if (OrigWorker === undefined) {
        delete globalThis.Worker;
      } else {
        globalThis.Worker = OrigWorker;
      }
    }
  });

  it('attaches Content-Security-Policy header in Worker and public/_headers and halts reconnect on WS 4029', async () => {
    const env = {
      COLLAB_ROOM: { idFromName: () => 'id', get: () => ({ fetch: async () => new Response('ok') }) },
      ASSETS: { fetch: async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) },
    };

    const res = await workerEntrypoint.fetch(new Request('https://app.example/'), env);
    const csp = res.headers.get('Content-Security-Policy');
    assert.equal(csp, CONTENT_SECURITY_POLICY);
    assert.equal(SECURITY_HEADERS['Content-Security-Policy'], CONTENT_SECURITY_POLICY);
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /'wasm-unsafe-eval'/);
    assert.match(csp, /worker-src 'self' blob:/);
    assert.match(csp, /frame-src 'self' blob:/);
    assert.match(csp, /connect-src 'self' ws: wss: https:/);
    assert.match(csp, /img-src 'self' data: blob:/);

    const headersFile = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
    assert.ok(
      headersFile.includes(`Content-Security-Policy: ${CONTENT_SECURITY_POLICY}`),
      'public/_headers must include matching Content-Security-Policy'
    );

    // CloudflareWsProvider treats 4029 (room full) as fatal and stops reconnecting
    const doc = new Y.Doc();
    let sock = null;
    const errors = [];
    class RoomFullMockWS {
      constructor(url) {
        this.url = url;
        this.readyState = 1;
        this._listeners = new Map();
        sock = this;
      }
      addEventListener(type, fn) {
        if (!this._listeners.has(type)) this._listeners.set(type, new Set());
        this._listeners.get(type).add(fn);
      }
      send() {}
      close() {
        this.readyState = 3;
      }
      emit(type, ev = {}) {
        for (const fn of this._listeners.get(type) || []) fn(ev);
      }
    }

    const provider = new CloudflareWsProvider('wss://example.test/ws/room-full01', doc, {
      WebSocket: RoomFullMockWS,
    });
    provider.on('error', (err) => errors.push(err));

    try {
      sock.emit('close', { code: 4029, reason: 'Room is full (max 32 peers)' });
      assert.equal(provider._reconnectTimer, null);
      assert.ok(
        errors.some(
          (e) => e.code === '4029' && e.fatal === true && /Room is full/i.test(e.message)
        )
      );
    } finally {
      provider.destroy();
      doc.destroy();
    }
  });
});

describe('P3 shared utilities, extracted modules & UI helpers', () => {
  it('syncYTextContent applies minimal prefix/suffix diffs on Y.Text without rewriting unchanged regions', () => {
    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('doc');
    ydoc.transact(() => {
      ytext.insert(0, 'alpha beta gamma');
    });

    // Identical content is a no-op
    let deltaCount = 0;
    ytext.observe(() => {
      deltaCount += 1;
    });
    assert.equal(syncYTextContent(ytext, 'alpha beta gamma'), false);
    assert.equal(deltaCount, 0);

    // Middle-only replacement preserves prefix & suffix
    let lastDelta = null;
    ytext.observe((ev) => {
      lastDelta = ev.delta;
    });
    ydoc.transact(() => {
      assert.equal(syncYTextContent(ytext, 'alpha DELTA gamma'), true);
    });
    assert.equal(ytext.toString(), 'alpha DELTA gamma');
    assert.deepEqual(lastDelta, [{ retain: 6 }, { delete: 4 }, { insert: 'DELTA' }]);

    // Empty string clears cleanly; non-empty inserts from empty
    ydoc.transact(() => {
      assert.equal(syncYTextContent(ytext, ''), true);
    });
    assert.equal(ytext.toString(), '');
    ydoc.transact(() => {
      assert.equal(syncYTextContent(ytext, 'fresh'), true);
    });
    assert.equal(ytext.toString(), 'fresh');

    ydoc.destroy();
  });

  it('idb-utils handles CRUD, clear, getAllKeys, openKeyCursor fallback, and null factory cleanly', async () => {
    assert.equal(resolveIdbFactory(null), null);
    closeDbQuietly(null);
    closeDbQuietly({
      close() {
        throw new Error('close failure ignored');
      },
    });

    const store = new Map();
    let enableGetAllKeys = true;
    const mockFactory = {
      open(_dbName) {
        const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
        queueMicrotask(() => {
          const stores = new Set();
          const db = {
            objectStoreNames: { contains: (n) => stores.has(n) },
            createObjectStore: (n) => stores.add(n),
            close() {},
            transaction(_storeName) {
              const tx = {
                error: null,
                oncomplete: null,
                onerror: null,
                onabort: null,
                objectStore() {
                  const obj = {
                    get(key) {
                      const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                      queueMicrotask(() => {
                        r.result = store.get(key);
                        r.onsuccess?.();
                      });
                      return r;
                    },
                    put(value, key) {
                      store.set(key, value);
                      queueMicrotask(() => tx.oncomplete?.());
                      return {};
                    },
                    delete(key) {
                      store.delete(key);
                      queueMicrotask(() => tx.oncomplete?.());
                      return {};
                    },
                    clear() {
                      store.clear();
                      queueMicrotask(() => tx.oncomplete?.());
                      return {};
                    },
                    openKeyCursor() {
                      const keys = Array.from(store.keys());
                      let idx = 0;
                      const r = { result: null, error: null, onsuccess: null, onerror: null };
                      const step = () => {
                        queueMicrotask(() => {
                          if (idx < keys.length) {
                            const key = keys[idx++];
                            r.result = { key, continue: step };
                          } else {
                            r.result = null;
                          }
                          r.onsuccess?.();
                        });
                      };
                      step();
                      return r;
                    },
                  };
                  if (enableGetAllKeys) {
                    obj.getAllKeys = () => {
                      const r = { result: null, error: null, onsuccess: null, onerror: null };
                      queueMicrotask(() => {
                        r.result = Array.from(store.keys());
                        r.onsuccess?.();
                      });
                      return r;
                    };
                  }
                  return obj;
                },
              };
              return tx;
            },
          };
          req.result = db;
          req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      },
    };

    assert.equal(resolveIdbFactory(mockFactory), mockFactory);
    const db = await openIdbDatabase(mockFactory, 'unit-db', 'items');
    await idbPut(db, 'items', 'a', { n: 1 });
    await idbPut(db, 'items', 'b', { n: 2 });
    assert.deepEqual(await idbGet(db, 'items', 'a'), { n: 1 });
    assert.deepEqual(await idbGetAllKeys(db, 'items'), ['a', 'b']);

    // Verify cursor fallback when getAllKeys is unavailable
    enableGetAllKeys = false;
    assert.deepEqual(await idbGetAllKeys(db, 'items'), ['a', 'b']);

    await idbDelete(db, 'items', 'a');
    assert.equal(await idbGet(db, 'items', 'a'), undefined);
    await idbClear(db, 'items');
    assert.deepEqual(await idbGetAllKeys(db, 'items'), []);
    closeDbQuietly(db);
  });

  it('extracted ws-provider.js and log-parser.js match re-exports in collaboration.js and worker.js', () => {
    assert.equal(CloudflareWsProvider, DirectCloudflareWsProvider);
    assert.equal(WS_MSG_SYNC, DIRECT_WS_MSG_SYNC);
    assert.equal(
      directBuildWsRoomUrl('wss://example.workers.dev/', 'room-abc12345'),
      'wss://example.workers.dev/ws/room-abc12345'
    );
    assert.equal(parseLatexLog, directParseLatexLog);
    assert.equal(classifyCompileError, directClassifyCompileError);
    assert.equal(
      directClassifyCompileError({
        diagnostics: [{ severity: 'error', message: '!pdfTeX error: cannot open Type 1 font file' }],
        missingPackages: [],
        logText: '',
        stderr: '',
      }),
      'SYSTEM_WASM'
    );
  });

  it('ui/utils.js deduplicated formatRelativeTime and groupRemotePeersByFile work cleanly', () => {
    const now = Date.now();
    assert.equal(formatRelativeTime(NaN), '');
    assert.equal(formatRelativeTime(now - 5_000), 'just now');
    assert.equal(formatRelativeTime(now - 5 * 60_000), '5m ago');
    assert.equal(formatRelativeTime(now - 3 * 3600_000), '3h ago');
    assert.equal(formatRelativeTime(now - 2 * 86400_000), '2d ago');

    const grouped = groupRemotePeersByFile([
      { name: 'Local', color: '#268bd2', isLocal: true, activeFile: 'main.tex' },
      { name: 'Noether', color: '#cb4b16', isLocal: false, activeFile: 'main.tex' },
      { name: 'Euler', color: '#859900', isLocal: false, activeFile: 'main.tex' },
      { name: 'Gauss', color: '#d33682', isLocal: false, activeFile: 'refs.bib' },
      { name: 'Idle', color: '#6c71c4', isLocal: false, activeFile: '' },
    ]);
    assert.equal(grouped.size, 2);
    assert.deepEqual(
      grouped.get('main.tex').map((p) => p.name),
      ['Noether', 'Euler']
    );
    assert.deepEqual(
      grouped.get('refs.bib').map((p) => p.name),
      ['Gauss']
    );
  });

  it('createLatexProjectCompletions memoizes \\cite and \\ref caches and invalidates on Yjs edits', () => {
    const collab = initCollaboration({
      roomId: 'room-p3comp1',
      wsBaseUrl: false,
      enableWebrtc: false,
      indexedDB: null,
    });

    try {
      collab.ydoc.transact(() => {
        syncYTextContent(
          collab.mainText,
          '\\section{Intro}\\label{sec:intro}\nSee \\cite{kn} and \\ref{sec:}'
        );
      });
      collab.setFile('refs.bib', {
        type: 'text',
        content: '@book{knuth1984, author={Donald Knuth}, title={The TeXbook}, year={1984}}\n',
      });

      const session = { collab };
      const complete = createLatexProjectCompletions(() => session);

      const makeCtx = (lineText) => ({
        pos: lineText.length,
        state: {
          doc: {
            lineAt: () => ({ from: 0, to: lineText.length, text: lineText }),
          },
        },
      });

      const cite1 = complete(makeCtx('See \\cite{kn'));
      assert.ok(cite1 && cite1.options.some((o) => o.label === 'knuth1984'));
      const cite2 = complete(makeCtx('See \\cite{knu'));
      assert.equal(cite2.options, cite1.options, '\\cite options should reuse memoized array');

      const ref1 = complete(makeCtx('See \\ref{sec:'));
      assert.ok(ref1 && ref1.options.some((o) => o.label === 'sec:intro'));

      // Editing main.tex invalidates \ref cache but keeps \cite cache warm
      collab.ydoc.transact(() => {
        collab.mainText.insert(collab.mainText.length, '\n\\label{eq:euler}');
      });
      const cite3 = complete(makeCtx('See \\cite{kn'));
      assert.equal(cite3.options, cite1.options, 'main.tex edit must not invalidate .bib cache');
      const ref2 = complete(makeCtx('See \\ref{eq:'));
      assert.ok(ref2 && ref2.options.some((o) => o.label === 'eq:euler'));

      // Editing refs.bib invalidates \cite cache
      collab.setFile('refs.bib', {
        type: 'text',
        content:
          '@book{knuth1984, author={Donald Knuth}, title={The TeXbook}, year={1984}}\n' +
          '@article{noether1918, author={Emmy Noether}, title={Invariante Variationsprobleme}, year={1918}}\n',
      });
      const cite4 = complete(makeCtx('See \\cite{no'));
      assert.notEqual(cite4.options, cite1.options);
      assert.ok(cite4.options.some((o) => o.label === 'noether1918'));
    } finally {
      collab.destroy();
    }
  });

  it('showConfirmModal resolves cleanly without DOM and handles confirm, checkbox, and Escape under a mock DOM', async () => {
    // Graceful fallback in non-DOM Node environments
    const fallback = await showConfirmModal({
      title: 'Test',
      message: 'Proceed?',
      checkboxLabel: 'Extra',
      checkboxChecked: true,
    });
    assert.deepEqual(fallback, { confirmed: true, checked: true });

    // Lightweight mock DOM to exercise confirm, checkbox state, and Escape cancel
    const origDocument = globalThis.document;
    const origHTMLElement = globalThis.HTMLElement;
    try {
      class MockEl {
        constructor(tag = 'div') {
          this.tagName = tag.toUpperCase();
          this.id = '';
          this.className = '';
          this.textContent = '';
          this.hidden = false;
          this.checked = false;
          this.children = [];
          this.attributes = new Map();
          this._listeners = new Map();
          this._classes = new Set();
          this.classList = {
            toggle: (cls, force) => {
              if (force === undefined) {
                if (this._classes.has(cls)) this._classes.delete(cls);
                else this._classes.add(cls);
              } else if (force) this._classes.add(cls);
              else this._classes.delete(cls);
            },
            contains: (cls) => this._classes.has(cls),
          };
        }
        setAttribute(k, v) {
          this.attributes.set(k, String(v));
        }
        hasAttribute(k) {
          return this.attributes.has(k);
        }
        append(...nodes) {
          for (const n of nodes) this.appendChild(n);
        }
        appendChild(node) {
          this.children.push(node);
          if (node.id) byId.set(node.id, node);
          return node;
        }
        querySelector(sel) {
          const cls = sel.startsWith('.') ? sel.slice(1) : sel;
          const walk = (el) => {
            if (el.className.split(/\s+/).includes(cls)) return el;
            for (const c of el.children) {
              const found = walk(c);
              if (found) return found;
            }
            return null;
          };
          return walk(this);
        }
        contains(target) {
          if (this === target) return true;
          return this.children.some((c) => c.contains(target));
        }
        addEventListener(type, fn) {
          if (!this._listeners.has(type)) this._listeners.set(type, new Set());
          this._listeners.get(type).add(fn);
        }
        removeEventListener(type, fn) {
          this._listeners.get(type)?.delete(fn);
        }
        dispatch(type, ev = {}) {
          for (const fn of Array.from(this._listeners.get(type) || [])) {
            fn({ target: this, preventDefault() {}, stopPropagation() {}, ...ev });
          }
        }
        focus() {
          mockDoc.activeElement = this;
        }
      }

      const byId = new Map();
      const docListeners = new Map();
      const body = new MockEl('body');
      const mockDoc = {
        body,
        activeElement: null,
        createElement: (tag) => new MockEl(tag),
        getElementById: (id) => {
          if (byId.has(id)) return byId.get(id);
          const walk = (el) => {
            if (el.id === id) return el;
            for (const c of el.children) {
              const found = walk(c);
              if (found) return found;
            }
            return null;
          };
          return walk(body);
        },
        addEventListener(type, fn) {
          if (!docListeners.has(type)) docListeners.set(type, new Set());
          docListeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
          docListeners.get(type)?.delete(fn);
        },
        dispatchKey(key) {
          for (const fn of Array.from(docListeners.get('keydown') || [])) {
            fn({ key, preventDefault() {}, stopPropagation() {} });
          }
        },
      };

      globalThis.HTMLElement = MockEl;
      globalThis.document = mockDoc;

      // 1. Confirm with checkbox toggled on
      const p1 = showConfirmModal({
        title: 'Apply Template',
        message: 'Replace main.tex?',
        confirmLabel: 'Apply',
        checkboxLabel: 'Remove existing auxiliary files',
        checkboxChecked: false,
      });
      const checkbox = mockDoc.getElementById('confirm-modal-checkbox');
      const okBtn = mockDoc.getElementById('btn-confirm-modal-ok');
      assert.equal(mockDoc.getElementById('confirm-modal').hidden, false);
      checkbox.checked = true;
      okBtn.dispatch('click');
      assert.deepEqual(await p1, { confirmed: true, checked: true });
      assert.equal(mockDoc.getElementById('confirm-modal').hidden, true);

      // 2. Escape cancels and forces checked: false
      const p2 = showConfirmModal({
        title: 'Delete',
        message: 'Remove file?',
        danger: true,
        checkboxLabel: 'Also purge',
        checkboxChecked: true,
      });
      mockDoc.dispatchKey('Escape');
      assert.deepEqual(await p2, { confirmed: false, checked: false });
      assert.equal(mockDoc.getElementById('confirm-modal').hidden, true);
    } finally {
      if (origDocument === undefined) delete globalThis.document;
      else globalThis.document = origDocument;
      if (origHTMLElement === undefined) delete globalThis.HTMLElement;
      else globalThis.HTMLElement = origHTMLElement;
    }
  });
});

// ---------------------------------------------------------------------------
// Landing UX, Default-ON E2E & Interactive LaTeX Preview Regressions
// ---------------------------------------------------------------------------

describe('Landing UX, default-on E2E & interactive preview verification', () => {
  it('keeps #fp-e2e-passphrase-wrap visible and toggles .is-muted + disabled/aria-disabled without layout shift', () => {
    const createMockNode = (initial = {}) => {
      const listeners = new Map();
      const attrs = new Map();
      const classes = new Set();
      return {
        hidden: false,
        disabled: false,
        checked: false,
        value: '',
        textContent: '',
        ...initial,
        classList: {
          toggle(cls, force) {
            const next = force === undefined ? !classes.has(cls) : Boolean(force);
            if (next) classes.add(cls);
            else classes.delete(cls);
            return next;
          },
          contains(cls) {
            return classes.has(cls);
          },
        },
        setAttribute(k, v) {
          attrs.set(k, String(v));
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        dispatch(type, ev = {}) {
          for (const fn of listeners.get(type) || []) {
            fn({ preventDefault() {}, stopPropagation() {}, ...ev });
          }
        },
      };
    };

    const e2eToggleCheckbox = createMockNode({ checked: true });
    const e2ePassphraseWrap = createMockNode({ hidden: false });
    const e2ePassphraseInput = createMockNode({ value: '' });
    const e2ePassphraseHintEl = createMockNode();
    const createRoomBtn = createMockNode();
    const headerCreateRoomBtn = createMockNode();

    const createdCalls = [];
    const ctrl = createFrontpageController({
      elements: {
        createRoomBtn,
        headerCreateRoomBtn,
        e2eToggleCheckbox,
        e2ePassphraseWrap,
        e2ePassphraseInput,
        e2ePassphraseHintEl,
      },
      onCreateRoom: (opts) => createdCalls.push(opts),
      onJoinRoom: () => {},
    });

    // 1. Default ON state on bootstrap
    assert.equal(e2ePassphraseWrap.hidden, false, 'Passphrase wrap must remain visible');
    assert.equal(e2ePassphraseWrap.classList.contains('is-muted'), false);
    assert.equal(e2ePassphraseInput.disabled, false);
    assert.equal(e2ePassphraseInput.getAttribute('aria-disabled'), 'false');
    assert.match(e2ePassphraseHintEl.textContent, /URL #... fragment/);
    assert.deepEqual(ctrl.getCreateRoomOptions(), { encrypted: true, passphrase: '' });

    // Typing a passphrase while enabled passes trimmed passphrase
    e2ePassphraseInput.value = '  correct horse battery  ';
    assert.deepEqual(ctrl.getCreateRoomOptions(), {
      encrypted: true,
      passphrase: 'correct horse battery',
    });
    createRoomBtn.dispatch('click');
    assert.deepEqual(createdCalls[0], {
      encrypted: true,
      passphrase: 'correct horse battery',
    });

    // 2. Unchecking keeps wrap visible (hidden === false) and mutes/disables input
    e2eToggleCheckbox.checked = false;
    e2eToggleCheckbox.dispatch('change');
    assert.equal(e2ePassphraseWrap.hidden, false, 'Unchecking must NEVER hide #fp-e2e-passphrase-wrap');
    assert.equal(e2ePassphraseWrap.classList.contains('is-muted'), true);
    assert.equal(e2ePassphraseInput.disabled, true);
    assert.equal(e2ePassphraseInput.getAttribute('aria-disabled'), 'true');
    assert.match(e2ePassphraseHintEl.textContent, /Encryption is off/);
    assert.deepEqual(ctrl.getCreateRoomOptions(), { encrypted: false, passphrase: '' });
    headerCreateRoomBtn.dispatch('click');
    assert.deepEqual(createdCalls[1], { encrypted: false, passphrase: '' });

    // 3. Re-checking restores active state cleanly
    e2eToggleCheckbox.checked = true;
    e2eToggleCheckbox.dispatch('change');
    assert.equal(e2ePassphraseWrap.hidden, false);
    assert.equal(e2ePassphraseWrap.classList.contains('is-muted'), false);
    assert.equal(e2ePassphraseInput.disabled, false);
    assert.equal(e2ePassphraseInput.getAttribute('aria-disabled'), 'false');
    assert.deepEqual(ctrl.getCreateRoomOptions(), {
      encrypted: true,
      passphrase: 'correct horse battery',
    });
  });

  it('verifies index.html & style.css invariants: E2E default-on, dedicated recent-rooms band, flush nav scroll, and zero box-shadow', () => {
    const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const styleCss = readFileSync(new URL('../style.css', import.meta.url), 'utf8');

    // 1. #fp-e2e-toggle checked by default; #fp-e2e-passphrase-wrap has no hidden attribute
    const toggleTag = indexHtml.match(/<input[^>]*id="fp-e2e-toggle"[^>]*>/)?.[0] || '';
    assert.match(toggleTag, /\bchecked\b/, '#fp-e2e-toggle must be checked by default in index.html');
    const wrapTag = indexHtml.match(/<div[^>]*id="fp-e2e-passphrase-wrap"[^>]*>/)?.[0] || '';
    assert.ok(wrapTag && !/\bhidden\b/.test(wrapTag), '#fp-e2e-passphrase-wrap must not have hidden attribute');

    // 2. #recent-rooms-section lives outside .fp-launcher-card as its own dedicated section
    const launcherStart = indexHtml.indexOf('<div class="fp-launcher-card">');
    const heroSectionEnd = indexHtml.indexOf('</section>', launcherStart);
    const recentRoomsPos = indexHtml.indexOf('id="recent-rooms-section"');
    assert.ok(launcherStart > 0 && heroSectionEnd > launcherStart);
    assert.ok(
      recentRoomsPos > heroSectionEnd,
      '#recent-rooms-section must be placed outside the Hero/.fp-launcher-card section'
    );
    assert.match(
      styleCss,
      /\.fp-recent-list\s*\{[\s\S]*?display:\s*grid;[\s\S]*?grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(260px,\s*1fr\)\)/,
      '.fp-recent-list must render as a responsive multi-column CSS Grid'
    );

    // 3. Smooth scrolling + flush scroll-margin-top matching exact .fp-header height
    assert.match(styleCss, /--fp-header-height:\s*60px;/);
    assert.match(styleCss, /\.fp-header\s*\{[\s\S]*?height:\s*var\(--fp-header-height\);/);
    assert.match(
      styleCss,
      /\.fp-band\[id\],\s*#top\s*\{\s*scroll-margin-top:\s*calc\(var\(--fp-header-height\)\s*-\s*1px\);/
    );
    assert.match(styleCss, /html\s*\{[\s\S]*?scroll-behavior:\s*smooth;/);
    assert.match(
      styleCss,
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?scroll-behavior:\s*auto;/
    );

    // 4. Zero non-none box-shadow declarations across the entire stylesheet
    const strippedComments = styleCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const shadowMatches = strippedComments.match(/box-shadow\s*:[^;}]+/gi) || [];
    for (const decl of shadowMatches) {
      assert.match(decl, /^box-shadow\s*:\s*none\b/i, `Disallowed box-shadow rule found: ${decl}`);
    }
  });

  it('renderLatexPreviewHtml escapes XSS, renders math/BibTeX/booktabs, tags SyncTeX lines, and keeps pdflatex-ready preamble', () => {
    assert.match(DEFAULT_PREVIEW_FILES['main.tex'], /\\usepackage\{[^}]*\bamsthm\b[^}]*\}/);
    assert.match(DEFAULT_PREVIEW_FILES['main.tex'], /\\newtheorem\{theorem\}\{Theorem\}/);
    assert.match(DEFAULT_PREVIEW_FILES['main.tex'], /\\bibliographystyle\{plain\}/);

    const html = renderLatexPreviewHtml(DEFAULT_PREVIEW_FILES, {
      activeFile: 'main.tex',
      highlightLine: 24,
    });
    assert.equal(/<script\b/i.test(html), false);
    assert.equal(/box-shadow/i.test(html), false);
    assert.ok(html.includes('class="doc-eq is-synctex" data-source-file="main.tex" data-source-line="24"'));
    assert.ok(html.includes('href="#bib-minkowski1907">1</a>'));
    assert.ok(html.includes('<table class="doc-booktabs">'));

    const xssHtml = renderLatexPreviewHtml({
      'main.tex': '\\title{<img src=x onerror=alert(1)>}\\begin{document}\\maketitle <script>evil()</script>\\end{document}',
    });
    assert.equal(/<script\b|<img\b|<[^>]*\bonerror\s*=/i.test(xssHtml), false);
    assert.ok(xssHtml.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(xssHtml.includes('&lt;script&gt;evil()&lt;/script&gt;'));
  });
});
