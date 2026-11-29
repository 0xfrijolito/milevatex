/**
 * Reusable Solarized Light/Dark Flat Brutalist Confirmation Modal.
 * Accessible (`role="alertdialog"`, `aria-modal="true"`, Escape to cancel,
 * Tab focus trap, and focus restoration), with zero `box-shadow`.
 */

let activeCloseHandler = null;

/**
 * Locate the static `#confirm-modal` markup in `index.html`, or construct it
 * lazily if absent (e.g., standalone DOM harnesses).
 *
 * @returns {object | null}
 */
function ensureModalElements() {
  if (typeof document === 'undefined' || !document.body) {
    return null;
  }

  let backdropEl = document.getElementById('confirm-modal');
  if (!backdropEl) {
    backdropEl = document.createElement('div');
    backdropEl.id = 'confirm-modal';
    backdropEl.className = 'modal-backdrop';
    backdropEl.setAttribute('role', 'alertdialog');
    backdropEl.setAttribute('aria-modal', 'true');
    backdropEl.setAttribute('aria-labelledby', 'confirm-modal-title');
    backdropEl.setAttribute('aria-describedby', 'confirm-modal-message');
    backdropEl.hidden = true;

    const dialogEl = document.createElement('div');
    dialogEl.className = 'modal-dialog confirm-modal-dialog';

    const headerEl = document.createElement('div');
    headerEl.className = 'modal-header';

    const titleEl = document.createElement('h2');
    titleEl.id = 'confirm-modal-title';
    titleEl.className = 'modal-title';
    titleEl.textContent = 'CONFIRM ACTION';

    const closeBtn = document.createElement('button');
    closeBtn.id = 'btn-confirm-modal-close';
    closeBtn.className = 'btn-mini';
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close confirmation dialog');
    closeBtn.textContent = 'ESC ×';

    headerEl.append(titleEl, closeBtn);

    const bodyEl = document.createElement('div');
    bodyEl.className = 'modal-body';

    const messageEl = document.createElement('p');
    messageEl.id = 'confirm-modal-message';
    messageEl.className = 'confirm-modal-message';

    const checkboxWrapEl = document.createElement('label');
    checkboxWrapEl.id = 'confirm-modal-checkbox-wrap';
    checkboxWrapEl.className = 'confirm-modal-checkbox';
    checkboxWrapEl.setAttribute('for', 'confirm-modal-checkbox');
    checkboxWrapEl.hidden = true;

    const checkboxEl = document.createElement('input');
    checkboxEl.id = 'confirm-modal-checkbox';
    checkboxEl.type = 'checkbox';

    const checkboxLabelEl = document.createElement('span');
    checkboxLabelEl.id = 'confirm-modal-checkbox-label';

    checkboxWrapEl.append(checkboxEl, checkboxLabelEl);

    const actionsEl = document.createElement('div');
    actionsEl.className = 'confirm-modal-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.id = 'btn-confirm-modal-cancel';
    cancelBtn.className = 'btn-mini confirm-modal-btn';
    cancelBtn.type = 'button';
    cancelBtn.textContent = 'Cancel';

    const confirmBtn = document.createElement('button');
    confirmBtn.id = 'btn-confirm-modal-ok';
    confirmBtn.className = 'btn-mini btn-mini--accent confirm-modal-btn';
    confirmBtn.type = 'button';
    confirmBtn.textContent = 'Confirm';

    actionsEl.append(cancelBtn, confirmBtn);
    bodyEl.append(messageEl, checkboxWrapEl, actionsEl);
    dialogEl.append(headerEl, bodyEl);
    backdropEl.appendChild(dialogEl);
    document.body.appendChild(backdropEl);
  }

  return {
    backdropEl,
    dialogEl: backdropEl.querySelector('.confirm-modal-dialog') || backdropEl.querySelector('.modal-dialog'),
    titleEl: document.getElementById('confirm-modal-title'),
    closeBtn: document.getElementById('btn-confirm-modal-close'),
    messageEl: document.getElementById('confirm-modal-message'),
    checkboxWrapEl: document.getElementById('confirm-modal-checkbox-wrap'),
    checkboxEl: document.getElementById('confirm-modal-checkbox'),
    checkboxLabelEl: document.getElementById('confirm-modal-checkbox-label'),
    cancelBtn: document.getElementById('btn-confirm-modal-cancel'),
    confirmBtn: document.getElementById('btn-confirm-modal-ok'),
  };
}

