import { DurableObject } from 'cloudflare:workers';

/**
 * Binary wire protocol for ephemeral Yjs collaboration rooms over
 * Cloudflare Durable Objects (WebSocket Hibernation API).
 *
 * All messages are binary frames whose first byte identifies the message type:
 * - 0 (MSG_SYNC):            Yjs sync protocol payload (relayed to peers)
 * - 1 (MSG_AWARENESS):       Yjs awareness update payload (relayed to peers)
 * - 3 (MSG_QUERY_AWARENESS): Request awareness + sync vector from peers (relayed)
 * - 4 (MSG_ROOM_STATUS):     DO -> client on accept: [4, min(255, otherPeerCount)]
 * - 5 (MSG_REGISTER_CLIENT): Client -> DO: [5, uint32BE clientId] (stored in WS attachment)
 * - 6 (MSG_PEER_LEFT):       DO -> peers on close/error: [6, uint32BE clientId]
 * - 7 (MSG_CHUNK):           Chunked frame <= 512 KiB: [7, u32BE msgId, u16BE idx, u16BE total, ...data] (relayed)
 * - 8 (MSG_ENCRYPTED):       E2E encrypted sync/awareness frame: [8, 12-byte IV, ...AES-GCM ciphertext] (relayed)
 * - 9 (MSG_PING):            Client -> DO keepalive: [9]
 * - 10 (MSG_PONG):           DO -> client keepalive reply: [10]
 */
const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const MSG_QUERY_AWARENESS = 3;
const MSG_ROOM_STATUS = 4;
const MSG_REGISTER_CLIENT = 5;
const MSG_PEER_LEFT = 6;
const MSG_CHUNK = 7;
const MSG_ENCRYPTED = 8;
const MSG_PING = 9;
const MSG_PONG = 10;

export const ROOM_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$/;
const MAX_REGISTERED_CLIENTS_PER_SOCKET = 16;
export const MAX_PEERS_PER_ROOM = 32;
export const MAX_WS_PAYLOAD_BYTES = 600 * 1024; // 600 KiB (client chunks frames at 512 KiB)
export const MAX_WS_MESSAGES_PER_SECOND = 120;
export const MAX_WS_BYTES_PER_SECOND = 10 * 1024 * 1024; // 10 MiB/s per socket (allows 6–8 MiB initial SyncStep2 burst)
const WS_RATE_WINDOW_MS = 1000;

export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss: https:; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'";

export const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
});

/**
 * Normalizes a request pathname by collapsing duplicate slashes and stripping trailing slashes
 * (except for `'/'`).
 * @param {string} pathname
 * @returns {string}
 */
function normalizeSpaPathname(pathname) {
  if (typeof pathname !== 'string' || !pathname) {
    return '/';
  }
  const collapsed = pathname.replace(/\/+/g, '/');
  return collapsed.length > 1 && collapsed.endsWith('/') ? collapsed.slice(0, -1) : collapsed;
}

/**
 * Resolves static asset Cache-Control headers for Cloudflare Workers Static Assets
 * (mirroring `public/_headers`).
 * @param {string} pathname
 * @returns {string | null}
 */
function resolveAssetCacheControl(pathname) {
  if (pathname === '/sw.js') {
    return 'no-cache, no-store, must-revalidate';
  }
  if (pathname.startsWith('/assets/')) {
    return 'public, max-age=31536000, immutable';
  }
  if (pathname.startsWith('/wasm/')) {
    return 'public, max-age=86400, stale-while-revalidate=604800';
  }
  if (pathname === '/robots.txt' || pathname === '/sitemap.xml') {
    return 'public, max-age=3600';
  }
  if (
    pathname === '/og-image.png' ||
    pathname === '/icon.svg' ||
    pathname === '/favicon.ico' ||
    pathname === '/favicon-32x32.png' ||
    pathname === '/favicon-48x48.png' ||
    pathname === '/apple-touch-icon.png' ||
    pathname === '/icon-192.png' ||
    pathname === '/icon-512.png' ||
    pathname === '/manifest.webmanifest'
  ) {
    return 'public, max-age=86400, stale-while-revalidate=604800';
  }
  const normalizedPathname = normalizeSpaPathname(pathname);
  if (
    normalizedPathname === '/' ||
    normalizedPathname === '/index.html' ||
    normalizedPathname === '/dashboard' ||
    normalizedPathname === '/workspace'
  ) {
    return 'public, max-age=0, must-revalidate';
  }
  return null;
}

