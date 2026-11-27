import * as Y from 'yjs';
import { WebrtcProvider } from 'y-webrtc';

/**
 * Maximum allowed byte size per binary asset stored in `ydoc.getMap('files')` (2MB).
 */
export const MAX_BINARY_FILE_BYTES = 2 * 1024 * 1024;

/**
 * Default primary LaTeX source document key stored in `ydoc.getText('main.tex')`.
 */
export const DEFAULT_MAIN_FILE = 'main.tex';

/**
 * Parses a comma-separated string or array of WebRTC signaling URLs into trimmed non-empty entries.
 * @param {string | string[] | null | undefined} raw
 * @returns {string[]}
 */
export function parseSignalingUrls(raw) {
  if (Array.isArray(raw)) {
    return raw.map((u) => String(u ?? '').trim()).filter(Boolean);
  }
  if (typeof raw !== 'string') {
    return [];
  }
  return raw
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);
}

/**
 * Reads optional build-time `VITE_SIGNALING_URL` (comma-separated `wss://...` endpoints).
 * Defaults to `[]` when unset.
 * @returns {string[]}
 */
function getEnvSignalingServers() {
  const raw =
    typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_SIGNALING_URL
      : '';
  return parseSignalingUrls(raw);
}

/**
 * Default WebRTC signaling server list.
 * Kept empty by default so BroadcastChannel same-browser P2P sync runs cleanly
 * offline with zero failing WebSocket retries; custom signaling endpoints can be
 * supplied via `VITE_SIGNALING_URL`, `options.signaling`, or `?signaling=wss://...`.
 */
export const DEFAULT_SIGNALING_SERVERS = [];

/**
 * Solarized Light accent palette used for collaborator badges & remote cursors.
 */
export const SOLARIZED_PEER_COLORS = [
  '#cb4b16', // Solarized Orange
  '#d33682', // Solarized Magenta
  '#6c71c4', // Solarized Violet
  '#268bd2', // Solarized Blue
  '#2aa198', // Solarized Cyan
  '#859900', // Solarized Green
  '#b58900', // Solarized Yellow
];

const PEER_DISPLAY_NAMES = [
  'Noether',
  'Euler',
  'Gauss',
  'Lovelace',
  'Hypatia',
  'Turing',
  'Ramanujan',
  'Mirzakhani',
  'Hilbert',
  'Germain',
  'Laplace',
  'Fermat',
];

/**
 * Clean, core-LaTeX starter template guaranteed to compile in minimal pdflatex environments.
 */
export const DEFAULT_STARTER_LATEX = `\\documentclass[11pt]{article}

\\title{Collaborative Client-Side \\LaTeX\\ Document}
\\author{Web \\LaTeX\\ Workspace}
\\date{\\today}

\\begin{document}

\\maketitle

\\section{Introduction}
Welcome to \\textbf{Web \\LaTeX} --- a real-time peer-to-peer \\LaTeX\\ editor powered by
\\texttt{Yjs}, \\texttt{WebRTC}, and client-side WebAssembly \\texttt{pdflatex}.

Share the room link using the \\emph{INVITE} button above to edit this document
simultaneously with collaborators in real time.

\\section{Mathematical Typesetting}
Press \\texttt{Ctrl+Enter} (or click \\textbf{COMPILE}) to build \\texttt{main.pdf} locally
inside an isolated Web Worker:

\\begin{equation}
  e^{i\\pi} + 1 = 0
\\end{equation}

Inline expressions such as $\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}$ and
$\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$ render natively in the preview pane.

\\section{Project Files}
\\begin{itemize}
  \\item Upload images (\\texttt{.png}, \\texttt{.jpg}) or bibliographies (\\texttt{.bib}) in the Explorer sidebar (2\\,MB limit per binary asset).
  \\item All project files synchronize across connected peers automatically.
  \\item Export the complete workspace and compiled PDF via \\textbf{EXPORT .ZIP}.
\\end{itemize}

\\end{document}
`;

const ROOM_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$/;
const SESSION_USER_KEY = 'web-latex:local-user:v1';

