/**
 * Bridge a verified TOTP session to DSH's own browser cookie.
 *
 * `/api` and the Remote WebSocket are named routes owned by
 * `dsh-client-connection`, admitted by `BrowserAuth` before any plugin code
 * runs, and binding invalidates DSH's own cookies by design (§5). Without a
 * bridge the shell would open while every backend call answered 401 — the
 * shell would be reachable and useless at the same time.
 *
 * So when a browser that has just proved a TOTP session loads a page, this
 * module mints the browser cookie DSH itself would have issued to that
 * browser, using the signing state Connection keeps in memory. The cookie is
 * byte-compatible with `BrowserAuth.encodeCookie`, so DSH's own verification
 * accepts it unchanged; nothing in DSH is patched, wrapped, or bypassed.
 *
 * Scope discipline:
 *
 * - only a request that already presented a valid TOTP session gets a cookie;
 * - the cookie's lifetime is capped by the TOTP session's remaining lifetime,
 *   so selecting `session` or `1d` also bounds the backend credential;
 * - the cookie is minted for the connecting browser only, which is exactly what
 *   "invalidate every other browser" was supposed to achieve.
 *
 * Failure is safe: if the private fields move in a future DSH release,
 * `nativeSigningState` returns undefined, no cookie is minted, and the page
 * keeps answering 401 on the backend rather than admitting anyone.
 * @module dsh-gateway-totp/host/bridge
 */

import { createHash, createHmac } from 'node:crypto'

/** Prefix `BrowserAuth` puts in front of its cookie name. */
const COOKIE_PREFIX = 'dsh-auth-'
/** Payload version `BrowserAuth` mints for a browser session. */
const COOKIE_PAYLOAD_VERSION = 1
/** Bytes its signing key carries. */
const SECRET_BYTES = 32

/**
 * Encode bytes as unpadded base64url, matching `BrowserAuth`.
 * @param {Buffer} bytes - bytes to encode.
 * @returns {string} the base64url text.
 */
