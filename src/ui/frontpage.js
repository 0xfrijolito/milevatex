import { parseRoomLink } from '../collaboration.js';
import * as persistenceMod from '../persistence.js';
import * as snapshotsMod from '../snapshots.js';
import { formatRelativeTime, safeStorageGet, safeStorageSet } from './utils.js';

const RECENT_ROOMS_KEY = 'weblatex:recent-rooms';
const MAX_RECENT_ROOMS = 5;

/**
 * Parses serialized Recent Rooms entries from storage, strictly keeping only
 * `{ roomId, lastVisited, encrypted }` (never reading or storing secret keys).
 *
 * @param {string | null | undefined} raw
 * @returns {Array<{ roomId: string, lastVisited: number, encrypted: boolean }>}
 */
export function parseRecentRooms(raw) {
  if (!raw) return [];
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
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
        encrypted: Boolean(typeof item === 'object' && item && item.encrypted),
      });
      if (cleaned.length >= MAX_RECENT_ROOMS) break;
    }
    return cleaned;
  } catch {
    return [];
  }
}

/**
 * Serializes Recent Rooms strictly to `{ roomId, lastVisited, encrypted }` records,
 * guaranteeing secret room keys are never written to localStorage.
 *
 * @param {Array<{ roomId: string, lastVisited?: number, encrypted?: boolean }>} rooms
 * @returns {string}
 */
export function serializeRecentRooms(rooms) {
  const safe = Array.isArray(rooms)
    ? rooms
        .filter((r) => r && typeof r.roomId === 'string' && r.roomId.trim())
        .slice(0, MAX_RECENT_ROOMS)
        .map((r) => ({
          roomId: r.roomId,
          lastVisited: Number.isFinite(r.lastVisited) ? r.lastVisited : Date.now(),
          encrypted: Boolean(r.encrypted),
        }))
    : [];
  return JSON.stringify(safe);
}

/**
 * Resolves user input from the inline encrypted recent-room prompt.
 * Accepts either a raw encryption key/passphrase or a full `#room!k=...` / invite URL.
 *
 * @param {string} roomId
 * @param {string} rawInput
 * @returns {{ ok: true, roomId: string, key: string } | { ok: false, error: string }}
 */
export function resolveEncryptedRoomKeyInput(roomId, rawInput) {
  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) {
    return {
      ok: false,
      error: `Enter the encryption key/passphrase for #${roomId}, or paste its full #${roomId}!k=... link.`,
    };
  }

  const parsed = parseRoomLink(trimmed);
  if (parsed.key) {
    if (parsed.roomId && parsed.roomId !== roomId) {
      return {
        ok: false,
        error: `That invite link is for #${parsed.roomId}, not #${roomId}.`,
      };
    }
    return { ok: true, roomId, key: parsed.key };
  }

  // Catch unencrypted URLs or #room hashes pasted without !k=... so we don't treat a URL as a passphrase
  const looksLikeLinkWithoutKey =
    trimmed.startsWith('#') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ||
    trimmed.includes('!k=');
  if (looksLikeLinkWithoutKey) {
    return {
      ok: false,
      error: 'That link does not include an encryption key (!k=...). Paste the full encrypted invite link or enter the key directly.',
    };
  }

  return { ok: true, roomId, key: trimmed };
}

function loadRecentRooms() {
  return parseRecentRooms(safeStorageGet(RECENT_ROOMS_KEY));
}

