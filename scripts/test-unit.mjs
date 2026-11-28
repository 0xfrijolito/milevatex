import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import * as Y from 'yjs';

import { parseLatexLog } from '../src/worker.js';
import { exportProjectZip } from '../src/exporter.js';
import {
  normalizeRoomInput,
  parseRoomIdFromHash,
  normalizeFileName,
  validateFileEntry,
  CloudflareWsProvider,
  MAX_BINARY_FILE_BYTES,
  WS_MAX_FRAME_BYTES,
  WS_MSG_CHUNK,
  WS_MSG_SYNC,
} from '../src/collaboration.js';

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

  it('parses file-line-error style diagnostics', () => {
    const log = `./sections/intro.tex:27: Missing $ inserted.
chapters/ch2.tex:105: Extra alignment tab has been changed to \\cr.`;

    const res = parseLatexLog(log);
    assert.equal(res.hasErrors, true);
    assert.equal(res.diagnostics.length, 2);

    assert.equal(res.diagnostics[0].file, 'sections/intro.tex');
    assert.equal(res.diagnostics[0].line, 27);
    assert.equal(res.diagnostics[0].severity, 'error');
    assert.equal(res.diagnostics[0].message, 'Missing $ inserted.');

    assert.equal(res.diagnostics[1].file, 'chapters/ch2.tex');
    assert.equal(res.diagnostics[1].line, 105);
    assert.equal(res.diagnostics[1].severity, 'error');
    assert.match(res.diagnostics[1].message, /Extra alignment tab/);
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

  it('detects needsRerun cues for cross-references, citations, and labels', () => {
    const logRef = `LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.`;
    assert.equal(parseLatexLog(logRef).needsRerun, true);

    const logCite = `Package natbib Warning: Rerun to get citations right.`;
    assert.equal(parseLatexLog(logCite).needsRerun, true);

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
});

// ---------------------------------------------------------------------------
// 3. Collaboration helpers & CloudflareWsProvider chunking (src/collaboration.js)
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

  it('validateFileEntry enforces type and 2MB binary size limits', () => {
    // Valid text & binary entries
    assert.doesNotThrow(() => validateFileEntry({ type: 'text', content: 'hello' }));
    assert.doesNotThrow(() =>
      validateFileEntry({ type: 'binary', content: new Uint8Array(1024) })
    );
    assert.doesNotThrow(() =>
      validateFileEntry({ type: 'binary', content: new ArrayBuffer(128) })
    );
    assert.doesNotThrow(() =>
      validateFileEntry({ type: 'binary', content: new Uint8Array(MAX_BINARY_FILE_BYTES) })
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
});

describe('CloudflareWsProvider chunking (>512 KiB) & reassembly', () => {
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
      const badFrame = new Uint8Array(12);
      const view = new DataView(badFrame.buffer);
      badFrame[0] = WS_MSG_CHUNK;
      view.setUint32(1, 42, false);
      view.setUint16(5, 3, false); // idx = 3
      view.setUint16(7, 2, false); // total = 2
      assert.doesNotThrow(() => sock.emitMessage(badFrame));
      assert.equal(provider._incomingChunks.size, 0);
    } finally {
      provider.destroy();
      doc.destroy();
    }
  });
});