function encodeBase64Url(bytes) {
  return bytes.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

/**
 * The cookie name `BrowserAuth` derives from an authority.
 * @param {string} authority - the request authority, such as `dsh.example.com`.
 * @returns {string} the cookie name.
 */
export function nativeCookieName(authority) {
  return COOKIE_PREFIX + encodeBase64Url(createHash('sha256').update(authority).digest())
}

/**
 * The audience to bind into the payload for one request authority.
 *
 * `BrowserAuth` binds `url.host` when its listener is plain HTTP and
 * `url.origin` when it serves TLS, and a plugin cannot observe that listener's
 * protocol — but it can observe what the Host accepts: `hasNativeSession`
 * answers that question with DSH's own code, so the common HTTP case needs no
 * guesswork. The DSH Web deployment this plugin targets terminates TLS on a
 * proxy and the Host therefore sees plain HTTP, which is the case handled here.
 * @param {string} authority - the request `Host` value.
 * @returns {string} the audience.
 */
export function audienceFor(authority) {
  return authority
}

/**
 * Read the signing state Connection keeps for its browser cookies.
 * @param {object} root - the root context.
 * @returns {{secret: Buffer, maxAgeMilliseconds: number}|undefined} the state, when reachable.
 */
export function nativeSigningState(root) {
  /** @type {unknown} */
  let service
  try {
    service = root.get('connection')
  } catch {
    return undefined
  }
  const auth = /** @type {{browserAuth?: {secret?: unknown, maxAgeMilliseconds?: unknown}}} */ (service)?.browserAuth
  const secret = auth?.secret
  const maxAgeMilliseconds = auth?.maxAgeMilliseconds
  if (!Buffer.isBuffer(secret) || secret.byteLength !== SECRET_BYTES) return undefined
  if (typeof maxAgeMilliseconds !== 'number' || !Number.isSafeInteger(maxAgeMilliseconds) || maxAgeMilliseconds <= 0) {
    return undefined
  }
  return { secret, maxAgeMilliseconds }
}

/**
 * Mint DSH's browser cookie for one audience.
 *
 * The payload and signature reproduce `BrowserAuth.encodeCookie` exactly:
 * `v1.<base64url(json)>.<base64url(hmac-sha256)>` over
 * `{ version, authority, issuedAt, expiresAt }`.
 * @param {object} options - minting inputs.
 * @param {Buffer} options.secret - the in-memory signing key.
 * @param {string} options.audience - the authority or origin to bind.
 * @param {number} options.lifetimeMilliseconds - cookie lifetime, already capped.
 * @param {number} [options.now] - epoch ms.
 * @returns {{name: string, value: string, expiresAt: number, lifetimeMilliseconds: number}} the cookie parts.
 */
export function mintNativeCookie({ secret, audience, lifetimeMilliseconds, now = Date.now() }) {
  const issuedAt = now
  const expiresAt = issuedAt + lifetimeMilliseconds
  const payload = { version: COOKIE_PAYLOAD_VERSION, authority: audience, issuedAt, expiresAt }
  const body = encodeBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'))
  const signature = createHmac('sha256', secret).update(body).digest()
  return {
    name: nativeCookieName(audience),
    value: `v1.${body}.${encodeBase64Url(signature)}`,
    expiresAt,
    lifetimeMilliseconds,
  }
}

/**
 * Serialize DSH's cookie header, matching `BrowserAuth.sessionCookie`.
 * @param {object} options - cookie parts.
 * @param {string} options.name - cookie name.
 * @param {string} options.value - cookie value.
 * @param {number} options.expiresAt - epoch ms.
 * @param {number} options.lifetimeMilliseconds - lifetime.
 * @param {boolean} [options.secure] - whether to add `Secure`.
 * @returns {string} the `Set-Cookie` value.
 */
export function serializeNativeCookie({ name, value, expiresAt, lifetimeMilliseconds, secure = true }) {
  const attributes = `${name}=${value}; Max-Age=${String(Math.floor(lifetimeMilliseconds / 1000))}; Path=/; `
    + `Expires=${new Date(expiresAt).toUTCString()}; HttpOnly; SameSite=Strict`
  return secure ? `${attributes}; Secure` : attributes
}

/**
 * Whether DSH itself would already accept this request.
 *
 * The Host answers the question instead of this module re-implementing
 * verification, so the answer stays correct if DSH changes its payload.
 * @param {object} options - check inputs.
 * @param {object} options.connection - `ctx.connection`.
 * @param {Headers} options.headers - the request headers.
 * @returns {boolean} true when DSH's own admission accepts the request.
 */
export function hasNativeSession({ connection, headers }) {
  try {
    return connection.requestRejection({ headers }) === undefined
  } catch {
    return false
  }
}

/**
 * Decorate a page response with DSH's browser cookie for an admitted TOTP
 * session.
 *
 * The lifetime is the smaller of the TOTP session's remaining lifetime and
 * DSH's own cookie lifetime, so the backend credential never outlives the
 * sign-in that produced it.
 * @param {object} options - inputs.
 * @param {object} options.root - the root context.
 * @param {object} options.connection - `ctx.connection`.
 * @param {Request} options.request - the page request.
 * @param {Response} options.response - the response to decorate.
 * @param {number} options.sessionRemainingMs - remaining TOTP session lifetime.
 * @param {boolean} [options.secure] - whether to mark the cookie `Secure`.
 * @param {string} [options.forcedAudience] - overrides the audience derivation.
 * @returns {Response} the response, with the cookie appended when one could be minted.
 */
export function withNativeCookie({
  root, connection, request, response, sessionRemainingMs, secure = true, forcedAudience,
}) {
  // A response that already sets cookies is someone else's decision, including
  // DSH's own token exchange; leave it alone.
  if (response.headers.get('set-cookie') !== null) return response
  if (!Number.isFinite(sessionRemainingMs) || sessionRemainingMs <= 0) return response
  const state = nativeSigningState(root)
  if (state === undefined) return response
  const authority = request.headers.get('host')
  if (typeof authority !== 'string' || authority.length === 0) return response
  if (hasNativeSession({ connection, headers: request.headers })) return response

  const lifetimeMilliseconds = Math.min(Math.floor(sessionRemainingMs), state.maxAgeMilliseconds)
  if (lifetimeMilliseconds <= 0) return response

  // Bind the plain authority, which is what the Host accepts when its listener
  // is HTTP — the normal shape behind a TLS-terminating proxy. `audienceFor` is
  // the one place that decision lives; see its note on the origin form.
  const minted = mintNativeCookie({
    secret: state.secret,
    audience: forcedAudience ?? audienceFor(authority),
    lifetimeMilliseconds,
  })
  const headers = new Headers(response.headers)
  headers.append('set-cookie', serializeNativeCookie({
    name: minted.name, value: minted.value, expiresAt: minted.expiresAt,
    lifetimeMilliseconds, secure,
  }))
  headers.set('cache-control', 'no-store')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}