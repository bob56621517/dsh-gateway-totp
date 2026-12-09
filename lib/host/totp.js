/**
 * RFC 6238 TOTP (SHA-1 / 6 digits / 30 s) plus RFC 4226 HOTP, replay protection
 * and a constant-time comparison. Pure functions only: no Context, no I/O, no
 * third-party dependency, so both the Host and a test script can import it.
 * @module dsh-gateway-totp/host/totp
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** Algorithm name carried by the `otpauth://` URI. */
export const TOTP_ALGORITHM = 'SHA1'
/** Digits in one code. */
export const TOTP_DIGITS = 6
/** Seconds covered by one time step. */
export const TOTP_PERIOD = 30
/** Accepted step offsets around the current step: T-1, T, T+1. */
export const TOTP_WINDOW = 1
/** Bytes of entropy behind a generated secret. */
const SECRET_BYTES = 20

/** RFC 4648 base32 alphabet, no padding. */
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

const CODE_PATTERN = /^\d{6}$/u

/**
 * Encode bytes as unpadded uppercase base32 (RFC 4648 §6), the encoding every
 * authenticator app reads in an `otpauth://` URI.
 * @param {Uint8Array} bytes - arbitrary bytes.
 * @returns {string} the base32 text, without `=` padding.
 */
export function base32Encode(bytes) {
  let out = ''
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += BASE32_ALPHABET[(buffer >>> bits) & 0x1f]
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(buffer << (5 - bits)) & 0x1f]
  return out
}

/**
 * Decode unpadded base32 text.
 * @param {string} text - base32 text; case-insensitive, spaces and `=` padding ignored.
 * @returns {Buffer} the decoded bytes.
 * @throws {TypeError} when the text holds a character outside the alphabet.
 */
export function base32Decode(text) {
  const normalized = text.replaceAll(/[\s=]/gu, '').toUpperCase()
  let buffer = 0
  let bits = 0
  /** @type {number[]} */
  const out = []
  for (const char of normalized) {
    const value = BASE32_ALPHABET.indexOf(char)
    if (value === -1) throw new TypeError(`totp: invalid base32 character ${JSON.stringify(char)}`)
    buffer = (buffer << 5) | value
    bits += 5
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >>> bits) & 0xff)
    }
  }
  return Buffer.from(out)
}

/**
 * Generate a fresh TOTP secret.
 * @returns {string} 20 random bytes (160 bits, the RFC 4226 recommendation) in base32.
 */
export function generateSecret() {
  return base32Encode(randomBytes(SECRET_BYTES))
}

/**
 * The RFC 6238 time step containing an instant.
 * @param {number} [now] - milliseconds since the epoch; defaults to the current time.
 * @returns {number} the 30-second step counter.
 */
export function hotpStep(now = Date.now()) {
  return Math.floor(now / 1000 / TOTP_PERIOD)
}

/**
 * One RFC 4226 HOTP value.
 * @param {string} secret - base32 secret text.
 * @param {number} counter - the moving factor (the TOTP step).
 * @returns {string} the zero-padded 6-digit code.
 */
export function hotp(secret, counter) {
  const key = base32Decode(secret)
  const message = Buffer.alloc(8)
  message.writeBigUInt64BE(BigInt(counter))
  const digest = createHmac('sha1', key).update(message).digest()
  const offset = digest[digest.length - 1] & 0x0f
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff)
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0')
}

/**
 * A TOTP code for an instant.
 * @param {string} secret - base32 secret text.
 * @param {number} [now] - milliseconds since the epoch; defaults to the current time.
 * @returns {string} the zero-padded 6-digit code.
 */
export function totp(secret, now = Date.now()) {
  return hotp(secret, hotpStep(now))
}

/**
 * Verify a submitted code against a secret.
 * @param {string} secret - base32 secret text.
 * @param {string} code - the submitted digits; surrounding whitespace is ignored.
 * @param {object} [options] - window half-width, last consumed step, and clock override.
 * @param {number} [options.window] - steps accepted on either side of the current one.
 * @param {number} [options.lastStep] - the highest step already consumed.
 * @param {number[]} [options.usedSteps] - exact steps already consumed; a code that
 * resolves to any of them is refused.
 * @param {number} [options.now] - milliseconds since the epoch; defaults to the current time.
 * @returns {{ok: boolean, step?: number, reason?: 'malformed'|'mismatch'|'replayed'}}
 * the verdict and, on success, the consumed step.
 */
export function verifyCode(secret, code, options = {}) {
  const submitted = code.trim()
  if (!CODE_PATTERN.test(submitted)) return { ok: false, reason: 'malformed' }
  const window = options.window ?? TOTP_WINDOW
  const lastStep = options.lastStep ?? -1
  const usedSteps = Array.isArray(options.usedSteps) ? options.usedSteps : []
  const current = hotpStep(options.now)
  const submittedBytes = Buffer.from(submitted, 'utf8')
  /** @type {number|undefined} */
  let matched
  // Scan the whole window even after a match so the work does not depend on
  // where in the window the hit fell.
  for (let offset = -window; offset <= window; offset++) {
    const step = current + offset
    if (step < 0) continue
    const expected = Buffer.from(hotp(secret, step), 'utf8')
    if (expected.byteLength === submittedBytes.byteLength && timingSafeEqual(expected, submittedBytes)) {
      if (matched === undefined) matched = step
    }
  }
  if (matched === undefined) return { ok: false, reason: 'mismatch' }
  // Refuse a step that was already consumed, and only that: the caller passes
  // the exact steps it has seen. Comparing with `<=` instead would let one
  // accepted T+1 code (the authenticator showing the next code while the client
  // is a beat ahead) lock the operator out for the rest of windows T and T+1,
  // because every genuine code in that span would read as a replay. Tracking the
  // exact steps also stops the mirror case, where T is used before T+1 and T
  // would otherwise become replayable again.
  if (usedSteps.includes(matched)) return { ok: false, reason: 'replayed' }
  if (usedSteps.length === 0 && matched === lastStep) return { ok: false, reason: 'replayed' }
  return { ok: true, step: matched }
}

/**
 * Build the `otpauth://` URI an authenticator app scans.
 * @param {object} options - secret and labels.
 * @param {string} options.secret - base32 secret text.
 * @param {string} [options.issuer] - the issuer shown by the app; falls back to `DSH`.
 * @param {string} [options.account] - the account label; falls back to `owner`.
 * @returns {string} a URI carrying SHA1 / 6 digits / 30 s explicitly.
 */
export function otpauthUri(options) {
  const issuer = options.issuer ?? 'DSH'
  const account = options.account ?? 'owner'
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`
  const query = new URLSearchParams({
    secret: options.secret,
    issuer,
    algorithm: TOTP_ALGORITHM,
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD),
  })
  return `otpauth://totp/${label}?${query.toString()}`
}