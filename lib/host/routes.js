/**
 * Host routes: the verification page, the settings-card API, and the transport
 * hand-off.
 *
 * The two surfaces differ in who they authenticate:
 *
 * - `/__dsh_gate__/verify` is reachable without any session (it is where a
 *   session comes from) and is protected by the attempt ledger instead.
 * - `/gwapi/*` are called by the settings card, so they require a bearer that
 *   only a page admitted through DSH's own authentication could obtain, and
 *   any state-changing call also requires the current TOTP code.
 * @module dsh-gateway-totp/host/routes
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  coerceTtl,
  clearCookie,
  readCookie,
  isSecureRequest,
  serializeCookie,
  ttlSeconds,
} from './session.js'
import { generateSecret, otpauthUri, verifyCode } from './totp.js'
import { qrSvg } from './qr.js'
import { formatDuration, messagePage, stringsFor, verifyPage } from './pages.js'

/** Where the verification form lives. */
export const VERIFY_PATH = '/__dsh_gate__/verify'
/** Settings-card API prefix. */
export const API_PREFIX = '/gwapi/gateway-totp'
/** Binding secret lifetime. */
export const PENDING_LIFETIME_MS = 10 * 60 * 1000
/** Maximum accepted form or JSON body. */
const MAX_BODY_BYTES = 64 * 1024

/**
 * Read a request body as the union of its form and JSON fields.
 * @param {Request} request - the request.
 * @returns {Promise<Record<string, string>>} the fields.
 */
async function readFields(request) {
  /** @type {Record<string, string>} */
  const fields = {}
  const mediaType = (request.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase()
  if (mediaType === 'application/json') {
    const text = await request.text()
    if (text.length > 0) {
      try {
        const parsed = JSON.parse(text)
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          for (const [key, value] of Object.entries(parsed)) {
            if (typeof value === 'string') fields[key] = value
            else if (typeof value === 'number' || typeof value === 'boolean') fields[key] = String(value)
          }
        }
      } catch {
        // Malformed JSON reads as no fields; callers answer their own error.
      }
    }
    return fields
  }
  const text = await request.text()
  if (text.length > 0) {
    for (const [key, value] of new URLSearchParams(text)) fields[key] = value
  }
  return fields
}

/**
 * Normalize a redirect target to a safe same-site path.
 *
 * Only a single leading slash is accepted, which rejects `//host` and `/\host`
 * schemes as well as absolute URLs (§4.3).
 * @param {unknown} value - the submitted `next`.
 * @param {string} [fallback] - used when the value is unusable.
 * @returns {string} a path beginning with exactly one slash.
 */
export function safeNext(value, fallback = '/') {
  if (typeof value !== 'string' || value.length === 0) return fallback
  if (!value.startsWith('/')) return fallback
  if (value.startsWith('//') || value.startsWith('/\\')) return fallback
  if (value.includes('\\')) return fallback
  // Reject control characters and CR/LF that could split the header.
  if (/[\u0000-\u001f\u007f]/u.test(value)) return fallback
  return value
}

/**
 * Normalize a return target, refusing a target that is the gate itself.
 *
 * `safeNext` already rejects off-site targets; this additionally stops a
 * crafted `next=/__dsh_gate__/verify?...` from looping the browser between the
 * verification page and itself. A gate path is never a useful place to return
 * to, so it falls back to the app root.
 * @param {unknown} value - the submitted `next`.
 * @param {string} [fallback] - used when the value is unusable.
 * @returns {string} a same-site path that is not a gate path.
 */
