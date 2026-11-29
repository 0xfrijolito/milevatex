import * as collabMod from '../collaboration.js';
import { parseDocumentOutline } from '../latex-intel.js';
import { showConfirmModal } from './modal.js';
import { formatBytes, isTextUpload } from './utils.js';

const { DEFAULT_MAIN_FILE, MAX_BINARY_FILE_BYTES, normalizeFileName } = collabMod;
const FALLBACK_MAX_ROOM_TOTAL_BYTES = 6 * 1024 * 1024;
const textEncoder = new TextEncoder();

const OUTLINE_COMMAND_TAGS = {
  part: 'PT',
  chapter: 'CH',
  section: 'SEC',
  subsection: 'SUB',
  subsubsection: 'SS',
};

function getMaxRoomTotalBytes() {
  return typeof collabMod.MAX_ROOM_TOTAL_BYTES === 'number'
    ? collabMod.MAX_ROOM_TOTAL_BYTES
    : FALLBACK_MAX_ROOM_TOTAL_BYTES;
}

function getUtf8ByteLength(text) {
  return textEncoder.encode(String(text ?? '')).byteLength;
}

function estimateExistingFileBytes(session, filename) {
  if (!session?.collab) return 0;
  if (filename === DEFAULT_MAIN_FILE) {
    return getUtf8ByteLength(session.collab.mainText.toString());
  }
  const entry = session.collab.getFile(filename);
  if (!entry) return 0;
  if (entry.type === 'binary') {
    return entry.content instanceof Uint8Array ? entry.content.byteLength : 0;
  }
  return getUtf8ByteLength(entry.content);
}

function getCurrentTotalProjectBytes(session) {
  if (typeof session?.collab?.getTotalProjectBytes === 'function') {
    return session.collab.getTotalProjectBytes();
  }
  if (!session?.collab) return 0;
  let total = getUtf8ByteLength(session.collab.mainText.toString());
  for (const file of session.collab.listFiles()) {
    const entry = session.collab.getFile(file.name);
    if (!entry) continue;
    if (entry.type === 'binary') {
      total += entry.content instanceof Uint8Array ? entry.content.byteLength : 0;
    } else {
      total += getUtf8ByteLength(entry.content);
    }
  }
  return total;
}

/**
 * Applies a minimal prefix/suffix diff to a Y.Text inside a single transaction so
 * unchanged regions and remote collaborator cursors are preserved.
 */
function applyMinimalTextDiff(ydoc, yText, nextText) {
  const prevText = yText.toString();
  if (prevText === nextText) return;

  let prefix = 0;
  const minLen = Math.min(prevText.length, nextText.length);
  while (prefix < minLen && prevText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix++;
  }

  let prevEnd = prevText.length;
  let nextEnd = nextText.length;
  while (
    prevEnd > prefix &&
    nextEnd > prefix &&
    prevText.charCodeAt(prevEnd - 1) === nextText.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--;
    nextEnd--;
  }

  const deleteLen = prevEnd - prefix;
  const insertText = nextText.slice(prefix, nextEnd);

  ydoc.transact(() => {
    if (deleteLen > 0) {
      yText.delete(prefix, deleteLen);
    }
    if (insertText.length > 0) {
      yText.insert(prefix, insertText);
    }
  });
}

function sanitizeZipEntryPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const cleaned = rawPath
    .replace(/\0/g, '')
    .replace(/\\/g, '/')
    .replace(/^[a-zA-Z]:/, '')
    .replace(/^\/+/, '');
  if (!cleaned) return null;

  const segments = cleaned.split('/').filter(Boolean);
  if (segments.length === 0) return null;

  for (const seg of segments) {
    if (seg === '.' || seg === '..') return null;
    if (seg === '__MACOSX') return null;
  }

  const baseName = segments[segments.length - 1];
  if (baseName === '.DS_Store' || baseName === 'Thumbs.db' || baseName.startsWith('._')) {
    return null;
  }

  return segments.join('/');
}