/**
 * @typedef {'text' | 'binary'} ProjectFileType
 *
 * @typedef {object} ProjectFileEntry
 * @property {ProjectFileType} type
 * @property {string | Uint8Array} content
 * @property {string} [mimeType]
 * @property {number} [size]
 * @property {number} [updatedAt]
 *
 * @typedef {object} PeerInfo
 * @property {number} clientId
 * @property {string} name
 * @property {string} initials
 * @property {string} color
 * @property {boolean} isLocal
 * @property {'online' | 'syncing'} status
 *
 * @typedef {object} ConnectionStatus
 * @property {'connecting' | 'connected' | 'disconnected'} state
 * @property {number} peerCount
 * @property {string} provider
 *
 * @typedef {object} ProviderAdapter
 * @property {import('y-protocols/awareness').Awareness} awareness
 * @property {() => void} destroy
 * @property {(event: string, cb: (...args: any[]) => void) => void} [on]
 * @property {(event: string, cb: (...args: any[]) => void) => void} [off]
 * @property {boolean} [connected]
 *
 * @typedef {object} CollaborationOptions
 * @property {string} [roomId] - Override room ID; otherwise resolved from window.location.hash
 * @property {boolean} [isNewRoom] - Set true when creating a brand-new room ID so starter content seeds immediately
 * @property {string[]} [signaling] - Optional custom WebRTC signaling server URLs
 * @property {string} [initialMainTex] - Default LaTeX template seeded only when room is empty
 * @property {(ctx: { roomId: string, ydoc: Y.Doc, signaling?: string[] }) => ProviderAdapter} [providerFactory]
 *   Phase 3 extensibility hook: supply a custom provider (e.g., y-websocket) without modifying consumers.
 * @property {(files: Array<{ name: string } & ProjectFileEntry>) => void} [onFilesChange]
 * @property {(peers: PeerInfo[]) => void} [onPeersChange]
 * @property {(status: ConnectionStatus) => void} [onConnectionChange]
 *
 * @typedef {object} CollaborationHandle
 * @property {string} roomId
 * @property {Y.Doc} ydoc
 * @property {Y.Text} mainText
 * @property {Y.Map<ProjectFileEntry>} filesMap
 * @property {Y.UndoManager} undoManager
 * @property {ProviderAdapter} provider
 * @property {import('y-protocols/awareness').Awareness} awareness
 * @property {{ name: string, initials: string, color: string, colorLight: string }} localUser
 * @property {(patch: { name?: string, color?: string }) => { name: string, initials: string, color: string, colorLight: string }} setLocalUser
 * @property {(name: string, entry: ProjectFileEntry) => void} setFile
 * @property {(name: string) => void} deleteFile
 * @property {(oldName: string, newName: string) => void} renameFile
 * @property {(name: string) => ProjectFileEntry | undefined} getFile
 * @property {() => Array<{ name: string } & ProjectFileEntry>} listFiles
 * @property {() => Record<string, { type: ProjectFileType, content: string | Uint8Array }>} getSnapshot
 * @property {() => PeerInfo[]} getPeers
 * @property {() => ConnectionStatus} getConnectionStatus
 * @property {(cb: (files: Array<{ name: string } & ProjectFileEntry>, event: Y.YMapEvent<ProjectFileEntry>) => void) => () => void} observeFiles
 * @property {(cb: (peers: PeerInfo[]) => void) => () => void} observePeers
 * @property {(cb: (status: ConnectionStatus) => void) => () => void} observeConnection
 * @property {() => void} destroy
 */

/**
 * Computes 1–2 character uppercase initials from a display name.
 * @param {string} name
 * @returns {string}
 */
export function computeInitials(name) {
  const cleaned = String(name || '').trim();
  if (!cleaned) return 'AU';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

/**
 * Generates a random 8-character lowercase alphanumeric room identifier.
 * @returns {string} e.g. 'room-a1b2c3d4'
 */
export function generateRoomId() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let suffix = '';
  for (let i = 0; i < bytes.length; i++) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `room-${suffix}`;
}

/**
 * Extracts and validates a room ID from a URL hash string (e.g. `#room-a1b2c3d4`).
 * Returns `null` if the hash is empty or invalid.
 * @param {string} [hash]
 * @returns {string | null}
 */
