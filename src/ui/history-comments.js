import { DEFAULT_MAIN_FILE } from '../collaboration.js';
import {
  computeLineDiff,
  deleteRoomSnapshot,
  listRoomSnapshots,
  restoreSnapshotToCollab,
  saveRoomSnapshot,
} from '../snapshots.js';
import { showConfirmModal } from './modal.js';

function formatRelativeTime(timestamp) {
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

function formatAbsoluteTime(timestamp) {
  if (!Number.isFinite(timestamp)) return '';
  try {
    return new Date(timestamp).toLocaleString();
  } catch {
    return '';
  }
}

function getFileEntryFromMap(files, name) {
  if (!files || !name) return undefined;
  return files instanceof Map ? files.get(name) : files[name];
}

function getFileEntriesFromMap(files) {
  if (!files) return [];
  return files instanceof Map ? Array.from(files.entries()) : Object.entries(files);
}

function getTextFromEntry(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && entry.type !== 'binary' && typeof entry.content === 'string') return entry.content;
  return '';
}

function hashStringFast(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0xdeadbeef;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}`;
}

function hashBytesFast(bytes) {
  let h1 = 0x811c9dc5;
  let h2 = 0xdeadbeef;
  const len = bytes.byteLength;
  if (len <= 65536) {
    for (let i = 0; i < len; i++) {
      const b = bytes[i];
      h1 ^= b;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= b + (i & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b);
    }
  } else {
    const stride = Math.max(1, Math.floor(len / 4096));
    for (let i = 0; i < 4096; i++) {
      h1 ^= bytes[i];
      h1 = Math.imul(h1, 0x01000193);
    }
    for (let i = 4096; i < len - 4096; i += stride) {
      h2 ^= bytes[i];
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    for (let i = len - 4096; i < len; i++) {
      h1 ^= bytes[i];
      h1 = Math.imul(h1, 0x01000193);
    }
  }
  return `${len}:${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}`;
}

/**
 * Computes a deterministic multi-file signature across every text and binary file
 * in `filesSnapshot` so auto-snapshot deduplication detects edits to any auxiliary file.
 *
 * @param {string} roomId
 * @param {Record<string, any> | Map<string, any>} filesSnapshot
 * @returns {string}
 */
export function computeSnapshotSignature(roomId, filesSnapshot) {
  const entries = getFileEntriesFromMap(filesSnapshot);
  entries.sort(([a], [b]) => a.localeCompare(b));

  const parts = [String(roomId || '')];
  for (const [name, entry] of entries) {
    if (!name || entry == null) continue;
    if (typeof entry === 'string') {
      parts.push(`${name}:t:${entry.length}:${hashStringFast(entry)}`);
    } else if (entry.type === 'binary') {
      let bytes;
      if (entry.content instanceof Uint8Array) {
        bytes = entry.content;
      } else if (entry.content instanceof ArrayBuffer) {
        bytes = new Uint8Array(entry.content);
      } else if (ArrayBuffer.isView(entry.content)) {
        bytes = new Uint8Array(
          entry.content.buffer,
          entry.content.byteOffset,
          entry.content.byteLength
        );
      } else {
        bytes = new Uint8Array(0);
      }
      parts.push(`${name}:b:${hashBytesFast(bytes)}`);
    } else {
      const text = String(entry.content ?? '');
      parts.push(`${name}:t:${text.length}:${hashStringFast(text)}`);
    }
  }
  return parts.join('|');
}

/**
 * Builds the sorted list of diffable text files present in either `snapshotFiles` or `currentFiles`,
 * tagging each file as `'added'`, `'deleted'`, `'modified'`, or `'unchanged'`.
 *
 * @param {Record<string, any> | Map<string, any>} snapshotFiles
 * @param {Record<string, any> | Map<string, any>} currentFiles
 * @returns {Array<{ name: string, status: 'added' | 'deleted' | 'modified' | 'unchanged', snapText: string, curText: string }>}
 */
function buildDiffableTextFiles(snapshotFiles, currentFiles) {
  const names = new Set();
  for (const [name] of getFileEntriesFromMap(snapshotFiles)) {
    if (name) names.add(name);
  }
  for (const [name] of getFileEntriesFromMap(currentFiles)) {
    if (name) names.add(name);
  }

  const items = [];
  for (const name of names) {
    const snapEntry = getFileEntryFromMap(snapshotFiles, name);
    const curEntry = getFileEntryFromMap(currentFiles, name);
    const snapIsText = snapEntry != null && (typeof snapEntry === 'string' || snapEntry.type !== 'binary');
    const curIsText = curEntry != null && (typeof curEntry === 'string' || curEntry.type !== 'binary');
    if (!snapIsText && !curIsText) continue;

    const snapText = snapIsText ? getTextFromEntry(snapEntry) : '';
    const curText = curIsText ? getTextFromEntry(curEntry) : '';
    let status = 'unchanged';
    if (!snapIsText && curIsText) {
      status = 'added';
    } else if (snapIsText && !curIsText) {
      status = 'deleted';
    } else if (snapText !== curText) {
      status = 'modified';
    }
    items.push({ name, status, snapText, curText });
  }

  items.sort((a, b) => {
    if (a.name === DEFAULT_MAIN_FILE && b.name !== DEFAULT_MAIN_FILE) return -1;
    if (b.name === DEFAULT_MAIN_FILE && a.name !== DEFAULT_MAIN_FILE) return 1;
    return a.name.localeCompare(b.name);
  });

  return items;
}

function buildCompactDiffRows(diffEntries, contextLines = 2, maxRows = 160) {
  if (!Array.isArray(diffEntries) || diffEntries.length === 0) return [];
  const hasChange = diffEntries.some((d) => d && d.type !== 'same');
  if (!hasChange) return [];

  const keep = new Uint8Array(diffEntries.length);
  for (let i = 0; i < diffEntries.length; i++) {
    if (diffEntries[i] && diffEntries[i].type !== 'same') {
      const start = Math.max(0, i - contextLines);
      const end = Math.min(diffEntries.length - 1, i + contextLines);
      for (let j = start; j <= end; j++) {
        keep[j] = 1;
      }
    }
  }

  const rows = [];
  let skipping = false;
  for (let i = 0; i < diffEntries.length; i++) {
    if (keep[i]) {
      skipping = false;
      rows.push(diffEntries[i]);
      if (rows.length >= maxRows) {
        rows.push({ type: 'sep', line: '... diff truncated ...' });
        break;
      }
    } else if (!skipping) {
      skipping = true;
      rows.push({ type: 'sep', line: '···' });
    }
  }

  return rows;
}

export function createHistoryCommentsController({
  elements,
  getActiveSession,
  onJumpToLine,
  onAfterRestore,
  onMobileCloseSidebar,
  showToast,
}) {
  const {
    snapshotForm,
    snapshotLabelInput,
    snapshotsCountBadgeEl,
    snapshotsListEl,
    commentForm,
    commentInput,
    commentAttachLineCheckbox,
    commentAttachLineLabelEl,
    commentsFilterOpenBtn,
    commentsFilterAllBtn,
    commentsCountBadgeEl,
    commentsBadgeEl,
    commentsListEl,
  } = elements;

  let expandedDiffId = null;
  let selectedDiffFile = DEFAULT_MAIN_FILE;
  let cachedSnapshots = [];
  let lastAutoSavedSignature = null;
  let commentFilter = 'open'; // 'open' | 'all'
  let currentCursorLoc = { file: DEFAULT_MAIN_FILE, line: 1 };

  function renderDiffBox(containerEl, snapshot, currentFilesSnapshot) {
    const fileEntries = buildDiffableTextFiles(snapshot?.files, currentFilesSnapshot);
    const diffWrap = document.createElement('div');
    diffWrap.className = 'snapshot-diff';

    if (fileEntries.length === 0) {
      const emptyMsg = document.createElement('div');
      emptyMsg.className = 'snapshot-diff-empty';
      emptyMsg.textContent = 'No text files available to diff.';
      diffWrap.appendChild(emptyMsg);
      containerEl.appendChild(diffWrap);
      return;
    }

    const activeEntry =
      fileEntries.find((f) => f.name === selectedDiffFile) ||
      fileEntries.find((f) => f.name === DEFAULT_MAIN_FILE && f.status !== 'unchanged') ||
      fileEntries.find((f) => f.status !== 'unchanged') ||
      fileEntries.find((f) => f.name === DEFAULT_MAIN_FILE) ||
      fileEntries[0];
    selectedDiffFile = activeEntry.name;

    const header = document.createElement('div');
    header.className = 'snapshot-diff-head';
    header.style.display = 'flex';
    header.style.alignItems = 'center';
    header.style.justifyContent = 'space-between';
    header.style.gap = '6px';
    header.style.flexWrap = 'wrap';

    const fileSelect = document.createElement('select');
    fileSelect.className = 'preview-target-select citations-bib-select snapshot-diff-file-select';
    fileSelect.setAttribute('aria-label', 'Select file to diff');
    for (const item of fileEntries) {
      const opt = document.createElement('option');
      opt.value = item.name;
      const statusTag =
        item.status === 'added'
          ? ' [+ added]'
          : item.status === 'deleted'
          ? ' [− deleted]'
          : item.status === 'modified'
          ? ' [modified]'
          : '';
      opt.textContent = `${item.name}${statusTag}`;
      fileSelect.appendChild(opt);
    }
    fileSelect.value = selectedDiffFile;

    const legend = document.createElement('span');
    legend.className = 'snapshot-diff-legend';
    legend.textContent = '− snapshot / + current';

    header.append(fileSelect, legend);
    diffWrap.appendChild(header);

    const bodyEl = document.createElement('div');
    bodyEl.className = 'snapshot-diff-body';
    diffWrap.appendChild(bodyEl);

    const renderSelectedFileDiff = (filename) => {
      bodyEl.textContent = '';
      const target = fileEntries.find((f) => f.name === filename) || fileEntries[0];
      const diff = computeLineDiff(target.snapText, target.curText);
      const compact = buildCompactDiffRows(diff);

      if (compact.length === 0) {
        const sameMsg = document.createElement('div');
        sameMsg.className = 'snapshot-diff-empty';
        if (target.status === 'added') {
          sameMsg.textContent = `${target.name} was added in the current workspace (empty file).`;
        } else if (target.status === 'deleted') {
          sameMsg.textContent = `${target.name} existed in the snapshot (empty file) and is deleted now.`;
        } else {
          sameMsg.textContent = `No differences in ${target.name} compared to current workspace.`;
        }
        bodyEl.appendChild(sameMsg);
        return;
      }

      const pre = document.createElement('div');
      pre.className = 'snapshot-diff-lines';
      for (const row of compact) {
        const lineEl = document.createElement('div');
        if (row.type === 'sep') {
          lineEl.className = 'diff-line diff-line--sep';
          lineEl.textContent = row.line;
        } else if (row.type === 'add') {
          lineEl.className = 'diff-line diff-line--add';
          lineEl.textContent = `+ ${row.line}`;
        } else if (row.type === 'del') {
          lineEl.className = 'diff-line diff-line--del';
          lineEl.textContent = `- ${row.line}`;
        } else {
          lineEl.className = 'diff-line diff-line--same';
          lineEl.textContent = `  ${row.line}`;
        }
        pre.appendChild(lineEl);
      }
      bodyEl.appendChild(pre);
    };

    fileSelect.addEventListener('change', () => {
      selectedDiffFile = fileSelect.value || DEFAULT_MAIN_FILE;
      renderSelectedFileDiff(selectedDiffFile);
    });

    renderSelectedFileDiff(selectedDiffFile);
    containerEl.appendChild(diffWrap);
  }

  function renderSnapshotsList(session, snapshots) {
    if (snapshotsCountBadgeEl) {
      snapshotsCountBadgeEl.textContent = String(snapshots.length);
    }
    if (!snapshotsListEl) return;
    snapshotsListEl.textContent = '';

    if (snapshots.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'sidebar-empty-state';
      empty.textContent = 'No snapshots yet. Save a snapshot or compile to record one automatically.';
      snapshotsListEl.appendChild(empty);
      return;
    }

    const currentFilesSnapshot =
      typeof session?.collab?.getSnapshot === 'function'
        ? session.collab.getSnapshot()
        : {
            [DEFAULT_MAIN_FILE]: {
              type: 'text',
              content: session?.collab?.mainText?.toString?.() ?? '',
            },
          };

    for (const snap of snapshots) {
      const li = document.createElement('li');
      li.className = 'snapshot-card';

      const head = document.createElement('div');
      head.className = 'snapshot-head';

      const title = document.createElement('span');
      title.className = 'snapshot-title';
      title.textContent = snap.label || (snap.auto ? 'Auto snapshot' : 'Manual snapshot');
      title.title = title.textContent;
      head.appendChild(title);

      if (snap.auto) {
        const badge = document.createElement('span');
        badge.className = 'snapshot-badge snapshot-badge--auto';
        badge.textContent = 'AUTO';
        head.appendChild(badge);
      }

      const meta = document.createElement('div');
      meta.className = 'snapshot-meta';
      const fileCount = typeof snap.fileCount === 'number' ? snap.fileCount : 1;
      const timeStr = formatRelativeTime(snap.createdAt);
      meta.textContent = `${timeStr} · ${fileCount} file${fileCount === 1 ? '' : 's'}`;
      meta.title = formatAbsoluteTime(snap.createdAt);

      li.append(head, meta);

      if (snap.mainTexPreview) {
        const preview = document.createElement('div');
        preview.className = 'snapshot-preview';
        preview.textContent = snap.mainTexPreview;
        li.appendChild(preview);
      }

      const actions = document.createElement('div');
      actions.className = 'snapshot-actions';

      const isDiffOpen = expandedDiffId === snap.id;
      const diffBtn = document.createElement('button');
      diffBtn.type = 'button';
      diffBtn.className = `btn-mini${isDiffOpen ? ' is-active' : ''}`;
      diffBtn.textContent = isDiffOpen ? 'Hide Diff' : 'Diff';
      diffBtn.addEventListener('click', () => {
        if (expandedDiffId === snap.id) {
          expandedDiffId = null;
        } else {
          expandedDiffId = snap.id;
          selectedDiffFile = '';
        }
        renderSnapshotsList(getActiveSession(), cachedSnapshots);
      });

      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'btn-mini btn-mini--accent';
      restoreBtn.textContent = 'Restore';
      restoreBtn.addEventListener('click', async () => {
        const active = getActiveSession();
        if (!active || active !== session) return;
        const label = snap.label || (snap.auto ? 'Auto snapshot' : 'this snapshot');
        const { confirmed } = await showConfirmModal({
          title: 'Restore Snapshot',
          message: `Restore "${label}" (${formatRelativeTime(snap.createdAt)})?\n\nCurrent project files will be overwritten for all peers.`,
          confirmLabel: 'Restore',
          cancelLabel: 'Cancel',
          danger: true,
        });
        if (!confirmed || getActiveSession() !== session) return;
        try {
          const res = restoreSnapshotToCollab(active.collab, snap);
          onAfterRestore?.(active, snap);
          const count = res?.fileCount ?? fileCount;
          showToast?.(
            `Restored snapshot (${count} file${count === 1 ? '' : 's'})`,
            'success'
          );
          renderSnapshotsList(active, cachedSnapshots);
        } catch (err) {
          showToast?.(
            err instanceof Error ? err.message : 'Failed to restore snapshot',
            'error'
          );
        }
      });

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn-mini btn-mini--danger';
      deleteBtn.textContent = 'Delete';
      deleteBtn.addEventListener('click', async () => {
        const active = getActiveSession();
        if (!active || active !== session) return;
        try {
          await deleteRoomSnapshot(active.roomId, snap.id);
          if (expandedDiffId === snap.id) expandedDiffId = null;
          await refreshSnapshots(active);
          showToast?.('Snapshot deleted', 'info', 2000);
        } catch {
          showToast?.('Failed to delete snapshot', 'error');
        }
      });

      actions.append(diffBtn, restoreBtn, deleteBtn);
      li.appendChild(actions);

      if (isDiffOpen) {
        renderDiffBox(li, snap, currentFilesSnapshot);
      }

      snapshotsListEl.appendChild(li);
    }
  }

  async function refreshSnapshots(session = getActiveSession()) {
    if (!session) {
      cachedSnapshots = [];
      if (snapshotsCountBadgeEl) snapshotsCountBadgeEl.textContent = '0';
      if (snapshotsListEl) snapshotsListEl.textContent = '';
      return [];
    }
    try {
      const list = await listRoomSnapshots(session.roomId);
      if (getActiveSession() !== session) return [];
      cachedSnapshots = Array.isArray(list) ? list : [];
      renderSnapshotsList(session, cachedSnapshots);
      return cachedSnapshots;
    } catch {
      cachedSnapshots = [];
      renderSnapshotsList(session, []);
      return [];
    }
  }

  async function autoSaveSnapshot(session = getActiveSession(), label = 'Auto (Compile)') {
    if (!session || !session.collab) return null;
    try {
      const filesSnapshot = session.collab.getSnapshot();
      const signature = computeSnapshotSignature(session.roomId, filesSnapshot);
      if (signature === lastAutoSavedSignature) {
        return null;
      }
      const saved = await saveRoomSnapshot(session.roomId, filesSnapshot, {
        label,
        auto: true,
      });
      if (saved) {
        lastAutoSavedSignature = signature;
        if (getActiveSession() === session) {
          await refreshSnapshots(session);
        }
      }
      return saved;
    } catch {
      return null;
    }
  }

  // --- Comments ---

  function updateAttachLineHint(loc) {
    if (loc && typeof loc.file === 'string' && loc.file) {
      currentCursorLoc = {
        file: loc.file,
        line: typeof loc.line === 'number' && loc.line > 0 ? loc.line : 1,
      };
    }
    if (commentAttachLineLabelEl) {
      if (currentCursorLoc?.file) {
        commentAttachLineLabelEl.textContent = `Attach ${currentCursorLoc.file}:${currentCursorLoc.line}`;
      } else {
        commentAttachLineLabelEl.textContent = 'Attach current line';
      }
    }
  }

  function applyCommentFilterButtons() {
    commentsFilterOpenBtn?.classList.toggle('is-active', commentFilter === 'open');
    commentsFilterOpenBtn?.setAttribute('aria-pressed', String(commentFilter === 'open'));
    commentsFilterAllBtn?.classList.toggle('is-active', commentFilter === 'all');
    commentsFilterAllBtn?.setAttribute('aria-pressed', String(commentFilter === 'all'));
  }

  function renderComments(session = getActiveSession()) {
    const all =
      session && typeof session.collab?.listComments === 'function'
        ? session.collab.listComments()
        : [];

    const unresolvedCount = all.filter((c) => c && !c.resolved).length;

    if (commentsBadgeEl) {
      if (unresolvedCount > 0) {
        commentsBadgeEl.hidden = false;
        commentsBadgeEl.textContent = unresolvedCount > 99 ? '99+' : String(unresolvedCount);
      } else {
        commentsBadgeEl.hidden = true;
        commentsBadgeEl.textContent = '';
      }
    }

    if (commentsCountBadgeEl) {
      commentsCountBadgeEl.textContent = String(unresolvedCount);
      commentsCountBadgeEl.title = `${unresolvedCount} open / ${all.length} total`;
    }

    if (!commentsListEl) return;
    commentsListEl.textContent = '';

    const visible = (commentFilter === 'open' ? all.filter((c) => c && !c.resolved) : all.slice())
      .filter(Boolean)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    if (visible.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'sidebar-empty-state';
      empty.textContent =
        commentFilter === 'open' && all.length > 0
          ? 'All comments resolved. Switch to "All" to review.'
          : 'No comments yet. Leave a note attached to the current file and line.';
      commentsListEl.appendChild(empty);
      return;
    }

    for (const comment of visible) {
      const li = document.createElement('li');
      li.className = `comment-card${comment.resolved ? ' is-resolved' : ''}`;

      const head = document.createElement('div');
      head.className = 'comment-head';

      const authorWrap = document.createElement('div');
      authorWrap.className = 'comment-author-wrap';

      const avatar = document.createElement('span');
      avatar.className = 'comment-avatar';
      avatar.style.backgroundColor = comment.color || '#268bd2';
      avatar.textContent = comment.initials || (comment.author ? comment.author.slice(0, 2).toUpperCase() : '?');

      const authorName = document.createElement('span');
      authorName.className = 'comment-author';
      authorName.textContent = comment.author || 'Anonymous';

      authorWrap.append(avatar, authorName);

      const timeEl = document.createElement('span');
      timeEl.className = 'comment-time';
      timeEl.textContent = formatRelativeTime(comment.createdAt);
      timeEl.title = formatAbsoluteTime(comment.createdAt);

      head.append(authorWrap, timeEl);
      li.appendChild(head);

      if (comment.file) {
        const locRow = document.createElement('div');
        locRow.className = 'comment-loc-row';

        const locBtn = document.createElement('button');
        locBtn.type = 'button';
        locBtn.className = 'comment-loc-btn';
        const hasLine = typeof comment.line === 'number' && comment.line > 0;
        locBtn.textContent = hasLine ? `${comment.file}:${comment.line}` : comment.file;
        locBtn.title = `Jump to ${locBtn.textContent}`;
        locBtn.addEventListener('click', () => {
          onJumpToLine?.(comment.file, hasLine ? comment.line : 1);
          onMobileCloseSidebar?.();
        });
        locRow.appendChild(locBtn);

        if (comment.resolved) {
          const resolvedTag = document.createElement('span');
          resolvedTag.className = 'comment-resolved-tag';
          resolvedTag.textContent = 'RESOLVED';
          locRow.appendChild(resolvedTag);
        }

        li.appendChild(locRow);
      } else if (comment.resolved) {
        const locRow = document.createElement('div');
        locRow.className = 'comment-loc-row';
        const resolvedTag = document.createElement('span');
        resolvedTag.className = 'comment-resolved-tag';
        resolvedTag.textContent = 'RESOLVED';
        locRow.appendChild(resolvedTag);
        li.appendChild(locRow);
      }

      const body = document.createElement('div');
      body.className = 'comment-text';
      body.textContent = comment.text || '';
      li.appendChild(body);

      const actions = document.createElement('div');
      actions.className = 'comment-actions';

      const resolveBtn = document.createElement('button');
      resolveBtn.type = 'button';
      resolveBtn.className = 'btn-mini';
      resolveBtn.textContent = comment.resolved ? 'Reopen' : 'Resolve';
      resolveBtn.addEventListener('click', () => {
        const active = getActiveSession();
        if (!active || active !== session) return;
        active.collab.toggleResolveComment?.(comment.id);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-mini btn-mini--danger';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => {
        const active = getActiveSession();
        if (!active || active !== session) return;
        active.collab.deleteComment?.(comment.id);
      });

      actions.append(resolveBtn, delBtn);
      li.appendChild(actions);

      commentsListEl.appendChild(li);
    }
  }

  function cleanup() {
    expandedDiffId = null;
    selectedDiffFile = DEFAULT_MAIN_FILE;
    cachedSnapshots = [];
    lastAutoSavedSignature = null;
    if (snapshotsListEl) snapshotsListEl.textContent = '';
    if (snapshotsCountBadgeEl) snapshotsCountBadgeEl.textContent = '0';
    if (commentsListEl) commentsListEl.textContent = '';
    if (commentsCountBadgeEl) commentsCountBadgeEl.textContent = '0';
    if (commentsBadgeEl) {
      commentsBadgeEl.hidden = true;
      commentsBadgeEl.textContent = '';
    }
  }

  // Event bindings
  snapshotForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const session = getActiveSession();
    if (!session) return;
    const label = snapshotLabelInput?.value?.trim() || '';
    try {
      const saved = await saveRoomSnapshot(session.roomId, session.collab.getSnapshot(), {
        label,
        auto: false,
      });
      if (!saved) {
        showToast?.('Local snapshot storage unavailable in this browser.', 'warn');
        return;
      }
      if (snapshotLabelInput) snapshotLabelInput.value = '';
      await refreshSnapshots(session);
      showToast?.(
        label ? `Saved snapshot "${label}"` : 'Saved manual snapshot',
        'success',
        2200
      );
    } catch {
      showToast?.('Failed to save snapshot.', 'error');
    }
  });

  commentForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const session = getActiveSession();
    if (!session) return;
    const text = commentInput?.value?.trim() || '';
    if (!text) {
      commentInput?.focus();
      return;
    }
    const attach = Boolean(commentAttachLineCheckbox?.checked);
    try {
      session.collab.addComment?.({
        text,
        file: attach ? currentCursorLoc?.file || DEFAULT_MAIN_FILE : null,
        line: attach ? currentCursorLoc?.line || 1 : null,
      });
      if (commentInput) commentInput.value = '';
    } catch (err) {
      showToast?.(err instanceof Error ? err.message : 'Could not post comment', 'error');
    }
  });

  commentsFilterOpenBtn?.addEventListener('click', () => {
    commentFilter = 'open';
    applyCommentFilterButtons();
    renderComments(getActiveSession());
  });

  commentsFilterAllBtn?.addEventListener('click', () => {
    commentFilter = 'all';
    applyCommentFilterButtons();
    renderComments(getActiveSession());
  });

  applyCommentFilterButtons();
  updateAttachLineHint(currentCursorLoc);

  return {
    refreshSnapshots,
    autoSaveSnapshot,
    renderComments,
    updateAttachLineHint,
    cleanup,
  };
}
