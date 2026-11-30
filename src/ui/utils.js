export const TEXT_EXTENSIONS = new Set([
  '.tex',
  '.bib',
  '.sty',
  '.cls',
  '.bst',
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.xml',
  '.yaml',
  '.yml',
  '.cfg',
  '.def',
  '.dtx',
  '.ins',
]);

export const LATEX_EXTENSIONS = new Set(['.tex', '.sty', '.cls', '.bib', '.dtx', '.ins']);
export const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp']);

export function getFileExtension(name) {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx).toLowerCase() : '';
}

export function isTextUpload(file) {
  const ext = getFileExtension(file.name);
  if (TEXT_EXTENSIONS.has(ext)) return true;
  if (file.type && (file.type.startsWith('text/') || file.type === 'application/json')) return true;
  return false;
}

export function isImageFile(name, mimeType = '') {
  if (mimeType && mimeType.startsWith('image/')) return true;
  return IMAGE_EXTENSIONS.has(getFileExtension(name));
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Formats a Unix epoch millisecond timestamp as a compact relative duration string
 * (e.g. `'just now'`, `'5m ago'`, `'2h ago'`, `'3d ago'`).
 * Returns `''` when `timestamp` is not a finite number.
 *
 * @param {number} timestamp
 * @returns {string}
 */
export function formatRelativeTime(timestamp) {
  if (!Number.isFinite(timestamp)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

/**
 * Groups remote collaborators by their currently open `activeFile`.
 * Ignores local peers and entries without a non-empty `activeFile`.
 *
 * @template {{ isLocal?: boolean, activeFile?: string | null, name?: string, color?: string }} T
 * @param {T[] | null | undefined} peers
 * @returns {Map<string, T[]>}
 */
export function groupRemotePeersByFile(peers) {
  /** @type {Map<string, T[]>} */
  const map = new Map();
  if (!Array.isArray(peers)) return map;
  for (const peer of peers) {
    if (!peer || peer.isLocal || typeof peer.activeFile !== 'string' || !peer.activeFile) {
      continue;
    }
    const list = map.get(peer.activeFile);
    if (list) {
      list.push(peer);
    } else {
      map.set(peer.activeFile, [peer]);
    }
  }
  return map;
}

export async function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  const ok = document.execCommand('copy');
  textarea.remove();
  if (!ok) {
    throw new Error('Clipboard write failed');
  }
}

export function safeStorageGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeStorageSet(key, value) {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function createToastManager(toastContainerEl) {
  function showToast(message, variant = 'info', durationMs = 3200) {
    if (!toastContainerEl) return;
    const toast = document.createElement('div');
    toast.className = `toast toast--${variant}`;
    toast.setAttribute('role', variant === 'error' ? 'alert' : 'status');

    const msgSpan = document.createElement('span');
    msgSpan.className = 'toast-message';
    msgSpan.textContent = message;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.title = 'Dismiss';
    closeBtn.textContent = '×';

    toast.append(msgSpan, closeBtn);
    toastContainerEl.appendChild(toast);

    let dismissed = false;
    let remainingMs = Math.max(0, Number(durationMs) || 3200);
    let startedAt = 0;
    let timerId = null;

    const dismiss = () => {
      if (dismissed) return;
      dismissed = true;
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      toast.remove();
    };

    const startTimer = () => {
      if (dismissed || timerId !== null) return;
      startedAt = Date.now();
      timerId = setTimeout(dismiss, remainingMs);
    };

    const pauseTimer = () => {
      if (dismissed || timerId === null) return;
      clearTimeout(timerId);
      timerId = null;
      remainingMs = Math.max(0, remainingMs - (Date.now() - startedAt));
    };

    closeBtn.addEventListener('click', dismiss);
    toast.addEventListener('mouseenter', pauseTimer);
    toast.addEventListener('mouseleave', startTimer);

    startTimer();
  }

  return { showToast };
}
