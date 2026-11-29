import {
  appendBibtexEntry,
  normalizeDoi,
  parseBibtexEntries,
  searchCitations,
} from '../citations.js';
import { copyTextToClipboard } from './utils.js';

const DEFAULT_BIB_FILE = 'refs.bib';

/**
 * Citations & DOI Search sidebar controller (`#sidebar-panel-citations`).
 * Lets users search by DOI (Crossref -> DataCite -> doi.org) or paper title/author,
 * preview BibTeX, append entries to a workspace `.bib` file (creating `refs.bib` if needed),
 * and insert `\cite{key}` directly at the active CodeMirror cursor.
 */
export function createCitationsController({
  elements,
  getActiveSession,
  onInsertCite,
  onOpenBibFile,
  onMobileCloseSidebar,
  showToast,
}) {
  const {
    citationsForm,
    citationsQueryInput,
    citationsSearchBtn,
    citationsTargetBibSelect,
    citationsStatusEl,
    citationsResultsListEl,
    citationsLocalCountEl,
    citationsLocalFilterInput,
    citationsLocalListEl,
  } = elements;

  /** @type {AbortController | null} */
  let activeAbort = null;
  let selectedBibFile = DEFAULT_BIB_FILE;
  let localFilter = '';

  function setStatus(variant, message) {
    if (!citationsStatusEl) return;
    if (!message) {
      citationsStatusEl.hidden = true;
      citationsStatusEl.textContent = '';
      citationsStatusEl.className = 'citations-status';
      return;
    }
    citationsStatusEl.hidden = false;
    citationsStatusEl.className = `citations-status citations-status--${variant}`;
    citationsStatusEl.textContent = message;
  }

  function getProjectBibFiles(session) {
    if (!session) return [];
    return session.collab
      .listFiles()
      .filter((f) => f && f.type !== 'binary' && /\.bib$/i.test(f.name))
      .map((f) => f.name);
  }

  function syncBibTargetSelect(session = getActiveSession()) {
    if (!citationsTargetBibSelect) return;
    const bibFiles = getProjectBibFiles(session);
    const options = bibFiles.length > 0 ? bibFiles : [DEFAULT_BIB_FILE];
    if (!options.includes(selectedBibFile)) {
      selectedBibFile = options[0];
    }

    citationsTargetBibSelect.textContent = '';
    for (const name of options) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = bibFiles.includes(name) ? name : `${name} (auto-create)`;
      citationsTargetBibSelect.appendChild(opt);
    }
    citationsTargetBibSelect.value = selectedBibFile;
  }

  function addEntryToBibFile(entry, { alsoInsertCite = false } = {}) {
    const session = getActiveSession();
    if (!session) return;

    const targetBib = selectedBibFile || DEFAULT_BIB_FILE;
    const existingEntry = session.collab.getFile(targetBib);
    const existingContent = existingEntry && existingEntry.type === 'text' ? existingEntry.content : '';
    const merged = appendBibtexEntry(existingContent, entry);

    if (merged.added) {
      try {
        session.collab.setFile(targetBib, {
          type: 'text',
          content: merged.content,
          mimeType: 'text/plain',
        });
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : `Failed to update ${targetBib}`,
          'error',
          4500
        );
        return;
      }
    }

    if (alsoInsertCite) {
      const inserted = onInsertCite?.(`\\cite{${merged.key}}`);
      onMobileCloseSidebar?.();
      if (merged.duplicate) {
        showToast(
          inserted
            ? `Already in ${targetBib} — inserted \\cite{${merged.key}}`
            : `Already in ${targetBib} as ${merged.key}`,
          'info'
        );
      } else {
        showToast(
          inserted
            ? `Added to ${targetBib} & inserted \\cite{${merged.key}}`
            : `Added ${merged.key} to ${targetBib}`,
          'success'
        );
      }
    } else if (merged.duplicate) {
      showToast(`Already in ${targetBib} as "${merged.key}"`, 'warn');
    } else {
      showToast(`Added "${merged.key}" to ${targetBib}`, 'success');
    }

    refreshLocalBibliography(session);
  }

  function renderSearchResults(results) {
    if (!citationsResultsListEl) return;
    citationsResultsListEl.textContent = '';

    for (const item of results) {
      const li = document.createElement('li');
      li.className = 'citation-card';

      const title = document.createElement('div');
      title.className = 'citation-title';
      title.textContent = item.title || 'Untitled';

      const meta = document.createElement('div');
      meta.className = 'citation-meta';
      const authorSummary =
        item.authors.length > 2
          ? `${item.authors[0]} et al.`
          : item.authors.join('; ') || 'Unknown author';
      const parts = [authorSummary];
      if (item.year) parts.push(item.year);
      if (item.venue) parts.push(item.venue);
      meta.textContent = parts.join(' · ');

      const tagsRow = document.createElement('div');
      tagsRow.className = 'citation-tags';

      const keyChip = document.createElement('code');
      keyChip.className = 'citation-key-chip';
      keyChip.textContent = `@${item.type}{${item.key}}`;
      tagsRow.appendChild(keyChip);

      if (item.doi) {
        const doiChip = document.createElement('span');
        doiChip.className = 'citation-doi-chip';
        doiChip.textContent = `DOI: ${item.doi}`;
        doiChip.title = item.doi;
        tagsRow.appendChild(doiChip);
      }

      const bibPreview = document.createElement('pre');
      bibPreview.className = 'citation-bibtex-preview';
      bibPreview.textContent = item.bibtex;
      bibPreview.hidden = true;

      const actions = document.createElement('div');
      actions.className = 'citation-actions';

      const citeBtn = document.createElement('button');
      citeBtn.type = 'button';
      citeBtn.className = 'btn-mini btn-mini--accent';
      citeBtn.textContent = '+ .bib & \\cite';
      citeBtn.title = `Add to ${selectedBibFile} and insert \\cite{${item.key}} at cursor`;
      citeBtn.addEventListener('click', () => addEntryToBibFile(item, { alsoInsertCite: true }));

      const addOnlyBtn = document.createElement('button');
      addOnlyBtn.type = 'button';
      addOnlyBtn.className = 'btn-mini';
      addOnlyBtn.textContent = '+ .bib';
      addOnlyBtn.title = `Append BibTeX entry to ${selectedBibFile}`;
      addOnlyBtn.addEventListener('click', () => addEntryToBibFile(item, { alsoInsertCite: false }));

      const previewBtn = document.createElement('button');
      previewBtn.type = 'button';
      previewBtn.className = 'btn-mini';
      previewBtn.textContent = 'BibTeX';
      previewBtn.setAttribute('aria-expanded', 'false');
      previewBtn.addEventListener('click', () => {
        const willShow = bibPreview.hidden;
        bibPreview.hidden = !willShow;
        previewBtn.setAttribute('aria-expanded', String(willShow));
        previewBtn.classList.toggle('is-active', willShow);
      });

      actions.append(citeBtn, addOnlyBtn, previewBtn);
      li.append(title, meta, tagsRow, actions, bibPreview);
      citationsResultsListEl.appendChild(li);
    }
  }

  function refreshLocalBibliography(session = getActiveSession()) {
    syncBibTargetSelect(session);
    if (!citationsLocalListEl) return;
    citationsLocalListEl.textContent = '';

    if (!session) {
      if (citationsLocalCountEl) citationsLocalCountEl.textContent = '0';
      return;
    }

    const bibFiles = getProjectBibFiles(session);
    /** @type {Array<{ bibFile: string, key: string, type: string, title: string, author: string, year: string, doi: string }>} */
    const allEntries = [];
    for (const bibFile of bibFiles) {
      const entry = session.collab.getFile(bibFile);
      if (!entry || entry.type !== 'text') continue;
      for (const parsed of parseBibtexEntries(entry.content)) {
        allEntries.push({ bibFile, ...parsed });
      }
    }

    if (citationsLocalCountEl) {
      citationsLocalCountEl.textContent = String(allEntries.length);
    }

    const q = localFilter.trim().toLowerCase();
    const filtered = q
      ? allEntries.filter((e) =>
          `${e.key} ${e.title} ${e.author} ${e.year} ${e.doi} ${e.bibFile}`.toLowerCase().includes(q)
        )
      : allEntries;

    if (filtered.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'sidebar-empty-state';
      empty.textContent =
        allEntries.length === 0
          ? 'No .bib entries yet. Look up a DOI above to auto-create refs.bib.'
          : 'No project citations match your filter.';
      citationsLocalListEl.appendChild(empty);
      return;
    }

    for (const item of filtered) {
      const li = document.createElement('li');
      li.className = 'local-cite-row';

      const info = document.createElement('div');
      info.className = 'local-cite-info';

      const keyLine = document.createElement('div');
      keyLine.className = 'local-cite-key-line';

      const keyCode = document.createElement('code');
      keyCode.className = 'local-cite-key';
      keyCode.textContent = item.key;

      const fileBtn = document.createElement('button');
      fileBtn.type = 'button';
      fileBtn.className = 'local-cite-file';
      fileBtn.textContent = item.bibFile;
      fileBtn.title = `Open ${item.bibFile}`;
      fileBtn.addEventListener('click', () => {
        onOpenBibFile?.(item.bibFile);
        onMobileCloseSidebar?.();
      });

      keyLine.append(keyCode, fileBtn);

      const sub = document.createElement('div');
      sub.className = 'local-cite-sub';
      sub.textContent = [item.title, item.year].filter(Boolean).join(' · ') || item.author || `@${item.type}`;
      sub.title = sub.textContent;

      info.append(keyLine, sub);

      const actions = document.createElement('div');
      actions.className = 'local-cite-actions';

      const insertBtn = document.createElement('button');
      insertBtn.type = 'button';
      insertBtn.className = 'btn-mini btn-mini--accent';
      insertBtn.textContent = '\\cite';
      insertBtn.title = `Insert \\cite{${item.key}} at cursor`;
      insertBtn.addEventListener('click', () => {
        const ok = onInsertCite?.(`\\cite{${item.key}}`);
        onMobileCloseSidebar?.();
        if (ok) {
          showToast(`Inserted \\cite{${item.key}}`, 'success', 2000);
        }
      });

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn-mini';
      copyBtn.textContent = 'Copy';
      copyBtn.title = `Copy \\cite{${item.key}}`;
      copyBtn.addEventListener('click', async () => {
        try {
          await copyTextToClipboard(`\\cite{${item.key}}`);
          showToast(`Copied \\cite{${item.key}}`, 'info', 2000);
        } catch {
          showToast(`Citation: \\cite{${item.key}}`, 'info', 3000);
        }
      });

      actions.append(insertBtn, copyBtn);
      li.append(info, actions);
      citationsLocalListEl.appendChild(li);
    }
  }

  async function handleSearch(e) {
    e.preventDefault();
    const raw = citationsQueryInput?.value.trim() || '';
    if (!raw) {
      setStatus('warn', 'Enter a DOI (e.g. 10.1145/3290605.3300233) or paper title.');
      citationsQueryInput?.focus();
      return;
    }

    if (activeAbort) {
      activeAbort.abort();
    }
    const controller = new AbortController();
    activeAbort = controller;

    if (citationsSearchBtn) {
      citationsSearchBtn.disabled = true;
      citationsSearchBtn.textContent = '...';
    }
    if (citationsResultsListEl) citationsResultsListEl.textContent = '';

    const detectedDoi = normalizeDoi(raw);
    setStatus(
      'info',
      detectedDoi ? `Resolving DOI ${detectedDoi}...` : `Searching Crossref for "${raw}"...`
    );

    try {
      const { mode, results } = await searchCitations(raw, {
        limit: 6,
        signal: controller.signal,
      });
      if (activeAbort !== controller) return;

      if (results.length === 0) {
        setStatus('warn', 'No matching publications found. Try a DOI or more specific title.');
        return;
      }

      setStatus(
        'ok',
        mode === 'doi'
          ? `Resolved DOI via ${results[0].source}`
          : `Found ${results.length} result${results.length === 1 ? '' : 's'} via Crossref`
      );
      renderSearchResults(results);
    } catch (err) {
      if (err?.name === 'AbortError' || activeAbort !== controller) return;
      const msg = err instanceof Error ? err.message : 'Citation lookup failed.';
      setStatus('error', msg);
    } finally {
      if (activeAbort === controller) {
        activeAbort = null;
        if (citationsSearchBtn) {
          citationsSearchBtn.disabled = false;
          citationsSearchBtn.textContent = 'LOOKUP';
        }
      }
    }
  }

  function cleanup() {
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
    if (citationsResultsListEl) citationsResultsListEl.textContent = '';
    if (citationsLocalListEl) citationsLocalListEl.textContent = '';
    if (citationsLocalCountEl) citationsLocalCountEl.textContent = '0';
    setStatus('', '');
  }

  citationsForm?.addEventListener('submit', handleSearch);

  citationsTargetBibSelect?.addEventListener('change', () => {
    selectedBibFile = citationsTargetBibSelect.value || DEFAULT_BIB_FILE;
  });

  citationsLocalFilterInput?.addEventListener('input', () => {
    localFilter = citationsLocalFilterInput.value || '';
    refreshLocalBibliography();
  });

  return {
    refreshLocalBibliography,
    cleanup,
  };
}