export function parseRoomIdFromHash(
  hash = typeof window !== 'undefined' ? window.location.hash : ''
) {
  const cleaned = String(hash || '').replace(/^#/, '').trim();
  if (!cleaned || !ROOM_ID_PATTERN.test(cleaned)) {
    return null;
  }
  return cleaned;
}

/**
 * Normalizes and validates user-entered room input from the Join Room control.
 * Accepts `room-xxxxxxxx`, `#room-xxxxxxxx`, or a full invite URL containing `#room-xxxxxxxx`.
 * Returns the normalized room ID (without `#`) or `null` if empty/invalid.
 * @param {string} raw
 * @returns {string | null}
 */
export function normalizeRoomInput(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;

  if (trimmed.includes('#')) {
    const hashPart = trimmed.slice(trimmed.lastIndexOf('#') + 1).trim();
    return parseRoomIdFromHash(hashPart);
  }

  // Reject full URLs that do not include a room hash fragment
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    return null;
  }

  return parseRoomIdFromHash(trimmed);
}

/**
 * Internal helper that resolves room ID and indicates whether a fresh room was generated.
 * @returns {{ roomId: string, isNewRoom: boolean }}
 */
function resolveRoomIdWithMeta() {
  const parsed = parseRoomIdFromHash();
  if (parsed) {
    return { roomId: parsed, isNewRoom: false };
  }
  const roomId = generateRoomId();
  if (typeof window !== 'undefined' && window.history?.replaceState) {
    window.history.replaceState(null, '', `#${roomId}`);
  }
  return { roomId, isNewRoom: true };
}

/**
 * Reads `window.location.hash` or initializes `#room-xxxxxxxx` without reloading.
 * @returns {string} Room ID without the leading `#`
 */
export function resolveRoomId() {
  return resolveRoomIdWithMeta().roomId;
}

/**
 * Normalizes and validates a project filename.
 * @param {string} name
 * @returns {string}
 */
export function normalizeFileName(name) {
  const trimmed = String(name || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!trimmed) {
    throw new Error('Filename cannot be empty.');
  }
  const segments = trimmed.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new Error(`Invalid filename: "${name}".`);
  }
  return trimmed;
}

/**
 * Validates a file entry against type and 2MB binary size constraints.
 * @param {ProjectFileEntry} entry
 */
export function validateFileEntry(entry) {
  if (!entry || (entry.type !== 'text' && entry.type !== 'binary')) {
    throw new Error('Invalid file entry: expected type "text" or "binary".');
  }
  if (entry.type === 'binary') {
    let byteLength = 0;
    if (entry.content instanceof Uint8Array) {
      byteLength = entry.content.byteLength;
    } else if (entry.content instanceof ArrayBuffer) {
      byteLength = entry.content.byteLength;
    } else if (ArrayBuffer.isView(entry.content)) {
      byteLength = entry.content.byteLength;
    } else {
      throw new Error('Binary file entry content must be a Uint8Array.');
    }
    if (byteLength > MAX_BINARY_FILE_BYTES) {
      throw new Error(
        `Binary asset exceeds the 2MB limit (${(byteLength / (1024 * 1024)).toFixed(2)}MB).`
      );
    }
  }
}

/**
 * Loads or generates a per-tab local collaborator identity using Solarized accents.
 * Uses `sessionStorage` so two tabs in the same browser get distinct identities by default.
 * @returns {{ name: string, initials: string, color: string, colorLight: string }}
 */
function createOrLoadLocalUser() {
  try {
    const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(SESSION_USER_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.name === 'string' && typeof parsed.color === 'string') {
        return {
          name: parsed.name,
          initials: computeInitials(parsed.name),
          color: parsed.color,
          colorLight: `${parsed.color}33`,
        };
      }
    }
  } catch {
    // Ignore storage access errors in private/restricted contexts
  }

  const rand = new Uint8Array(2);
  crypto.getRandomValues(rand);
  const name = PEER_DISPLAY_NAMES[rand[0] % PEER_DISPLAY_NAMES.length];
  const color = SOLARIZED_PEER_COLORS[rand[1] % SOLARIZED_PEER_COLORS.length];
  const user = {
    name,
    initials: computeInitials(name),
    color,
    colorLight: `${color}33`,
  };
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(SESSION_USER_KEY, JSON.stringify({ name: user.name, color: user.color }));
    }
  } catch {
    // Ignore storage errors
  }
  return user;
}

