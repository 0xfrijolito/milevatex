import {
  LATEX_TEMPLATES,
  TEMPLATE_CATEGORIES,
  applyTemplateToCollab,
  filterTemplates,
} from '../templates.js';
import { showConfirmModal } from './modal.js';

/**
 * Templates Explorer UI controller managing both:
 *  - The in-editor sidebar Templates panel (`#sidebar-panel-templates`)
 *  - The landing frontpage Templates gallery (`#fp-templates-grid`)
 */
export function createTemplatesController({
  elements,
  getActiveSession,
  onApplyComplete,
  onCreateRoomWithTemplate,
  onMobileCloseSidebar,
  showToast,
}) {
  const {
    templatesSearchInput,
    templatesCategoriesEl,
    templatesListEl,
    templatesCountEl,
    frontpageTemplatesGridEl,
  } = elements;

  let activeCategory = 'All';
  let searchQuery = '';

  function renderCategories() {
    if (!templatesCategoriesEl) return;
    templatesCategoriesEl.textContent = '';

    for (const cat of TEMPLATE_CATEGORIES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `template-cat-btn${activeCategory === cat ? ' is-active' : ''}`;
      btn.textContent = cat;
      btn.setAttribute('aria-pressed', String(activeCategory === cat));
      btn.addEventListener('click', () => {
        activeCategory = cat;
        renderCategories();
        renderSidebarTemplates();
      });
      templatesCategoriesEl.appendChild(btn);
    }
  }

  async function applyTemplateToCurrentRoom(template) {
    const session = getActiveSession();
    if (!session) return;

    const fileNames = Object.keys(template.files);
    const hasContent =
      session.collab.mainText.length > 0 || session.collab.listFiles().length > 0;
    let clearExistingAux = false;
    if (hasContent) {
      const { confirmed, checked } = await showConfirmModal({
        title: 'Apply Template',
        message: `Apply template "${template.name}" to this room?\n\nThis will overwrite main.tex and add/update: ${fileNames.join(', ')}. (You can undo main.tex edits with Ctrl+Z.)`,
        confirmLabel: 'Apply Template',
        cancelLabel: 'Cancel',
        danger: false,
        checkboxLabel: 'Remove existing auxiliary files',
        checkboxChecked: false,
      });
      if (!confirmed || getActiveSession() !== session) return;
      clearExistingAux = checked;
    }

    try {
      const result = applyTemplateToCollab(session.collab, template, {
        clearExistingAux,
      });
      onApplyComplete?.(template, result);
      onMobileCloseSidebar?.();
      showToast(
        `Applied "${template.name}" (${result.fileCount} file${result.fileCount === 1 ? '' : 's'})`,
        'success'
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : `Failed to apply template "${template.name}"`,
        'error',
        4500
      );
    }
  }

  function renderSidebarTemplates() {
    if (!templatesListEl) return;
    templatesListEl.textContent = '';

    const items = filterTemplates(searchQuery, activeCategory);
    if (templatesCountEl) {
      templatesCountEl.textContent = String(items.length);
    }

    if (items.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'sidebar-empty-state';
      empty.textContent = 'No templates match your filter.';
      templatesListEl.appendChild(empty);
      return;
    }

    for (const tpl of items) {
      const li = document.createElement('li');
      li.className = 'template-card';

      const head = document.createElement('div');
      head.className = 'template-card-head';

      const nameEl = document.createElement('strong');
      nameEl.className = 'template-card-title';
      nameEl.textContent = tpl.name;

      const badge = document.createElement('span');
      badge.className = 'template-badge';
      badge.textContent = tpl.badge;

      head.append(nameEl, badge);

      const desc = document.createElement('p');
      desc.className = 'template-card-desc';
      desc.textContent = tpl.description;

      const filesRow = document.createElement('div');
      filesRow.className = 'template-card-files';
      for (const fname of Object.keys(tpl.files)) {
        const chip = document.createElement('span');
        chip.className = 'template-file-chip';
        chip.textContent = fname;
        filesRow.appendChild(chip);
      }

      const actions = document.createElement('div');
      actions.className = 'template-card-actions';

      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'btn-mini btn-mini--accent';
      applyBtn.textContent = 'Apply';
      applyBtn.title = `Apply "${tpl.name}" to current room`;
      applyBtn.addEventListener('click', () => applyTemplateToCurrentRoom(tpl));

      const newRoomBtn = document.createElement('button');
      newRoomBtn.type = 'button';
      newRoomBtn.className = 'btn-mini';
      newRoomBtn.textContent = '+ New Room';
      newRoomBtn.title = `Launch a fresh room with "${tpl.name}"`;
      newRoomBtn.addEventListener('click', () => {
        onCreateRoomWithTemplate?.(tpl);
      });

      actions.append(applyBtn, newRoomBtn);
      li.append(head, desc, filesRow, actions);
      templatesListEl.appendChild(li);
    }
  }

  function renderFrontpageTemplates() {
    if (!frontpageTemplatesGridEl) return;
    frontpageTemplatesGridEl.textContent = '';

    for (const tpl of LATEX_TEMPLATES) {
      const card = document.createElement('article');
      card.className = 'fp-template-card';

      const head = document.createElement('div');
      head.className = 'fp-template-head';

      const catTag = document.createElement('span');
      catTag.className = 'fp-template-cat';
      catTag.textContent = tpl.category.toUpperCase();

      const badge = document.createElement('span');
      badge.className = 'template-badge';
      badge.textContent = tpl.badge;

      head.append(catTag, badge);

      const title = document.createElement('h3');
      title.className = 'fp-template-title';
      title.textContent = tpl.name;

      const desc = document.createElement('p');
      desc.className = 'fp-template-desc';
      desc.textContent = tpl.description;

      const footer = document.createElement('div');
      footer.className = 'fp-template-footer';

      const fileCount = Object.keys(tpl.files).length;
      const meta = document.createElement('span');
      meta.className = 'fp-template-meta';
      meta.textContent = `${fileCount} file${fileCount === 1 ? '' : 's'}`;

      const launchBtn = document.createElement('button');
      launchBtn.type = 'button';
      launchBtn.className = 'btn-mini btn-mini--accent';
      launchBtn.textContent = 'USE TEMPLATE';
      launchBtn.title = `Create a new collaborative room using ${tpl.name}`;
      launchBtn.addEventListener('click', () => {
        onCreateRoomWithTemplate?.(tpl);
      });

      footer.append(meta, launchBtn);
      card.append(head, title, desc, footer);
      frontpageTemplatesGridEl.appendChild(card);
    }
  }

  templatesSearchInput?.addEventListener('input', () => {
    searchQuery = templatesSearchInput.value || '';
    renderSidebarTemplates();
  });

  renderCategories();
  renderSidebarTemplates();
  renderFrontpageTemplates();

  return {
    renderSidebarTemplates,
    renderFrontpageTemplates,
  };
}
