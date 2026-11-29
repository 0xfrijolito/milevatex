/**
 * Zero-dependency end-to-end room encryption helpers using Web Crypto AES-256-GCM.
 *
 * Room keys live strictly in the URL fragment (`#room-xxxxxxxx!k=<secret>`),
 * which browsers never send over HTTP/WebSocket headers, keeping room payloads
 * opaque to the Cloudflare Durable Object relay.
 */

const ROOM_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$/;
const PBKDF2_ITERATIONS_LEGACY = 100000;
const PBKDF2_SALT_LEGACY = 'web-latex-e2e-v1';
const PBKDF2_ITERATIONS_V2 = 310000;
const PBKDF2_SALT_V2_PREFIX = 'web-latex-e2e-v2:';
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;
const RAW_KEY_BYTES = 32;

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const BASE64URL_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64URL_ALPHABET.length; i++) {
  BASE64URL_LOOKUP[BASE64URL_ALPHABET.charCodeAt(i)] = i;
}

const textEncoder = new TextEncoder();

/**
 * Encodes a Uint8Array to an unpadded URL-safe base64url string.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64Url(bytes) {
  let out = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;

    out += BASE64URL_ALPHABET[b0 >>> 2];
    out += BASE64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >>> 4)];
    if (i + 1 < len) {
      out += BASE64URL_ALPHABET[((b1 & 0x0f) << 2) | (b2 >>> 6)];
    }
    if (i + 2 < len) {
      out += BASE64URL_ALPHABET[b2 & 0x3f];
    }
  }
  return out;
}

/**
 * Decodes a base64url string (with or without `=` padding) to a Uint8Array,
 * or returns `null` if the input is not valid base64url.
 * @param {string} str
 * @returns {Uint8Array | null}
 */
function base64UrlToBytes(str) {
  if (typeof str !== 'string' || str.length === 0) return null;
  const cleaned = str.replace(/=+$/, '');
  const rem = cleaned.length % 4;
  if (rem === 1 || cleaned.length === 0) return null;

  // Reject excessive or misplaced padding
  const padLen = str.length - cleaned.length;
  if (padLen > 2 || (padLen > 0 && str.length % 4 !== 0)) return null;

  const byteLen = Math.floor((cleaned.length * 3) / 4);
  const out = new Uint8Array(byteLen);
  let outIdx = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const c2 = i + 2 < cleaned.length ? cleaned.charCodeAt(i + 2) : -1;
    const c3 = i + 3 < cleaned.length ? cleaned.charCodeAt(i + 3) : -1;

    if (c0 >= 128 || c1 >= 128) return null;
    const v0 = BASE64URL_LOOKUP[c0];
    const v1 = BASE64URL_LOOKUP[c1];
    if (v0 < 0 || v1 < 0) return null;

    let v2 = 0;
    if (c2 !== -1) {
      if (c2 >= 128 || (v2 = BASE64URL_LOOKUP[c2]) < 0) return null;
    }

    let v3 = 0;
    if (c3 !== -1) {
      if (c3 >= 128 || (v3 = BASE64URL_LOOKUP[c3]) < 0) return null;
    }

    out[outIdx++] = (v0 << 2) | (v1 >>> 4);
    if (c2 !== -1 && outIdx < byteLen) {
      out[outIdx++] = ((v1 & 0x0f) << 4) | (v2 >>> 2);
    }
    if (c3 !== -1 && outIdx < byteLen) {
      out[outIdx++] = ((v2 & 0x03) << 6) | v3;
    }
  }

  return out;
}

/**
 * Normalizes a binary input to Uint8Array, or returns `null` if not a binary buffer/view.
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView | null | undefined} input
 * @returns {Uint8Array | null}
 */
