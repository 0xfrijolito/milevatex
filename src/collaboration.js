import * as Y from 'yjs';
import { WebrtcProvider } from 'y-webrtc';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { createIndexedDbPersistence } from './persistence.js';
import { deriveAesKey, encryptFrame, decryptFrame, parseRoomHashWithKey } from './crypto.js';

/**
 * Maximum allowed byte size per binary asset stored in `ydoc.getMap('files')` (2MB).
 */
export const MAX_BINARY_FILE_BYTES = 2 * 1024 * 1024;

/**
 * Maximum allowed UTF-8 byte size per text file stored in `ydoc.getMap('files')` (2MB).
 */
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;

/**
 * Maximum allowed combined byte size across all project files in a room (6 MiB),
 * keeping full-doc `SyncStep2` payloads safely under `WS_MAX_REASSEMBLED_BYTES` (8 MiB).
 */
export const MAX_ROOM_TOTAL_BYTES = 6 * 1024 * 1024;

/**
 * Default primary LaTeX source document key stored in `ydoc.getText('main.tex')`.
 */
export const DEFAULT_MAIN_FILE = 'main.tex';

/**
 * Binary wire protocol constants matching `worker/index.js` (`CollabRoom` Durable Object).
 */
export const WS_MSG_SYNC = 0;
export const WS_MSG_AWARENESS = 1;
export const WS_MSG_QUERY_AWARENESS = 3;
export const WS_MSG_ROOM_STATUS = 4;
export const WS_MSG_REGISTER_CLIENT = 5;
export const WS_MSG_PEER_LEFT = 6;
export const WS_MSG_CHUNK = 7;
export const WS_MSG_ENCRYPTED = 8;
export const WS_MSG_PING = 9;
export const WS_MSG_PONG = 10;

/**
 * Maximum single WebSocket binary frame size emitted by `CloudflareWsProvider` (512 KiB),
 * safely under Cloudflare Workers' 1 MiB WebSocket frame limit.
 */
export const WS_MAX_FRAME_BYTES = 512 * 1024;
export const WS_MAX_REASSEMBLED_BYTES = 8 * 1024 * 1024;
const WS_CHUNK_HEADER_BYTES = 9; // [type(1), msgId(4), idx(2), total(2)]
const WS_CHUNK_PAYLOAD_BYTES = WS_MAX_FRAME_BYTES - WS_CHUNK_HEADER_BYTES;
export const WS_MAX_CHUNKS = Math.ceil(WS_MAX_REASSEMBLED_BYTES / WS_CHUNK_PAYLOAD_BYTES) + 1;
export const WS_MAX_INCOMING_CHUNKS = 8;
const WS_CHUNK_TTL_MS = 30000;
const WS_PING_INTERVAL_MS = 25000;
const WS_RECONNECT_BASE_MS = 1000;
const WS_RECONNECT_MAX_MS = 15000;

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
 * Reads optional build-time `VITE_WS_BASE_URL` (e.g. `wss://web-latex.example.workers.dev`).
 * @returns {string}
 */
function getEnvWsBaseUrl() {
  const raw =
    typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_WS_BASE_URL
      : '';
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Returns true if the given hostname represents a local development host.
 * @param {string} hostname
 * @returns {boolean}
 */
function isLocalhostHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h === '[::1]' ||
    h.endsWith('.localhost')
  );
}

/**
 * Normalizes a WebSocket or HTTP(S) base URL to `ws(s)://...` without trailing slash.
 * Returns `null` if invalid or empty.
 * @param {string | null | undefined} raw
 * @returns {string | null}
 */
function normalizeWsBaseUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (/^wss?:\/\//i.test(trimmed)) {
    return trimmed.replace(/\/+$/, '');
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/^http/i, 'ws').replace(/\/+$/, '');
  }
  return null;
}

/**
 * Resolves the WebSocket base URL for built-in Cloudflare Durable Object collaboration,
 * or returns `null` when running on plain localhost without explicit opt-in.
 *
 * Precedence:
 * 1. Explicit `optionsWsBaseUrl` (`false` disables; string overrides)
 * 2. URL query `?ws=` (`0`/`false`/`off` disables; `1`/`true` uses current origin; URL overrides)
 * 3. Build-time `VITE_WS_BASE_URL`
 * 4. Automatic same-origin `wss://<host>` on non-localhost hosts (e.g. `*.workers.dev`, custom domains)
 *
 * @param {string | false | null | undefined} [optionsWsBaseUrl]
 * @returns {string | null}
 */
export function resolveWsBaseUrl(optionsWsBaseUrl) {
  if (optionsWsBaseUrl === false) {
    return null;
  }
  if (typeof optionsWsBaseUrl === 'string' && optionsWsBaseUrl.trim()) {
    return normalizeWsBaseUrl(optionsWsBaseUrl);
  }

  const loc = typeof window !== 'undefined' ? window.location : null;
  const sameOriginWs =
    loc && (loc.protocol === 'http:' || loc.protocol === 'https:') && loc.host
      ? `${loc.protocol === 'https:' ? 'wss:' : 'ws:'}//${loc.host}`
      : null;

  if (loc?.search) {
    const param = new URLSearchParams(loc.search).get('ws');
    if (param !== null) {
      const cleaned = param.trim().toLowerCase();
      if (cleaned === '0' || cleaned === 'false' || cleaned === 'off') {
        return null;
      }
      if (cleaned === '1' || cleaned === 'true' || cleaned === '') {
        return sameOriginWs;
      }
      return normalizeWsBaseUrl(param);
    }
  }

  const envUrl = getEnvWsBaseUrl();
  if (envUrl) {
    return normalizeWsBaseUrl(envUrl);
  }

  if (sameOriginWs && loc?.hostname && !isLocalhostHost(loc.hostname)) {
    return sameOriginWs;
  }

  return null;
}

/**
 * Builds the room WebSocket endpoint URL (`wss://<host>/ws/<roomId>`).
 * @param {string} wsBaseUrl
 * @param {string} roomId
 * @returns {string}
 */
export function buildWsRoomUrl(wsBaseUrl, roomId) {
  const base = wsBaseUrl.replace(/\/+$/, '');
  const encodedRoom = encodeURIComponent(roomId);
  if (base.endsWith('/ws')) {
    return `${base}/${encodedRoom}`;
  }
  return `${base}/ws/${encodedRoom}`;
}

/**
 * Lightweight Yjs WebSocket provider for Cloudflare Durable Objects (`CollabRoom`).
 * Supports full Yjs sync, awareness, instant peer-leave removal, race-free room status,
 * automatic >512 KiB binary chunking (for 2MB assets under Cloudflare's 1 MiB frame limit),
 * keepalive ping/pong, and exponential-backoff reconnect.
 */
export class CloudflareWsProvider {
  /**
   * @param {string} url - Full `ws(s)://<host>/ws/<roomId>` URL
   * @param {Y.Doc} ydoc
   * @param {{
   *   awareness?: awarenessProtocol.Awareness,
   *   WebSocket?: typeof WebSocket,
   *   autoConnect?: boolean,
   *   roomId?: string,
   *   encryptionKey?: string | null,
   * }} [options]
   */
  constructor(url, ydoc, options = {}) {
    this.url = url;
    this.ydoc = ydoc;
    this.awareness = options.awareness || new awarenessProtocol.Awareness(ydoc);
    this._ownsAwareness = !options.awareness;
    this._WebSocketCtor = options.WebSocket || (typeof WebSocket !== 'undefined' ? WebSocket : null);

    let resolvedRoomId = '';
    if (typeof options.roomId === 'string' && options.roomId.trim()) {
      resolvedRoomId = options.roomId.trim();
    } else if (typeof url === 'string') {
      const wsRoomMatch = /\/ws\/([^/?#]+)/.exec(url);
      if (wsRoomMatch && wsRoomMatch[1]) {
        try {
          resolvedRoomId = decodeURIComponent(wsRoomMatch[1]).trim();
        } catch {
          resolvedRoomId = wsRoomMatch[1].trim();
        }
      }
    }
    this.roomId = resolvedRoomId;

    this._encryptionKeyStr =
      typeof options.encryptionKey === 'string' && options.encryptionKey.length > 0
        ? options.encryptionKey
        : null;
    this.isEncrypted = Boolean(this._encryptionKeyStr);
    /** @type {CryptoKey | null} */
    this._cryptoKey = null;
    /** @type {Promise<CryptoKey | null> | null} */
    this._cryptoKeyPromise = null;
    /** @type {Uint8Array[]} */
    this._pendingEncryptedSends = [];
    /** @type {Uint8Array[]} */
    this._pendingEncryptedReceives = [];
    /** @type {Promise<void>} */
    this._sendChain = Promise.resolve();
    /** @type {Promise<void>} */
    this._receiveChain = Promise.resolve();
    this._decryptErrorEmitted = false;

    this.connected = false;
    this.synced = false;
    this.destroyed = false;
    /** @type {number | null} */
    this.lastOtherPeerCount = null;

    /** @type {WebSocket | null} */
    this.ws = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    this._reconnectTimer = null;
    /** @type {ReturnType<typeof setInterval> | null} */
    this._pingTimer = null;
    this._reconnectAttempts = 0;
    this._consecutiveFailedHandshakes = 0;

    /** @type {Map<string, Set<(...args: any[]) => void>>} */
    this._listeners = new Map();
    /** @type {Map<number, { total: number, received: number, receivedBytes: number, parts: Array<Uint8Array | undefined>, createdAt: number }>} */
    this._incomingChunks = new Map();

    const seed = new Uint32Array(1);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(seed);
    } else {
      seed[0] = Math.floor(Math.random() * 0xffffffff);
    }
    this._nextMsgId = seed[0] >>> 0;

    if (this._encryptionKeyStr) {
      this._cryptoKeyPromise = deriveAesKey(this._encryptionKeyStr, this.roomId)
        .then((key) => {
          if (this.destroyed) return null;
          this._cryptoKey = key;
          this._flushPendingEncrypted();
          return key;
        })
        .catch(() => {
          if (!this.destroyed) {
            this._emitDecryptErrorOnce();
          }
          return null;
        });
    }

    this._onDocUpdate = (update, origin) => {
      if (origin === this || this.destroyed) return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, WS_MSG_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      this._sendPayload(encoding.toUint8Array(encoder));
    };

    this._onAwarenessUpdate = ({ added, updated, removed }, origin) => {
      if (origin === this || origin === 'remote-leave' || this.destroyed) return;
      const changedClients = added.concat(updated, removed);
      if (changedClients.length === 0) return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, WS_MSG_AWARENESS);
      encoding.writeVarUint8Array(
        encoder,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, changedClients)
      );
      this._sendPayload(encoding.toUint8Array(encoder));
    };

