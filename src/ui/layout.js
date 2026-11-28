import { safeStorageGet, safeStorageSet } from './utils.js';

const SPLIT_RATIO_KEY = 'weblatex:split-ratio';
const DEFAULT_SPLIT_RATIO = 0.5;
const MIN_SPLIT_RATIO = 0.2;
const MAX_SPLIT_RATIO = 0.8;
const MOBILE_BREAKPOINT_PX = 900;

function clampRatio(value) {
  if (!Number.isFinite(value)) return DEFAULT_SPLIT_RATIO;
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, value));
}

function loadSplitRatio() {
  const raw = safeStorageGet(SPLIT_RATIO_KEY);
  if (!raw) return DEFAULT_SPLIT_RATIO;
  const parsed = Number.parseFloat(raw);
  return clampRatio(parsed);
}

export function createLayoutController({ elements }) {
  const {
    workspaceEl,
    paneResizerEl,
    mobileToggleEditorBtn,
    mobileTogglePdfBtn,
  } = elements;

  let splitRatio = loadSplitRatio();
  let mobilePane = 'editor'; // 'editor' | 'pdf'
  let isDragging = false;

  function applySplitRatio(ratio, { persist = false } = {}) {
    splitRatio = clampRatio(ratio);
    if (workspaceEl) {
      workspaceEl.style.setProperty('--editor-fr', `${splitRatio.toFixed(4)}fr`);
      workspaceEl.style.setProperty('--preview-fr', `${(1 - splitRatio).toFixed(4)}fr`);
    }
    if (paneResizerEl) {
      paneResizerEl.setAttribute('aria-valuenow', String(Math.round(splitRatio * 100)));
    }
    if (persist) {
      safeStorageSet(SPLIT_RATIO_KEY, splitRatio.toFixed(4));
    }
  }

  function setMobilePane(pane) {
    mobilePane = pane === 'pdf' ? 'pdf' : 'editor';
    if (workspaceEl) {
      workspaceEl.dataset.mobilePane = mobilePane;
    }
    mobileToggleEditorBtn?.classList.toggle('is-active', mobilePane === 'editor');
    mobileToggleEditorBtn?.setAttribute('aria-pressed', String(mobilePane === 'editor'));
    mobileTogglePdfBtn?.classList.toggle('is-active', mobilePane === 'pdf');
    mobileTogglePdfBtn?.setAttribute('aria-pressed', String(mobilePane === 'pdf'));
  }

  function isMobileViewport() {
    return window.innerWidth <= MOBILE_BREAKPOINT_PX;
  }

  function computeSplitBounds() {
    if (!workspaceEl) return null;
    const editorEl = workspaceEl.querySelector('.editor-group');
    const previewEl = workspaceEl.querySelector('.preview-pane');
    if (!editorEl || !previewEl) return null;
    const editorRect = editorEl.getBoundingClientRect();
    const previewRect = previewEl.getBoundingClientRect();
    const left = editorRect.left;
    const total = previewRect.right - editorRect.left;
    if (total <= 0) return null;
    return { left, total };
  }

  function finishDrag(pointerId) {
    if (!isDragging) return;
    isDragging = false;
    document.body.classList.remove('is-resizing-panes');
    paneResizerEl?.classList.remove('is-dragging');
    if (pointerId != null && paneResizerEl?.hasPointerCapture?.(pointerId)) {
      paneResizerEl.releasePointerCapture(pointerId);
    }
    safeStorageSet(SPLIT_RATIO_KEY, splitRatio.toFixed(4));
  }

  if (paneResizerEl) {
    paneResizerEl.addEventListener('pointerdown', (e) => {
      if (isMobileViewport()) return;
      if (e.button !== 0) return;
      e.preventDefault();
      isDragging = true;
      document.body.classList.add('is-resizing-panes');
      paneResizerEl.classList.add('is-dragging');
      paneResizerEl.setPointerCapture?.(e.pointerId);
    });

    paneResizerEl.addEventListener('pointermove', (e) => {
      if (!isDragging) return;
      const bounds = computeSplitBounds();
      if (!bounds) return;
      const ratio = (e.clientX - bounds.left) / bounds.total;
      applySplitRatio(ratio, { persist: false });
    });

    paneResizerEl.addEventListener('pointerup', (e) => finishDrag(e.pointerId));
    paneResizerEl.addEventListener('pointercancel', (e) => finishDrag(e.pointerId));

    paneResizerEl.addEventListener('dblclick', () => {
      applySplitRatio(DEFAULT_SPLIT_RATIO, { persist: true });
    });

    paneResizerEl.addEventListener('keydown', (e) => {
      if (isMobileViewport()) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        applySplitRatio(splitRatio - 0.03, { persist: true });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        applySplitRatio(splitRatio + 0.03, { persist: true });
      } else if (e.key === 'Home') {
        e.preventDefault();
        applySplitRatio(DEFAULT_SPLIT_RATIO, { persist: true });
      }
    });
  }

  mobileToggleEditorBtn?.addEventListener('click', () => setMobilePane('editor'));
  mobileTogglePdfBtn?.addEventListener('click', () => setMobilePane('pdf'));

  // Initialize state
  applySplitRatio(splitRatio, { persist: false });
  setMobilePane('editor');

  return {
    applySplitRatio,
    setMobilePane,
    getMobilePane: () => mobilePane,
    isMobileViewport,
  };
}