function saveRecentRooms(rooms) {
  safeStorageSet(RECENT_ROOMS_KEY, serializeRecentRooms(rooms));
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
    e2ePassphraseHintEl: providedE2ePassphraseHintEl,
    joinRoomForm,
    joinRoomInput,
    joinRoomErrorEl,
    frontpageSwStatusEl,
    recentRoomsSectionEl,
    recentRoomsListEl,
  } = elements;

  const e2ePassphraseHintEl =
    providedE2ePassphraseHintEl ||
    e2ePassphraseWrap?.querySelector?.('#fp-e2e-passphrase-hint, .fp-field-hint') ||
    null;

  function getCreateRoomOptions() {
    const encrypted = Boolean(e2eToggleCheckbox?.checked);
    const passphrase = encrypted ? e2ePassphraseInput?.value?.trim() || '' : '';
    return { encrypted, passphrase };
  }

  function renderE2ePassphraseHint(enabled) {
    if (!e2ePassphraseHintEl) return;
    if (
      enabled &&
      typeof document !== 'undefined' &&
      typeof e2ePassphraseHintEl.replaceChildren === 'function'
    ) {
      const code = document.createElement('code');
      code.textContent = '#...';
      e2ePassphraseHintEl.replaceChildren(
        'Your key stays strictly inside the URL ',
        code,
        ' fragment and is never sent to our relay.'
      );
      return;
    }
    e2ePassphraseHintEl.textContent = enabled
      ? 'Your key stays strictly inside the URL #... fragment and is never sent to our relay.'
      : 'Encryption is off. Toggle above to protect this room with a URL-fragment AES-256-GCM key.';
  }

  function syncE2ePassphraseVisibility() {
    const enabled = Boolean(e2eToggleCheckbox?.checked);
    if (e2ePassphraseWrap) {
      e2ePassphraseWrap.hidden = false;
      e2ePassphraseWrap.classList?.toggle('is-muted', !enabled);
    }
    if (e2ePassphraseInput) {
      e2ePassphraseInput.disabled = !enabled;
      e2ePassphraseInput.setAttribute?.('aria-disabled', enabled ? 'false' : 'true');
    }
    renderE2ePassphraseHint(enabled);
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

  let pendingEncryptedRoomId = null;

  function renderRecentRooms() {
    if (!recentRoomsSectionEl || !recentRoomsListEl) return;
    const rooms = loadRecentRooms();
    recentRoomsListEl.textContent = '';

    if (rooms.length === 0) {
      pendingEncryptedRoomId = null;
      recentRoomsSectionEl.hidden = true;
      return;
    }

    if (
      pendingEncryptedRoomId &&
      !rooms.some((r) => r.roomId === pendingEncryptedRoomId && r.encrypted)
    ) {
      pendingEncryptedRoomId = null;
    }

    recentRoomsSectionEl.hidden = false;
    let inputToFocus = null;

    for (const entry of rooms) {
      const isExpanded = Boolean(entry.encrypted && pendingEncryptedRoomId === entry.roomId);

      const li = document.createElement('li');
      li.className = isExpanded ? 'fp-recent-item is-expanded' : 'fp-recent-item';

      const row = document.createElement('div');
      row.className = 'fp-recent-row';

      const joinBtn = document.createElement('button');
      joinBtn.type = 'button';
      joinBtn.className = 'fp-recent-join';
      joinBtn.title = entry.encrypted
        ? `Enter key to join encrypted room #${entry.roomId}`
        : `Join #${entry.roomId}`;
      if (entry.encrypted) {
        joinBtn.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
      }

      const idWrap = document.createElement('span');
      idWrap.className = 'fp-recent-id-wrap';

      const idSpan = document.createElement('span');
      idSpan.className = 'fp-recent-id';
      idSpan.textContent = `#${entry.roomId}`;
      idWrap.appendChild(idSpan);

      if (entry.encrypted) {
        const e2eBadge = document.createElement('span');
        e2eBadge.className = 'fp-recent-e2e-badge';
        e2eBadge.textContent = 'E2E';
        e2eBadge.title = 'End-to-end encrypted room (key not stored locally)';
        idWrap.appendChild(e2eBadge);
      }

      const metaSpan = document.createElement('span');
      metaSpan.className = 'fp-recent-time';
      metaSpan.textContent = formatRelativeTime(entry.lastVisited);

      joinBtn.append(idWrap, metaSpan);
      joinBtn.addEventListener('click', () => {
        if (entry.encrypted) {
          pendingEncryptedRoomId =
            pendingEncryptedRoomId === entry.roomId ? null : entry.roomId;
          renderRecentRooms();
          return;
        }
        pendingEncryptedRoomId = null;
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

      row.append(joinBtn, removeBtn);
      li.appendChild(row);

      if (isExpanded) {
        const keyForm = document.createElement('form');
        keyForm.className = 'fp-recent-key-form';
        keyForm.noValidate = true;

        const keyLabel = document.createElement('div');
        keyLabel.className = 'fp-recent-key-label';
        keyLabel.textContent = `Enter key, passphrase, or full #${entry.roomId}!k=... link (keys are never stored locally):`;

        const keyRow = document.createElement('div');
        keyRow.className = 'fp-recent-key-row';

        const keyInput = document.createElement('input');
        keyInput.type = 'password';
        keyInput.className = 'fp-input fp-input--compact fp-recent-key-input';
        keyInput.placeholder = `Key, passphrase, or #${entry.roomId}!k=...`;
        keyInput.autocomplete = 'off';
        keyInput.spellcheck = false;
        keyInput.setAttribute('aria-label', `Encryption key for #${entry.roomId}`);

        const unlockBtn = document.createElement('button');
        unlockBtn.type = 'submit';
        unlockBtn.className = 'btn btn-compile fp-recent-key-submit';
        unlockBtn.textContent = 'UNLOCK';

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn fp-recent-key-cancel';
        cancelBtn.textContent = 'CANCEL';

        const keyError = document.createElement('div');
        keyError.className = 'fp-form-error fp-recent-key-error';
        keyError.setAttribute('role', 'alert');
        keyError.setAttribute('aria-live', 'polite');
        keyError.hidden = true;

        const clearInlineError = () => {
          keyError.textContent = '';
          keyError.hidden = true;
          keyInput.classList.remove('is-invalid');
          keyInput.setAttribute('aria-invalid', 'false');
        };

        keyInput.addEventListener('input', () => {
          if (!keyError.hidden) {
            clearInlineError();
          }
        });

        keyInput.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            pendingEncryptedRoomId = null;
            renderRecentRooms();
          }
        });

        cancelBtn.addEventListener('click', () => {
          pendingEncryptedRoomId = null;
          renderRecentRooms();
        });

        keyForm.addEventListener('submit', (e) => {
          e.preventDefault();
          const resolved = resolveEncryptedRoomKeyInput(entry.roomId, keyInput.value);
          if (!resolved.ok) {
            keyError.textContent = resolved.error;
            keyError.hidden = false;
            keyInput.classList.add('is-invalid');
            keyInput.setAttribute('aria-invalid', 'true');
            keyInput.focus();
            return;
          }
          clearInlineError();
          keyInput.value = '';
          pendingEncryptedRoomId = null;
          onJoinRoom({ roomId: resolved.roomId, key: resolved.key });
        });

        keyRow.append(keyInput, unlockBtn, cancelBtn);
        keyForm.append(keyLabel, keyRow, keyError);
        li.appendChild(keyForm);
        inputToFocus = keyInput;
      }

      recentRoomsListEl.appendChild(li);
    }

    if (inputToFocus && typeof inputToFocus.focus === 'function') {
      inputToFocus.focus();
    }
  }

  function recordRecentRoom(roomId, options = {}) {
    if (!roomId) return;
    const currentRooms = loadRecentRooms();
    const prevEntry = currentRooms.find((r) => r.roomId === roomId);
    const encrypted =
      options && typeof options === 'object' && 'encrypted' in options
        ? Boolean(options.encrypted)
        : Boolean(prevEntry?.encrypted);
    const existing = currentRooms.filter((r) => r.roomId !== roomId);
    const combined = [{ roomId, lastVisited: Date.now(), encrypted }, ...existing];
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
    if (pendingEncryptedRoomId === roomId) {
      pendingEncryptedRoomId = null;
    }
    const updated = loadRecentRooms().filter((r) => r.roomId !== roomId);
    saveRecentRooms(updated);
    Promise.resolve(persistenceMod.deletePersistedRoom?.(roomId)).catch(() => {});
    Promise.resolve(snapshotsMod.clearRoomSnapshots?.(roomId)).catch(() => {});
    renderRecentRooms();
  }

  function clearAllRecentRooms() {
    pendingEncryptedRoomId = null;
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
