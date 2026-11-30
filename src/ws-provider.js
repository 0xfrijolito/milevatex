import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { deriveAesKey, encryptFrame, decryptFrame } from './crypto.js';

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
 * optional AES-256-GCM E2E frame encryption, keepalive ping/pong, and exponential-backoff reconnect.
 */
export class CloudflareWsProvider {
  /**
   * @param {string} url - Full `ws(s)://<host>/ws/<roomId>` URL
   * @param {import('yjs').Doc} ydoc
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