    this.ydoc.on('update', this._onDocUpdate);
    this.awareness.on('update', this._onAwarenessUpdate);

    if (options.autoConnect !== false) {
      this.connect();
    }
  }

  connect() {
    if (this.destroyed || this.ws) return;
    this._connect();
  }

  /**
   * @param {string} event
   * @param {(...args: any[]) => void} cb
   */
  on(event, cb) {
    let set = this._listeners.get(event);
    if (!set) {
      set = new Set();
      this._listeners.set(event, set);
    }
    set.add(cb);
  }

  /**
   * @param {string} event
   * @param {(...args: any[]) => void} cb
   */
  off(event, cb) {
    const set = this._listeners.get(event);
    if (set) {
      set.delete(cb);
    }
  }

  /**
   * @param {string} event
   * @param {...any} args
   */
  _emit(event, ...args) {
    const set = this._listeners.get(event);
    if (!set) return;
    for (const cb of Array.from(set)) {
      cb(...args);
    }
  }

  /**
   * Sends a binary payload, automatically splitting payloads > 512 KiB into MSG_CHUNK frames.
   * @param {Uint8Array} payload
   * @returns {boolean}
   */
  _sendRaw(payload) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return false;

    try {
      if (payload.byteLength <= WS_MAX_FRAME_BYTES) {
        ws.send(payload);
        return true;
      }

      if (payload.byteLength > WS_MAX_REASSEMBLED_BYTES) {
        this._emit('error', {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Sync payload exceeds 8MB transport limit.',
          fatal: false,
        });
        return false;
      }

      const total = Math.ceil(payload.byteLength / WS_CHUNK_PAYLOAD_BYTES);
      if (total > WS_MAX_CHUNKS) {
        this._emit('error', {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Sync payload exceeds 8MB transport limit.',
          fatal: false,
        });
        return false;
      }

      this._nextMsgId = (this._nextMsgId + 1) >>> 0;
      const msgId = this._nextMsgId;

      for (let idx = 0; idx < total; idx++) {
        const start = idx * WS_CHUNK_PAYLOAD_BYTES;
        const end = Math.min(start + WS_CHUNK_PAYLOAD_BYTES, payload.byteLength);
        const frame = new Uint8Array(WS_CHUNK_HEADER_BYTES + (end - start));
        const view = new DataView(frame.buffer);
        frame[0] = WS_MSG_CHUNK;
        view.setUint32(1, msgId, false);
        view.setUint16(5, idx, false);
        view.setUint16(7, total, false);
        frame.set(payload.subarray(start, end), WS_CHUNK_HEADER_BYTES);
        ws.send(frame);
      }
      return true;
    } catch {
      return false;
    }
  }

  _emitDecryptErrorOnce() {
    if (this._decryptErrorEmitted || this.destroyed) return;
    this._decryptErrorEmitted = true;
    this._emit('error', {
      code: 'DECRYPT_FAILED',
      message: 'Cannot decrypt room updates — verify the room encryption key.',
      fatal: false,
    });
  }

  /**
   * Sends a sync or awareness payload, encrypting as `WS_MSG_ENCRYPTED` when room
   * encryption is enabled (queuing briefly until key derivation resolves).
   * @param {Uint8Array} payload
   * @returns {boolean}
   */
  _sendPayload(payload) {
    if (!this.isEncrypted || (payload[0] !== WS_MSG_SYNC && payload[0] !== WS_MSG_AWARENESS)) {
      return this._sendRaw(payload);
    }
    const ws = this.ws;
    if (!ws || ws.readyState !== 1 || this.destroyed) return false;
    if (!this._cryptoKey) {
      if (this._pendingEncryptedSends.length < 256) {
        this._pendingEncryptedSends.push(payload);
      }
      return true;
    }
    this._encryptAndSend(payload);
    return true;
  }

  /**
   * Encrypts a single frame and transmits it via `_sendRaw` (preserving automatic chunking).
   * @param {Uint8Array} plaintext
   */
  _encryptAndSend(plaintext) {
    const key = this._cryptoKey;
    if (!key || this.destroyed) return;
    this._sendChain = this._sendChain
      .then(async () => {
        if (this.destroyed || !this._cryptoKey) return;
        const encrypted = await encryptFrame(key, plaintext);
        if (this.destroyed) return;
        const frame = new Uint8Array(1 + encrypted.byteLength);
        frame[0] = WS_MSG_ENCRYPTED;
        frame.set(encrypted, 1);
        this._sendRaw(frame);
      })
      .catch(() => {
        // Ignore transient encryption/send failures
      });
  }

  /**
   * Decrypts an incoming `WS_MSG_ENCRYPTED` body (without the leading type byte)
   * and dispatches the decrypted frame to `_handleMessage`.
   * @param {Uint8Array} encryptedPayload
   */
  _decryptAndDispatch(encryptedPayload) {
    const key = this._cryptoKey;
    if (!key || this.destroyed) return;
    this._receiveChain = this._receiveChain
      .then(async () => {
        if (this.destroyed || !this._cryptoKey) return;
        const decrypted = await decryptFrame(key, encryptedPayload);
        if (this.destroyed) return;
        if (!decrypted || decrypted.byteLength === 0) {
          this._emitDecryptErrorOnce();
          return;
        }
        if (decrypted[0] === WS_MSG_ENCRYPTED) {
          return;
        }
        this._handleMessage(decrypted, true, true);
      })
      .catch(() => {
        if (!this.destroyed) {
          this._emitDecryptErrorOnce();
        }
      });
  }

  _flushPendingEncrypted() {
    if (!this._cryptoKey || this.destroyed) return;
    if (this._pendingEncryptedSends.length > 0) {
      const queuedSends = this._pendingEncryptedSends.splice(0);
      for (const payload of queuedSends) {
        this._encryptAndSend(payload);
      }
    }
    if (this._pendingEncryptedReceives.length > 0) {
      const queuedReceives = this._pendingEncryptedReceives.splice(0);
      for (const encryptedPayload of queuedReceives) {
        this._decryptAndDispatch(encryptedPayload);
      }
    }
  }

  _sendSyncStep1() {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, WS_MSG_SYNC);
    syncProtocol.writeSyncStep1(encoder, this.ydoc);
    this._sendPayload(encoding.toUint8Array(encoder));
  }

  _sendLocalAwareness() {
    if (this.awareness.getLocalState() === null) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, WS_MSG_AWARENESS);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.awareness.clientID])
    );
    this._sendPayload(encoding.toUint8Array(encoder));
  }

  _sendRegisterClient() {
    const frame = new Uint8Array(5);
    frame[0] = WS_MSG_REGISTER_CLIENT;
    new DataView(frame.buffer).setUint32(1, this.awareness.clientID >>> 0, false);
    this._sendRaw(frame);
  }

  _pruneStaleChunks() {
    if (this._incomingChunks.size === 0) return;
    const now = Date.now();
    for (const [msgId, entry] of this._incomingChunks.entries()) {
      if (now - entry.createdAt > WS_CHUNK_TTL_MS) {
        this._incomingChunks.delete(msgId);
      }
    }
  }

  /**
   * Reassembles incoming MSG_CHUNK frames and dispatches the completed payload.
   * @param {Uint8Array} data
   */
  _handleChunk(data) {
    if (data.byteLength < WS_CHUNK_HEADER_BYTES) return;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const msgId = view.getUint32(1, false);
    const idx = view.getUint16(5, false);
    const total = view.getUint16(7, false);

    if (total < 1 || total > WS_MAX_CHUNKS || idx >= total) return;

    const part = data.slice(WS_CHUNK_HEADER_BYTES);
    if (part.byteLength > WS_MAX_REASSEMBLED_BYTES) return;

    this._pruneStaleChunks();

    let entry = this._incomingChunks.get(msgId);
    if (!entry || entry.total !== total) {
      if (!entry && this._incomingChunks.size >= WS_MAX_INCOMING_CHUNKS) {
        let oldestKey;
        let oldestTime = Infinity;
        for (const [key, value] of this._incomingChunks.entries()) {
          if (value.createdAt < oldestTime) {
            oldestTime = value.createdAt;
            oldestKey = key;
          }
        }
        if (oldestKey !== undefined) {
          this._incomingChunks.delete(oldestKey);
        }
      }
      entry = {
        total,
        received: 0,
        receivedBytes: 0,
        parts: new Array(total),
        createdAt: Date.now(),
      };
      this._incomingChunks.set(msgId, entry);
    }

    if (entry.parts[idx] === undefined) {
      if (entry.receivedBytes + part.byteLength > WS_MAX_REASSEMBLED_BYTES) {
        this._incomingChunks.delete(msgId);
        return;
      }
      entry.parts[idx] = part;
      entry.received += 1;
      entry.receivedBytes += part.byteLength;
    }

    if (entry.received === entry.total) {
      this._incomingChunks.delete(msgId);
      let totalLength = 0;
      for (let i = 0; i < entry.parts.length; i++) {
        totalLength += entry.parts[i].byteLength;
      }
      if (totalLength > WS_MAX_REASSEMBLED_BYTES) {
        return;
      }
      const reassembled = new Uint8Array(totalLength);
      let offset = 0;
      for (let i = 0; i < entry.parts.length; i++) {
        reassembled.set(entry.parts[i], offset);
        offset += entry.parts[i].byteLength;
      }
      this._handleMessage(reassembled, true);
    }
  }

  /**
   * Handles a decoded binary WebSocket message.
   * @param {Uint8Array} data
   * @param {boolean} [fromChunk]
   * @param {boolean} [fromDecrypt]
   */
  _handleMessage(data, fromChunk = false, fromDecrypt = false) {
    if (!data || data.byteLength === 0 || this.destroyed) return;

    const msgType = data[0];
    switch (msgType) {
      case WS_MSG_SYNC: {
        if (this.isEncrypted && !fromDecrypt) {
          this._emitDecryptErrorOnce();
          break;
        }
        const decoder = decoding.createDecoder(data);
        decoding.readVarUint(decoder);
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, WS_MSG_SYNC);
        const syncMessageType = syncProtocol.readSyncMessage(decoder, encoder, this.ydoc, this);
        if (encoding.length(encoder) > 1) {
          this._sendPayload(encoding.toUint8Array(encoder));
        }
        if (syncMessageType === syncProtocol.messageYjsSyncStep2 && !this.synced) {
          this.synced = true;
          this._emit('synced', { synced: true });
        }
        break;
      }

      case WS_MSG_AWARENESS: {
        if (this.isEncrypted && !fromDecrypt) {
          this._emitDecryptErrorOnce();
          break;
        }
        const decoder = decoding.createDecoder(data);
        decoding.readVarUint(decoder);
        const update = decoding.readVarUint8Array(decoder);
        awarenessProtocol.applyAwarenessUpdate(this.awareness, update, this);
        break;
      }

      case WS_MSG_ENCRYPTED: {
        if (fromDecrypt) break;
        if (!this.isEncrypted) {
          this._emitDecryptErrorOnce();
          break;
        }
        const encryptedPayload = data.subarray(1);
        if (!this._cryptoKey) {
          if (this._pendingEncryptedReceives.length < 256) {
            this._pendingEncryptedReceives.push(new Uint8Array(encryptedPayload));
          }
        } else {
          this._decryptAndDispatch(encryptedPayload);
        }
        break;
      }

      case WS_MSG_QUERY_AWARENESS: {
        // Reply with our awareness state, and only let the lowest-clientID peer send
        // SyncStep1 so N peers do not trigger an O(N^2) sync storm on join
        // (CollabRoom broadcasts the joining peer's SyncStep2 to the whole room).
        this._sendLocalAwareness();
        const states = this.awareness.getStates();
        if (states.size <= 1) {
          this._sendSyncStep1();
        } else {
          let minClientId = Infinity;
          for (const clientId of states.keys()) {
            if (clientId < minClientId) {
              minClientId = clientId;
            }
          }
          if (this.awareness.clientID === minClientId) {
            this._sendSyncStep1();
          }
        }
        break;
      }

      case WS_MSG_ROOM_STATUS: {
        const otherPeerCount = data.byteLength >= 2 ? data[1] : 0;
        this.lastOtherPeerCount = otherPeerCount;
        this._emit('room-status', { otherPeerCount });
        if (otherPeerCount === 0 && !this.synced) {
          this.synced = true;
          this._emit('synced', { synced: true });
        }
        break;
      }

      case WS_MSG_PEER_LEFT: {
        if (data.byteLength >= 5) {
          const clientId = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(
            1,
            false
          );
          if (clientId !== this.awareness.clientID) {
            awarenessProtocol.removeAwarenessStates(this.awareness, [clientId], 'remote-leave');
          }
        }
        break;
      }

      case WS_MSG_CHUNK: {
        if (!fromChunk) {
          this._handleChunk(data);
        }
        break;
      }

      case WS_MSG_PONG: {
        break;
      }

      default:
        break;
    }
  }

  _startPingLoop() {
    this._stopPingLoop();
    this._pingTimer = setInterval(() => {
      if (this.destroyed || !this.connected) return;
      this._pruneStaleChunks();
      this._sendRaw(new Uint8Array([WS_MSG_PING]));
    }, WS_PING_INTERVAL_MS);
  }

  _stopPingLoop() {
    if (this._pingTimer !== null) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
  }

  _scheduleReconnect(minDelayMs = 0) {
    if (this.destroyed || this._reconnectTimer !== null) return;
    const backoff = Math.min(
      WS_RECONNECT_BASE_MS * Math.pow(2, this._reconnectAttempts),
      WS_RECONNECT_MAX_MS
    );
    const delay = Math.max(backoff, minDelayMs);
    this._reconnectAttempts += 1;
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._connect();
    }, delay);
  }

  _connect() {
    if (this.destroyed || !this._WebSocketCtor) return;

    let ws;
    try {
      ws = new this._WebSocketCtor(this.url);
    } catch {
      this._scheduleReconnect();
      return;
    }

    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    const handleOpen = () => {
      if (this.destroyed || this.ws !== ws) {
        try {
          ws.close(1000, 'stale');
        } catch {
          // Ignore
        }
        return;
      }
      this.connected = true;
      this._reconnectAttempts = 0;
      this._consecutiveFailedHandshakes = 0;
      this._emit('status', { connected: true });
      this._startPingLoop();

      this._sendRegisterClient();
      this._sendSyncStep1();
      this._sendRaw(new Uint8Array([WS_MSG_QUERY_AWARENESS]));
      this._sendLocalAwareness();
    };

    const handleMessage = (event) => {
      if (this.destroyed || this.ws !== ws) return;
      const raw = event?.data;
      if (raw instanceof ArrayBuffer) {
        this._handleMessage(new Uint8Array(raw));
      } else if (raw instanceof Uint8Array) {
        this._handleMessage(raw);
      } else if (ArrayBuffer.isView(raw)) {
        this._handleMessage(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
      } else if (typeof Blob !== 'undefined' && raw instanceof Blob) {
        raw.arrayBuffer().then((buf) => {
          if (!this.destroyed && this.ws === ws) {
            this._handleMessage(new Uint8Array(buf));
          }
        });
      }
    };

    const handleDisconnect = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this._stopPingLoop();
      this._incomingChunks.clear();
      this._pendingEncryptedSends.length = 0;
      this._pendingEncryptedReceives.length = 0;
      const wasConnected = this.connected;
      this.connected = false;
      this.synced = false;
      if (wasConnected) {
        this._emit('status', { connected: false });
      }

      const code = typeof event?.code === 'number' ? event.code : null;
      const reason = typeof event?.reason === 'string' && event.reason ? event.reason : '';
      const isRoomFull = code === 4029;
      const isFatalClose = code === 1009 || isRoomFull;
      const isRelayRejection =
        code === 1008 || code === 1009 || (code !== null && code >= 4000 && code <= 4999);

      if (isRelayRejection) {
        this._emit('error', {
          code: String(code),
          message:
            reason ||
            (isRoomFull
              ? 'Room is full — maximum peer limit reached.'
              : 'Connection rejected by relay'),
          fatal: isFatalClose,
        });
      } else if (!wasConnected && !this.destroyed) {
        this._consecutiveFailedHandshakes += 1;
        if (this._consecutiveFailedHandshakes === 3) {
          this._emit('error', {
            code: 'HANDSHAKE_FAILED',
            message:
              'Unable to connect to collaboration room (room may be full or relay unavailable). Retrying…',
            fatal: false,
          });
        }
      }

      if (!this.destroyed) {
        if (isFatalClose) {
          return;
        }
        const minDelayMs = code === 1008 ? 5000 : 0;
        this._scheduleReconnect(minDelayMs);
      }
    };

    if (typeof ws.addEventListener === 'function') {
      ws.addEventListener('open', handleOpen);
      ws.addEventListener('message', handleMessage);
      ws.addEventListener('close', handleDisconnect);
      ws.addEventListener('error', () => {
        if (this.ws === ws && ws.readyState !== 3) {
          try {
            ws.close();
          } catch {
            // Ignore
          }
        }
      });
    } else {
      ws.onopen = handleOpen;
      ws.onmessage = handleMessage;
      ws.onclose = handleDisconnect;
      ws.onerror = () => {
        if (this.ws === ws && ws.readyState !== 3) {
          try {
            ws.close();
          } catch {
            // Ignore
          }
        }
      };
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.connected = false;
    this.synced = false;
    this._stopPingLoop();
    if (this._reconnectTimer !== null) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._incomingChunks.clear();
    this._pendingEncryptedSends.length = 0;
    this._pendingEncryptedReceives.length = 0;
    this._cryptoKey = null;
    this.ydoc.off('update', this._onDocUpdate);
    this.awareness.off('update', this._onAwarenessUpdate);

    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close(1000, 'client-destroy');
      } catch {
        // Ignore
      }
    }

    if (this._ownsAwareness) {
      this.awareness.destroy();
    }
    this._listeners.clear();
  }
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
Welcome to \\textbf{Web \\LaTeX} --- a real-time collaborative \\LaTeX\\ editor powered by
\\texttt{Yjs}, Cloudflare Durable Objects / local P2P sync, and client-side WebAssembly \\texttt{pdflatex}.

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

