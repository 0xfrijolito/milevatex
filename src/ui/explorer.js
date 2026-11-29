import { DEFAULT_MAIN_FILE, MAX_BINARY_FILE_BYTES, normalizeFileName } from '../collaboration.js';
import { formatBytes, isTextUpload } from './utils.js';

export function createExplorerController({
  elements,
  getActiveSession,
  onOpenFile,
  onCloseTab,
  onRenderTabs,
  onRenameFile,
  onDeleteFile,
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
  } = elements;

  const activeDeleteTimers = new Set();

  function clearPendingDeleteTimers() {
    for (const timerId of activeDeleteTimers) {
      clearTimeout(timerId);
    }
    activeDeleteTimers.clear();
  }

  function renderFileList(files) {
    clearPendingDeleteTimers();
    if (!fileListEl) return;
    fileListEl.textContent = '';
    const session = getActiveSession();
    if (!session) return;

    const allFiles = [
      { name: DEFAULT_MAIN_FILE, type: 'text', isMain: true, size: session.collab.mainText.length },
      ...files.map((f) => ({ ...f, isMain: false })),
    ];

    if (fileCountBadgeEl) {
      fileCountBadgeEl.textContent = String(allFiles.length);
    }

    for (const file of allFiles) {
      const li = document.createElement('li');
      li.className = `file-row${file.name === session.activeFile ? ' is-active' : ''}`;
      li.role = 'option';
      li.tabIndex = 0;
      li.setAttribute('aria-selected', String(file.name === session.activeFile));

      const mainWrap = document.createElement('div');
      mainWrap.className = 'file-row-main';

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
      mainWrap.appendChild(sigil);

      if (!file.isMain && session.renamingFile === file.name) {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'file-rename-input';
        input.value = file.name;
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
              const tabIdx = session.openTabs.indexOf(file.name);
              session.collab.renameFile(file.name, nextName);
              if (tabIdx !== -1) session.openTabs[tabIdx] = nextName;
              onRenameFile?.(file.name, nextName);
              if (wasActive) {
                session.activeFile = nextName;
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
        queueMicrotask(() => {
          input.focus();
          input.select();
        });
      } else {
        const nameSpan = document.createElement('span');
        nameSpan.className = 'file-name';
        nameSpan.textContent = file.name;
        nameSpan.title = file.name;
        mainWrap.appendChild(nameSpan);
      }

      li.appendChild(mainWrap);

      if (file.type === 'binary' && typeof file.size === 'number') {
        const metaSpan = document.createElement('span');
        metaSpan.className = 'file-meta';
        metaSpan.textContent = formatBytes(file.size);
        li.appendChild(metaSpan);
      }

      if (!file.isMain && session.renamingFile !== file.name) {
        const actions = document.createElement('div');
        actions.className = 'file-row-actions';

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
          session.collab.deleteFile(file.name);
          onDeleteFile?.(file.name);
          onCloseTab(file.name);
          showToast(`Deleted ${file.name}`, 'info');
        });

        actions.append(renameBtn, deleteBtn);
        li.appendChild(actions);
      }

      li.addEventListener('click', () => {
        if (session.renamingFile) return;
        onOpenFile(file.name);
      });

      li.addEventListener('keydown', (e) => {
        if (e.target !== li) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (session.renamingFile) return;
          onOpenFile(file.name);
        }
      });

      fileListEl.appendChild(li);
    }
  }

  async function handleFileUploads(fileList) {
    const session = getActiveSession();
    if (!session || !fileList || fileList.length === 0) return;
    let addedCount = 0;

    for (const file of Array.from(fileList)) {
      if (getActiveSession() !== session) return;

      if (file.size > MAX_BINARY_FILE_BYTES) {
        showToast(
          `Skipped "${file.name}": exceeds 2MB file size limit (${formatBytes(file.size)}).`,
          'error',
          4500
        );
        continue;
      }

      if (file.name === DEFAULT_MAIN_FILE) {
        const text = await file.text();
        if (getActiveSession() !== session) return;
        session.collab.ydoc.transact(() => {
          session.collab.mainText.delete(0, session.collab.mainText.length);
          session.collab.mainText.insert(0, text);
        });
        onOpenFile(DEFAULT_MAIN_FILE);
        showToast(`Replaced ${DEFAULT_MAIN_FILE} contents`, 'info');
        continue;
      }

      try {
        if (isTextUpload(file)) {
          const text = await file.text();
          if (getActiveSession() !== session) return;
          session.collab.setFile(file.name, {
            type: 'text',
            content: text,
            mimeType: file.type || 'text/plain',
          });
          addedCount += 1;
        } else {
          const buf = await file.arrayBuffer();
          if (getActiveSession() !== session) return;
          session.collab.setFile(file.name, {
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
  }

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
      newFileForm.hidden = true;
      onOpenFile(normalizedName);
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
    handleFileUploads,
    cleanupDom,
  };
}
