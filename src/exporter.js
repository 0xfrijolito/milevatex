import JSZip from 'jszip';

/**
 * Sanitize a relative path for inclusion in a ZIP archive.
 * Strips null bytes, leading slashes, Windows drive prefixes, and resolves/removes
 * any `.` or `..` traversal segments so entries stay strictly inside archive root.
 *
 * @param {string} rawPath
 * @returns {string | null}
 */
function sanitizeZipPath(rawPath) {
  if (typeof rawPath !== 'string') {
    return null;
  }

  const normalized = rawPath
    .replace(/\0/g, '')
    .replace(/\\/g, '/')
    .replace(/^[a-zA-Z]:/, '');

  const segments = [];
  for (const part of normalized.split('/')) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      if (segments.length > 0) {
        segments.pop();
      }
      continue;
    }
    segments.push(part);
  }

  return segments.length > 0 ? segments.join('/') : null;
}

/**
 * Convert binary-like data (`Uint8Array`, TypedArray/DataView, `ArrayBuffer`, or `number[]`)
 * into a clean `Uint8Array`. Returns `null` if the input is not binary-like.
 *
 * @param {unknown} data
 * @returns {Uint8Array | null}
 */
function toUint8Array(data) {
  if (data instanceof Uint8Array) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (Array.isArray(data)) {
    return Uint8Array.from(data);
  }
  return null;
}

/**
 * Normalize `filesMap` (supporting Y.Map, JS Map, or plain Object) into an array
 * of `[rawName, entry]` pairs.
 *
 * @param {Map<string, any> | { forEach: Function } | Record<string, any> | null} filesMap
 * @returns {Array<[string, any]>}
 */
function collectEntries(filesMap) {
  const entries = [];
  if (!filesMap || typeof filesMap !== 'object') {
    return entries;
  }

  if (typeof filesMap.forEach === 'function') {
    filesMap.forEach((entry, name) => {
      entries.push([name, entry]);
    });
  } else {
    for (const [name, entry] of Object.entries(filesMap)) {
      entries.push([name, entry]);
    }
  }

  return entries;
}

/**
 * Add a normalized file entry to the JSZip archive.
 *
 * @param {JSZip} zip
 * @param {string} safePath
 * @param {any} entry
 * @returns {boolean} True if entry was added
 */
function addFileEntry(zip, safePath, entry) {
  if (entry == null) {
    return false;
  }

  if (typeof entry === 'string') {
    zip.file(safePath, entry);
    return true;
  }

  const rawBinary = toUint8Array(entry);
  if (rawBinary) {
    zip.file(safePath, rawBinary, { binary: true });
    return true;
  }

  if (typeof entry === 'object') {
    if (entry.type === 'binary') {
      const bytes = toUint8Array(entry.content) ?? new Uint8Array(0);
      zip.file(safePath, bytes, { binary: true });
      return true;
    }

    const textContent = entry.content == null ? '' : String(entry.content);
    zip.file(safePath, textContent);
    return true;
  }

  return false;
}

/**
 * Packages project files (`main.tex`, entries from `ydoc.getMap('files')`) and
 * optional compiled PDF into a downloadable ZIP archive.
 *
 * @param {object} [params]
 * @param {Map<string, any> | { forEach: Function } | Record<string, any> | null} [params.filesMap=null]
 *   Y.Map, JS Map, or plain object mapping filename -> { type: 'text' | 'binary', content: string | Uint8Array | ArrayBuffer | Array }
 * @param {string} [params.mainTex=''] - Contents of main.tex (preferred over filesMap['main.tex'] when provided)
 * @param {Uint8Array | ArrayBuffer | null} [params.pdfBytes=null] - Latest compiled PDF bytes
 * @param {string} [params.pdfFilename='main.pdf'] - Output PDF filename inside the ZIP archive
 * @param {string} [params.filename='project.zip'] - Output zip filename
 * @param {boolean} [params.autoDownload=true] - Trigger browser file download
 * @returns {Promise<{ blob: Blob, filename: string, fileCount: number }>}
 */
export async function exportProjectZip({
  filesMap = null,
  mainTex = '',
  pdfBytes = null,
  pdfFilename = 'main.pdf',
  filename = 'project.zip',
  autoDownload = true,
} = {}) {
  const zip = new JSZip();
  const addedPaths = new Set();
  const safeFilename =
    typeof filename === 'string' && filename.trim()
      ? filename.trim()
      : 'project.zip';

  const rawEntries = collectEntries(filesMap);
  let fallbackMainEntry = null;
  const otherEntries = [];

  for (const [rawName, entry] of rawEntries) {
    const safePath = sanitizeZipPath(rawName);
    if (!safePath) {
      continue;
    }

    if (safePath === 'main.tex') {
      if (fallbackMainEntry === null && entry != null) {
        fallbackMainEntry = entry;
      }
      continue;
    }

    otherEntries.push([safePath, entry]);
  }

  // Prefer mainTex string when non-empty; otherwise fall back to filesMap['main.tex'] if present.
  const hasExplicitMainTex = typeof mainTex === 'string' && mainTex.length > 0;
  if (hasExplicitMainTex) {
    zip.file('main.tex', mainTex);
    addedPaths.add('main.tex');
  } else if (fallbackMainEntry !== null) {
    if (addFileEntry(zip, 'main.tex', fallbackMainEntry)) {
      addedPaths.add('main.tex');
    }
  } else {
    zip.file('main.tex', typeof mainTex === 'string' ? mainTex : '');
    addedPaths.add('main.tex');
  }

  // Add all other sanitized project files without duplicates.
  for (const [safePath, entry] of otherEntries) {
    if (addedPaths.has(safePath)) {
      continue;
    }
    if (addFileEntry(zip, safePath, entry)) {
      addedPaths.add(safePath);
    }
  }

  // Include latest compiled PDF when non-empty (always takes precedence over any stale entry).
  const pdfUint8 = toUint8Array(pdfBytes);
  if (pdfUint8 && pdfUint8.byteLength > 0) {
    const safePdfName = sanitizeZipPath(pdfFilename) || 'main.pdf';
    zip.file(safePdfName, pdfUint8, { binary: true });
    addedPaths.add(safePdfName);
  }

  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
  });

  if (
    autoDownload &&
    typeof document !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = safeFilename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return {
    blob,
    filename: safeFilename,
    fileCount: addedPaths.size,
  };
}