export function safeReturnTarget(value, fallback = '/') {
  const target = safeNext(value, fallback)
  const path = target.split(/[?#]/u, 1)[0]
  if (path === '/__dsh_gate__' || path.startsWith('/__dsh_gate__/')) return '/'
  return target
}

/**
 * Build the verification URL carrying a failed submission's error.
 *
 * Failed submissions answer with a Post/Redirect/Get instead of rendering an
 * error page directly: a direct 4xx response to a form POST stays in browser
 * history as a POST entry, and Back/Forward over such an entry can fail with
 * `ERR_CACHE_MISS` or resubmit an already-consumed code. A redirect leaves
 * only GET entries in history.
 * @param {string} next - sanitized return target.
 * @param {string} ttl - selected lifetime.
 * @param {'invalid'|'wrong'|'replayed'|'locked'} error - error kind.
 * @param {number} [remaining] - attempts left, for a wrong code.
 * @returns {string} the verification URL, relative to the mount point.
 */
function verifyErrorLocation(next, ttl, error, remaining) {
  const params = new URLSearchParams({ next, ttl, error })
  if (typeof remaining === 'number' && remaining > 0) params.set('remaining', String(remaining))
  return `${VERIFY_PATH}?${params.toString()}`
}

/**
 * Derive a stable client key for the attempt ledger.
 *
 * §4.1 keys counting by source address. Behind the TLS proxy the socket
 * address is the proxy, so the proxy's forwarded client address is preferred.
 * The value is only ever hashed into the ledger, never shown.
 * @param {Request} request - the request.
 * @param {string} [socketAddress] - the peer address, when known.
 * @returns {string} the ledger key.
 */
export function clientKey(request, socketAddress) {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  const real = request.headers.get('x-real-ip')?.trim()
  const address = (forwarded !== undefined && forwarded.length > 0 ? forwarded : undefined)
    ?? (real !== undefined && real.length > 0 ? real : undefined)
    ?? socketAddress
    ?? 'unknown'
  return createHash('sha256').update(address).digest('base64url').slice(0, 22)
}

/**
 * Compare two secrets without leaking their length pattern through timing.
 * @param {string} provided - the submitted bearer.
 * @param {string} expected - the issued bearer.
 * @returns {boolean} true when equal.
 */
function bearerMatches(provided, expected) {
  if (typeof provided !== 'string' || provided.length === 0) return false
  const left = Buffer.from(provided, 'utf8')
  const right = Buffer.from(expected, 'utf8')
  return left.byteLength === right.byteLength && timingSafeEqual(left, right)
}

/**
 * Build a JSON response.
 * @param {number} status - the HTTP status.
 * @param {unknown} payload - the body.
 * @param {Record<string, string>} [headers] - extra headers.
 * @returns {Response} the response.
 */
function json(status, payload, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  })
}

/**
 * Build an HTML response.
 * @param {number} status - the HTTP status.
 * @param {string} html - the document.
 * @param {Record<string, string>} [headers] - extra headers.
 * @returns {Response} the response.
 */
function html(status, html, headers = {}) {
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  })
}

/**
 * The route set and its collaborators.
 */
export class GatewayRoutes {
  /**
   * @param {object} options - collaborators.
   * @param {object} options.config - resolved plugin config.
   * @param {object} options.factors - a `FactorStore`.
   * @param {object} options.attempts - an `AttemptStore`.
   * @param {object} options.mode - an `AuthMode`.
   * @param {object} options.signer - a `SessionSigner`.
   * @param {string} options.storageDirectory - where the binding manifest lives.
   * @param {object} [options.logger] - a Cordis logger.
   */
  constructor({ config, factors, attempts, mode, signer, storageDirectory, logger }) {
    /** Called after a mode switch, so the caller can re-install seat wrapping. */
    this.onModeSwitched = undefined
    this.config = config
    this.factors = factors
    this.attempts = attempts
    this.mode = mode
    this.signer = signer
    this.storageDirectory = storageDirectory
    this.logger = logger
    /** @type {Map<string, {secret: string, expiresAt: number}>} */
    this.pending = new Map()
    /** @type {Map<string, number>} */
    this.bindFailures = new Map()
  }