const SESSION_USER_KEY = 'web-latex:local-user:v1';
const LOCAL_USER_PREFS_KEY = 'web-latex:user-prefs:v1';
const FILE_TEXT_PREFIX = 'file:';
const textEncoder = new TextEncoder();

/**
 * Applies a minimal prefix/suffix diff to update a `Y.Text` to `nextContent`.
 * @param {Y.Text} ytext
 * @param {string} nextContent
 */
function syncYTextContent(ytext, nextContent) {
  const current = ytext.toString();
  if (current === nextContent) return;

  let start = 0;
  const minLen = Math.min(current.length, nextContent.length);
  while (start < minLen && current.charCodeAt(start) === nextContent.charCodeAt(start)) {
    start++;
  }

  let currentEnd = current.length;
  let nextEnd = nextContent.length;
  while (
    currentEnd > start &&
    nextEnd > start &&
    current.charCodeAt(currentEnd - 1) === nextContent.charCodeAt(nextEnd - 1)
  ) {
    currentEnd--;
    nextEnd--;
  }

  const deleteCount = currentEnd - start;
  const insertText = nextContent.slice(start, nextEnd);
  if (deleteCount > 0) {
    ytext.delete(start, deleteCount);
  }
  if (insertText.length > 0) {
    ytext.insert(start, insertText);
  }
}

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
 * @property {string | null} activeFile
 *
 * @typedef {object} CollaborationErrorEvent
 * @property {string} code
 * @property {string} message
 * @property {boolean} fatal
 *
 * @typedef {'ws+p2p' | 'ws' | 'p2p-local' | 'offline'} TransportMode
 *
 * @typedef {object} ConnectionStatus
 * @property {'connecting' | 'connected' | 'disconnected'} state
 * @property {number} peerCount
 * @property {string} provider
 * @property {TransportMode} transportMode
 *
 * @typedef {object} ProviderAdapter
 * @property {import('y-protocols/awareness').Awareness} awareness
 * @property {() => void} destroy
 * @property {(event: string, cb: (...args: any[]) => void) => void} [on]
 * @property {(event: string, cb: (...args: any[]) => void) => void} [off]
 * @property {boolean} [connected]
 *
 * @typedef {object} CommentEntry
 * @property {string} id
 * @property {string} text
 * @property {string | null} file
 * @property {number | null} line
 * @property {string} author
 * @property {string} initials
 * @property {string} color
 * @property {number} createdAt
 * @property {boolean} resolved
 *
 * @typedef {object} CollaborationOptions
 * @property {string} [roomId] - Override room ID; otherwise resolved from window.location.hash
 * @property {boolean} [isNewRoom] - Set true when creating a brand-new room ID so starter content seeds immediately
 * @property {string | null} [encryptionKey] - Optional E2E room secret/key (AES-256-GCM over WS + y-webrtc password)
 * @property {string[]} [signaling] - Optional custom WebRTC signaling server URLs
 * @property {string | false} [wsBaseUrl] - Override WebSocket base URL (or `false` to disable Cloudflare WS)
 * @property {boolean} [enableWebrtc] - Enable BroadcastChannel/WebRTC provider alongside WS (default `true`)
 * @property {boolean} [enablePersistence] - Enable IndexedDB room persistence (default `true`)
 * @property {import('./persistence.js').IndexedDbPersistenceOptions} [persistence] - Optional IndexedDB persistence overrides
 * @property {typeof WebSocket} [WebSocket] - Optional WebSocket constructor override (useful for testing)
 * @property {string} [initialMainTex] - Default LaTeX template seeded only when room is empty
 * @property {(ctx: { roomId: string, ydoc: Y.Doc, signaling?: string[], encryptionKey?: string | null }) => ProviderAdapter} [providerFactory]
 *   Phase 3 extensibility hook: supply a custom provider (e.g., y-websocket) without modifying consumers.
 * @property {(files: Array<{ name: string } & ProjectFileEntry>) => void} [onFilesChange]
 * @property {(peers: PeerInfo[]) => void} [onPeersChange]
 * @property {(status: ConnectionStatus) => void} [onConnectionChange]
 * @property {(error: CollaborationErrorEvent) => void} [onError]
 *
 * @typedef {object} CollaborationHandle
 * @property {string} roomId
 * @property {boolean} isEncrypted
 * @property {string | null} encryptionKey
 * @property {Y.Doc} ydoc
 * @property {Y.Text} mainText
 * @property {Y.Map<ProjectFileEntry>} filesMap
 * @property {Y.Array<CommentEntry>} commentsArray
 * @property {Y.UndoManager} undoManager
 * @property {ProviderAdapter} provider
 * @property {CloudflareWsProvider | null} wsProvider
 * @property {import('./persistence.js').IndexedDbPersistenceHandle | null} persistence
 * @property {import('y-protocols/awareness').Awareness} awareness
 * @property {{ name: string, initials: string, color: string, colorLight: string }} localUser
 * @property {(patch: { name?: string, color?: string }) => { name: string, initials: string, color: string, colorLight: string }} setLocalUser
 * @property {(filename: string | null | undefined) => void} setActiveFile
 * @property {(name: string, entry: ProjectFileEntry) => string} setFile
 * @property {(name: string) => void} deleteFile
 * @property {(oldName: string, newName: string) => string | undefined} renameFile
 * @property {(name: string) => ProjectFileEntry | undefined} getFile
 * @property {(name: string) => Y.Text | null} getFileText
 * @property {(name: string) => Y.UndoManager | null} getFileUndoManager
 * @property {() => number} getTotalProjectBytes
 * @property {() => Array<{ name: string } & ProjectFileEntry>} listFiles
 * @property {() => Record<string, { type: ProjectFileType, content: string | Uint8Array }>} getSnapshot
 * @property {() => PeerInfo[]} getPeers
 * @property {() => ConnectionStatus} getConnectionStatus
 * @property {(input: { text: string, file?: string | null, line?: number | null }) => CommentEntry} addComment
 * @property {(id: string) => CommentEntry | null} toggleResolveComment
 * @property {(id: string) => boolean} deleteComment
 * @property {() => CommentEntry[]} listComments
 * @property {(cb: (comments: CommentEntry[], event?: Y.YArrayEvent<CommentEntry>) => void) => () => void} observeComments
 * @property {(cb: (files: Array<{ name: string } & ProjectFileEntry>, event: Y.YMapEvent<ProjectFileEntry>) => void) => () => void} observeFiles
 * @property {(cb: (peers: PeerInfo[]) => void) => () => void} observePeers
 * @property {(cb: (status: ConnectionStatus) => void) => () => void} observeConnection
 * @property {(cb: (error: CollaborationErrorEvent) => void) => () => void} observeError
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
 * Extracts and validates a room ID from a URL hash string (e.g. `#room-a1b2c3d4` or `#room-a1b2c3d4!k=...`).
 * Strips any optional `!k=...` encryption key suffix cleanly.
 * Returns `null` if the hash is empty or invalid.
 * @param {string} [hash]
 * @returns {string | null}
 */
