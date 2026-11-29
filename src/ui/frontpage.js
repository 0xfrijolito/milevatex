import { parseRoomLink } from '../collaboration.js';
import * as persistenceMod from '../persistence.js';
import * as snapshotsMod from '../snapshots.js';
import { safeStorageGet, safeStorageSet } from './utils.js';

const RECENT_ROOMS_KEY = 'weblatex:recent-rooms';
const MAX_RECENT_ROOMS = 5;

function loadRecentRooms() {
  const raw = safeStorageGet(RECENT_ROOMS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    const cleaned = [];
    for (const item of parsed) {
      const roomId = typeof item === 'string' ? item : item?.roomId;
      if (typeof roomId !== 'string' || !roomId.trim() || seen.has(roomId)) continue;
      seen.add(roomId);
      cleaned.push({
        roomId,
        lastVisited:
          typeof item === 'object' && item && Number.isFinite(item.lastVisited)
            ? item.lastVisited
            : Date.now(),
      });
      if (cleaned.length >= MAX_RECENT_ROOMS) break;
    }
    return cleaned;
  } catch {
    return [];
  }
}

function saveRecentRooms(rooms) {
  safeStorageSet(RECENT_ROOMS_KEY, JSON.stringify(rooms.slice(0, MAX_RECENT_ROOMS)));
}

function formatRelativeTime(timestamp) {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

export function createFrontpageController({
  elements,
  onCreateRoom,
  onJoinRoom,
}) {
  const {
    createRoomBtn,
    headerCreateRoomBtn,
    e2eToggleCheckbox,
    e2ePassphraseWrap,
    e2ePassphraseInput,
    joinRoomForm,
    joinRoomInput,
    joinRoomErrorEl,
    frontpageSwStatusEl,
    recentRoomsSectionEl,
    recentRoomsListEl,
  } = elements;

  function getCreateRoomOptions() {
    const encrypted = Boolean(e2eToggleCheckbox?.checked);
    const passphrase = encrypted ? e2ePassphraseInput?.value?.trim() || '' : '';
    return { encrypted, passphrase };
  }

  function syncE2ePassphraseVisibility() {
    if (!e2ePassphraseWrap) return;
    e2ePassphraseWrap.hidden = !Boolean(e2eToggleCheckbox?.checked);
  }

  function setJoinError(message) {
    if (joinRoomErrorEl) {
      joinRoomErrorEl.textContent = message;
      joinRoomErrorEl.hidden = !message;
    }
    if (joinRoomInput) {
      joinRoomInput.classList.toggle('is-invalid', Boolean(message));
      joinRoomInput.setAttribute('aria-invalid', message ? 'true' : 'false');
    }
  }

  function clearJoinError() {
    setJoinError('');
  }

  function updateCacheLabel(text) {
    if (frontpageSwStatusEl) {
      frontpageSwStatusEl.textContent = `WASM Cache: ${text}`;
    }
  }

  function renderRecentRooms() {
    if (!recentRoomsSectionEl || !recentRoomsListEl) return;
    const rooms = loadRecentRooms();
    recentRoomsListEl.textContent = '';

    if (rooms.length === 0) {
      recentRoomsSectionEl.hidden = true;
      return;
    }

    recentRoomsSectionEl.hidden = false;

    for (const entry of rooms) {
      const li = document.createElement('li');
      li.className = 'fp-recent-item';

      const joinBtn = document.createElement('button');
      joinBtn.type = 'button';
      joinBtn.className = 'fp-recent-join';
      joinBtn.title = `Join #${entry.roomId}`;

      const idSpan = document.createElement('span');
      idSpan.className = 'fp-recent-id';
      idSpan.textContent = `#${entry.roomId}`;

      const metaSpan = document.createElement('span');
      metaSpan.className = 'fp-recent-time';
      metaSpan.textContent = formatRelativeTime(entry.lastVisited);

      joinBtn.append(idSpan, metaSpan);
      joinBtn.addEventListener('click', () => {
        onJoinRoom({ roomId: entry.roomId, key: null });
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'fp-recent-remove';
      removeBtn.title = `Remove #${entry.roomId} from recent rooms`;
      removeBtn.setAttribute('aria-label', `Remove #${entry.roomId}`);
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeRecentRoom(entry.roomId);
      });

      li.append(joinBtn, removeBtn);
      recentRoomsListEl.appendChild(li);
    }
  }

  function recordRecentRoom(roomId) {
    if (!roomId) return;
    const existing = loadRecentRooms().filter((r) => r.roomId !== roomId);
    const combined = [{ roomId, lastVisited: Date.now() }, ...existing];
    const kept = combined.slice(0, MAX_RECENT_ROOMS);
    const evicted = combined.slice(MAX_RECENT_ROOMS);
    saveRecentRooms(kept);
    for (const item of evicted) {
      Promise.resolve(persistenceMod.deletePersistedRoom?.(item.roomId)).catch(() => {});
      Promise.resolve(snapshotsMod.clearRoomSnapshots?.(item.roomId)).catch(() => {});
    }
    renderRecentRooms();
  }

  function removeRecentRoom(roomId) {
    const updated = loadRecentRooms().filter((r) => r.roomId !== roomId);
    saveRecentRooms(updated);
    Promise.resolve(persistenceMod.deletePersistedRoom?.(roomId)).catch(() => {});
    Promise.resolve(snapshotsMod.clearRoomSnapshots?.(roomId)).catch(() => {});
    renderRecentRooms();
  }

  function clearAllRecentRooms() {
    saveRecentRooms([]);
    renderRecentRooms();
  }

  // Bind events
  e2eToggleCheckbox?.addEventListener('change', syncE2ePassphraseVisibility);

  createRoomBtn?.addEventListener('click', () => {
    onCreateRoom(getCreateRoomOptions());
  });
  headerCreateRoomBtn?.addEventListener('click', () => {
    onCreateRoom(getCreateRoomOptions());
  });

  joinRoomInput?.addEventListener('input', () => {
    if (joinRoomErrorEl && !joinRoomErrorEl.hidden) {
      clearJoinError();
    }
  });

  joinRoomForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = joinRoomInput?.value || '';
    if (!raw.trim()) {
      setJoinError('Enter a room ID (e.g. room-a1b2c3d4) or paste a shared room URL.');
      joinRoomInput?.focus();
      return;
    }

    const parsed = parseRoomLink(raw);
    if (!parsed || !parsed.roomId) {
      setJoinError(
        'Invalid room ID or URL. Expected room-xxxxxxxx, #room-xxxxxxxx, #room-xxxxxxxx!k=..., or a full invite link.'
      );
      joinRoomInput?.focus();
      return;
    }

    clearJoinError();
    if (joinRoomInput) joinRoomInput.value = '';
    onJoinRoom({ roomId: parsed.roomId, key: parsed.key || null });
  });

  syncE2ePassphraseVisibility();
  renderRecentRooms();

  return {
    setJoinError,
    clearJoinError,
    updateCacheLabel,
    recordRecentRoom,
    removeRecentRoom,
    clearAllRecentRooms,
    renderRecentRooms,
    getCreateRoomOptions,
  };
}