/**
 * Clones a Response to attach baseline security headers, static cache headers, and
 * non-canonical preview noindex directives without overwriting existing headers.
 * @param {Response} response
 * @param {URL} [url]
 * @returns {Response}
 */
function withSecurityHeaders(response, url) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(name)) {
      headers.set(name, value);
    }
  }
  if (url) {
    const cacheControl = resolveAssetCacheControl(url.pathname);
    if (cacheControl && !headers.has('Cache-Control')) {
      headers.set('Cache-Control', cacheControl);
    }
    const host = url.hostname.toLowerCase();
    if (
      (host.endsWith('.workers.dev') ||
        url.pathname.startsWith('/api/') ||
        url.pathname.startsWith('/ws/')) &&
      !headers.has('X-Robots-Tag')
    ) {
      headers.set('X-Robots-Tag', 'noindex, nofollow');
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Parses a comma-separated `ALLOWED_ORIGINS` env var into normalized lowercase origins.
 * Returns an empty array when unset or blank (allowing all origins).
 * @param {string | null | undefined} raw
 * @returns {string[]}
 */
function parseAllowedOrigins(raw) {
  if (typeof raw !== 'string') {
    return [];
  }
  return raw
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);
}

/**
 * Normalizes an incoming WebSocket message payload to a Uint8Array, or null if non-binary.
 * @param {string | ArrayBuffer | ArrayBufferView} message
 * @returns {Uint8Array | null}
 */
function toBinaryPayload(message) {
  if (message instanceof Uint8Array) {
    return message;
  }
  if (message instanceof ArrayBuffer) {
    return new Uint8Array(message);
  }
  if (ArrayBuffer.isView(message)) {
    return new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
  }
  return null;
}

/**
 * Encodes a 5-byte [type, uint32BE clientId] frame.
 * @param {number} msgType
 * @param {number} clientId
 * @returns {Uint8Array}
 */
function encodeClientIdFrame(msgType, clientId) {
  const frame = new Uint8Array(5);
  frame[0] = msgType;
  new DataView(frame.buffer).setUint32(1, clientId >>> 0, false);
  return frame;
}

/**
 * Ephemeral Cloudflare Durable Object relay room using the WebSocket Hibernation API.
 * Performs zero database/storage writes; state lives exclusively in connected peers' Yjs docs.
 */
export class CollabRoom extends DurableObject {
  /**
   * @param {DurableObjectState} ctx
   * @param {Record<string, any>} env
   */
  constructor(ctx, env) {
    super(ctx, env);
    /** @type {WeakMap<WebSocket, { count: number, bytes: number, windowStart: number }>} */
    this._messageRates = new WeakMap();
  }

  /**
   * Handles incoming WebSocket upgrade requests routed for a specific room.
   * @param {Request} request
   * @returns {Promise<Response>}
   */
  async fetch(request) {
    const upgradeHeader = request.headers.get('Upgrade') || '';
    if (upgradeHeader.toLowerCase() !== 'websocket') {
      return new Response('Expected Upgrade: websocket', { status: 426 });
    }

    if (this.ctx.getWebSockets().length >= MAX_PEERS_PER_ROOM) {
      return new Response('Room peer limit reached', {
        status: 429,
        headers: {
          'Retry-After': '10',
        },
      });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ clientIds: [] });

    const otherPeerCount = Math.max(0, this.ctx.getWebSockets().length - 1);
    const statusFrame = new Uint8Array([MSG_ROOM_STATUS, Math.min(255, otherPeerCount)]);
    try {
      server.send(statusFrame);
    } catch {
      // Socket closed before initial status frame could be sent
    }

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  /**
   * Relays a binary payload to every connected WebSocket in the room except `sender`.
   * @param {WebSocket} sender
   * @param {Uint8Array} payload
   */
  relayToOthers(sender, payload) {
    const sockets = this.ctx.getWebSockets();
    for (const peer of sockets) {
      if (peer === sender) continue;
      try {
        peer.send(payload);
      } catch {
        // Ignore broken peer sockets; close/error handler will clean them up
      }
    }
  }

  /**
   * Records a Yjs awareness clientID on a socket's hibernation-safe attachment.
   * Refuses registration if another connected socket already owns `clientId` (prevents spoofing).
   * @param {WebSocket} ws
   * @param {number} clientId
   * @returns {boolean}
   */
  registerClientId(ws, clientId) {
    const sockets = this.ctx.getWebSockets();
    for (const other of sockets) {
      if (other === ws) continue;
      let otherAttachment = null;
      try {
        otherAttachment = other.deserializeAttachment();
      } catch {
        otherAttachment = null;
      }
      const otherIds = Array.isArray(otherAttachment?.clientIds) ? otherAttachment.clientIds : [];
      if (otherIds.includes(clientId)) {
        return false;
      }
    }

    let attachment = null;
    try {
      attachment = ws.deserializeAttachment();
    } catch {
      attachment = null;
    }
    const existing = Array.isArray(attachment?.clientIds) ? attachment.clientIds : [];
    if (!existing.includes(clientId) && existing.length < MAX_REGISTERED_CLIENTS_PER_SOCKET) {
      const next = [...existing, clientId];
      try {
        ws.serializeAttachment({ clientIds: next });
      } catch {
        // Ignore attachment serialization error if socket already closed
      }
      return true;
    }
    return existing.includes(clientId);
  }

  /**
   * Broadcasts MSG_PEER_LEFT for every clientID attached to a departing socket.
   * Clears the attachment first so close + error callbacks cannot double-broadcast.
   * @param {WebSocket} ws
   */
  broadcastPeerLeft(ws) {
    let attachment = null;
    try {
      attachment = ws.deserializeAttachment();
    } catch {
      attachment = null;
    }
    const clientIds = Array.isArray(attachment?.clientIds) ? attachment.clientIds : [];
    if (clientIds.length === 0) return;

    try {
      ws.serializeAttachment({ clientIds: [] });
    } catch {
      // Socket may already be closed
    }

    for (const clientId of clientIds) {
      this.relayToOthers(ws, encodeClientIdFrame(MSG_PEER_LEFT, clientId));
    }
  }

  /**
   * Checks and updates the per-socket message and byte rate window.
   * Returns `false` when the socket exceeds `MAX_WS_MESSAGES_PER_SECOND` frames/sec
   * or `MAX_WS_BYTES_PER_SECOND` bytes/sec.
   * @param {WebSocket} ws
   * @param {number} [byteLength]
   * @param {number} [now]
   * @returns {boolean}
   */
  checkRateLimit(ws, byteLength = 0, now = Date.now()) {
    const size = typeof byteLength === 'number' && byteLength > 0 ? byteLength : 0;
    let bucket = this._messageRates.get(ws);
    if (!bucket || now - bucket.windowStart >= WS_RATE_WINDOW_MS) {
      bucket = { count: 1, bytes: size, windowStart: now };
      this._messageRates.set(ws, bucket);
      return bucket.count <= MAX_WS_MESSAGES_PER_SECOND && bucket.bytes <= MAX_WS_BYTES_PER_SECOND;
    }
    bucket.count += 1;
    bucket.bytes += size;
    return bucket.count <= MAX_WS_MESSAGES_PER_SECOND && bucket.bytes <= MAX_WS_BYTES_PER_SECOND;
  }

  /**
   * Hibernation API message handler.
   * @param {WebSocket} ws
   * @param {string | ArrayBuffer | ArrayBufferView} message
   */
  webSocketMessage(ws, message) {
    const data = toBinaryPayload(message);
    if (data && data.byteLength > MAX_WS_PAYLOAD_BYTES) {
      this.broadcastPeerLeft(ws);
      try {
        ws.close(1009, 'Message Too Big');
      } catch {
        // Socket may already be closed
      }
      return;
    }

    const byteLength = data ? data.byteLength : typeof message === 'string' ? message.length : 0;
    if (!this.checkRateLimit(ws, byteLength)) {
      this.broadcastPeerLeft(ws);
      try {
        ws.close(1008, 'Rate limit exceeded');
      } catch {
        // Socket may already be closed
      }
      return;
    }

    if (!data || data.byteLength === 0) return;

    const msgType = data[0];
    switch (msgType) {
      case MSG_PING: {
        try {
          ws.send(new Uint8Array([MSG_PONG]));
        } catch {
          // Ignore send failure on closing socket
        }
        break;
      }

      case MSG_REGISTER_CLIENT: {
        if (data.byteLength >= 5) {
          const clientId = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(
            1,
            false
          );
          this.registerClientId(ws, clientId);
        }
        break;
      }

      case MSG_SYNC:
      case MSG_AWARENESS:
      case MSG_QUERY_AWARENESS:
      case MSG_CHUNK:
      case MSG_ENCRYPTED: {
        this.relayToOthers(ws, data);
        break;
      }

      default:
        break;
    }
  }

  /**
   * Hibernation API close handler.
   * @param {WebSocket} ws
   * @param {number} code
   * @param {string} reason
   * @param {boolean} _wasClean
   */
  webSocketClose(ws, code, reason, _wasClean) {
    this._messageRates.delete(ws);
    this.broadcastPeerLeft(ws);
    const safeCode = code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
    try {
      ws.close(safeCode, reason || '');
    } catch {
      // Socket may already be closed
    }
  }

  /**
   * Hibernation API error handler.
   * @param {WebSocket} ws
   * @param {unknown} _error
   */
  webSocketError(ws, _error) {
    this._messageRates.delete(ws);
    this.broadcastPeerLeft(ws);
    try {
      ws.close(1011, 'WebSocket error');
    } catch {
      // Socket may already be closed
    }
  }
}

export default {
  /**
   * Worker entrypoint:
   * - GET /api/collab-health -> JSON health probe
   * - GET /ws/<roomId> (Upgrade: websocket) -> CollabRoom Durable Object
   * - All other requests -> Static assets (env.ASSETS)
   *
   * @param {Request} request
   * @param {{ COLLAB_ROOM: DurableObjectNamespace, ASSETS: Fetcher, ALLOWED_ORIGINS?: string }} env
   * @returns {Promise<Response>}
   */
  async fetch(request, env) {
    const url = new URL(request.url);

    // Canonicalize www.milevatex.com -> https://milevatex.com
    if (url.hostname.toLowerCase() === 'www.milevatex.com') {
      const canonical = new URL(url.pathname + url.search, 'https://milevatex.com');
      return Response.redirect(canonical.toString(), 301);
    }

    if (url.pathname === '/api/collab-health') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method Not Allowed', {
          status: 405,
          headers: { 'X-Robots-Tag': 'noindex, nofollow' },
        });
      }
      return Response.json(
        { ok: true, transport: 'cloudflare-durable-object-ws' },
        {
          headers: {
            'Cache-Control': 'no-store',
            'X-Robots-Tag': 'noindex, nofollow',
          },
        }
      );
    }

    const wsMatch = /^\/ws\/([^/]+)$/.exec(url.pathname);
    if (wsMatch) {
      const noIndexHeaders = { 'X-Robots-Tag': 'noindex, nofollow' };
      if (request.method !== 'GET') {
        return new Response('Method Not Allowed', { status: 405, headers: noIndexHeaders });
      }
      let roomId = '';
      try {
        roomId = decodeURIComponent(wsMatch[1]);
      } catch {
        return new Response('Invalid room ID encoding', { status: 400, headers: noIndexHeaders });
      }
      if (!ROOM_ID_PATTERN.test(roomId)) {
        return new Response('Invalid room ID', { status: 400, headers: noIndexHeaders });
      }
      const allowedOrigins = parseAllowedOrigins(env?.ALLOWED_ORIGINS);
      if (allowedOrigins.length > 0) {
        const origin = (request.headers.get('Origin') || '').trim().replace(/\/+$/, '').toLowerCase();
        if (!origin || !allowedOrigins.includes(origin)) {
          return new Response('Forbidden', { status: 403, headers: noIndexHeaders });
        }
      }
      const upgradeHeader = request.headers.get('Upgrade') || '';
      if (upgradeHeader.toLowerCase() !== 'websocket') {
        return new Response('Expected Upgrade: websocket', {
          status: 426,
          headers: noIndexHeaders,
        });
      }

      const id = env.COLLAB_ROOM.idFromName(roomId);
      const stub = env.COLLAB_ROOM.get(id);
      return stub.fetch(request);
    }

    let assetResponse = await env.ASSETS.fetch(request);
    if (
      assetResponse.status === 404 &&
      (request.method === 'GET' || request.method === 'HEAD')
    ) {
      const normalizedPath = normalizeSpaPathname(url.pathname);
      if (normalizedPath === '/dashboard' || normalizedPath === '/workspace') {
        const fallbackRequest = new Request(new URL('/index.html', url.origin), request);
        assetResponse = await env.ASSETS.fetch(fallbackRequest);
      }
    }
    return withSecurityHeaders(assetResponse, url);
  },
};