/**
 * Display an accessible flat confirmation modal and resolve with the user's choice.
 *
 * @param {object} [options]
 * @param {string} [options.title='Confirm Action']
 * @param {string} [options.message='']
 * @param {string} [options.confirmLabel='Confirm']
 * @param {string} [options.cancelLabel='Cancel']
 * @param {boolean} [options.danger=false]
 * @param {string | null} [options.checkboxLabel=null]
 * @param {boolean} [options.checkboxChecked=false]
 * @returns {Promise<{ confirmed: boolean, checked: boolean }>}
 */
export function showConfirmModal({
  title = 'Confirm Action',
  message = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  checkboxLabel = null,
  checkboxChecked = false,
} = {}) {
  const els = ensureModalElements();
  if (!els) {
    return Promise.resolve({ confirmed: true, checked: Boolean(checkboxChecked) });
  }

  // Cancel any stale in-flight confirmation before opening the next one
  if (typeof activeCloseHandler === 'function') {
    activeCloseHandler(false);
  }

  const {
    backdropEl,
    dialogEl,
    titleEl,
    closeBtn,
    messageEl,
    checkboxWrapEl,
    checkboxEl,
    checkboxLabelEl,
    cancelBtn,
    confirmBtn,
  } = els;

  const hasCheckbox = typeof checkboxLabel === 'string' && checkboxLabel.trim().length > 0;
  const previousFocus =
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

  if (titleEl) titleEl.textContent = String(title || 'Confirm Action').toUpperCase();
  if (messageEl) messageEl.textContent = String(message || '');
  if (cancelBtn) cancelBtn.textContent = String(cancelLabel || 'Cancel');
  if (confirmBtn) {
    confirmBtn.textContent = String(confirmLabel || 'Confirm');
    confirmBtn.classList.toggle('btn-mini--danger', Boolean(danger));
    confirmBtn.classList.toggle('btn-mini--accent', !danger);
  }
  if (dialogEl) {
    dialogEl.classList.toggle('confirm-modal-dialog--danger', Boolean(danger));
  }

  if (checkboxWrapEl && checkboxEl && checkboxLabelEl) {
    checkboxWrapEl.hidden = !hasCheckbox;
    checkboxEl.checked = hasCheckbox ? Boolean(checkboxChecked) : false;
    checkboxLabelEl.textContent = hasCheckbox ? checkboxLabel.trim() : '';
  }

  backdropEl.hidden = false;

  return new Promise((resolve) => {
    let settled = false;

    const getFocusableElements = () => {
      const candidates = [closeBtn, hasCheckbox ? checkboxEl : null, cancelBtn, confirmBtn];
      return candidates.filter(
        (el) => el instanceof HTMLElement && !el.hidden && !el.hasAttribute('disabled')
      );
    };

    const cleanupAndResolve = (confirmed) => {
      if (settled) return;
      settled = true;
      activeCloseHandler = null;

      const checked = confirmed && hasCheckbox ? Boolean(checkboxEl?.checked) : false;

      backdropEl.removeEventListener('click', onBackdropClick);
      closeBtn?.removeEventListener('click', onCancelClick);
      cancelBtn?.removeEventListener('click', onCancelClick);
      confirmBtn?.removeEventListener('click', onConfirmClick);
      document.removeEventListener('keydown', onKeyDown, true);

      backdropEl.hidden = true;

      if (previousFocus && typeof previousFocus.focus === 'function') {
        try {
          previousFocus.focus();
        } catch {
          // Ignore if previously focused element is no longer focusable/connected
        }
      }

      resolve({ confirmed: Boolean(confirmed), checked });
    };

    const onCancelClick = () => cleanupAndResolve(false);
    const onConfirmClick = () => cleanupAndResolve(true);
    const onBackdropClick = (e) => {
      if (e.target === backdropEl) {
        cleanupAndResolve(false);
      }
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cleanupAndResolve(false);
        return;
      }
      if (e.key === 'Tab') {
        const focusables = getFocusableElements();
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !backdropEl.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !backdropEl.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    activeCloseHandler = cleanupAndResolve;

    backdropEl.addEventListener('click', onBackdropClick);
    closeBtn?.addEventListener('click', onCancelClick);
    cancelBtn?.addEventListener('click', onCancelClick);
    confirmBtn?.addEventListener('click', onConfirmClick);
    document.addEventListener('keydown', onKeyDown, true);

    const initialFocusEl = danger ? cancelBtn || confirmBtn : confirmBtn || cancelBtn;
    initialFocusEl?.focus();
  });
}