/**
 * Initializes Yjs CRDT state, WebRTC (or custom Phase 3) provider, awareness,
 * safe non-duplicating starter template seeding, and file/peer observers.
 *
 * @param {CollaborationOptions} [options]
 * @returns {CollaborationHandle}
 */
export function initCollaboration(options = {}) {
  const resolved = options.roomId
    ? { roomId: options.roomId, isNewRoom: Boolean(options.isNewRoom) }
    : resolveRoomIdWithMeta();
  const { roomId, isNewRoom } = resolved;

  const ydoc = new Y.Doc();
  const mainText = ydoc.getText(DEFAULT_MAIN_FILE);
  const filesMap = ydoc.getMap('files');
  const metaMap = ydoc.getMap('_meta');
  const undoManager = new Y.UndoManager(mainText);

  const resolveSignalingServers = () => {
    if (typeof window !== 'undefined' && window.location?.search) {
      const param = new URLSearchParams(window.location.search).get('signaling');
      if (param !== null) {
        const parsed = parseSignalingUrls(param);
        if (parsed.length > 0) {
          return parsed;
        }
      }
    }
    if (Array.isArray(options.signaling)) {
      return parseSignalingUrls(options.signaling);
    }
    const envSignaling = getEnvSignalingServers();
    if (envSignaling.length > 0) {
      return envSignaling;
    }
    return DEFAULT_SIGNALING_SERVERS;
  };

  const signaling = resolveSignalingServers();

  const isCustomProvider = typeof options.providerFactory === 'function';
  const provider = isCustomProvider
    ? options.providerFactory({ roomId, ydoc, signaling })
    : new WebrtcProvider(roomId, ydoc, {
        signaling,
        filterBcConns: true,
      });

  const providerName = isCustomProvider ? 'custom' : 'y-webrtc';
  const awareness = provider.awareness;

  let localUser = createOrLoadLocalUser();
  awareness.setLocalStateField('user', { ...localUser });

  /** @type {'connecting' | 'connected' | 'disconnected'} */
  let transportState = provider.connected ? 'connected' : 'connecting';
  let synced = false;
  let destroyed = false;

  /** @type {Set<(status: ConnectionStatus) => void>} */
  const connectionListeners = new Set();

  const getPeers = () => {
    /** @type {PeerInfo[]} */
    const peers = [];
    const localId = awareness.clientID;
    awareness.getStates().forEach((state, clientId) => {
      if (!state || !state.user) return;
      const user = state.user;
      const name = String(user.name || `Peer ${clientId}`);
      const color = String(user.color || '#cb4b16');
      peers.push({
        clientId,
        name,
        initials: String(user.initials || computeInitials(name)),
        color,
        isLocal: clientId === localId,
        status: transportState === 'connected' ? 'online' : 'syncing',
      });
    });

    // Ensure local user is always represented even if awareness is initializing
    if (!peers.some((p) => p.isLocal)) {
      peers.unshift({
        clientId: localId,
        name: localUser.name,
        initials: localUser.initials,
        color: localUser.color,
        isLocal: true,
        status: transportState === 'connected' ? 'online' : 'syncing',
      });
    }

    // Place local user first, then sort peers deterministically by clientId
    peers.sort((a, b) => {
      if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
      return a.clientId - b.clientId;
    });
    return peers;
  };

  const getConnectionStatus = () => {
    const peerCount = getPeers().length;
    return {
      state: transportState,
      peerCount,
      provider: providerName,
    };
  };

  const emitConnectionStatus = () => {
    const status = getConnectionStatus();
    for (const cb of connectionListeners) {
      cb(status);
    }
  };

  const setLocalUser = (patch = {}) => {
    const nextName =
      typeof patch.name === 'string' && patch.name.trim()
        ? patch.name.trim().slice(0, 32)
        : localUser.name;
    const nextColor =
      typeof patch.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.color)
        ? patch.color
        : localUser.color;
    localUser = {
      name: nextName,
      initials: computeInitials(nextName),
      color: nextColor,
      colorLight: `${nextColor}33`,
    };
    awareness.setLocalStateField('user', { ...localUser });
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(
          SESSION_USER_KEY,
          JSON.stringify({ name: localUser.name, color: localUser.color })
        );
      }
    } catch {
      // Ignore storage errors
    }
    return { ...localUser };
  };

  const listFiles = () => {
    /** @type {Array<{ name: string } & ProjectFileEntry>} */
    const entries = [];
    filesMap.forEach((value, name) => {
      if (!value || name === DEFAULT_MAIN_FILE) return;
      entries.push({ name, ...value });
    });
    return entries.sort((a, b) => a.name.localeCompare(b.name));
  };

  const setFile = (rawName, entry) => {
    const name = normalizeFileName(rawName);
    if (name === DEFAULT_MAIN_FILE) {
      throw new Error(`"${DEFAULT_MAIN_FILE}" is managed directly by the primary editor.`);
    }
    validateFileEntry(entry);

    let normalizedContent = entry.content;
    let size = 0;
    if (entry.type === 'binary') {
      normalizedContent =
        entry.content instanceof Uint8Array
          ? entry.content
          : new Uint8Array(
              entry.content instanceof ArrayBuffer
                ? entry.content
                : entry.content.buffer.slice(
                    entry.content.byteOffset,
                    entry.content.byteOffset + entry.content.byteLength
                  )
            );
      size = normalizedContent.byteLength;
    } else {
      normalizedContent = String(entry.content ?? '');
      size = new TextEncoder().encode(normalizedContent).byteLength;
    }

    filesMap.set(name, {
      type: entry.type,
      content: normalizedContent,
      mimeType: entry.mimeType || (entry.type === 'text' ? 'text/plain' : 'application/octet-stream'),
      size,
      updatedAt: Date.now(),
    });
  };

  const deleteFile = (name) => {
    if (!name || name === DEFAULT_MAIN_FILE) return;
    filesMap.delete(name);
  };

  const renameFile = (oldName, rawNewName) => {
    if (!oldName || oldName === DEFAULT_MAIN_FILE) return;
    const newName = normalizeFileName(rawNewName);
    if (oldName === newName) return;
    if (newName === DEFAULT_MAIN_FILE) {
      throw new Error(`Cannot rename a file to "${DEFAULT_MAIN_FILE}".`);
    }
    if (filesMap.has(newName)) {
      throw new Error(`A file named "${newName}" already exists.`);
    }
    const existing = filesMap.get(oldName);
    if (!existing) return;
    ydoc.transact(() => {
      filesMap.set(newName, { ...existing, updatedAt: Date.now() });
      filesMap.delete(oldName);
    });
  };

  const getFile = (name) => filesMap.get(name);

  const getSnapshot = () => {
    /** @type {Record<string, { type: ProjectFileType, content: string | Uint8Array }>} */
    const snapshot = {
      [DEFAULT_MAIN_FILE]: {
        type: 'text',
        content: mainText.toString(),
      },
    };
    filesMap.forEach((entry, name) => {
      if (!entry || name === DEFAULT_MAIN_FILE) return;
      if (entry.type === 'binary') {
        const bytes =
          entry.content instanceof Uint8Array
            ? new Uint8Array(entry.content)
            : new Uint8Array(0);
        snapshot[name] = {
          type: 'binary',
          content: bytes,
        };
      } else {
        snapshot[name] = {
          type: 'text',
          content: String(entry.content ?? ''),
        };
      }
    });
    return snapshot;
  };

  const observeFiles = (callback) => {
    const handler = (event) => callback(listFiles(), event);
    filesMap.observe(handler);
    return () => filesMap.unobserve(handler);
  };

  const observePeers = (callback) => {
    const handler = () => callback(getPeers());
    awareness.on('change', handler);
    return () => awareness.off('change', handler);
  };

  const observeConnection = (callback) => {
    connectionListeners.add(callback);
    return () => connectionListeners.delete(callback);
  };

  // --- Safe Starter Document Seeding (prevents duplicate text across tabs) ---
  const starterTemplate =
    typeof options.initialMainTex === 'string' ? options.initialMainTex : DEFAULT_STARTER_LATEX;

  let seedTimer = null;
  let receivedRemoteUpdate = false;

  const trySeedStarterDocument = () => {
    if (destroyed) return;
    if (!starterTemplate) return;
    if (mainText.length > 0 || metaMap.get('seeded') === true) return;

    // If multiple peers are simultaneously in an empty room, only let the
    // lowest clientID perform the initial seed to eliminate race duplicates.
    const clientIds = Array.from(awareness.getStates().keys());
    if (clientIds.length > 1) {
      const minId = Math.min(...clientIds);
      if (awareness.clientID !== minId) return;
    }

    ydoc.transact(() => {
      if (mainText.length === 0 && metaMap.get('seeded') !== true) {
        mainText.insert(0, starterTemplate);
        metaMap.set('seeded', true);
      }
    }, 'seed');
  };

  const onDocUpdate = (_update, origin) => {
    if (origin !== 'seed' && origin !== null) {
      receivedRemoteUpdate = true;
    }
    if (mainText.length > 0 && seedTimer !== null) {
      clearTimeout(seedTimer);
      seedTimer = null;
    }
  };
  ydoc.on('update', onDocUpdate);

  if (isNewRoom) {
    // Brand-new generated room ID — safe to seed immediately before anyone joins.
    trySeedStarterDocument();
  } else {
    // Existing room hash — give BroadcastChannel/WebRTC peers a brief sync window first.
    seedTimer = setTimeout(() => {
      seedTimer = null;
      if (!receivedRemoteUpdate) {
        trySeedStarterDocument();
      } else if (mainText.length === 0 && metaMap.get('seeded') !== true) {
        trySeedStarterDocument();
      }
    }, 550);
  }

  // --- Provider Lifecycle & Connection Events ---
  const onProviderStatus = (ev) => {
    transportState = ev?.connected ? 'connected' : 'disconnected';
    emitConnectionStatus();
  };

  const onProviderSynced = (ev) => {
    synced = Boolean(ev?.synced ?? true);
    if (synced) {
      transportState = 'connected';
      emitConnectionStatus();
      // If synced with peers and still genuinely empty, check after short tick
      if (seedTimer !== null) {
        clearTimeout(seedTimer);
        seedTimer = setTimeout(() => {
          seedTimer = null;
          trySeedStarterDocument();
        }, 120);
      }
    }
  };

  const onProviderPeers = () => {
    if (provider.connected !== false) {
      transportState = 'connected';
    }
    emitConnectionStatus();
  };

  const onAwarenessChange = () => {
    emitConnectionStatus();
  };

  if (typeof provider.on === 'function') {
    provider.on('status', onProviderStatus);
    provider.on('synced', onProviderSynced);
    provider.on('peers', onProviderPeers);
  }
  awareness.on('change', onAwarenessChange);

  // For y-webrtc, room opens asynchronously via provider.key.then(...); emit initial check
  const initialConnectCheck = setTimeout(() => {
    if (!destroyed && provider.connected && transportState === 'connecting') {
      transportState = 'connected';
      emitConnectionStatus();
    }
  }, 150);

  const unsubs = [];
  if (typeof options.onFilesChange === 'function') {
    unsubs.push(observeFiles((files) => options.onFilesChange(files)));
  }
  if (typeof options.onPeersChange === 'function') {
    unsubs.push(observePeers((peers) => options.onPeersChange(peers)));
  }
  if (typeof options.onConnectionChange === 'function') {
    unsubs.push(observeConnection((status) => options.onConnectionChange(status)));
  }

  return {
    roomId,
    ydoc,
    mainText,
    filesMap,
    undoManager,
    provider,
    awareness,
    get localUser() {
      return { ...localUser };
    },
    setLocalUser,
    setFile,
    deleteFile,
    renameFile,
    getFile,
    listFiles,
    getSnapshot,
    getPeers,
    getConnectionStatus,
    observeFiles,
    observePeers,
    observeConnection,
    destroy() {
      destroyed = true;
      if (seedTimer !== null) {
        clearTimeout(seedTimer);
        seedTimer = null;
      }
      clearTimeout(initialConnectCheck);
      ydoc.off('update', onDocUpdate);
      awareness.off('change', onAwarenessChange);
      if (typeof provider.off === 'function') {
        provider.off('status', onProviderStatus);
        provider.off('synced', onProviderSynced);
        provider.off('peers', onProviderPeers);
      }
      for (const unsub of unsubs) unsub();
      connectionListeners.clear();
      undoManager.destroy();
      provider.destroy();
      ydoc.destroy();
    },
  };
}
