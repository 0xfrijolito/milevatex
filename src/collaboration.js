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
 *
 * @typedef {object} CollaborationOptions
 * @property {string} [roomId] - Override room ID; otherwise resolved from window.location.hash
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
 * @property {{ name: string, initials: string, color: string }} localUser
 * @property {(name: string, entry: ProjectFileEntry) => void} setFile
 * @property {(name: string) => void} deleteFile
 * @property {(oldName: string, newName: string) => void} renameFile
 * @property {(name: string) => ProjectFileEntry | undefined} getFile
 * @property {() => Array<{ name: string } & ProjectFileEntry>} listFiles
 * @property {() => Record<string, { type: ProjectFileType, content: string | Uint8Array }>} getSnapshot
 * @property {(cb: (files: Array<{ name: string } & ProjectFileEntry>, event: Y.YMapEvent<ProjectFileEntry>) => void) => () => void} observeFiles
 * @property {(cb: (peers: PeerInfo[]) => void) => () => void} observePeers
 * @property {() => void} destroy
 */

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
 * Reads `window.location.hash` or initializes `#room-xxxxxxxx` without reloading.
 * @returns {string} Room ID without the leading `#`
 */
export function resolveRoomId() {
  const rawHash = typeof window !== 'undefined' ? window.location.hash.replace(/^#/, '').trim() : '';
  if (rawHash) {
    return rawHash;
  }
  const roomId = generateRoomId();
  if (typeof window !== 'undefined' && window.history?.replaceState) {
    window.history.replaceState(null, '', `#${roomId}`);
  }
  return roomId;
}

/**
 * Validates a file entry against the 2MB binary size constraint.
 * @param {ProjectFileEntry} entry
 */
export function validateFileEntry(entry) {
  if (!entry || (entry.type !== 'text' && entry.type !== 'binary')) {
    throw new Error('Invalid file entry: expected type "text" or "binary".');
  }
  if (entry.type === 'binary') {
    const byteLength = entry.content instanceof Uint8Array ? entry.content.byteLength : 0;
    if (byteLength > MAX_BINARY_FILE_BYTES) {
      throw new Error(
        `Binary asset exceeds the 2MB limit (${(byteLength / (1024 * 1024)).toFixed(2)}MB).`
      );
    }
  }
}

/**
 * Initializes Yjs CRDT state, WebRTC (or custom) provider, awareness, and file observers.
 * Stub implementation — completed by Agent 1 (UI & State).
 *
 * @param {CollaborationOptions} [options]
 * @returns {CollaborationHandle}
 */
export function initCollaboration(options = {}) {
  const roomId = options.roomId || resolveRoomId();
  const ydoc = new Y.Doc();
  const mainText = ydoc.getText(DEFAULT_MAIN_FILE);
  const filesMap = ydoc.getMap('files');
  const undoManager = new Y.UndoManager(mainText);

  const provider =
    typeof options.providerFactory === 'function'
      ? options.providerFactory({ roomId, ydoc, signaling: options.signaling })
      : new WebrtcProvider(roomId, ydoc, options.signaling ? { signaling: options.signaling } : undefined);

  const awareness = provider.awareness;
  const localUser = { name: 'Author', initials: 'AU', color: '#268bd2' };
  awareness.setLocalStateField('user', localUser);

  const listFiles = () => {
    const entries = [];
    filesMap.forEach((value, name) => {
      entries.push({ name, ...value });
    });
    return entries.sort((a, b) => a.name.localeCompare(b.name));
  };

  const setFile = (name, entry) => {
    validateFileEntry(entry);
    const size =
      entry.type === 'binary'
        ? entry.content.byteLength
        : new TextEncoder().encode(String(entry.content)).byteLength;
    filesMap.set(name, {
      ...entry,
      size,
      updatedAt: Date.now(),
    });
  };

  const deleteFile = (name) => {
    filesMap.delete(name);
  };

  const renameFile = (oldName, newName) => {
    if (!oldName || !newName || oldName === newName) return;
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
      if (name === DEFAULT_MAIN_FILE) return;
      snapshot[name] = {
        type: entry.type,
        content: entry.type === 'binary' && entry.content instanceof Uint8Array
          ? new Uint8Array(entry.content)
          : String(entry.content ?? ''),
      };
    });
    return snapshot;
  };

  const observeFiles = (callback) => {
    const handler = (event) => callback(listFiles(), event);
    filesMap.observe(handler);
    return () => filesMap.unobserve(handler);
  };

  const getPeers = () => {
    const peers = [];
    const localId = awareness.clientID;
    awareness.getStates().forEach((state, clientId) => {
      const user = state?.user || { name: `Peer ${clientId}`, initials: 'P', color: '#cb4b16' };
      peers.push({
        clientId,
        name: user.name,
        initials: user.initials || user.name.slice(0, 2).toUpperCase(),
        color: user.color || '#cb4b16',
        isLocal: clientId === localId,
        status: 'online',
      });
    });
    return peers;
  };

  const observePeers = (callback) => {
    const handler = () => callback(getPeers());
    awareness.on('change', handler);
    return () => awareness.off('change', handler);
  };

  const unsubs = [];
  if (typeof options.onFilesChange === 'function') {
    unsubs.push(observeFiles((files) => options.onFilesChange(files)));
  }
  if (typeof options.onPeersChange === 'function') {
    unsubs.push(observePeers((peers) => options.onPeersChange(peers)));
  }

  return {
    roomId,
    ydoc,
    mainText,
    filesMap,
    undoManager,
    provider,
    awareness,
    localUser,
    setFile,
    deleteFile,
    renameFile,
    getFile,
    listFiles,
    getSnapshot,
    observeFiles,
    observePeers,
    destroy() {
      for (const unsub of unsubs) unsub();
      undoManager.destroy();
      provider.destroy();
      ydoc.destroy();
    },
  };
}