function groupRemotePeersByFile(peers) {
  /** @type {Map<string, Array<{ name: string, color: string }>>} */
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

function buildFileTree(allFiles) {
  const root = { name: '', path: '', folders: new Map(), files: [] };

  for (const file of allFiles) {
    const parts = file.name.split('/');
    if (parts.length === 1) {
      root.files.push({ ...file, displayName: file.name });
      continue;
    }

    let node = root;
    let currentPath = '';
    for (let i = 0; i < parts.length - 1; i++) {
      const folderName = parts[i];
      currentPath = currentPath ? `${currentPath}/${folderName}` : folderName;
      let child = node.folders.get(folderName);
      if (!child) {
        child = { name: folderName, path: currentPath, folders: new Map(), files: [] };
        node.folders.set(folderName, child);
      }
      node = child;
    }
    node.files.push({ ...file, displayName: parts[parts.length - 1] });
  }

  return root;
}

function countTreeFiles(node) {
  let total = node.files.length;
  for (const sub of node.folders.values()) {
    total += countTreeFiles(sub);
  }
  return total;
}

async function confirmOverwriteAction(title, message) {
  const { confirmed } = await showConfirmModal({
    title,
    message,
    confirmLabel: 'Overwrite',
    cancelLabel: 'Keep Existing',
    danger: true,
  });
  return confirmed;
}

export function createExplorerController({
  elements,
  getActiveSession,
  onOpenFile,
  onCloseTab,
  onRenderTabs,
  onRenameFile,
  onDeleteFile,
  onJumpToLine,
  onMobileFileOpen,
  showToast,
}) {
  const {
    sidebarEl,
    newFileBtn,
    uploadFileBtn,
    fileUploadInput,
    newFileForm,
    newFileInput,
    cancelNewFileBtn,
    fileCountBadgeEl,
    fileListEl,
    outlineToggleBtn,
    outlineCountEl,
    outlineListEl,
    outlineBodyEl,
  } = elements;

  const activeDeleteTimers = new Set();
  let outlineCollapsed = Boolean(
    outlineBodyEl?.hidden || outlineToggleBtn?.getAttribute('aria-expanded') === 'false'
  );

  function syncOutlineCollapseUi() {
    if (outlineBodyEl) {
      outlineBodyEl.hidden = outlineCollapsed;
    } else if (outlineListEl) {
      outlineListEl.hidden = outlineCollapsed;
    }
    if (outlineToggleBtn) {
      outlineToggleBtn.setAttribute('aria-expanded', String(!outlineCollapsed));
      outlineToggleBtn.classList.toggle('is-collapsed', outlineCollapsed);
      const chevronEl = outlineToggleBtn.querySelector('.outline-chevron, .folder-chevron');
      if (chevronEl) {
        chevronEl.textContent = outlineCollapsed ? '>' : 'v';
      } else {
        const labelEl = outlineToggleBtn.querySelector('.project-section-label');
        if (labelEl && typeof labelEl.textContent === 'string') {
          const stripped = labelEl.textContent.replace(/^[v>]\s*/i, '');
          labelEl.textContent = `${outlineCollapsed ? '>' : 'v'} ${stripped}`;
        }
      }
    }
  }

  function downloadProjectFile(session, filename) {
    if (!session?.collab || !filename) return;
    let blob;
    if (filename === DEFAULT_MAIN_FILE) {
      const content = session.collab.mainText?.toString?.() ?? '';
      blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    } else {
      const entry = session.collab.getFile(filename);
      if (!entry) {
        showToast?.(`File "${filename}" could not be found.`, 'error');
        return;
      }
      if (entry.type === 'binary') {
        const bytes = entry.content instanceof Uint8Array ? entry.content : new Uint8Array(0);
        blob = new Blob([bytes], { type: entry.mimeType || 'application/octet-stream' });
      } else {
        blob = new Blob([String(entry.content ?? '')], { type: 'text/plain;charset=utf-8' });
      }
    }

    const baseName = filename.split('/').pop() || filename;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = baseName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderOutline(text, filename = DEFAULT_MAIN_FILE, activeLine = null) {
    const items = parseDocumentOutline(
      typeof text === 'string' ? text : '',
      filename || DEFAULT_MAIN_FILE
    );

    if (outlineCountEl) {
      outlineCountEl.textContent = String(items.length);
    }

    if (!outlineListEl) return;
    outlineListEl.textContent = '';

    if (items.length === 0) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'outline-empty';
      emptyLi.textContent = 'No sections found';
      outlineListEl.appendChild(emptyLi);
      return;
    }

    let activeIndex = -1;
    if (typeof activeLine === 'number' && Number.isFinite(activeLine) && activeLine >= 1) {
      for (let i = 0; i < items.length; i++) {
        if (items[i].line <= activeLine) {
          activeIndex = i;
        } else {
          break;
        }
      }
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const isActive = i === activeIndex;
      const li = document.createElement('li');
      li.className = `outline-item outline-item--lvl-${item.level}`;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `outline-btn${isActive ? ' is-active' : ''}`;
      btn.title = `${item.title} (${item.file}:${item.line})`;
      if (isActive) {
        btn.setAttribute('aria-current', 'location');
      }

      const tag = document.createElement('span');
      tag.className = 'outline-tag';
      tag.textContent = OUTLINE_COMMAND_TAGS[item.command] || 'SEC';

      const title = document.createElement('span');
      title.className = 'outline-title';
      title.textContent = item.title;

      const lineSpan = document.createElement('span');
      lineSpan.className = 'outline-line';
      lineSpan.textContent = `:${item.line}`;

      btn.append(tag, title, lineSpan);
      btn.addEventListener('click', () => {
        onJumpToLine?.(item.file, item.line);
        onMobileFileOpen?.(item.file);
      });

      li.appendChild(btn);
      outlineListEl.appendChild(li);
    }
  }

  function clearPendingDeleteTimers() {
    for (const timerId of activeDeleteTimers) {
      clearTimeout(timerId);
    }
    activeDeleteTimers.clear();
  }

  function getCollapsedFolders(session) {
    if (!(session.collapsedFolders instanceof Set)) {
      session.collapsedFolders = new Set();
    }
    return session.collapsedFolders;
  }

  function expandAncestorsForFile(session, filename) {
    if (!filename || !filename.includes('/')) return;
    const collapsed = getCollapsedFolders(session);
    const parts = filename.split('/');
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
      collapsed.delete(prefix);
    }
  }

  function renderFileList(files, peers = null) {
    clearPendingDeleteTimers();
    if (!fileListEl) return;

    const focusedFolderPath =
      document.activeElement?.classList?.contains('folder-toggle')
        ? document.activeElement.dataset.folderPath
        : null;

    fileListEl.textContent = '';
    const session = getActiveSession();
    if (!session) return;

    const collapsedFolders = getCollapsedFolders(session);
    if (session.renamingFile) {
      expandAncestorsForFile(session, session.renamingFile);
    }

    const peerList = Array.isArray(peers) ? peers : session.collab.getPeers?.() || [];
    const peersByFile = groupRemotePeersByFile(peerList);

    const allFiles = [
      { name: DEFAULT_MAIN_FILE, type: 'text', isMain: true, size: session.collab.mainText.length },
      ...files.map((f) => ({ ...f, isMain: false })),
    ];

    if (fileCountBadgeEl) {
      fileCountBadgeEl.textContent = String(allFiles.length);
    }

    const renderFileRow = (file, depth) => {
      const isActive = file.name === session.activeFile;
      const li = document.createElement('li');
      li.className = `file-row${isActive ? ' is-active' : ''}${depth > 0 ? ' is-nested' : ''}`;
      li.style.setProperty('--tree-depth', String(depth));

      const sigil = document.createElement('span');
      if (file.type === 'binary') {
        sigil.className = 'file-sigil file-sigil--binary';
        sigil.textContent = '@';
      } else if (/\.tex$/i.test(file.name)) {
        sigil.className = 'file-sigil file-sigil--tex';
        sigil.textContent = '#';
      } else {
        sigil.className = 'file-sigil file-sigil--text';
        sigil.textContent = '#';
      }

      if (!file.isMain && session.renamingFile === file.name) {
        const mainWrap = document.createElement('div');
        mainWrap.className = 'file-row-main';
        if (depth > 0) {
          mainWrap.style.paddingLeft = `${depth * 14 + 4}px`;
        }
        mainWrap.appendChild(sigil);

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'file-rename-input';
        input.value = file.name;
        input.setAttribute('aria-label', `Rename ${file.name}`);
        input.addEventListener('click', (e) => e.stopPropagation());
        let finished = false;
        const commitRename = () => {
          if (finished) return;
          finished = true;
          if (getActiveSession() !== session) return;
          const rawNext = input.value.trim();
          session.renamingFile = null;
          if (rawNext) {
            try {
              const nextName = normalizeFileName(rawNext);
              if (nextName === file.name) {
                renderFileList(session.collab.listFiles());
                return;
              }
              const wasActive = session.activeFile === file.name;
              // Snapshot active aux editor cursor/scroll before rename so it survives re-mount
              if (wasActive && session.auxEditorView && session.auxEditorFile === file.name) {
                if (!(session.tabViewStates instanceof Map)) {
                  session.tabViewStates = new Map();
                }
                const sel = session.auxEditorView.state.selection.main;
                const scroller = session.auxEditorView.scrollDOM;
                session.tabViewStates.set(file.name, {
                  anchor: sel.anchor,
                  head: sel.head,
                  scrollTop: scroller ? scroller.scrollTop : 0,
                  scrollLeft: scroller ? scroller.scrollLeft : 0,
                });
              }
              session.pendingRename = { oldName: file.name, newName: nextName };
              try {
                session.collab.renameFile(file.name, nextName);
              } finally {
                session.pendingRename = null;
              }

              if (session.tabViewStates instanceof Map && session.tabViewStates.has(file.name)) {
                const savedViewState = session.tabViewStates.get(file.name);
                session.tabViewStates.delete(file.name);
                session.tabViewStates.set(nextName, savedViewState);
              }

              expandAncestorsForFile(session, nextName);
              onRenameFile?.(file.name, nextName);
              if (wasActive) {
                onOpenFile(nextName);
              } else {
                onRenderTabs();
                renderFileList(session.collab.listFiles());
              }
              showToast(`Renamed to ${nextName}`, 'info');
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'Rename failed', 'error');
              renderFileList(session.collab.listFiles());
            }
          } else {
            renderFileList(session.collab.listFiles());
          }
        };
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitRename();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            if (finished) return;
            finished = true;
            session.renamingFile = null;
            renderFileList(session.collab.listFiles());
          }
        });
        input.addEventListener('blur', commitRename);
        mainWrap.appendChild(input);
        li.appendChild(mainWrap);
        queueMicrotask(() => {
          input.focus();
          input.select();
        });
      } else {
        const selectBtn = document.createElement('button');
        selectBtn.type = 'button';
        selectBtn.className = 'file-row-select';
        if (depth > 0) {
          selectBtn.style.paddingLeft = `${depth * 14 + 8}px`;
        }
        if (isActive) {
          selectBtn.setAttribute('aria-current', 'page');
        }
        selectBtn.title = file.name;

        selectBtn.appendChild(sigil);

        const nameSpan = document.createElement('span');
        nameSpan.className = 'file-name';
        nameSpan.textContent = file.displayName || file.name;
        selectBtn.appendChild(nameSpan);

        const filePeers = peersByFile.get(file.name);
        if (filePeers && filePeers.length > 0) {
          const dotsWrap = document.createElement('span');
          dotsWrap.className = 'peer-presence-dots';
          dotsWrap.setAttribute('aria-hidden', 'true');
          for (const peer of filePeers.slice(0, 4)) {
            const dot = document.createElement('span');
            dot.className = 'peer-presence-dot';
            dot.style.backgroundColor = peer.color;
            dot.title = `${peer.name} is viewing ${file.name}`;
            dotsWrap.appendChild(dot);
          }
          selectBtn.appendChild(dotsWrap);
          selectBtn.title = `${file.name} — ${filePeers.map((p) => p.name).join(', ')}`;
        }

        if (file.type === 'binary' && typeof file.size === 'number') {
          const metaSpan = document.createElement('span');
          metaSpan.className = 'file-meta';
          metaSpan.textContent = formatBytes(file.size);
          selectBtn.appendChild(metaSpan);
        }

        selectBtn.addEventListener('click', () => {
          if (session.renamingFile) return;
          onOpenFile(file.name);
          onMobileFileOpen?.(file.name);
        });

        li.appendChild(selectBtn);

        const actions = document.createElement('div');
        actions.className = 'file-row-actions';

        const downloadBtn = document.createElement('button');
        downloadBtn.type = 'button';
        downloadBtn.className = 'file-action-btn';
        downloadBtn.title = `Download ${file.name}`;
        downloadBtn.setAttribute('aria-label', `Download ${file.name}`);
        downloadBtn.textContent = '↓';
        downloadBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          downloadProjectFile(session, file.name);
        });
        actions.appendChild(downloadBtn);

        if (!file.isMain) {
          const renameBtn = document.createElement('button');
          renameBtn.type = 'button';
          renameBtn.className = 'file-action-btn';
          renameBtn.title = `Rename ${file.name}`;
          renameBtn.setAttribute('aria-label', `Rename ${file.name}`);
          renameBtn.textContent = '✎';
          renameBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            session.renamingFile = file.name;
            renderFileList(session.collab.listFiles());
          });

          const deleteBtn = document.createElement('button');
          deleteBtn.type = 'button';
          deleteBtn.className = 'file-action-btn file-action-btn--delete';
          deleteBtn.title = `Delete ${file.name}`;
          deleteBtn.setAttribute('aria-label', `Delete ${file.name}`);
          deleteBtn.textContent = '×';

          let confirmPending = false;
          let confirmTimer = null;
          const resetDeleteConfirm = () => {
            if (confirmTimer !== null) {
              clearTimeout(confirmTimer);
              activeDeleteTimers.delete(confirmTimer);
              confirmTimer = null;
            }
            if (!confirmPending) return;
            confirmPending = false;
            deleteBtn.classList.remove('is-confirming');
            deleteBtn.textContent = '×';
            deleteBtn.title = `Delete ${file.name}`;
            deleteBtn.setAttribute('aria-label', `Delete ${file.name}`);
            li.classList.remove('is-confirming-delete');
          };

          deleteBtn.addEventListener('blur', resetDeleteConfirm);
          li.addEventListener('mouseleave', resetDeleteConfirm);
          deleteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (!confirmPending) {
              confirmPending = true;
              deleteBtn.classList.add('is-confirming');
              deleteBtn.textContent = 'DEL?';
              deleteBtn.title = `Click again to delete ${file.name}`;
              deleteBtn.setAttribute('aria-label', `Confirm delete ${file.name}`);
              li.classList.add('is-confirming-delete');
              confirmTimer = setTimeout(() => {
                if (confirmTimer !== null) {
                  activeDeleteTimers.delete(confirmTimer);
                  confirmTimer = null;
                }
                resetDeleteConfirm();
              }, 3000);
              activeDeleteTimers.add(confirmTimer);
              return;
            }
            resetDeleteConfirm();
            if (session.tabViewStates instanceof Map) {
              session.tabViewStates.delete(file.name);
            }
            session.collab.deleteFile(file.name);
            onDeleteFile?.(file.name);
            onCloseTab(file.name);
            showToast(`Deleted ${file.name}`, 'info');
          });

          actions.append(renameBtn, deleteBtn);
        }

        li.appendChild(actions);
      }

      fileListEl.appendChild(li);
    };

    const renderTreeNode = (node, depth) => {
      // Sort files: keep main.tex first at root, then alphabetical
      const sortedFiles = [...node.files].sort((a, b) => {
        if (a.isMain) return -1;
        if (b.isMain) return 1;
        return (a.displayName || a.name).localeCompare(b.displayName || b.name);
      });

      const sortedFolders = Array.from(node.folders.values()).sort((a, b) =>
        a.name.localeCompare(b.name)
      );

      // Root files stay at top level above folders; inside folders, subfolders appear before files
      if (depth === 0) {
        for (const file of sortedFiles) {
          renderFileRow(file, 0);
        }
      }

      for (const folder of sortedFolders) {
        const isCollapsed = collapsedFolders.has(folder.path);
        const folderLi = document.createElement('li');
        folderLi.className = `folder-row${isCollapsed ? ' is-collapsed' : ''}`;
        folderLi.style.setProperty('--tree-depth', String(depth));

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'folder-toggle';
        toggleBtn.dataset.folderPath = folder.path;
        toggleBtn.setAttribute('aria-expanded', String(!isCollapsed));
        toggleBtn.title = `${folder.path}/`;
        if (depth > 0) {
          toggleBtn.style.paddingLeft = `${depth * 14 + 8}px`;
        }

        const chevron = document.createElement('span');
        chevron.className = 'folder-chevron';
        chevron.setAttribute('aria-hidden', 'true');
        chevron.textContent = isCollapsed ? '>' : 'v';

        const folderName = document.createElement('span');
        folderName.className = 'folder-name';
        folderName.textContent = `${folder.name}/`;

        const folderCount = document.createElement('span');
        folderCount.className = 'folder-count';
        folderCount.textContent = String(countTreeFiles(folder));

        toggleBtn.append(chevron, folderName, folderCount);
        toggleBtn.addEventListener('click', () => {
          if (collapsedFolders.has(folder.path)) {
            collapsedFolders.delete(folder.path);
          } else {
            collapsedFolders.add(folder.path);
          }
          renderFileList(session.collab.listFiles());
        });

        folderLi.appendChild(toggleBtn);
        fileListEl.appendChild(folderLi);

        if (!isCollapsed) {
          renderTreeNode(folder, depth + 1);
        }
      }

      if (depth > 0) {
        for (const file of sortedFiles) {
          renderFileRow(file, depth);
        }
      }
    };

    const tree = buildFileTree(allFiles);
    renderTreeNode(tree, 0);

    if (focusedFolderPath) {
      const targetToggle = Array.from(fileListEl.querySelectorAll('.folder-toggle')).find(
        (btn) => btn.dataset.folderPath === focusedFolderPath
      );
      if (targetToggle) {
        targetToggle.focus();
      }
    }
  }

  async function importZipArchive(session, zipFile) {
    const maxRoomBytes = getMaxRoomTotalBytes();

    let JSZip;
    try {
      ({ default: JSZip } = await import('jszip'));
    } catch {
      showToast('ZIP import library failed to load.', 'error', 4500);
      return 0;
    }

    let archive;
    try {
      const buf = await zipFile.arrayBuffer();
      if (getActiveSession() !== session) return 0;
      archive = await JSZip.loadAsync(buf);
    } catch {
      showToast(`Failed to read "${zipFile.name}" as a valid .zip archive.`, 'error', 4500);
      return 0;
    }

    const rawEntries = [];
    archive.forEach((relativePath, zipEntry) => {
      if (zipEntry.dir) return;
      const sanitized = sanitizeZipEntryPath(relativePath);
      if (!sanitized) return;
      rawEntries.push({ path: sanitized, zipEntry });
    });

    if (rawEntries.length === 0) {
      showToast(`No importable files found in "${zipFile.name}".`, 'warn', 4000);
      return 0;
    }

    // If all entries share a single wrapper folder containing main.tex, strip the wrapper prefix
    const firstSegments = new Set(rawEntries.map((e) => e.path.split('/')[0]));
    const allNested = rawEntries.every((e) => e.path.includes('/'));
    if (firstSegments.size === 1 && allNested) {
      const wrapper = Array.from(firstSegments)[0];
      const hasWrappedMain = rawEntries.some((e) => e.path === `${wrapper}/${DEFAULT_MAIN_FILE}`);
      if (hasWrappedMain) {
        const prefix = `${wrapper}/`;
        for (const item of rawEntries) {
          item.path = item.path.slice(prefix.length);
        }
      }
    }

    const candidates = [];
    let skippedInvalid = 0;
    let skippedTooLarge = 0;
    let skippedRoomQuota = 0;
    let projectedTotal = getCurrentTotalProjectBytes(session);

    for (const item of rawEntries) {
      if (getActiveSession() !== session) return 0;

      let cleanName;
      try {
        cleanName = normalizeFileName(item.path);
      } catch {
        skippedInvalid += 1;
        continue;
      }

      const isText = isTextUpload({ name: cleanName, type: '' });
      let entryData;
      let entryBytes;
      try {
        if (isText) {
          const text = await item.zipEntry.async('string');
          entryBytes = getUtf8ByteLength(text);
          entryData = { type: 'text', content: text, mimeType: 'text/plain' };
        } else {
          const bytes = await item.zipEntry.async('uint8array');
          entryBytes = bytes.byteLength;
          entryData = { type: 'binary', content: bytes, mimeType: 'application/octet-stream' };
        }
      } catch {
        skippedInvalid += 1;
        continue;
      }

      if (entryBytes > MAX_BINARY_FILE_BYTES) {
        skippedTooLarge += 1;
        continue;
      }

      const prevBytes = estimateExistingFileBytes(session, cleanName);
      const nextProjected = projectedTotal - prevBytes + entryBytes;
      if (nextProjected > maxRoomBytes) {
        skippedRoomQuota += 1;
        continue;
      }

      projectedTotal = nextProjected;
      candidates.push({ name: cleanName, entry: entryData });
    }

    if (getActiveSession() !== session) return 0;

    let importedCount = 0;
    let replacedMain = false;

    const mainCandidate = candidates.find((c) => c.name === DEFAULT_MAIN_FILE && c.entry.type === 'text');
    const auxCandidates = candidates.filter((c) => c.name !== DEFAULT_MAIN_FILE);

    if (mainCandidate) {
      const hasExistingMain = session.collab.mainText.length > 0;
      const allowOverwriteMain =
        !hasExistingMain ||
        (await confirmOverwriteAction(
          'Overwrite main.tex',
          `Overwrite ${DEFAULT_MAIN_FILE} with the version from "${zipFile.name}"?`
        ));
      if (getActiveSession() !== session) return importedCount;
      if (allowOverwriteMain) {
        applyMinimalTextDiff(session.collab.ydoc, session.collab.mainText, mainCandidate.entry.content);
        replacedMain = true;
        importedCount += 1;
      }
    }

    const existingAuxConflicts = auxCandidates.filter((c) => Boolean(session.collab.getFile(c.name)));
    let overwriteExistingAux = true;
    if (existingAuxConflicts.length > 0) {
      const preview = existingAuxConflicts
        .slice(0, 3)
        .map((c) => c.name)
        .join(', ');
      const extra = existingAuxConflicts.length > 3 ? ` and ${existingAuxConflicts.length - 3} more` : '';
      overwriteExistingAux = await confirmOverwriteAction(
        'Overwrite Existing Files',
        `Overwrite ${existingAuxConflicts.length} existing file${existingAuxConflicts.length === 1 ? '' : 's'} (${preview}${extra}) from "${zipFile.name}"?`
      );
      if (getActiveSession() !== session) return importedCount;
    }

    for (const candidate of auxCandidates) {
      if (getActiveSession() !== session) return importedCount;
      if (!overwriteExistingAux && session.collab.getFile(candidate.name)) {
        continue;
      }
      try {
        session.collab.setFile(candidate.name, candidate.entry);
        importedCount += 1;
      } catch (err) {
        skippedRoomQuota += 1;
        showToast(
          err instanceof Error ? err.message : `Skipped ${candidate.name}`,
          'error',
          4000
        );
      }
    }

    if (replacedMain) {
      onOpenFile(DEFAULT_MAIN_FILE);
    }

    const warnings = [];
    if (skippedTooLarge > 0) warnings.push(`${skippedTooLarge} exceeded 2MB/file`);
    if (skippedRoomQuota > 0) warnings.push(`${skippedRoomQuota} exceeded 6MB room limit`);
    if (skippedInvalid > 0) warnings.push(`${skippedInvalid} invalid`);

    if (importedCount > 0) {
      const suffix = warnings.length > 0 ? ` (skipped: ${warnings.join(', ')})` : '';
      showToast(
        `Imported ${importedCount} file${importedCount === 1 ? '' : 's'} from ${zipFile.name}${suffix}`,
        warnings.length > 0 ? 'warn' : 'success',
        4500
      );
    } else if (warnings.length > 0) {
      showToast(
        `Could not import "${zipFile.name}" (${warnings.join(', ')}).`,
        'error',
        5000
      );
    }

    return importedCount;
  }

  async function handleFileUploads(fileList) {
    const session = getActiveSession();
    if (!session || !fileList || fileList.length === 0) return;
    let addedCount = 0;
    const maxRoomBytes = getMaxRoomTotalBytes();

    for (const file of Array.from(fileList)) {
      if (getActiveSession() !== session) return;

      if (/\.zip$/i.test(file.name)) {
        await importZipArchive(session, file);
        continue;
      }

      if (file.size > MAX_BINARY_FILE_BYTES) {
        showToast(
          `Skipped "${file.name}": exceeds 2MB file size limit (${formatBytes(file.size)}).`,
          'error',
          4500
        );
        continue;
      }

      let normalizedName;
      try {
        normalizedName = normalizeFileName(file.name);
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : `Invalid filename "${file.name}"`,
          'error',
          4500
        );
        continue;
      }

      if (normalizedName === DEFAULT_MAIN_FILE) {
        const hasExistingMain = session.collab.mainText.length > 0;
        if (hasExistingMain) {
          const allowOverwrite = await confirmOverwriteAction(
            'Overwrite main.tex',
            `Overwrite existing ${DEFAULT_MAIN_FILE} with uploaded "${file.name}"?`
          );
          if (getActiveSession() !== session) return;
          if (!allowOverwrite) continue;
        }
        const text = await file.text();
        if (getActiveSession() !== session) return;
        const textBytes = getUtf8ByteLength(text);
        if (textBytes > MAX_BINARY_FILE_BYTES) {
          showToast(
            `Skipped "${file.name}": exceeds 2MB file size limit (${formatBytes(textBytes)}).`,
            'error',
            4500
          );
          continue;
        }
        const projected =
          getCurrentTotalProjectBytes(session) -
          estimateExistingFileBytes(session, DEFAULT_MAIN_FILE) +
          textBytes;
        if (projected > maxRoomBytes) {
          showToast(
            `Skipped "${file.name}": exceeds 6MB room total size limit.`,
            'error',
            4500
          );
          continue;
        }
        applyMinimalTextDiff(session.collab.ydoc, session.collab.mainText, text);
        onOpenFile(DEFAULT_MAIN_FILE);
        showToast(`Replaced ${DEFAULT_MAIN_FILE} contents`, 'info');
        continue;
      }

      if (session.collab.getFile(normalizedName)) {
        const allowOverwrite = await confirmOverwriteAction(
          'Overwrite Existing File',
          `Overwrite existing file "${normalizedName}"?`
        );
        if (getActiveSession() !== session) return;
        if (!allowOverwrite) {
          continue;
        }
      }

      try {
        if (isTextUpload(file)) {
          const text = await file.text();
          if (getActiveSession() !== session) return;
          const textBytes = getUtf8ByteLength(text);
          const projected =
            getCurrentTotalProjectBytes(session) -
            estimateExistingFileBytes(session, normalizedName) +
            textBytes;
          if (projected > maxRoomBytes) {
            showToast(
              `Skipped "${normalizedName}": exceeds 6MB room total size limit.`,
              'error',
              4500
            );
            continue;
          }
          session.collab.setFile(normalizedName, {
            type: 'text',
            content: text,
            mimeType: file.type || 'text/plain',
          });
          addedCount += 1;
        } else {
          const buf = await file.arrayBuffer();
          if (getActiveSession() !== session) return;
          const projected =
            getCurrentTotalProjectBytes(session) -
            estimateExistingFileBytes(session, normalizedName) +
            buf.byteLength;
          if (projected > maxRoomBytes) {
            showToast(
              `Skipped "${normalizedName}": exceeds 6MB room total size limit.`,
              'error',
              4500
            );
            continue;
          }
          session.collab.setFile(normalizedName, {
            type: 'binary',
            content: new Uint8Array(buf),
            mimeType: file.type || 'application/octet-stream',
          });
          addedCount += 1;
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : `Failed to upload ${file.name}`,
          'error',
          4500
        );
      }
    }

    if (addedCount > 0) {
      showToast(`Added ${addedCount} file${addedCount === 1 ? '' : 's'} to project`, 'success');
    }
  }

  function cleanupDom() {
    clearPendingDeleteTimers();
    if (fileListEl) fileListEl.textContent = '';
    if (newFileForm) newFileForm.hidden = true;
    if (outlineListEl) outlineListEl.textContent = '';
    if (outlineCountEl) outlineCountEl.textContent = '0';
  }

  outlineToggleBtn?.addEventListener('click', () => {
    outlineCollapsed = !outlineCollapsed;
    syncOutlineCollapseUi();
  });
  syncOutlineCollapseUi();

  // Keyboard navigation across explorer rows (ArrowUp/ArrowDown/Home/End)
  fileListEl?.addEventListener('keydown', (e) => {
    if (
      e.key !== 'ArrowDown' &&
      e.key !== 'ArrowUp' &&
      e.key !== 'Home' &&
      e.key !== 'End'
    ) {
      return;
    }
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
      return;
    }
    const items = Array.from(fileListEl.querySelectorAll('.file-row-select, .folder-toggle'));
    if (items.length === 0) return;
    const current = e.target.closest?.('.file-row-select, .folder-toggle');
    const idx = current ? items.indexOf(current) : -1;
    if (idx === -1) return;

    e.preventDefault();
    let nextIdx = idx;
    if (e.key === 'ArrowDown') nextIdx = (idx + 1) % items.length;
    else if (e.key === 'ArrowUp') nextIdx = (idx - 1 + items.length) % items.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = items.length - 1;
    items[nextIdx].focus();
  });

  // Bind events
  newFileBtn?.addEventListener('click', () => {
    if (!getActiveSession() || !newFileForm) return;
    newFileForm.hidden = false;
    newFileInput.value = '';
    newFileInput.focus();
  });

  cancelNewFileBtn?.addEventListener('click', () => {
    if (newFileForm) newFileForm.hidden = true;
  });

  newFileForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const session = getActiveSession();
    if (!session) return;
    const rawName = newFileInput?.value.trim() || '';
    if (!rawName) return;
    try {
      const normalizedName = normalizeFileName(rawName);
      if (normalizedName === DEFAULT_MAIN_FILE || session.collab.getFile(normalizedName)) {
        showToast(`"${normalizedName}" already exists.`, 'warn');
        return;
      }
      const starter = /\.bib$/i.test(normalizedName)
        ? '@article{example2026,\n  author  = {Author, A.},\n  title   = {Sample Reference},\n  journal = {Journal of LaTeX},\n  year    = {2026}\n}\n'
        : /\.tex$/i.test(normalizedName)
        ? `% ${normalizedName}\n`
        : '';
      session.collab.setFile(normalizedName, {
        type: 'text',
        content: starter,
        mimeType: 'text/plain',
      });
      expandAncestorsForFile(session, normalizedName);
      newFileForm.hidden = true;
      onOpenFile(normalizedName);
      onMobileFileOpen?.(normalizedName);
      showToast(`Created ${normalizedName}`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Invalid filename', 'error');
    }
  });

  uploadFileBtn?.addEventListener('click', () => {
    if (!getActiveSession()) return;
    fileUploadInput?.click();
  });

  fileUploadInput?.addEventListener('change', async () => {
    await handleFileUploads(fileUploadInput.files);
    fileUploadInput.value = '';
  });

  // Drag & Drop onto Explorer Sidebar
  sidebarEl?.addEventListener('dragover', (e) => {
    if (!getActiveSession()) return;
    e.preventDefault();
    sidebarEl.classList.add('is-drag-over');
  });

  sidebarEl?.addEventListener('dragleave', (e) => {
    if (!sidebarEl.contains(e.relatedTarget)) {
      sidebarEl.classList.remove('is-drag-over');
    }
  });

  sidebarEl?.addEventListener('drop', async (e) => {
    if (!getActiveSession()) return;
    e.preventDefault();
    sidebarEl.classList.remove('is-drag-over');
    if (e.dataTransfer?.files?.length) {
      await handleFileUploads(e.dataTransfer.files);
    }
  });

  return {
    renderFileList,
    renderOutline,
    handleFileUploads,
    cleanupDom,
  };
}
