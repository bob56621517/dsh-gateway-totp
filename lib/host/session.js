/**
 * TOTP session cookie: signing, verification, and the four lifetime options.
 *
 * The signing key and the epoch are generated once per process and never
 * persisted, so a restart invalidates every cookie even when the client keeps
 * the bytes (§4.2).
 * @module dsh-gateway-totp/host/session
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** Cookie value prefix; a value without it is not ours. */
const VALUE_VERSION = 'v1'
/** Payload schema version. */
const PAYLOAD_VERSION = 1
/** Bytes of the per-process signing key. */
const SIGNING_KEY_BYTES = 32
/** Bytes of the per-process epoch marker. */
const EPOCH_BYTES = 12

/** The four lifetime options, in menu order. */
export const TTL_OPTIONS = Object.freeze(['session', '1d', '7d', '30d'])

/** Days behind each non-session option. */
const TTL_DAYS = Object.freeze({ '1d': 1, '7d': 7, '30d': 30 })

/**
 * `session` has no browser-side expiry, so the server bounds it; twelve hours
 * keeps a forgotten tab from staying authorized past a working day.
 */
export const SESSION_TTL_SECONDS = 12 * 60 * 60

const DAY_SECONDS = 24 * 60 * 60
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/u

/**
 * Encode bytes as unpadded base64url.
 * @param {Buffer} bytes - bytes to encode.
 * @returns {string} the base64url text.
 */
