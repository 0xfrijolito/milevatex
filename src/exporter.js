import JSZip from 'jszip';

/**
 * Packages project files (`main.tex`, entries from `ydoc.getMap('files')`) and
 * optional compiled `main.pdf` into a downloadable ZIP archive.
 * Stub implementation — completed by Agent 3 (Caching & Export).
 *
 * @param {object} [params]
 * @param {Map<string, any> | { forEach: Function } | Record<string, any> | null} [params.filesMap=null]
 *   Y.Map, JS Map, or plain object mapping filename -> { type: 'text' | 'binary', content: string | Uint8Array }
 * @param {string} [params.mainTex=''] - Contents of main.tex
 * @param {Uint8Array | null} [params.pdfBytes=null] - Compiled main.pdf bytes
 * @param {string} [params.filename='project.zip'] - Output zip filename
 * @param {boolean} [params.autoDownload=true] - Trigger browser file download
 * @returns {Promise<{ blob: Blob, filename: string, fileCount: number }>}
 */
export async function exportProjectZip({
  filesMap = null,
  mainTex = '',
  pdfBytes = null,
  filename = 'project.zip',
  autoDownload = true,
} = {}) {
  const zip = new JSZip();
  let fileCount = 0;

  zip.file('main.tex', typeof mainTex === 'string' ? mainTex : '');
  fileCount += 1;

  const addEntry = (entry, name) => {
    if (!name || name === 'main.tex' || !entry) return;
    if (entry.type === 'binary' && entry.content instanceof Uint8Array) {
      zip.file(name, entry.content, { binary: true });
      fileCount += 1;
    } else {
      zip.file(name, String(entry.content ?? ''));
      fileCount += 1;
    }
  };

  if (filesMap) {
    if (typeof filesMap.forEach === 'function') {
      filesMap.forEach((entry, name) => addEntry(entry, name));
    } else if (typeof filesMap === 'object') {
      for (const [name, entry] of Object.entries(filesMap)) {
        addEntry(entry, name);
      }
    }
  }

  if (pdfBytes instanceof Uint8Array && pdfBytes.byteLength > 0) {
    zip.file('main.pdf', pdfBytes, { binary: true });
    fileCount += 1;
  }

  const blob = await zip.generateAsync({ type: 'blob' });

  if (autoDownload && typeof document !== 'undefined') {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return { blob, filename, fileCount };
}
