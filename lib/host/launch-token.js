/**
 * Optional invalidation of DSH's launch token.
 *
 * `BrowserAuth.authenticatedUrl()` stamps a per-process token onto the startup
 * URL, and that URL keeps exchanging for a working browser cookie for as long
 * as the process lives. Binding TOTP invalidates the cookies, not the token, so
 * a leaked startup URL bypasses the second factor until the next restart
 * (design §9.1).
 *
 * The token is only stored in the `BrowserAuth` instance Connection keeps in
 * memory. Replacing it there retires every previously printed URL at once:
 * `tokenMatches(url.searchParams.get('token'), this.launchToken)` then compares
 * against the replacement, and the old value no longer matches.
 *
 * This writes to a private field, so it is off by default and opt-in through
 * the `invalidateLaunchToken` config. When the field is not where it is
 * expected, nothing is written and the caller reports that the token was left
 * alone — the plugin never fails open by pretending it succeeded.
 * @module dsh-gateway-totp/host/launch-token
 */

import { randomBytes } from 'node:crypto'

/**
 * Read the `BrowserAuth` instance Connection holds.
 * @param {object} root - the root context.
 * @returns {object|undefined} the instance, when reachable.
 */
export function browserAuthOf(root) {
  /** @type {unknown} */
  let service
  try {
    service = root.get('connection')
  } catch {
    return undefined
  }
  const auth = /** @type {{browserAuth?: unknown}} */ (service)?.browserAuth
  if (typeof auth !== 'object' || auth === null) return undefined
  return auth
}

/**
 * Whether the token field is present and writable on this DSH build.
 * @param {object} root - the root context.
 * @returns {boolean} true when the field can be read.
 */
export function canInvalidateLaunchToken(root) {
  const auth = browserAuthOf(root)
  if (auth === undefined) return false
  return typeof /** @type {{launchToken?: unknown}} */ (auth).launchToken === 'string'
}

/**
 * Replace the process launch token so previously printed URLs stop working.
 *
 * The replacement has the same shape the original has: unpadded base64url of 32
 * random bytes, so everything that compares tokens keeps working unchanged.
 * @param {object} root - the root context.
 * @returns {{invalidated: boolean, reason?: string}} the outcome.
 */
export function invalidateLaunchToken(root) {
  const auth = browserAuthOf(root)
  if (auth === undefined) return { invalidated: false, reason: 'connection-unavailable' }
  const holder = /** @type {{launchToken?: unknown}} */ (auth)
  if (typeof holder.launchToken !== 'string') return { invalidated: false, reason: 'token-field-missing' }
  try {
    holder.launchToken = randomBytes(32).toString('base64url')
    return { invalidated: true }
  } catch (error) {
    return { invalidated: false, reason: error instanceof Error ? error.message : String(error) }
  }
}