export function parseRoomIdFromHash(
  hash = typeof window !== 'undefined' ? window.location.hash : ''
) {
  return parseRoomHashWithKey(hash).roomId;
}

/**
 * Parses a raw room ID, `#room-id`, `#room-id!k=...`, or full invite URL containing `#room-id[!k=...]`
 * into `{ roomId, key }`.
 * @param {string} raw
 * @returns {{ roomId: string | null, key: string | null }}
 */
export function parseRoomLink(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { roomId: null, key: null };

  const hashIdx = trimmed.indexOf('#');
  if (hashIdx !== -1) {
    const hashPart = trimmed.slice(hashIdx + 1).trim();
    return parseRoomHashWithKey(hashPart);
  }

  // Reject full URLs that do not include a room hash fragment
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    return { roomId: null, key: null };
  }

  return parseRoomHashWithKey(trimmed);
}

/**
 * Normalizes and validates user-entered room input from the Join Room control.
 * Accepts `room-xxxxxxxx`, `#room-xxxxxxxx`, `#room-xxxxxxxx!k=...`, or a full invite URL.
 * Returns the normalized room ID (without `#` or `!k=...`) or `null` if empty/invalid.
 * @param {string} raw
 * @returns {string | null}
 */
export function normalizeRoomInput(raw) {
  return parseRoomLink(raw).roomId;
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
 * Validates a file entry against type and 2MB text/binary size constraints.
 * @param {ProjectFileEntry} entry
 */
export function validateFileEntry(entry) {
  if (!entry || (entry.type !== 'text' && entry.type !== 'binary')) {
    throw new Error('Invalid file entry: expected type "text" or "binary".');
  }
  if (entry.type === 'text') {
    const textContent = String(entry.content ?? '');
    const byteLength = textEncoder.encode(textContent).byteLength;
    if (byteLength > MAX_TEXT_FILE_BYTES) {
      throw new Error(
        `Text file exceeds the 2MB limit (${(byteLength / (1024 * 1024)).toFixed(2)}MB).`
      );
    }
    return;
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
 * Loads or generates a local collaborator identity using Solarized accents.
 * Checks `sessionStorage` first (per-tab isolation for multi-tab local dev),
 * then `localStorage` (`web-latex:user-prefs:v1`, persisted when `setLocalUser` is called),
 * and falls back to a random Solarized identity stored per-tab in `sessionStorage`.
 * @returns {{ name: string, initials: string, color: string, colorLight: string }}
 */
function createOrLoadLocalUser() {
  const parseStoredUser = (raw) => {
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.name === 'string' && typeof parsed.color === 'string') {
      return {
        name: parsed.name,
        initials: computeInitials(parsed.name),
        color: parsed.color,
        colorLight: `${parsed.color}33`,
      };
    }
    return null;
  };

  try {
    const rawSession =
      typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(SESSION_USER_KEY) : null;
    const sessionUser = parseStoredUser(rawSession);
    if (sessionUser) {
      return sessionUser;
    }
  } catch {
    // Ignore storage access errors in private/restricted contexts
  }

  try {
    const rawPrefs =
      typeof localStorage !== 'undefined' ? localStorage.getItem(LOCAL_USER_PREFS_KEY) : null;
    const prefsUser = parseStoredUser(rawPrefs);
    if (prefsUser) {
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem(
            SESSION_USER_KEY,
            JSON.stringify({ name: prefsUser.name, color: prefsUser.color })
          );
        }
      } catch {
        // Ignore storage errors
      }
      return prefsUser;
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
      sessionStorage.setItem(
        SESSION_USER_KEY,
        JSON.stringify({ name: user.name, color: user.color })
      );
    }
  } catch {
    // Ignore storage errors
  }
  return user;
}

