import { MATH_SYMBOL_GROUPS, buildBooktabsTableSnippet } from '../latex-intel.js';
import { safeStorageGet, safeStorageSet } from './utils.js';

const TOOLBAR_COLLAPSED_KEY = 'weblatex:toolbar-collapsed';

function normalizeMathGroups(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .map((entry, idx) => {
        if (!entry || typeof entry !== 'object') return null;
        const name = entry.name || entry.label || entry.title || entry.group || `Group ${idx + 1}`;
        const items = Array.isArray(entry.items)
          ? entry.items
          : Array.isArray(entry.symbols)
          ? entry.symbols
          : [];
        return { name: String(name), items };
      })
      .filter((g) => g && g.items.length > 0);
  }
  if (typeof raw === 'object') {
    return Object.entries(raw)
      .map(([name, items]) => ({
        name,
        items: Array.isArray(items) ? items : [],
      }))
      .filter((g) => g.items.length > 0);
  }
  return [];
}

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(String(value), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function createToolbarController({
  elements,
  onWrapSelection,
  onInsertText,
  onToggleComment,
  onOpenCitations,
  onForwardSync,
  showToast,
}) {
  const {
    toolbarEl,
    toolbarToggleBtn,
    mathBtn,
    mathPopoverEl,
    mathTabsEl,
    mathGridEl,
    tableBtn,
    tablePopoverEl,
    tableFormEl,
    tableRowsInput,
    tableColsInput,
    tablePreviewEl,
    topShortcutsBtn,
    toolbarShortcutsBtn,
    shortcutsModalEl,
    shortcutsCloseBtn,
  } = elements;

  const mathGroups = normalizeMathGroups(MATH_SYMBOL_GROUPS);
  let activeMathGroupIndex = 0;
  let openPopover = null; // 'math' | 'table' | null
  let collapsed = safeStorageGet(TOOLBAR_COLLAPSED_KEY) === 'true';
  let lastFocusedBeforeModal = null;

  function applyCollapsedState({ persist = false } = {}) {
    if (toolbarEl) {
      toolbarEl.classList.toggle('is-collapsed', collapsed);
    }
    if (toolbarToggleBtn) {
      toolbarToggleBtn.setAttribute('aria-expanded', String(!collapsed));
      toolbarToggleBtn.textContent = collapsed ? 'SHOW BAR' : 'HIDE';
      toolbarToggleBtn.title = collapsed ? 'Show formatting toolbar' : 'Collapse formatting toolbar';
    }
    if (collapsed) {
      closePopovers();
    }
    if (persist) {
      safeStorageSet(TOOLBAR_COLLAPSED_KEY, String(collapsed));
    }
  }

  function setCollapsed(nextCollapsed, { persist = true } = {}) {
    collapsed = Boolean(nextCollapsed);
    applyCollapsedState({ persist });
  }

  function closePopovers() {
    openPopover = null;
    if (mathPopoverEl) mathPopoverEl.hidden = true;
    if (tablePopoverEl) tablePopoverEl.hidden = true;
    mathBtn?.classList.remove('is-active');
    mathBtn?.setAttribute('aria-expanded', 'false');
    tableBtn?.classList.remove('is-active');
    tableBtn?.setAttribute('aria-expanded', 'false');
  }

  function togglePopover(kind) {
    if (openPopover === kind) {
      closePopovers();
      return;
    }
    closePopovers();
    openPopover = kind;
    if (kind === 'math' && mathPopoverEl) {
      renderMathPalette();
      mathPopoverEl.hidden = false;
      mathBtn?.classList.add('is-active');
      mathBtn?.setAttribute('aria-expanded', 'true');
    } else if (kind === 'table' && tablePopoverEl) {
      updateTablePreview();
      tablePopoverEl.hidden = false;
      tableBtn?.classList.add('is-active');
      tableBtn?.setAttribute('aria-expanded', 'true');
      tableRowsInput?.focus();
    }
  }

  function renderMathPalette() {
    if (!mathTabsEl || !mathGridEl) return;
    mathTabsEl.textContent = '';
    mathGridEl.textContent = '';

    if (mathGroups.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'toolbar-popover-empty';
      empty.textContent = 'No math symbols available.';
      mathGridEl.appendChild(empty);
      return;
    }

    if (activeMathGroupIndex >= mathGroups.length) {
      activeMathGroupIndex = 0;
    }

    mathGroups.forEach((group, idx) => {
      const tabBtn = document.createElement('button');
      tabBtn.type = 'button';
      tabBtn.className = `math-tab-btn${idx === activeMathGroupIndex ? ' is-active' : ''}`;
      tabBtn.textContent = group.name;
      tabBtn.setAttribute('aria-pressed', String(idx === activeMathGroupIndex));
      tabBtn.addEventListener('click', () => {
        activeMathGroupIndex = idx;
        renderMathPalette();
      });
      mathTabsEl.appendChild(tabBtn);
    });

    const activeGroup = mathGroups[activeMathGroupIndex];
    for (const item of activeGroup.items) {
      if (!item || typeof item.insert !== 'string') continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'math-symbol-btn';
      btn.textContent = item.label || item.insert;
      btn.title = item.title ? `${item.title} (${item.insert})` : item.insert;
      btn.setAttribute('aria-label', item.title || item.insert);
      btn.addEventListener('click', () => {
        onInsertText?.(item.insert);
        closePopovers();
      });
      mathGridEl.appendChild(btn);
    }
  }

  function updateTablePreview() {
    if (!tablePreviewEl) return;
    const rows = clampInt(tableRowsInput?.value, 1, 10, 3);
    const cols = clampInt(tableColsInput?.value, 1, 8, 3);
    tablePreviewEl.textContent = `${rows} × ${cols} booktabs table`;
  }

  function openShortcutsModal() {
    if (!shortcutsModalEl) return;
    closePopovers();
    lastFocusedBeforeModal =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    shortcutsModalEl.hidden = false;
    shortcutsCloseBtn?.focus();
  }

  function closeShortcutsModal() {
    if (!shortcutsModalEl || shortcutsModalEl.hidden) return;
    shortcutsModalEl.hidden = true;
    if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
      lastFocusedBeforeModal.focus();
    }
    lastFocusedBeforeModal = null;
  }

  function handleToolbarAction(action) {
    closePopovers();
    switch (action) {
      case 'bold':
        onWrapSelection?.('\\textbf{', '}', 'bold text');
        break;
      case 'italic':
        onWrapSelection?.('\\emph{', '}', 'italic text');
        break;
      case 'code':
        onWrapSelection?.('\\texttt{', '}', 'code');
        break;
      case 'section':
        onWrapSelection?.('\\section{', '}', 'Section Title');
        break;
      case 'equation':
        onWrapSelection?.('\\begin{equation}\n  ', '\n\\end{equation}', 'E = mc^2');
        break;
      case 'list':
        onWrapSelection?.('\\begin{itemize}\n  \\item ', '\n\\end{itemize}', 'Item');
        break;
      case 'comment':
        onToggleComment?.();
        break;
      case 'cite':
        onOpenCitations?.();
        break;
      case 'forward-sync':
        onForwardSync?.();
        break;
      default:
        break;
    }
  }

  // Event bindings
  toolbarEl?.addEventListener('click', (e) => {
    const actionBtn = e.target.closest('[data-toolbar-action]');
    if (!actionBtn) return;
    handleToolbarAction(actionBtn.dataset.toolbarAction);
  });

  toolbarToggleBtn?.addEventListener('click', () => {
    setCollapsed(!collapsed, { persist: true });
  });

  mathBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePopover('math');
  });

  tableBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePopover('table');
  });

  tableRowsInput?.addEventListener('input', updateTablePreview);
  tableColsInput?.addEventListener('input', updateTablePreview);

  tableFormEl?.addEventListener('submit', (e) => {
    e.preventDefault();
    const rows = clampInt(tableRowsInput?.value, 1, 10, 3);
    const cols = clampInt(tableColsInput?.value, 1, 8, 3);
    if (tableRowsInput) tableRowsInput.value = String(rows);
    if (tableColsInput) tableColsInput.value = String(cols);
    const snippet = buildBooktabsTableSnippet(rows, cols);
    onInsertText?.(snippet);
    closePopovers();
    showToast?.(`Inserted ${rows}×${cols} booktabs table`, 'info', 2200);
  });

  topShortcutsBtn?.addEventListener('click', openShortcutsModal);
  toolbarShortcutsBtn?.addEventListener('click', openShortcutsModal);
  shortcutsCloseBtn?.addEventListener('click', closeShortcutsModal);

  shortcutsModalEl?.addEventListener('click', (e) => {
    if (e.target === shortcutsModalEl) {
      closeShortcutsModal();
    }
  });

  if (typeof document !== 'undefined') {
    document.addEventListener('click', (e) => {
      if (!openPopover) return;
      if (toolbarEl && toolbarEl.contains(e.target)) {
        if (
          e.target.closest('#toolbar-math-popover') ||
          e.target.closest('#toolbar-table-popover') ||
          e.target.closest('#btn-toolbar-math') ||
          e.target.closest('#btn-toolbar-table')
        ) {
          return;
        }
      }
      closePopovers();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (shortcutsModalEl && !shortcutsModalEl.hidden) {
          e.preventDefault();
          closeShortcutsModal();
          return;
        }
        if (openPopover) {
          e.preventDefault();
          closePopovers();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === '?' || e.key === '/')) {
        e.preventDefault();
        if (shortcutsModalEl && !shortcutsModalEl.hidden) {
          closeShortcutsModal();
        } else {
          openShortcutsModal();
        }
      }
    });
  }

  applyCollapsedState({ persist: false });
  updateTablePreview();

  return {
    openShortcutsModal,
    closeShortcutsModal,
    closePopovers,
    setCollapsed,
  };
}
