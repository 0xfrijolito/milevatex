import { DEFAULT_MAIN_FILE } from '../collaboration.js';

export function createDrawerController({ elements, onJumpToLine }) {
  const {
    outputDrawerEl,
    outputDrawerHeaderEl,
    outputDrawerToggleEl,
    outputDrawerBodyEl,
    drawerChevronEl,
    drawerBadgeEl,
    drawerSummaryEl,
    drawerTabProblemsBtn,
    drawerTabLogBtn,
    diagnosticsListEl,
    rawLogOutputEl,
  } = elements;

  let drawerExpanded = false;
  let drawerMode = 'problems'; // 'problems' | 'log'

  function setExpanded(expanded) {
    drawerExpanded = Boolean(expanded);
    if (outputDrawerEl) {
      outputDrawerEl.dataset.expanded = String(drawerExpanded);
    }
    const ariaTarget = outputDrawerToggleEl || outputDrawerHeaderEl;
    if (ariaTarget) {
      ariaTarget.setAttribute('aria-expanded', String(drawerExpanded));
    }
    if (outputDrawerBodyEl) {
      outputDrawerBodyEl.hidden = !drawerExpanded;
    }
    if (drawerChevronEl) {
      drawerChevronEl.textContent = drawerExpanded ? 'v' : '>';
    }
  }

  function setMode(mode) {
    drawerMode = mode === 'log' ? 'log' : 'problems';
    drawerTabProblemsBtn?.classList.toggle('is-active', drawerMode === 'problems');
    drawerTabLogBtn?.classList.toggle('is-active', drawerMode === 'log');
    if (diagnosticsListEl) diagnosticsListEl.hidden = drawerMode !== 'problems';
    if (rawLogOutputEl) rawLogOutputEl.hidden = drawerMode !== 'log';
  }

  function setSummary(variant, badgeText, summaryText) {
    if (drawerBadgeEl) {
      drawerBadgeEl.className = `drawer-badge drawer-badge--${variant}`;
      drawerBadgeEl.textContent = badgeText;
    }
    if (drawerSummaryEl) {
      drawerSummaryEl.textContent = summaryText;
    }
  }

  function renderDiagnostics(result) {
    if (rawLogOutputEl) {
      rawLogOutputEl.textContent = result.log || '(No compiler output)';
    }
    if (!diagnosticsListEl) return;
    diagnosticsListEl.textContent = '';

    const diagnostics = Array.isArray(result.diagnostics) ? result.diagnostics : [];
    if (diagnostics.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'diagnostic-empty';
      empty.textContent = result.ok
        ? 'No errors or warnings reported by pdflatex.'
        : 'Compilation failed without structured diagnostics. Switch to RAW LOG for details.';
      diagnosticsListEl.appendChild(empty);
      return;
    }

    for (const diag of diagnostics) {
      const li = document.createElement('li');
      const hasLine = typeof diag.line === 'number' && diag.line > 0;
      li.className = `diagnostic-row${hasLine ? ' is-clickable' : ''}`;

      const sev = document.createElement('span');
      const sevType =
        diag.severity === 'error' || diag.severity === 'warning' ? diag.severity : 'info';
      sev.className = `diagnostic-severity diagnostic-severity--${sevType}`;
      sev.textContent = sevType === 'warning' ? 'WARN' : sevType === 'error' ? 'ERR' : 'INFO';

      const loc = document.createElement('span');
      loc.className = 'diagnostic-loc';
      const fileLabel = diag.file || DEFAULT_MAIN_FILE;
      loc.textContent = hasLine ? `${fileLabel}:${diag.line}` : fileLabel;

      const msg = document.createElement('span');
      msg.className = 'diagnostic-msg';
      msg.textContent = diag.message || diag.raw || '';

      li.append(sev, loc, msg);

      if (hasLine) {
        li.tabIndex = 0;
        li.setAttribute('role', 'button');
        li.title = `Jump to ${fileLabel} line ${diag.line}`;
        li.addEventListener('click', () => onJumpToLine(fileLabel, diag.line));
        li.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onJumpToLine(fileLabel, diag.line);
          }
        });
      }

      diagnosticsListEl.appendChild(li);
    }
  }

  function reset() {
    setExpanded(false);
    setMode('problems');
    setSummary('idle', 'IDLE', 'Ready — Press Ctrl+Enter or click COMPILE');
    if (diagnosticsListEl) diagnosticsListEl.textContent = '';
    if (rawLogOutputEl) rawLogOutputEl.textContent = '';
  }

  // Bind events
  if (outputDrawerToggleEl) {
    outputDrawerToggleEl.addEventListener('click', () => {
      setExpanded(!drawerExpanded);
    });
  } else {
    outputDrawerHeaderEl?.addEventListener('click', (e) => {
      if (e.target.closest('.drawer-mode-btn')) return;
      setExpanded(!drawerExpanded);
    });

    outputDrawerHeaderEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setExpanded(!drawerExpanded);
      }
    });
  }

  drawerTabProblemsBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setMode('problems');
    if (!drawerExpanded) setExpanded(true);
  });

  drawerTabLogBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setMode('log');
    if (!drawerExpanded) setExpanded(true);
  });

  return {
    setExpanded,
    setMode,
    setSummary,
    renderDiagnostics,
    reset,
  };
}