/**
 * Initializes Yjs CRDT state, Cloudflare Durable Object WebSocket provider (when deployed
 * or configured), WebRTC/BroadcastChannel provider (or custom Phase 3 provider), awareness,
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

  const encryptionKey =
    typeof options.encryptionKey === 'string' && options.encryptionKey.length > 0
      ? options.encryptionKey
      : null;
  const isEncrypted = Boolean(encryptionKey);

  const ydoc = new Y.Doc();
  const mainText = ydoc.getText(DEFAULT_MAIN_FILE);
  const filesMap = ydoc.getMap('files');
  const commentsArray = ydoc.getArray('comments');
  const metaMap = ydoc.getMap('_meta');
  const undoManager = new Y.UndoManager(mainText);
  /** @type {Map<string, Y.UndoManager>} */
  const fileUndoManagers = new Map();

  const persistence =
    options.enablePersistence === false
      ? null
      : createIndexedDbPersistence(roomId, ydoc, options.persistence);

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
  const enableWebrtc = !isCustomProvider && options.enableWebrtc !== false;
  const wsBaseUrl = isCustomProvider ? null : resolveWsBaseUrl(options.wsBaseUrl);

  /** @type {ProviderAdapter | null} */
  let customProvider = null;
  /** @type {WebrtcProvider | null} */
  let webrtcProvider = null;
  /** @type {CloudflareWsProvider | null} */
  let wsProvider = null;
  /** @type {awarenessProtocol.Awareness} */
  let awareness;
  let ownsSharedAwareness = false;

  if (isCustomProvider) {
    customProvider = options.providerFactory({ roomId, ydoc, signaling, encryptionKey });
    awareness = customProvider.awareness;
  } else {
    awareness = new awarenessProtocol.Awareness(ydoc);
    ownsSharedAwareness = true;

    if (enableWebrtc) {
      webrtcProvider = new WebrtcProvider(roomId, ydoc, {
        signaling,
        awareness,
        filterBcConns: true,
        ...(encryptionKey ? { password: encryptionKey } : {}),
      });
    }

    if (wsBaseUrl) {
      wsProvider = new CloudflareWsProvider(buildWsRoomUrl(wsBaseUrl, roomId), ydoc, {
        awareness,
        roomId,
        autoConnect: false,
        ...(encryptionKey ? { encryptionKey } : {}),
        ...(options.WebSocket ? { WebSocket: options.WebSocket } : {}),
      });
    }

    // Fallback: if neither provider was enabled (e.g. enableWebrtc: false with no wsBaseUrl),
    // still expose a minimal local-only adapter backed by the shared Awareness instance.
    if (!webrtcProvider && !wsProvider) {
      customProvider = {
        awareness,
        connected: true,
        destroy() {},
      };
    }
  }

  const primaryProvider = customProvider || wsProvider || webrtcProvider;
  const providerName = isCustomProvider
    ? 'custom'
    : wsProvider && webrtcProvider
    ? 'cloudflare-ws+y-webrtc'
    : wsProvider
    ? 'cloudflare-ws'
    : webrtcProvider
    ? 'y-webrtc'
    : 'local';

  let localUser = createOrLoadLocalUser();
  awareness.setLocalStateField('user', { ...localUser });

  /** @type {'connecting' | 'connected' | 'disconnected'} */
  let transportState = primaryProvider.connected ? 'connected' : 'connecting';
  let wsEverConnected = false;
  let synced = false;
  let destroyed = false;

  /** @type {Set<(peers: PeerInfo[]) => void>} */
  const peerListeners = new Set();
  /** @type {Set<(status: ConnectionStatus) => void>} */
  const connectionListeners = new Set();
  /** @type {Set<(error: CollaborationErrorEvent) => void>} */
  const errorListeners = new Set();

  /**
   * Computes a lightweight signature over peer metadata (ignoring cursor/selection state)
   * so `observePeers` callbacks only fire when peer membership or metadata actually changes.
   * @param {PeerInfo[]} peers
   * @returns {string}
   */
  const computePeersSignature = (peers) => {
    let sig = '';
    for (let i = 0; i < peers.length; i++) {
      const p = peers[i];
      sig += `${p.clientId}\0${p.name}\0${p.initials}\0${p.color}\0${p.isLocal ? '1' : '0'}\0${p.status}\0${p.activeFile ?? ''}\n`;
    }
    return sig;
  };

  /**
   * Computes a lightweight signature over connection status fields so `observeConnection`
   * callbacks only fire when connectivity state, peer count, provider, or transport mode changes.
   * @param {ConnectionStatus} status
   * @returns {string}
   */
  const computeConnectionSignature = (status) =>
    `${status.state}|${status.peerCount}|${status.provider}|${status.transportMode}`;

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
        activeFile: typeof state.activeFile === 'string' ? state.activeFile : null,
      });
    });

    // Ensure local user is always represented even if awareness is initializing
    if (!peers.some((p) => p.isLocal)) {
      const localState = awareness.getLocalState();
      peers.unshift({
        clientId: localId,
        name: localUser.name,
        initials: localUser.initials,
        color: localUser.color,
        isLocal: true,
        status: transportState === 'connected' ? 'online' : 'syncing',
        activeFile: typeof localState?.activeFile === 'string' ? localState.activeFile : null,
      });
    }

    // Place local user first, then sort peers deterministically by clientId
    peers.sort((a, b) => {
      if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
      return a.clientId - b.clientId;
    });
    return peers;
  };

  /**
   * Computes a clear transport mode label reflecting active connectivity.
   * @param {number} peerCount
   * @returns {TransportMode}
   */
  const resolveTransportMode = (peerCount) => {
    if (destroyed) {
      return 'offline';
    }
    const wsConnected = Boolean(wsProvider?.connected);
    const p2pEnabled = Boolean(
      webrtcProvider && (webrtcProvider.connected || webrtcProvider.shouldConnect)
    );

    if (wsProvider) {
      if (wsConnected) {
        return p2pEnabled ? 'ws+p2p' : 'ws';
      }
      if (p2pEnabled && peerCount > 1) {
        return 'p2p-local';
      }
      return 'offline';
    }

    if (p2pEnabled && transportState !== 'disconnected') {
      return 'p2p-local';
    }

    if (isCustomProvider && transportState === 'connected') {
      return 'p2p-local';
    }

    return 'offline';
  };

  const buildConnectionStatus = (peersOverride) => {
    const peerCount = Array.isArray(peersOverride) ? peersOverride.length : getPeers().length;
    return {
      state: transportState,
      peerCount,
      provider: providerName,
      transportMode: resolveTransportMode(peerCount),
    };
  };

  const getConnectionStatus = () => buildConnectionStatus();

  const initialPeersSnapshot = getPeers();
  let lastPeersSignature = computePeersSignature(initialPeersSnapshot);
  let lastConnectionSignature = computeConnectionSignature(
    buildConnectionStatus(initialPeersSnapshot)
  );

  const emitPeersIfChanged = (peersOverride) => {
    const peers = Array.isArray(peersOverride) ? peersOverride : getPeers();
    const signature = computePeersSignature(peers);
    if (signature === lastPeersSignature) return;
    lastPeersSignature = signature;
    for (const cb of peerListeners) {
      cb(peers);
    }
  };

  const emitConnectionStatus = (peersOverride) => {
    const status = buildConnectionStatus(peersOverride);
    const signature = computeConnectionSignature(status);
    if (signature === lastConnectionSignature) return;
    lastConnectionSignature = signature;
    for (const cb of connectionListeners) {
      cb(status);
    }
  };

  const emitPeersAndConnectionIfChanged = () => {
    const peers = getPeers();
    emitPeersIfChanged(peers);
    emitConnectionStatus(peers);
  };

  const recomputeTransportState = () => {
    if (isCustomProvider || !wsProvider) {
      return;
    }
    if (wsProvider.connected) {
      wsEverConnected = true;
      transportState = 'connected';
    } else if (webrtcProvider?.connected && getPeers().length > 1) {
      transportState = 'connected';
    } else {
      transportState = wsEverConnected ? 'disconnected' : 'connecting';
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
    const serialized = JSON.stringify({ name: localUser.name, color: localUser.color });
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(SESSION_USER_KEY, serialized);
      }
    } catch {
      // Ignore storage errors
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(LOCAL_USER_PREFS_KEY, serialized);
      }
    } catch {
      // Ignore storage errors
    }
    return { ...localUser };
  };

  const setActiveFile = (filename) => {
    awareness.setLocalStateField(
      'activeFile',
      typeof filename === 'string' && filename ? filename : null
    );
  };

  const disposeFileUndoManager = (name) => {
    const existing = fileUndoManagers.get(name);
    if (existing) {
      existing.destroy();
      fileUndoManagers.delete(name);
    }
  };

  /**
   * Resolves a stored `filesMap` entry with live text content from its backing `Y.Text`.
   * @param {string} name
   * @param {ProjectFileEntry | undefined} entry
   * @returns {ProjectFileEntry | undefined}
   */
  const resolveFileEntry = (name, entry) => {
    if (!entry) return undefined;
    if (entry.type === 'binary') {
      return { ...entry };
    }
    const ytext = ydoc.getText(`${FILE_TEXT_PREFIX}${name}`);
    const content =
      entry.ytextBacked || ytext.length > 0 ? ytext.toString() : String(entry.content ?? '');
    return {
      ...entry,
      content,
      size: textEncoder.encode(content).byteLength,
    };
  };

  /**
   * Returns the backing `Y.Text` CRDT for a text file (or `mainText` for `main.tex`),
   * or `null` if the file does not exist or is binary.
   * @param {string} rawName
   * @returns {Y.Text | null}
   */
  const getFileText = (rawName) => {
    if (rawName === DEFAULT_MAIN_FILE) {
      return mainText;
    }
    let name;
    try {
      name = normalizeFileName(rawName);
    } catch {
      return null;
    }
    const entry = filesMap.get(name);
    if (!entry || entry.type !== 'text') {
      return null;
    }
    const ytext = ydoc.getText(`${FILE_TEXT_PREFIX}${name}`);
    // Lazily migrate legacy string-only entries into their backing Y.Text
    if (
      !entry.ytextBacked &&
      typeof entry.content === 'string' &&
      entry.content.length > 0 &&
      ytext.length === 0
    ) {
      ydoc.transact(() => {
        if (ytext.length === 0) {
          ytext.insert(0, entry.content);
        }
      }, 'file-migrate');
    }
    return ytext;
  };

  /**
   * Returns a per-file `Y.UndoManager` for a text file (or `undoManager` for `main.tex`),
   * or `null` if the file does not exist or is binary.
   * @param {string} rawName
   * @returns {Y.UndoManager | null}
   */
  const getFileUndoManager = (rawName) => {
    if (rawName === DEFAULT_MAIN_FILE) {
      return undoManager;
    }
    let name;
    try {
      name = normalizeFileName(rawName);
    } catch {
      return null;
    }
    const ytext = getFileText(name);
    if (!ytext) {
      return null;
    }
    let manager = fileUndoManagers.get(name);
    if (!manager) {
      manager = new Y.UndoManager(ytext);
      fileUndoManagers.set(name, manager);
    }
    return manager;
  };

  const onFilesMapCleanup = (event) => {
    event.changes.keys.forEach((change, key) => {
      if (change.action === 'delete') {
        disposeFileUndoManager(key);
      } else if (change.action === 'update') {
        const current = filesMap.get(key);
        if (!current || current.type !== 'text') {
          disposeFileUndoManager(key);
        }
      }
    });
  };
  filesMap.observe(onFilesMapCleanup);

  const listFiles = () => {
    /** @type {Array<{ name: string } & ProjectFileEntry>} */
    const entries = [];
    filesMap.forEach((value, name) => {
      if (!value || name === DEFAULT_MAIN_FILE) return;
      const resolvedEntry = resolveFileEntry(name, value);
      if (resolvedEntry) {
        entries.push({ name, ...resolvedEntry });
      }
    });
    return entries.sort((a, b) => a.name.localeCompare(b.name));
  };

  /**
   * Computes the UTF-8 or raw binary byte length of a single `filesMap` entry.
   * @param {string} name
   * @param {ProjectFileEntry | undefined} entry
   * @returns {number}
   */
  const getEntryByteSize = (name, entry) => {
    if (!entry) return 0;
    if (entry.type === 'binary') {
      if (
        entry.content instanceof Uint8Array ||
        entry.content instanceof ArrayBuffer ||
        ArrayBuffer.isView(entry.content)
      ) {
        return entry.content.byteLength;
      }
      return typeof entry.size === 'number' && entry.size > 0 ? entry.size : 0;
    }
    const ytext = ydoc.getText(`${FILE_TEXT_PREFIX}${name}`);
    const content =
      entry.ytextBacked || ytext.length > 0 ? ytext.toString() : String(entry.content ?? '');
    return textEncoder.encode(content).byteLength;
  };

  /**
   * Returns total UTF-8 + binary bytes across `main.tex` and all files in `filesMap`.
   * @returns {number}
   */
  const getTotalProjectBytes = () => {
    let total = textEncoder.encode(mainText.toString()).byteLength;
    filesMap.forEach((entry, name) => {
      if (!entry || name === DEFAULT_MAIN_FILE) return;
      total += getEntryByteSize(name, entry);
    });
    return total;
  };

  const setFile = (rawName, entry) => {
    const name = normalizeFileName(rawName);
    if (name === DEFAULT_MAIN_FILE) {
      throw new Error(`"${DEFAULT_MAIN_FILE}" is managed directly by the primary editor.`);
    }
    validateFileEntry(entry);

    const prev = filesMap.get(name);
    const prevSize = prev ? getEntryByteSize(name, prev) : 0;

    if (entry.type === 'binary') {
      const normalizedContent =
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
      const size = normalizedContent.byteLength;
      const nextTotalBytes = getTotalProjectBytes() - prevSize + size;
      if (nextTotalBytes > MAX_ROOM_TOTAL_BYTES) {
        throw new Error(
          `Project files exceed the 6MB room limit (${(nextTotalBytes / (1024 * 1024)).toFixed(2)}MB / ${(MAX_ROOM_TOTAL_BYTES / (1024 * 1024)).toFixed(0)}MB).`
        );
      }
      ydoc.transact(() => {
        if (prev?.type === 'text') {
          const oldText = ydoc.getText(`${FILE_TEXT_PREFIX}${name}`);
          if (oldText.length > 0) {
            oldText.delete(0, oldText.length);
          }
        }
        filesMap.set(name, {
          type: 'binary',
          content: normalizedContent,
          mimeType: entry.mimeType || 'application/octet-stream',
          size,
          updatedAt: Date.now(),
        });
      });
      disposeFileUndoManager(name);
      return name;
    }

    const normalizedContent = String(entry.content ?? '');
    const size = textEncoder.encode(normalizedContent).byteLength;
    const nextTotalBytes = getTotalProjectBytes() - prevSize + size;
    if (nextTotalBytes > MAX_ROOM_TOTAL_BYTES) {
      throw new Error(
        `Project files exceed the 6MB room limit (${(nextTotalBytes / (1024 * 1024)).toFixed(2)}MB / ${(MAX_ROOM_TOTAL_BYTES / (1024 * 1024)).toFixed(0)}MB).`
      );
    }
    ydoc.transact(() => {
      const ytext = ydoc.getText(`${FILE_TEXT_PREFIX}${name}`);
      syncYTextContent(ytext, normalizedContent);
      filesMap.set(name, {
        type: 'text',
        content: '',
        ytextBacked: true,
        mimeType: entry.mimeType || 'text/plain',
        size,
        updatedAt: Date.now(),
      });
    });
    return name;
  };

  const deleteFile = (rawName) => {
    if (!rawName) return;
    let name;
    try {
      name = normalizeFileName(rawName);
    } catch {
      return;
    }
    if (name === DEFAULT_MAIN_FILE) return;
    const existing = filesMap.get(name);
    ydoc.transact(() => {
      if (existing?.type === 'text') {
        const ytext = ydoc.getText(`${FILE_TEXT_PREFIX}${name}`);
        if (ytext.length > 0) {
          ytext.delete(0, ytext.length);
        }
      }
      filesMap.delete(name);
    });
    disposeFileUndoManager(name);
  };

  const renameFile = (rawOldName, rawNewName) => {
    if (!rawOldName) return undefined;
    let oldName;
    try {
      oldName = normalizeFileName(rawOldName);
    } catch {
      return undefined;
    }
    if (oldName === DEFAULT_MAIN_FILE) return undefined;
    const newName = normalizeFileName(rawNewName);
    if (oldName === newName) return filesMap.has(oldName) ? newName : undefined;
    if (newName === DEFAULT_MAIN_FILE) {
      throw new Error(`Cannot rename a file to "${DEFAULT_MAIN_FILE}".`);
    }
    if (filesMap.has(newName)) {
      throw new Error(`A file named "${newName}" already exists.`);
    }
    const existing = filesMap.get(oldName);
    if (!existing) return undefined;
    ydoc.transact(() => {
      if (existing.type === 'text') {
        const oldYText = ydoc.getText(`${FILE_TEXT_PREFIX}${oldName}`);
        const content =
          existing.ytextBacked || oldYText.length > 0
            ? oldYText.toString()
            : String(existing.content ?? '');
        const newYText = ydoc.getText(`${FILE_TEXT_PREFIX}${newName}`);
        syncYTextContent(newYText, content);
        if (oldYText.length > 0) {
          oldYText.delete(0, oldYText.length);
        }
        filesMap.set(newName, {
          ...existing,
          content: '',
          ytextBacked: true,
          size: textEncoder.encode(content).byteLength,
          updatedAt: Date.now(),
        });
      } else {
        filesMap.set(newName, { ...existing, updatedAt: Date.now() });
      }
      filesMap.delete(oldName);
    });
    disposeFileUndoManager(oldName);
    return newName;
  };

  const getFile = (rawName) => {
    if (!rawName) return undefined;
    let name;
    try {
      name = normalizeFileName(rawName);
    } catch {
      return undefined;
    }
    return resolveFileEntry(name, filesMap.get(name));
  };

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
        const resolvedEntry = resolveFileEntry(name, entry);
        snapshot[name] = {
          type: 'text',
          content: String(resolvedEntry?.content ?? ''),
        };
      }
    });
    return snapshot;
  };

  const generateCommentId = () => {
    const rand = new Uint8Array(6);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(rand);
    } else {
      for (let i = 0; i < rand.length; i++) {
        rand[i] = Math.floor(Math.random() * 256);
      }
    }
    let hex = '';
    for (let i = 0; i < rand.length; i++) {
      hex += rand[i].toString(16).padStart(2, '0');
    }
    return `c-${Date.now().toString(36)}-${hex}`;
  };

  const readCommentItem = (item) => {
    if (!item || typeof item !== 'object') return null;
    if (item instanceof Y.Map) {
      const id = item.get('id');
      if (typeof id !== 'string' || !id) return null;
      const rawLine = item.get('line');
      return {
        id,
        text: String(item.get('text') ?? ''),
        file: typeof item.get('file') === 'string' ? item.get('file') : null,
        line: typeof rawLine === 'number' && Number.isFinite(rawLine) ? rawLine : null,
        author: String(item.get('author') ?? ''),
        initials: String(item.get('initials') ?? ''),
        color: String(item.get('color') ?? '#268bd2'),
        createdAt: typeof item.get('createdAt') === 'number' ? item.get('createdAt') : 0,
        resolved: Boolean(item.get('resolved')),
      };
    }
    return { ...item };
  };

  const getCommentItemId = (item) => {
    if (!item || typeof item !== 'object') return null;
    if (item instanceof Y.Map) {
      const id = item.get('id');
      return typeof id === 'string' ? id : null;
    }
    return typeof item.id === 'string' ? item.id : null;
  };

  const listComments = () => {
    /** @type {CommentEntry[]} */
    const result = [];
    for (const item of commentsArray.toArray()) {
      const parsed = readCommentItem(item);
      if (parsed) {
        result.push(parsed);
      }
    }
    return result;
  };

  const addComment = ({ text, file = null, line = null } = {}) => {
    const trimmedText = String(text ?? '').trim();
    if (!trimmedText) {
      throw new Error('Comment text cannot be empty.');
    }
    const normalizedFile = typeof file === 'string' && file.trim() ? file.trim() : null;
    const normalizedLine =
      typeof line === 'number' && Number.isFinite(line) && line >= 1 ? Math.floor(line) : null;

    /** @type {CommentEntry} */
    const comment = {
      id: generateCommentId(),
      text: trimmedText,
      file: normalizedFile,
      line: normalizedLine,
      author: localUser.name,
      initials: localUser.initials,
      color: localUser.color,
      createdAt: Date.now(),
      resolved: false,
    };

    ydoc.transact(() => {
      const yComment = new Y.Map();
      yComment.set('id', comment.id);
      yComment.set('text', comment.text);
      yComment.set('file', comment.file);
      yComment.set('line', comment.line);
      yComment.set('author', comment.author);
      yComment.set('initials', comment.initials);
      yComment.set('color', comment.color);
      yComment.set('createdAt', comment.createdAt);
      yComment.set('resolved', comment.resolved);
      commentsArray.push([yComment]);
    }, 'comments');

    return { ...comment };
  };

  const toggleResolveComment = (id) => {
    if (!id || typeof id !== 'string') return null;
    /** @type {CommentEntry | null} */
    let updated = null;
    ydoc.transact(() => {
      const items = commentsArray.toArray();
      const idx = items.findIndex((item) => getCommentItemId(item) === id);
      if (idx === -1) return;
      const current = items[idx];
      if (current instanceof Y.Map) {
        current.set('resolved', !Boolean(current.get('resolved')));
        updated = readCommentItem(current);
      } else {
        updated = { ...current, resolved: !current.resolved };
        commentsArray.delete(idx, 1);
        commentsArray.insert(idx, [updated]);
      }
    }, 'comments');
    return updated ? { ...updated } : null;
  };

  const deleteComment = (id) => {
    if (!id || typeof id !== 'string') return false;
    let deleted = false;
    ydoc.transact(() => {
      const items = commentsArray.toArray();
      const idx = items.findIndex((item) => getCommentItemId(item) === id);
      if (idx === -1) return;
      commentsArray.delete(idx, 1);
      deleted = true;
    }, 'comments');
    return deleted;
  };

  const observeComments = (callback) => {
    const handler = (events) => callback(listComments(), events?.[0]);
    commentsArray.observeDeep(handler);
    return () => commentsArray.unobserveDeep(handler);
  };

  const observeFiles = (callback) => {
    const handler = (event) => callback(listFiles(), event);
    filesMap.observe(handler);
    return () => filesMap.unobserve(handler);
  };

  const observePeers = (callback) => {
    peerListeners.add(callback);
    return () => peerListeners.delete(callback);
  };

  const observeConnection = (callback) => {
    connectionListeners.add(callback);
    return () => connectionListeners.delete(callback);
  };

  const observeError = (callback) => {
    errorListeners.add(callback);
    return () => errorListeners.delete(callback);
  };

  const emitError = (error) => {
    for (const cb of errorListeners) {
      cb(error);
    }
  };

  // --- Safe Starter Document Seeding (prevents duplicate text across devices/tabs) ---
  const starterTemplate =
    typeof options.initialMainTex === 'string' ? options.initialMainTex : DEFAULT_STARTER_LATEX;

  let seedTimer = null;
  let receivedRemoteUpdate = false;
  let wsRoomHasPeers = false;
  let persistenceReady = !persistence || !persistence.isAvailable;
  let pendingSeedAfterPersistence = false;

  const clearSeedTimer = () => {
    if (seedTimer !== null) {
      clearTimeout(seedTimer);
      seedTimer = null;
    }
  };

  const trySeedStarterDocument = () => {
    if (destroyed) return;
    if (!starterTemplate) return;
    if (!isNewRoom && !persistenceReady) {
      pendingSeedAfterPersistence = true;
      return;
    }
    // Never seed while peers are present in the WS room and SyncStep2 has not arrived yet.
    if (wsProvider && wsRoomHasPeers && !synced) return;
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

  if (persistence && persistence.isAvailable) {
    persistence.whenSynced.then(({ restored }) => {
      persistenceReady = true;
      if (destroyed) return;
      if (restored || mainText.length > 0 || metaMap.get('seeded') === true) {
        clearSeedTimer();
        pendingSeedAfterPersistence = false;
      } else if (pendingSeedAfterPersistence) {
        pendingSeedAfterPersistence = false;
        trySeedStarterDocument();
      }
    });
  }

  const onDocUpdate = (_update, origin) => {
    if (origin !== 'seed' && origin !== null) {
      receivedRemoteUpdate = true;
    }
    if (mainText.length > 0) {
      clearSeedTimer();
    }
  };
  ydoc.on('update', onDocUpdate);

  if (isNewRoom) {
    // Brand-new generated room ID — safe to seed immediately before anyone joins.
    trySeedStarterDocument();
  } else if (wsProvider) {
    // When backed by Cloudflare CollabRoom DO, wait for MSG_ROOM_STATUS so we know
    // immediately whether peers are already present (zero duplication even on slow links).
    // Fallback timeout ensures offline/unreachable WS still seeds cleanly when no peers are known.
    seedTimer = setTimeout(() => {
      seedTimer = null;
      if (!wsRoomHasPeers && !receivedRemoteUpdate) {
        trySeedStarterDocument();
      } else if (!wsRoomHasPeers && synced && mainText.length === 0 && metaMap.get('seeded') !== true) {
        trySeedStarterDocument();
      }
    }, 3500);
  } else {
    // Existing room hash without WS — give BroadcastChannel/WebRTC peers a brief sync window first.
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
  const onWsStatus = (ev) => {
    if (ev?.connected) {
      wsEverConnected = true;
    } else {
      synced = false;
    }
    recomputeTransportState();
    emitPeersAndConnectionIfChanged();
  };

  const onWsRoomStatus = (ev) => {
    const otherPeerCount = Number(ev?.otherPeerCount ?? 0);
    if (otherPeerCount === 0) {
      wsRoomHasPeers = false;
      clearSeedTimer();
      trySeedStarterDocument();
    } else {
      wsRoomHasPeers = true;
      // Peers exist in the room: do NOT seed on an arbitrary timeout while SyncStep2
      // may still be in flight. Only seed once onWsSynced fires if the doc is still empty.
      clearSeedTimer();
    }
  };

  const onWsSynced = (ev) => {
    synced = Boolean(ev?.synced ?? true);
    recomputeTransportState();
    emitPeersAndConnectionIfChanged();
    if (synced && mainText.length === 0 && metaMap.get('seeded') !== true) {
      clearSeedTimer();
      seedTimer = setTimeout(() => {
        seedTimer = null;
        if (synced && mainText.length === 0 && metaMap.get('seeded') !== true) {
          trySeedStarterDocument();
        }
      }, 200);
    }
  };

  const onWsError = (err) => {
    emitError(err);
  };

  const onSecondaryStatus = (ev) => {
    if (wsProvider) {
      recomputeTransportState();
    } else {
      transportState = ev?.connected ? 'connected' : 'disconnected';
    }
    emitPeersAndConnectionIfChanged();
  };

  const onSecondarySynced = (ev) => {
    const secondarySynced = Boolean(ev?.synced ?? true);
    if (!wsProvider) {
      synced = secondarySynced;
    }
    if (secondarySynced) {
      if (wsProvider) {
        recomputeTransportState();
      } else {
        transportState = 'connected';
      }
      emitPeersAndConnectionIfChanged();
      // If synced with peers without WS and still genuinely empty, check after short tick
      if (!wsProvider && seedTimer !== null) {
        clearSeedTimer();
        seedTimer = setTimeout(() => {
          seedTimer = null;
          trySeedStarterDocument();
        }, 120);
      }
    }
  };

  const onSecondaryPeers = () => {
    if (wsProvider) {
      recomputeTransportState();
    } else if (primaryProvider.connected !== false) {
      transportState = 'connected';
    }
    emitPeersAndConnectionIfChanged();
  };

  const onAwarenessChange = () => {
    if (wsProvider) {
      recomputeTransportState();
    }
    emitPeersAndConnectionIfChanged();
  };

  if (wsProvider) {
    wsProvider.on('status', onWsStatus);
    wsProvider.on('room-status', onWsRoomStatus);
    wsProvider.on('synced', onWsSynced);
    wsProvider.on('error', onWsError);
    wsProvider.connect();
  }

  const secondaryProvider = customProvider || webrtcProvider;
  if (secondaryProvider && typeof secondaryProvider.on === 'function') {
    secondaryProvider.on('status', onSecondaryStatus);
    secondaryProvider.on('synced', onSecondarySynced);
    secondaryProvider.on('peers', onSecondaryPeers);
  }
  awareness.on('change', onAwarenessChange);

  // For y-webrtc, room opens asynchronously via provider.key.then(...); emit initial check
  const initialConnectCheck = setTimeout(() => {
    if (destroyed) return;
    if (wsProvider) {
      recomputeTransportState();
      emitPeersAndConnectionIfChanged();
    } else if (primaryProvider.connected && transportState === 'connecting') {
      transportState = 'connected';
      emitPeersAndConnectionIfChanged();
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
  if (typeof options.onError === 'function') {
    unsubs.push(observeError((err) => options.onError(err)));
  }

  return {
    roomId,
    isEncrypted,
    encryptionKey,
    ydoc,
    mainText,
    filesMap,
    commentsArray,
    undoManager,
    provider: primaryProvider,
    wsProvider,
    persistence,
    awareness,
    get localUser() {
      return { ...localUser };
    },
    setLocalUser,
    setActiveFile,
    setFile,
    deleteFile,
    renameFile,
    getFile,
    getFileText,
    getFileUndoManager,
    getTotalProjectBytes,
    listFiles,
    getSnapshot,
    getPeers,
    getConnectionStatus,
    addComment,
    toggleResolveComment,
    deleteComment,
    listComments,
    observeComments,
    observeFiles,
    observePeers,
    observeConnection,
    observeError,
    destroy() {
      destroyed = true;
      clearSeedTimer();
      clearTimeout(initialConnectCheck);
      filesMap.unobserve(onFilesMapCleanup);
      ydoc.off('update', onDocUpdate);
      awareness.off('change', onAwarenessChange);
      if (wsProvider) {
        wsProvider.off('status', onWsStatus);
        wsProvider.off('room-status', onWsRoomStatus);
        wsProvider.off('synced', onWsSynced);
        wsProvider.off('error', onWsError);
      }
      if (secondaryProvider && typeof secondaryProvider.off === 'function') {
        secondaryProvider.off('status', onSecondaryStatus);
        secondaryProvider.off('synced', onSecondarySynced);
        secondaryProvider.off('peers', onSecondaryPeers);
      }
      for (const unsub of unsubs) unsub();
      peerListeners.clear();
      connectionListeners.clear();
      errorListeners.clear();
      for (const manager of fileUndoManagers.values()) {
        manager.destroy();
      }
      fileUndoManagers.clear();
      undoManager.destroy();
      if (persistence) {
        persistence.destroy();
      }
      if (wsProvider) {
        wsProvider.destroy();
      }
      if (webrtcProvider) {
        webrtcProvider.destroy();
      }
      if (customProvider) {
        customProvider.destroy();
      }
      if (ownsSharedAwareness) {
        awareness.destroy();
      }
      ydoc.destroy();
    },
  };
}