  /**
   * Drop expired binding secrets.
   * @param {number} [now] - epoch ms.
   * @returns {void}
   */
  #prunePending(now = Date.now()) {
    for (const [id, entry] of this.pending) {
      if (entry.expiresAt <= now) this.pending.delete(id)
    }
  }

  /**
   * Whether the request carries a valid TOTP session cookie.
   * @param {Request} request - the request.
   * @param {number} [now] - epoch ms.
   * @returns {boolean} true when a valid cookie is present.
   */
  isAuthenticated(request, now = Date.now()) {
    return this.sessionOf(request, now) !== undefined
  }

  /**
   * Read the request's TOTP session.
   * @param {Request} request - the request.
   * @param {number} [now] - epoch ms.
   * @returns {object|undefined} the session payload, when the cookie verifies.
   */
  sessionOf(request, now = Date.now()) {
    const value = readCookie(request.headers.get('cookie') ?? undefined, this.config.cookieName)
    if (value === undefined) return undefined
    const payload = this.signer.verify(value, now)
    return payload === null ? undefined : payload
  }

  /**
   * Issue a session cookie for one browser.
   *
   * This is the single place a TOTP session is minted. Binding a factor and
   * passing the verification form are separate callers of it, never owners of
   * it: each one's own bookkeeping — invalidating native cookies, recording a
   * replayed step — must be able to fail without denying the sign-in that has
   * already been proved. So the mint itself performs no I/O and cannot fail on
   * anything outside this process's own signing state, and the callers apply
   * their side effects around it, each guarding its own.
   * @param {string} ttl - one of the four lifetime options.
   * @param {object} [options] - request facts.
   * @param {Headers} [options.headers] - the request headers, for the Secure flag.
   * @param {boolean} [options.secure] - overrides the header-derived Secure flag.
   * @param {number} [options.now] - epoch ms.
   * @returns {{header: string, payload: object}} the `Set-Cookie` value and its payload.
   */
  issueSession(ttl, { headers, secure, now = Date.now() } = {}) {
    const lifetime = coerceTtl(ttl, this.config.defaultTtl)
    const { value, payload } = this.signer.issue({ ttl: lifetime, now })
    const header = serializeCookie({
      name: this.config.cookieName,
      value,
      ttl: lifetime,
      expiresAt: payload.exp,
      maxAgeSeconds: ttlSeconds(lifetime),
      secure: secure === true || (secure === undefined && headers !== undefined && isSecureRequest(headers)),
    })
    return { header, payload }
  }

  /**
   * Issue the session cookie for a verified code.
   * @param {string} ttl - one of the four lifetime options.
   * @param {object} [options] - request facts; see {@link issueSession}.
   * @returns {{header: string, payload: object}} the `Set-Cookie` value and its payload.
   */
  sessionCookie(ttl, options = {}) {
    return this.issueSession(ttl, options)
  }

  /**
   * The header that clears the session cookie.
   * @returns {string} the `Set-Cookie` value.
   */
  clearedCookie(secure) {
    return clearCookie(this.config.cookieName, secure === true)
  }

  /**
   * Serve the verification form.
   * @param {Request} request - the request.
   * @param {{socketAddress?: string}} [context] - peer facts.
   * @returns {Promise<Response>} the page.
   */
  async getVerify(request, context = {}) {
    const url = new URL(request.url)
    const next = safeReturnTarget(url.searchParams.get('next') ?? undefined)
    // The verification page is a history entry: browsers keep it when the user
    // presses Back after signing in. A browser that already holds a valid TOTP
    // session is admitted, so showing it the form again both looks like a lost
    // session and — when the entry is a form POST — invites a replay of the
    // consumed code. Send it on to where it was going instead.
    const admitted = this.admittedRedirect(request, next)
    if (admitted !== undefined) return admitted
    const key = clientKey(request, context.socketAddress)
    const lockedFor = await this.attempts.lockRemaining(key)
    const locale = this.config.locale ?? request.headers.get('accept-language') ?? undefined
    const ttl = coerceTtl(url.searchParams.get('ttl') ?? undefined, this.config.defaultTtl)
    const errorParam = url.searchParams.get('error')
    /** @type {{kind: string, remaining?: number, lockRemaining?: number}|undefined} */
    let error
    if (lockedFor > 0) {
      error = { kind: 'locked', lockRemaining: lockedFor }
    } else if (errorParam === 'invalid' || errorParam === 'replayed') {
      error = { kind: errorParam }
    } else if (errorParam === 'wrong') {
      const remaining = Number(url.searchParams.get('remaining'))
      error = Number.isSafeInteger(remaining) && remaining > 0
        ? { kind: 'wrong', remaining }
        : { kind: 'wrong' }
    }
    const page = verifyPage({
      locale,
      next,
      defaultTtl: ttl,
      ...(error === undefined ? {} : { error }),
    })
    return html(200, page)
  }

  /**
   * Redirect a browser that already holds a valid TOTP session away from the
   * verification route.
   *
   * This runs for both the GET form and a form POST. A POST matters because a
   * history entry created by a failed submission (or by a browser that keeps
   * the successful POST entry) can be replayed by Back/Forward/Reload; once the
   * browser is admitted, replay protection must not turn that into a visible
   * "already used" error or an unforwardable entry.
   * @param {Request} request - the request.
   * @param {string} next - already-normalized return target.
   * @returns {Response|undefined} the redirect, or undefined without a session.
   */
  admittedRedirect(request, next) {
    if (this.sessionOf(request) === undefined) return undefined
    return new Response(null, {
      status: 303,
      headers: {
        location: safeReturnTarget(next),
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      },
    })
  }

  /**
   * Send a failed submission back to the verification form via PRG.
   * @param {string} next - sanitized return target.
   * @param {string} ttl - selected lifetime.
   * @param {'invalid'|'wrong'|'replayed'|'locked'} error - error kind.
   * @param {number} [remaining] - attempts left, for a wrong code.
   * @returns {Response} the redirect.
   */
  errorRedirect(next, ttl, error, remaining) {
    return new Response(null, {
      status: 303,
      headers: {
        location: verifyErrorLocation(next, ttl, error, remaining),
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      },
    })
  }

  /**
   * Handle a submitted code.
   * @param {Request} request - the request.
   * @param {{socketAddress?: string}} [context] - peer facts.
   * @returns {Promise<Response>} a redirect on success, the form on failure.
   */
  async postVerify(request, context = {}) {
    const fields = await readFields(request)
    const locale = this.config.locale ?? request.headers.get('accept-language') ?? undefined
    const next = safeReturnTarget(fields.next)
    const ttl = coerceTtl(fields.ttl, this.config.defaultTtl)
    const key = clientKey(request, context.socketAddress)

    // Back/Forward/Reload can replay a form POST from history. Once the browser
    // has proved a session, that replay is already admitted: redirect instead
    // of checking the (already consumed) code and answering "replayed".
    const admitted = this.admittedRedirect(request, next)
    if (admitted !== undefined) return admitted

    const lockedFor = await this.attempts.lockRemaining(key)
    if (lockedFor > 0) {
      return this.errorRedirect(next, ttl, 'locked')
    }

    const factor = await this.mode.factor()
    if (factor === undefined) {
      // Unbound between rendering the form and submitting it: nothing to verify.
      return html(409, messagePage({
        title: stringsFor(locale).title,
        message: stringsFor(locale).wrongCode,
      }))
    }

    const result = verifyCode(factor.secret, fields.code ?? '', {
      lastStep: factor.lastStep,
      usedSteps: factor.usedSteps ?? [],
    })
    if (!result.ok) {
      if (result.reason === 'malformed') {
        return this.errorRedirect(next, ttl, 'invalid')
      }
      if (result.reason === 'replayed') {
        return this.errorRedirect(next, ttl, 'replayed')
      }
      const outcome = await this.attempts.fail(key)
      if (outcome.lockedUntil > Date.now()) {
        return this.errorRedirect(next, ttl, 'locked')
      }
      return this.errorRedirect(next, ttl, 'wrong', outcome.remaining)
    }

    // The code is proved, so the session is minted first and nothing after it
    // may deny the sign-in. Recording the consumed step and clearing the
    // attempt ledger are each best-effort: the ledger is defence in depth, and
    // a shared credentials document made unwritable by another owner (every
    // `modifyRecord` re-parses the whole document) must cost a narrow replay
    // window, never all access.
    const { header } = this.issueSession(ttl, { headers: request.headers })
    try {
      await this.attempts.succeed(key)
    } catch (error) {
      this.logger?.warn?.(
        'gateway-totp: verified sign-in, but clearing the attempt ledger failed (%s)',
        error instanceof Error ? error.message : String(error),
      )
    }
    try {
      await this.factors.recordUse(result.step)
    } catch (error) {
      this.logger?.warn?.(
        'gateway-totp: verified sign-in, but recording step %s failed (%s); admitting anyway',
        String(result.step),
        error instanceof Error ? error.message : String(error),
      )
    }
    return new Response(null, {
      status: 303,
      headers: {
        location: next,
        'set-cookie': header,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      },
    })
  }

  /**
   * Reject the settings API without a granted bearer.
   * @param {Request} request - the request.
   * @returns {Promise<Response|undefined>} a response when unauthorized.
   */
  async guardApi(request) {
    const granted = await this.isGranted(request)
    if (granted) return undefined
    return json(401, { ok: false, error: 'grant-required' })
  }

  /**
   * Whether a page admitted through DSH's own authentication obtained this
   * plugin's bearer.
   * @param {Request} request - the request.
   * @returns {Promise<boolean>} true when the bearer is present and valid.
   */
  async isGranted(request) {
    const provided = request.headers.get('x-gateway-totp-grant') ?? ''
    const bearer = await this.#readGrant()
    return bearer !== undefined && bearerMatches(provided, bearer)
  }

  /**
   * Read the persisted grant bearer.
   * @returns {Promise<string|undefined>} the bearer, when this process issued one.
   */
  async #readGrant() {
    const manifest = await this.#readManifest()
    return typeof manifest?.grant === 'string' ? manifest.grant : undefined
  }

  /**
   * Read the binding manifest.
   * @returns {Promise<object|undefined>} the manifest, when present.
   */
  async #readManifest() {
    try {
      const parsed = JSON.parse(await readFile(join(this.storageDirectory, 'grant.json'), 'utf8'))
      return typeof parsed === 'object' && parsed !== null ? parsed : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Publish the grant bearer for the settings card and return it.
   * @param {string} bearer - the freshly minted bearer.
   * @returns {Promise<void>} resolves once written at 0600.
   */
  async #writeGrant(bearer) {
    const directory = this.storageDirectory
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(join(directory, 'grant.json'), `${JSON.stringify({ grant: bearer })}\n`, { mode: 0o600 })
  }

  /**
   * `POST /gwapi/gateway-totp/grant` — auth: DSH native, returns the card bearer.
   * @param {Request} request - the request.
   * @param {{socketAddress?: string}} [context] - peer facts.
   * @returns {Promise<Response>} the bearer or a refusal.
   */
  async postGrant(request, context = {}) {
    const key = clientKey(request, context.socketAddress)
    const lockedFor = await this.attempts.lockRemaining(key)
    if (lockedFor > 0) return json(429, { ok: false, error: 'locked', lockRemaining: lockedFor })
    const bearer = randomBytes(32).toString('base64url')
    await this.#writeGrant(bearer)
    return json(200, { ok: true, grant: bearer })
  }

  /**
   * `GET /gwapi/gateway-totp/status` — auth: grant.
   * @returns {Promise<Response>} the current state.
   */
  async getStatus() {
    const described = await this.mode.describe()
    const issuer = this.config.issuer
    const account = this.config.accountLabel
    return json(200, {
      ok: true,
      bound: described.bound,
      createdAt: described.createdAt ?? null,
      lastUsedAt: described.lastUsedAt ?? null,
      nativeRecord: described.nativeRecord,
      // False when the shared credentials document could not be read; the card
      // shows an unknown state rather than claiming the record is gone.
      nativeRecordKnown: described.nativeRecordKnown ?? true,
      issuer,
      account,
      cookieName: this.config.cookieName,
      defaultTtl: this.config.defaultTtl,
    })
  }

  /**
   * `POST /gwapi/gateway-totp/bind/begin` — auth: grant.
   *
   * A bound installation only hands out a new secret to a caller that proves
   * the current code, which turns rebinding into the same two-step flow a new
   * binding uses.
   * @param {Request} request - the request.
   * @returns {Promise<Response>} the pending secret and its QR code.
   */
  async postBindBegin(request) {
    const bound = await this.mode.isTotpMode()
    const fields = await readFields(request)
    if (bound) {
      const check = await this.#checkFactor(fields.code)
      if (check !== undefined) return check
    }
    this.#prunePending()
    const id = randomBytes(16).toString('base64url')
    const secret = generateSecret()
    const expiresAt = Date.now() + PENDING_LIFETIME_MS
    this.pending.set(id, { secret, expiresAt })
    const uri = otpauthUri({
      secret,
      issuer: this.config.issuer,
      account: this.config.accountLabel,
    })
    return json(200, {
      ok: true,
      pendingId: id,
      secret,
      uri,
      qr: qrSvg(uri, { scale: 5, border: 4 }),
      expiresAt,
    })
  }

  /**
   * Verify the current factor without touching the ledger.
   * @param {string|undefined} code - the submitted code.
   * @returns {Promise<Response|undefined>} a refusal, or undefined when valid.
   */
  async #checkFactor(code) {
    const factor = await this.mode.factor()
    if (factor === undefined) return json(409, { ok: false, error: 'not-bound' })
    const result = verifyCode(factor.secret, code ?? '', {
      lastStep: factor.lastStep,
      usedSteps: factor.usedSteps ?? [],
    })
    if (result.ok) return undefined
    return json(result.reason === 'replayed' ? 401 : 403, { ok: false, error: result.reason ?? 'mismatch' })
  }

  /**
   * `POST /gwapi/gateway-totp/bind/finish` — auth: grant.
   * @param {Request} request - the request.
   * @returns {Promise<Response>} success with the mode switch outcome.
   */
  async postBindFinish(request) {
    const fields = await readFields(request)
    const pendingId = fields.pendingId ?? ''
    this.#prunePending()
    const entry = this.pending.get(pendingId)
    if (entry === undefined) return json(409, { ok: false, error: 'pending-expired' })

    const failures = (this.bindFailures.get(pendingId) ?? 0) + 1
    this.bindFailures.set(pendingId, failures)
    const result = verifyCode(entry.secret, fields.code ?? '')
    if (!result.ok) {
      if (failures >= this.config.maxFailures) {
        this.pending.delete(pendingId)
        this.bindFailures.delete(pendingId)
        return json(429, { ok: false, error: 'too-many', remaining: 0 })
      }
      return json(403, {
        ok: false,
        error: result.reason ?? 'mismatch',
        remaining: this.config.maxFailures - failures,
      })
    }
    this.pending.delete(pendingId)
    this.bindFailures.delete(pendingId)

    const factor = {
      kind: 'totp',
      secret: entry.secret,
      createdAt: Date.now(),
      lastUsedAt: null,
      lastStep: result.step,
      usedSteps: [result.step],
    }
    const switched = await this.mode.enterTotpMode(factor)
    // The Connection reload re-registers the frontend fallback, which replaces
    // our wrapper; restore it before answering so the very next page request
    // is already gated.
    this.onModeSwitched?.()
    const ttl = coerceTtl(fields.ttl, this.config.defaultTtl)
    // Binding ends with the same isolated mint a sign-in uses: the factor is
    // registered, and this browser gets a session so it is not thrown back to
    // the form it just completed.
    const { header } = this.issueSession(ttl, { headers: request.headers })
    return json(200, {
      ok: true,
      bound: true,
      nativeInvalidated: switched.nativeInvalidated,
      connectionReloaded: switched.reloaded,
      ...(switched.reason === undefined ? {} : { reloadNote: switched.reason }),
    }, { 'set-cookie': header })
  }

  /**
   * `POST /gwapi/gateway-totp/revoke-all` — auth: grant + current code.
   *
   * Signs every browser out, this one included, without touching the binding.
   * @param {Request} request - the request.
   * @returns {Promise<Response>} the outcome and the clearing cookie.
   */
  async postRevokeAll(request) {
    const fields = await readFields(request)
    const check = await this.#checkFactor(fields.code)
    if (check !== undefined) return check
    const outcome = await this.mode.invalidateAllSessions()
    this.onModeSwitched?.()
    return json(200, {
      ok: true,
      nativeSessionsRemoved: outcome.nativeRemoved,
      invalidated: outcome.reloaded,
      ...(outcome.reason === undefined ? {} : { revokeNote: outcome.reason }),
    }, { 'set-cookie': this.clearedCookie(isSecureRequest(request.headers)) })
  }

  /**
   * `POST /gwapi/gateway-totp/unbind` — auth: grant + current code.
   * @param {Request} request - the request.
   * @returns {Promise<Response>} success with the cleared cookie.
   */
  async postUnbind(request) {
    const fields = await readFields(request)
    const check = await this.#checkFactor(fields.code)
    if (check !== undefined) return check
    await this.mode.leaveTotpMode()
    return json(200, { ok: true, bound: false }, {
      'set-cookie': this.clearedCookie(isSecureRequest(request.headers)),
    })
  }

  /**
   * Dispatch one settings-API request.
   * @param {string} endpoint - the path below {@link API_PREFIX}.
   * @param {Request} request - the request.
   * @param {{socketAddress?: string}} [context] - peer facts.
   * @returns {Promise<Response>} the response.
   */
  async handleApi(endpoint, request, context = {}) {
    const method = request.method
    // `grant` is the one call that DSH's own authentication protects: it runs
    // only from a page the fallback seat admitted, and mints the bearer every
    // other call needs.
    if (endpoint === '/grant') {
      return method === 'POST' ? this.postGrant(request, context) : json(405, { ok: false, error: 'method' })
    }
    const refusal = await this.guardApi(request)
    if (refusal !== undefined) return refusal
    switch (`${method} ${endpoint}`) {
      case 'GET /status': return this.getStatus()
      case 'POST /bind/begin': return this.postBindBegin(request)
      case 'POST /bind/finish': return this.postBindFinish(request)
      case 'POST /unbind': return this.postUnbind(request)
      case 'POST /revoke-all': return this.postRevokeAll(request)
      default: return json(404, { ok: false, error: 'not-found' })
    }
  }
}

/**
 * Count how a lockout would be phrased, for tests and logs.
 * @param {number} milliseconds - time left.
 * @returns {string} a short duration.
 */
export { formatDuration }
