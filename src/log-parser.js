/**
 * Structured `pdflatex` `.log` parser and compilation error classifier.
 *
 * Pure JS with zero Web Worker / DOM dependencies — imported by `src/worker.js`
 * (which also re-exports `parseLatexLog` and `classifyCompileError` for backwards compatibility)
 * and testable directly in Node.
 */

const PROJECT_DIR = '/project';

const SYSTEM_COMPILE_ERROR_RE =
  /!pdfTeX\s+error|\bpdfTeX\s+error\b|I can't find the format file|Fatal format file error|mktexpk.*failed|cannot open Type 1 font file|cannot open .*font.*for reading|RuntimeError|memory access out of bounds|Aborted\(/i;

/**
 * Parse a `pdflatex` `.log` file into structured diagnostics, missing package names,
 * and output page count.
 *
 * @param {string} logText
 * @param {string} [defaultFile='main.tex']
 * @returns {{
 *   diagnostics: Array<{ severity: 'error' | 'warning' | 'info', file: string, line: number | null, message: string, raw?: string }>,
 *   missingPackages: string[],
 *   hasErrors: boolean,
 *   needsRerun: boolean,
 *   pageCount: number | null
 * }}
 */
export function parseLatexLog(logText, defaultFile = 'main.tex') {
  const diagnostics = [];
  const missingPackages = new Set();
  let needsRerun = false;
  let pageCount = null;

  if (!logText || typeof logText !== 'string') {
    return { diagnostics, missingPackages: [], hasErrors: false, needsRerun: false, pageCount: null };
  }

  const pageCountMatch = logText.match(/Output written on [\s\S]{0,200}?\((\d+)\s+pages?(?:,|\s|\))/i);
  if (pageCountMatch) {
    const parsedCount = Number.parseInt(pageCountMatch[1], 10);
    if (Number.isFinite(parsedCount) && parsedCount >= 0) {
      pageCount = parsedCount;
    }
  }

  const lines = logText.replace(/\r\n/g, '\n').split('\n');
  /** @type {Array<string | null>} */
  const fileStack = [defaultFile];

  const TEX_FILE_EXT_RE =
    /\.(?:tex|sty|cls|bib|bbl|aux|toc|lof|lot|out|def|clo|cfg|fd|enc|ldf|nav|snm|vrb|idx|ind|ilg|glo|gls|blg)$/i;
  const GENERATED_AUX_EXT_RE = /\.(?:aux|toc|lof|lot|out|nav|snm|vrb|idx|ilg|glo|blg)$/i;

  const normalizeLogFilePath = (rawPath) => {
    let cleaned = rawPath.trim();
    if (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) {
      cleaned = cleaned.slice(1, -1);
    }
    cleaned = cleaned.replace(/\\/g, '/');
    if (cleaned.startsWith(`${PROJECT_DIR}/`)) {
      cleaned = cleaned.slice(PROJECT_DIR.length + 1);
    }
    cleaned = cleaned.replace(/^\.\//, '');
    return cleaned;
  };

  const isSystemTexPath = (p) => p.startsWith('/texlive/') || p.startsWith('/texmf/');

  const getCurrentProjectFile = () => {
    // Prefer editable user source files (.tex, .bib, .sty, .cls, .bbl) over generated aux files
    for (let idx = fileStack.length - 1; idx >= 0; idx--) {
      const f = fileStack[idx];
      if (f && !isSystemTexPath(f) && !GENERATED_AUX_EXT_RE.test(f)) {
        return f;
      }
    }
    for (let idx = fileStack.length - 1; idx >= 0; idx--) {
      const f = fileStack[idx];
      if (f && !isSystemTexPath(f)) {
        return f;
      }
    }
    return defaultFile;
  };

  const updateFileStack = (line, nextLine = '') => {
    // Track TeX parenthesized file opens like `(./main.tex`, `(./sections/ch1.tex`,
    // `("/project/sections/my chapter.tex"`, and balanced non-file parentheses `(Font)` / `Label(s)`
    // so ordinary parenthesized text never pops an active project file off the stack.
    let pos = 0;
    while (pos < line.length) {
      const ch = line[pos];
      if (ch === '(') {
        const rest = line.slice(pos + 1);

        // 1. Double-quoted path (handles spaces in filenames)
        const quotedMatch = rest.match(/^"([^"\r\n]+)"/);
        if (quotedMatch) {
          const candidate = normalizeLogFilePath(quotedMatch[1]);
          if (TEX_FILE_EXT_RE.test(candidate) || isSystemTexPath(candidate)) {
            fileStack.push(candidate);
            pos += 1 + quotedMatch[0].length;
            continue;
          }
        }

        // 2. Standard unquoted TeX file path
        const unquotedMatch = rest.match(
          /^(\.?\/?[^\s()<>"]+\.(?:tex|sty|cls|bib|bbl|aux|toc|lof|lot|out|def|clo|cfg|fd|enc|ldf|nav|snm|vrb|idx|ind|ilg|glo|gls|blg))(?=$|[\s()[\]<>"])/i
        );
        if (unquotedMatch) {
          fileStack.push(normalizeLogFilePath(unquotedMatch[1]));
          pos += 1 + unquotedMatch[1].length;
          continue;
        }

        // 3. TeX 79-column line-wrapped path continuation onto the next line
        if (
          line.length >= 79 &&
          nextLine &&
          rest.length > 0 &&
          !/[\s()<>"]/.test(rest) &&
          (rest.startsWith('./') || rest.startsWith('/') || rest.includes('/'))
        ) {
          const contMatch = nextLine.match(/^([^\s()<>"]+)/);
          if (contMatch) {
            const joined = normalizeLogFilePath(`${rest}${contMatch[1]}`);
            if (TEX_FILE_EXT_RE.test(joined)) {
              fileStack.push(joined);
              pos = line.length;
              continue;
            }
          }
        }

        // 4. Non-file parenthesis — push null marker so its matching `)` pops this marker, not a file
        fileStack.push(null);
      } else if (ch === ')' && fileStack.length > 1) {
        fileStack.pop();
      }
      pos++;
    }
  };

  const extractMissingFile = (text) => {
    const patterns = [
      /File [`']([^'`\s]+)[`'] not found/i,
      /I can't find file [`']([^'`\s]+)[`']/i,
    ];
    for (const pattern of patterns) {
      const m = text.match(pattern);
      if (m && m[1]) {
        missingPackages.add(m[1]);
      }
    }
  };

  let primaryErrorsCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (
      /Rerun to get (?:cross-references|outlines|citations) right|Rerun to get \/PageLabels|Label\(s\) may have changed|Table widths have changed|Rerun LaTeX/i.test(
        line
      )
    ) {
      needsRerun = true;
    }

    // 1. TeX / LaTeX / pdfTeX error blocks starting with `! ` or `!pdfTeX`
    if (line.startsWith('! ') || /^!pdfTeX\b/i.test(line)) {
      const messageFirst = line.startsWith('! ') ? line.slice(2).trim() : line.slice(1).trim();
      const rawLines = [line];
      let lineNumber = null;

      const inlineLineMatch = messageFirst.match(/on input line (\d+)/i);
      if (inlineLineMatch) {
        lineNumber = Number.parseInt(inlineLineMatch[1], 10);
      }

      // Scan ahead up to 12 lines for `l.<number>` or continuation details
      let detailSuffix = '';
      let j = i + 1;
      const maxLookahead = Math.min(lines.length, i + 14);
      while (j < maxLookahead) {
        const nextLine = lines[j];
        if (nextLine.startsWith('! ')) break;
        if (nextLine.trim() === '' && rawLines.length > 2 && lineNumber !== null) break;

        rawLines.push(nextLine);

        const lMatch = nextLine.match(/^l\.(\d+)\s*(.*)$/);
        if (lMatch) {
          lineNumber = Number.parseInt(lMatch[1], 10);
          const snippet = lMatch[2].trim();
          if (snippet) {
            detailSuffix = ` (near \`${snippet}\`)`;
          }
          j++;
          // Include immediate context line if present
          if (j < maxLookahead && lines[j] && /^\s+\S/.test(lines[j])) {
            rawLines.push(lines[j]);
            j++;
          }
          break;
        }

        const inputLineMatch = nextLine.match(/on input line (\d+)/i);
        if (inputLineMatch && lineNumber === null) {
          lineNumber = Number.parseInt(inputLineMatch[1], 10);
        }

        j++;
      }

      const rawBlock = rawLines.join('\n').trim();
      extractMissingFile(rawBlock);

      const isSecondaryFatal =
        primaryErrorsCount > 0 &&
        /^(Emergency stop\.?|==>\s*Fatal error occurred)/i.test(messageFirst);

      if (!isSecondaryFatal) {
        primaryErrorsCount++;
        diagnostics.push({
          severity: 'error',
          file: getCurrentProjectFile(),
          line: lineNumber,
          message: `${messageFirst}${detailSuffix}`,
          raw: rawBlock,
        });
      }

      i = Math.max(i, j - 1);
      continue;
    }

    // 2. File-line-error style (`./main.tex:12: Undefined control sequence.`)
    const fleMatch = line.match(
      /^(?:\.\/)?([^:\s()<>"]+\.(?:tex|sty|cls|bib|def|clo|ltx)):(\d+):\s*(.+)$/i
    );
    if (fleMatch && !/^https?:\/\//i.test(fleMatch[1])) {
      const file = normalizeLogFilePath(fleMatch[1]);
      const lineNum = Number.parseInt(fleMatch[2], 10);
      const messageFirst = fleMatch[3].trim();
      const rawLines = [line];

      // Capture optional immediate `l.<number>` context emitted by `pdflatex -file-line-error`
      let detailSuffix = '';
      let j = i + 1;
      const maxLookahead = Math.min(lines.length, i + 10);
      while (j < maxLookahead) {
        const nextLine = lines[j];
        if (!nextLine || nextLine.startsWith('! ') || /^!pdfTeX\b/i.test(nextLine)) break;
        if (/^(?:\.\/)?([^:\s()<>"]+\.(?:tex|sty|cls|bib|def|clo|ltx)):(\d+):\s*/i.test(nextLine)) {
          break;
        }
        const lMatch = nextLine.match(/^l\.(\d+)\s*(.*)$/);
        if (lMatch) {
          rawLines.push(nextLine);
          const snippet = lMatch[2].trim();
          if (snippet) {
            detailSuffix = ` (near \`${snippet}\`)`;
          }
          j++;
          if (j < maxLookahead && lines[j] && /^\s+\S/.test(lines[j])) {
            rawLines.push(lines[j]);
            j++;
          }
          break;
        }
        // Only consume short continuation lines that belong to the error block (not warnings/page output)
        if (/^(?:LaTeX|Package|Class|pdfTeX|Overfull|Underfull|\[|\()/.test(nextLine)) {
          break;
        }
        rawLines.push(nextLine);
        j++;
      }

      const rawBlock = rawLines.join('\n').trim();
      extractMissingFile(rawBlock);

      const isSecondaryFatal =
        primaryErrorsCount > 0 &&
        /^(Emergency stop\.?|==>\s*Fatal error occurred)/i.test(messageFirst);

      if (!isSecondaryFatal) {
        primaryErrorsCount++;
        diagnostics.push({
          severity: 'error',
          file,
          line: lineNum,
          message: `${messageFirst}${detailSuffix}`,
          raw: rawBlock,
        });
      }

      i = Math.max(i, j - 1);
      continue;
    }

    // 3. LaTeX / Package / Class / pdfTeX warnings
    const warnMatch = line.match(
      /^(LaTeX(?:\s+Font)?\s+Warning|Package\s+[^\s]+\s+Warning|Class\s+[^\s]+\s+Warning|pdfTeX\s+warning[^:]*):\s*(.*)$/
    );
    if (warnMatch) {
      const rawLines = [line];
      let combined = line.trim();
      let j = i + 1;
      while (j < lines.length && j < i + 6) {
        const cont = lines[j];
        if (!cont) break;
        const prevEndedIncomplete = /\bon input line$/i.test(combined) || lines[j - 1].length >= 78;
        const isContinuation =
          cont.startsWith('(') ||
          /^\s+/.test(cont) ||
          (prevEndedIncomplete && !/^(!|LaTeX|Package|Class|pdfTeX|Overfull|Underfull|\[)/.test(cont));
        if (!isContinuation) break;
        if (/^\(\.?\/?[^\s()]+\.tex/.test(cont)) break;
        rawLines.push(cont);
        combined += ` ${cont.trim().replace(/^\([^)]+\)\s*/, '')}`;
        j++;
        if (/\bon input line \d+\.?$/i.test(combined)) break;
      }

      const lineMatch = combined.match(/on input line (\d+)/i);
      const lineNum = lineMatch ? Number.parseInt(lineMatch[1], 10) : null;

      diagnostics.push({
        severity: 'warning',
        file: getCurrentProjectFile(),
        line: lineNum,
        message: combined.replace(/\s+/g, ' ').trim(),
        raw: rawLines.join('\n'),
      });
      i = Math.max(i, j - 1);
      continue;
    }

    // 4. Overfull / Underfull hbox/vbox warnings
    const boxMatch = line.match(/^((?:Overfull|Underfull)\s+\\[hv]box\s+\([^)]+\).*?)(?:at lines? (\d+)(?:--\d+)?)?$/);
    if (boxMatch) {
      const lineNum = boxMatch[2] ? Number.parseInt(boxMatch[2], 10) : null;
      diagnostics.push({
        severity: 'warning',
        file: getCurrentProjectFile(),
        line: lineNum,
        message: line.trim(),
        raw: line,
      });
      continue;
    }

    updateFileStack(line, lines[i + 1] || '');
  }

  const hasErrors = diagnostics.some((d) => d.severity === 'error');
  return {
    diagnostics,
    missingPackages: Array.from(missingPackages),
    hasErrors,
    needsRerun,
    pageCount,
  };
}

/**
 * Classify a failed compilation (`!ok`) into `'SYSTEM_WASM'` vs `'USER_SYNTAX'`.
 * Detects `!pdfTeX error` and fatal WASM/font/format errors when no user syntax
 * or missing-package errors are present, while preserving `'USER_SYNTAX'` for
 * normal TeX/LaTeX syntax and missing-package failures.
 *
 * @param {{
 *   diagnostics: Array<{ severity: string, message?: string, raw?: string }>,
 *   missingPackages: Iterable<string>,
 *   logText: string,
 *   stderr: string
 * }} info
 * @returns {'USER_SYNTAX' | 'SYSTEM_WASM'}
 */
export function classifyCompileError({ diagnostics, missingPackages, logText, stderr }) {
  const errorDiags = (diagnostics || []).filter((d) => d && d.severity === 'error');
  const missingList = Array.from(missingPackages || []);
  const hasUserMissingPackage = missingList.some((pkg) => !/\.fmt$/i.test(String(pkg)));

  const hasSystemError =
    SYSTEM_COMPILE_ERROR_RE.test(logText || '') ||
    SYSTEM_COMPILE_ERROR_RE.test(stderr || '') ||
    errorDiags.some(
      (d) =>
        SYSTEM_COMPILE_ERROR_RE.test(String(d.message || '')) ||
        SYSTEM_COMPILE_ERROR_RE.test(String(d.raw || ''))
    );

  const hasUserSyntaxError =
    hasUserMissingPackage ||
    errorDiags.some(
      (d) =>
        !SYSTEM_COMPILE_ERROR_RE.test(String(d.message || '')) &&
        !SYSTEM_COMPILE_ERROR_RE.test(String(d.raw || ''))
    );

  if (hasSystemError && !hasUserSyntaxError) {
    return 'SYSTEM_WASM';
  }
  return 'USER_SYNTAX';
}