function toUint8Array(input) {
  if (input instanceof Uint8Array) {
    return input;
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return null;
}

/**
 * Generates a cryptographically random 256-bit room encryption key encoded as URL-safe base64url.
 * @returns {string} 43-character base64url string
 */
export function generateRoomKey() {
  const bytes = new Uint8Array(RAW_KEY_BYTES);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/**
 * Parses a room URL hash (with optional `!k=<secret>` fragment key) into `{ roomId, key }`.
 *
 * Examples:
 * - `#room-a1b2c3d4` -> `{ roomId: 'room-a1b2c3d4', key: null }`
 * - `#room-a1b2c3d4!k=secret` -> `{ roomId: 'room-a1b2c3d4', key: 'secret' }`
 * - `room-a1b2c3d4!k=my%20pass` -> `{ roomId: 'room-a1b2c3d4', key: 'my pass' }`
 *
 * @param {string} [hash]
 * @returns {{ roomId: string | null, key: string | null }}
 */
export function parseRoomHashWithKey(
  hash = typeof window !== 'undefined' ? window.location.hash : ''
) {
  const cleaned = String(hash || '').replace(/^#/, '').trim();
  if (!cleaned) {
    return { roomId: null, key: null };
  }

  const keyMarkerIdx = cleaned.indexOf('!k=');
  if (keyMarkerIdx === -1) {
    if (!ROOM_ID_PATTERN.test(cleaned)) {
      return { roomId: null, key: null };
    }
    return { roomId: cleaned, key: null };
  }

  const roomId = cleaned.slice(0, keyMarkerIdx).trim();
  if (!ROOM_ID_PATTERN.test(roomId)) {
    return { roomId: null, key: null };
  }

  const rawKey = cleaned.slice(keyMarkerIdx + 3).trim();
  if (!rawKey) {
    return { roomId, key: null };
  }

  let decodedKey = rawKey;
  try {
    decodedKey = decodeURIComponent(rawKey);
  } catch {
    decodedKey = rawKey;
  }

  return {
    roomId,
    key: decodedKey.length > 0 ? decodedKey : null,
  };
}

/**
 * Formats a room ID and optional encryption key into a canonical URL hash string.
 * @param {string} roomId
 * @param {string | null | undefined} [key]
 * @returns {string}
 */
export function formatRoomHash(roomId, key) {
  const cleanRoomId = String(roomId || '').replace(/^#/, '').trim();
  if (!cleanRoomId) {
    return '';
  }
  if (typeof key === 'string' && key.length > 0) {
    return `#${cleanRoomId}!k=${encodeURIComponent(key)}`;
  }
  return `#${cleanRoomId}`;
}

/**
 * Derives or imports a 256-bit `AES-GCM` `CryptoKey` from a room secret.
 *
 * - If `secret` decodes from base64url to exactly 32 bytes (e.g. from `generateRoomKey()`),
 *   imports it directly as a raw AES-256-GCM key.
 * - Otherwise derives a 256-bit AES-GCM key via PBKDF2-SHA256:
 *   - When `roomId` is provided: 310,000 iterations with room-scoped salt `'web-latex-e2e-v2:<roomId>'`.
 *   - When `roomId` is omitted/empty: legacy 100,000 iterations with salt `'web-latex-e2e-v1'`.
 *
 * @param {string} secret
 * @param {string} [roomId='']
 * @returns {Promise<CryptoKey>}
 */
export async function deriveAesKey(secret, roomId = '') {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new Error('Encryption secret must be a non-empty string.');
  }
  const subtle = typeof crypto !== 'undefined' ? crypto.subtle : null;
  if (!subtle) {
    throw new Error('Web Crypto API (crypto.subtle) is unavailable in this environment.');
  }

  const decodedRaw = base64UrlToBytes(secret);
  if (decodedRaw && decodedRaw.byteLength === RAW_KEY_BYTES) {
    return subtle.importKey('raw', decodedRaw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  }

  const cleanRoomId = typeof roomId === 'string' ? roomId.trim() : '';
  const saltText = cleanRoomId ? `${PBKDF2_SALT_V2_PREFIX}${cleanRoomId}` : PBKDF2_SALT_LEGACY;
  const iterations = cleanRoomId ? PBKDF2_ITERATIONS_V2 : PBKDF2_ITERATIONS_LEGACY;

  const keyMaterial = await subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: textEncoder.encode(saltText),
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    {
      name: 'AES-GCM',
      length: 256,
    },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Encrypts a binary frame with AES-256-GCM and a fresh random 12-byte IV.
 * Output layout: `[12-byte IV, ...ciphertext + 16-byte GCM auth tag]`.
 *
 * @param {CryptoKey} cryptoKey
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} plaintextUint8
 * @returns {Promise<Uint8Array>}
 */
export async function encryptFrame(cryptoKey, plaintextUint8) {
  const plaintext = toUint8Array(plaintextUint8);
  if (!plaintext) {
    throw new Error('Plaintext payload must be a Uint8Array or ArrayBufferView.');
  }
  const iv = new Uint8Array(AES_GCM_IV_BYTES);
  crypto.getRandomValues(iv);

  const cipherBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    plaintext
  );
  const cipherBytes = new Uint8Array(cipherBuffer);
  const out = new Uint8Array(AES_GCM_IV_BYTES + cipherBytes.byteLength);
  out.set(iv, 0);
  out.set(cipherBytes, AES_GCM_IV_BYTES);
  return out;
}

/**
 * Decrypts a frame produced by `encryptFrame`.
 * Returns decrypted `Uint8Array`, or `null` if truncated, malformed, or authentication fails.
 * Never throws on wrong key or corrupted ciphertext.
 *
 * @param {CryptoKey} cryptoKey
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} encryptedUint8
 * @returns {Promise<Uint8Array | null>}
 */
export async function decryptFrame(cryptoKey, encryptedUint8) {
  if (!cryptoKey) return null;
  const data = toUint8Array(encryptedUint8);
  if (!data || data.byteLength < AES_GCM_IV_BYTES + AES_GCM_TAG_BYTES) {
    return null;
  }

  const iv = data.subarray(0, AES_GCM_IV_BYTES);
  const ciphertext = data.subarray(AES_GCM_IV_BYTES);
  try {
    const plainBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      cryptoKey,
      ciphertext
    );
    return new Uint8Array(plainBuffer);
  } catch {
    return null;
  }
}