function encodeBase64Url(bytes) {
  return bytes.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

/**
 * Decode unpadded base64url, rejecting non-canonical spellings.
 * @param {string} text - base64url text.
 * @returns {Buffer|undefined} the bytes, or undefined when the text is not canonical.
 */
function decodeBase64Url(text) {
  if (!BASE64URL_PATTERN.test(text) || text.length % 4 === 1) return undefined
  const padding = '='.repeat((4 - (text.length % 4)) % 4)
  const decoded = Buffer.from(text.replaceAll('-', '+').replaceAll('_', '/') + padding, 'base64')
  return encodeBase64Url(decoded) === text ? decoded : undefined
}

/**
 * Whether a value is one of the four lifetime options.
 * @param {unknown} value - candidate.
 * @returns {boolean} true for a valid option.
 */
export function isTtlOption(value) {
  return typeof value === 'string' && TTL_OPTIONS.includes(value)
}

/**
 * Coerce an arbitrary value to a lifetime option.
 * @param {unknown} value - candidate, usually a form field.
 * @param {string} [fallback] - value used when the candidate is not an option.
 * @returns {string} a valid lifetime option.
 */
export function coerceTtl(value, fallback = 'session') {
  return isTtlOption(value) ? value : (isTtlOption(fallback) ? fallback : 'session')
}

/**
 * Seconds a lifetime option covers.
 * @param {string} ttl - a lifetime option.
 * @returns {number} lifetime in seconds.
 */
export function ttlSeconds(ttl) {
  if (ttl === 'session') return SESSION_TTL_SECONDS
  return (TTL_DAYS[ttl] ?? 1) * DAY_SECONDS
}

/**
 * Owner of the per-process signing key and epoch.
 *
 * One instance belongs to one plugin activation. Nothing here is async and
 * nothing touches disk: verification runs on every page request.
 */
export class SessionSigner {
  #key
  #epoch

  /**
   * @param {{key?: Buffer, epoch?: string}} [seed] - fixed inputs for tests;
   * production omits them and gets fresh randomness.
   */
  constructor(seed = {}) {
    this.#key = seed.key ?? randomBytes(SIGNING_KEY_BYTES)
    this.#epoch = seed.epoch ?? encodeBase64Url(randomBytes(EPOCH_BYTES))
  }

  /** The epoch every cookie of this process carries. */
  get epoch() {
    return this.#epoch
  }

  /**
   * Replace the signing key and epoch, retiring every cookie issued so far.
   *
   * Reloading Connection is not enough for this: a Loader entry's restart does
   * not cascade into the plugins that inject it, so this activation keeps its
   * own signer. Rotating here makes the invalidation independent of that.
   * @returns {void}
   */
  rotate() {
    this.#key = randomBytes(SIGNING_KEY_BYTES)
    this.#epoch = encodeBase64Url(randomBytes(EPOCH_BYTES))
  }

  /**
   * Sign the body with HMAC-SHA256.
   * @param {string} body - the encoded payload.
   * @returns {Buffer} the raw signature.
   */
  #sign(body) {
    return createHmac('sha256', this.#key).update(body).digest()
  }

  /**
   * Issue a cookie value.
   * @param {object} options - lifetime and clock.
   * @param {string} options.ttl - one of {@link TTL_OPTIONS}.
   * @param {number} [options.now] - milliseconds since the epoch.
   * @returns {{value: string, payload: object}} the cookie value and its payload.
   */
  issue({ ttl, now = Date.now() }) {
    const issuedAt = Math.floor(now / 1000)
    const payload = {
      v: PAYLOAD_VERSION,
      iat: issuedAt,
      exp: issuedAt + ttlSeconds(ttl),
      ttl,
      epoch: this.#epoch,
    }
    const body = encodeBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'))
    const value = `${VALUE_VERSION}.${body}.${encodeBase64Url(this.#sign(body))}`
    return { value, payload }
  }

  /**
   * Verify a cookie value against this process's key and epoch.
   * @param {string} value - the raw cookie value.
   * @param {number} [now] - milliseconds since the epoch.
   * @returns {object|null} the payload when valid, otherwise null.
   */
  verify(value, now = Date.now()) {
    if (typeof value !== 'string') return null
    const parts = value.split('.')
    if (parts.length !== 3) return null
    const [version, body, encodedSignature] = parts
    if (version !== VALUE_VERSION || body === undefined || encodedSignature === undefined) return null
    const actual = decodeBase64Url(encodedSignature)
    if (actual === undefined) return null
    const expected = this.#sign(body)
    if (actual.byteLength !== expected.byteLength || !timingSafeEqual(actual, expected)) return null
    const bodyBytes = decodeBase64Url(body)
    if (bodyBytes === undefined) return null
    /** @type {unknown} */
    let decoded
    try {
      decoded = JSON.parse(bodyBytes.toString('utf8'))
    } catch {
      return null
    }
    if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) return null
    const payload = /** @type {Record<string, unknown>} */ (decoded)
    if (payload.v !== PAYLOAD_VERSION
      || !Number.isSafeInteger(payload.iat)
      || !Number.isSafeInteger(payload.exp)
      || typeof payload.epoch !== 'string'
      || !isTtlOption(payload.ttl)) return null
    if (payload.epoch !== this.#epoch) return null
    const nowSeconds = Math.floor(now / 1000)
    if (payload.iat > nowSeconds) return null
    if (payload.exp <= nowSeconds) return null
    if (payload.exp - payload.iat > ttlSeconds(payload.ttl === 'session' ? '30d' : payload.ttl)) return null
    return payload
  }
}

/**
 * Serialize a `Set-Cookie` value.
 * @param {object} options - cookie name, value, lifetime and attributes.
 * @param {string} options.name - cookie name.
 * @param {string} options.value - cookie value.
 * @param {string} options.ttl - one of {@link TTL_OPTIONS}.
 * @param {number} [options.expiresAt] - epoch seconds for `Expires`/`Max-Age`.
 * @param {boolean} [options.secure] - whether to add `Secure`.
 * @param {number} [options.maxAgeSeconds] - seconds for `Max-Age`.
 * @returns {string} the `Set-Cookie` header value.
 */
export function serializeCookie({ name, value, ttl, expiresAt, secure = true, maxAgeSeconds }) {
  const attributes = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict']
  // A `session` cookie carries no Max-Age/Expires so the browser drops it when
  // the browser session ends; the server still enforces its own bound.
  if (ttl !== 'session' && expiresAt !== undefined && maxAgeSeconds !== undefined) {
    attributes.push(`Max-Age=${Math.trunc(maxAgeSeconds)}`, `Expires=${new Date(expiresAt * 1000).toUTCString()}`)
  }
  if (secure) attributes.push('Secure')
  return attributes.join('; ')
}

/**
 * Serialize a cookie-clearing header.
 * @param {string} name - cookie name.
 * @param {boolean} [secure] - whether to add `Secure`.
 * @returns {string} the `Set-Cookie` header value that expires the cookie.
 */
export function clearCookie(name, secure = true) {
  const attributes = [`${name}=`, 'Path=/', 'Max-Age=0', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT', 'HttpOnly', 'SameSite=Strict']
  if (secure) attributes.push('Secure')
  return attributes.join('; ')
}

/**
 * Whether the browser reached the Host over TLS.
 *
 * A TLS-terminating proxy forwards a plain request, so the scheme the browser
 * used survives only in `Forwarded` / `X-Forwarded-Proto`. With neither header
 * the request is plain HTTP, which is also how the Host sees itself.
 *
 * This is derived per request rather than taken from a flag on purpose: a
 * `Secure` cookie on a plain-HTTP page is dropped by the browser and never sent
 * back, which locks the operator out with no in-page way to recover.
 * @param {Headers} headers - the request headers.
 * @returns {boolean} true when the browser used HTTPS.
 */
export function isSecureRequest(headers) {
  const forwarded = headers.get('forwarded')
  if (typeof forwarded === 'string') {
    const proto = /(?:^|[;,\s])proto="?([a-z]+)"?/iu.exec(forwarded)
    if (proto !== null) return proto[1].toLowerCase() === 'https'
  }
  const forwardedProto = headers.get('x-forwarded-proto')
  if (typeof forwardedProto === 'string' && forwardedProto.trim().length > 0) {
    return forwardedProto.split(',')[0].trim().toLowerCase() === 'https'
  }
  return false
}

/**
 * Read one cookie out of a `Cookie` request header.
 * @param {string|undefined} header - the raw header.
 * @param {string} name - cookie name.
 * @returns {string|undefined} the value, when present.
 */
export function readCookie(header, name) {
  if (typeof header !== 'string') return undefined
  for (const segment of header.split(';')) {
    const at = segment.indexOf('=')
    if (at === -1) continue
    if (segment.slice(0, at).trim() !== name) continue
    return segment.slice(at + 1).trim()
  }
  return undefined
}