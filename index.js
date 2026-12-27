/**
 * dsh-gateway-totp — optional TOTP authentication enhancement for the DSH Web GUI.
 *
 * While unbound the plugin registers nothing that changes behaviour: the
 * settings card exists, and every request takes DSH's native path. Binding
 * flips the mode, after which the fallback seat answers unauthenticated page
 * requests with the verification form and invalidates DSH's own browser
 * cookies.
 * @module dsh-gateway-totp
 */

import { join } from 'node:path'
import { AuthMode } from './lib/host/mode.js'
import { AttemptStore, FactorStore } from './lib/host/store.js'
import { SessionSigner, TTL_OPTIONS, isSecureRequest } from './lib/host/session.js'
import { GatewayRoutes, API_PREFIX, VERIFY_PATH } from './lib/host/routes.js'
import { installFallbackDecoration } from './lib/host/fallback.js'
import { installGate } from './lib/host/gate.js'
import { withNativeCookie } from './lib/host/bridge.js'
import { connectionAuthentication, rootContext, sharedSigner } from './lib/host/context.js'

/** Services this plugin needs before it can serve anything. */
export const inject = ['webServer', 'credentials', 'connection']

/** Accepted lifetime options, shared with the config schema. */
export const TTL_VALUES = [...TTL_OPTIONS]

/**
 * Validate and default the row's config.
 *
 * Written by hand rather than with a schema library: the plugin must load from
 * a directory outside the DSH installation, where no schema package resolves.
 * @param {unknown} raw - the row's config.
 * @returns {object} the resolved config.
 */
export function resolveConfig(raw) {
  const source = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}
  const text = (value, fallback) => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback)
  const integer = (value, fallback, minimum) => {
    const parsed = typeof value === 'number' ? value : Number(value)
    return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : fallback
  }
  const flag = (value, fallback) => (typeof value === 'boolean' ? value : fallback)
  return {
    issuer: text(source.issuer, 'DSH'),
    accountLabel: text(source.accountLabel, 'owner'),
    cookieName: text(source.cookieName, 'dsh-gw-session'),
    defaultTtl: TTL_OPTIONS.includes(source.defaultTtl) ? source.defaultTtl : 'session',
    maxFailures: integer(source.maxFailures, 5, 1),
    lockoutSeconds: integer(source.lockoutSeconds, 900, 1),
    sessionMaxAgeHours: integer(source.sessionMaxAgeHours, 12, 1),
    locale: typeof source.locale === 'string' ? source.locale : undefined,
  }
}

/**
 * Mount the plugin.
 * @param {object} ctx - the plugin context.
 * @param {unknown} [rawConfig] - the row's config.
 * @returns {void}
 */
export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  const logger = ctx.logger
  const root = rootContext(ctx)
  const storageDirectory = join(root.baseDir ?? process.env.DSH_HOME ?? '.', 'storages', 'gateway-totp')

  const factors = new FactorStore(root.credentials)
  const attempts = new AttemptStore({
    directory: storageDirectory,
    maxFailures: config.maxFailures,
    lockoutSeconds: config.lockoutSeconds,
  })
  // One signer per Loader entry, not one per activation.
  //
  // DSH 0.3 re-runs `apply` for the same fiber when a service it injects is
  // rebuilt (binding a factor reloads Connection for exactly that reason). A
  // fresh signer on each pass would silently retire every session the previous
  // pass issued, and — because the previous pass's routes can still be holding
  // requests — a cookie would be checked against a key it was never signed
  // with. Reusing the signer keeps a re-activation session-preserving; an
  // explicit `rotate()` still retires everything, which is the only place that
  // should.
  const signer = sharedSigner(root, () => new SessionSigner())
  const mode = new AuthMode({ store: factors, root, logger, signer })
  const routes = new GatewayRoutes({
    config,
    factors,
    attempts,
    mode,
    signer,
    storageDirectory,
    logger,
  })

  // The verification form. Registered unconditionally so a bound installation
  // can always present it; while unbound it answers the same form, and the
  // fallback seat never sends anyone there.
  //
  // DSH 0.3 gives every route an `auth` policy and defaults it to `required`,
  // which would answer this form with DSH's own 401 — the form is precisely
  // what an unauthenticated browser is sent to. 0.2 has no route-level policy
  // and ignores the field.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: VERIFY_PATH,
    auth: 'anonymous',
    handler: (req, res) => {
      void handleVerify(routes, req, res)
    },
  }), 'gateway-totp: verify route')

  // Settings-card API below an owned prefix.
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    handler: (req, res) => {
      void handleApi(routes, req, res)
    },
  }), 'gateway-totp: api route')

  /**
   * Whether TOTP mode is on, readable without awaiting.
   *
   * The seat's `auth` policy on DSH 0.3 is read synchronously, but the durable
   * factor store is async, so the answer is cached here. It is refreshed on the
   * same tick as the seat watcher and immediately after a mode switch, and it
   * starts `false`: before the first refresh the displaced seat's own policy
   * stays in force, which is the stricter reading.
   */
  let totpModeNow = false
  const refreshTotpMode = () => {
    mode.isTotpMode().then((value) => { totpModeNow = value }, () => { totpModeNow = false })
  }

  // Admission through Connection's credential registry (DSH 0.3).
  //
  // On 0.3 the page entry is not the fallback seat at all: `client-remote-connection`
  // registers an exact `/` route that authenticates inside itself and answers an
  // unauthenticated browser with its own login page. Wrapping the seat therefore
  // never sees a page request, and the redirect the seat wrapper would produce is
  // unreachable. The supported seam is the registry Connection consults while it
  // authenticates: a provider that recognises the TOTP session cookie admits the
  // browser as the ordinary browser Peer, and the native login page never appears.
  //
  // `authenticate` runs providers in registration order and takes the first live
  // Peer, so an unbound plugin, or a request without a valid session, falls
  // through to DSH's own authentication untouched — which is exactly the current
  // behaviour with no authenticator bound.
  // A soft read: 0.2 has no such service, and requiring it in `inject` would
  // stop the plugin from activating there at all. 0.4 renamed the associated
  // key to `connection:authentication`; `connectionAuthentication` reads the
  // new spelling first and falls back to the dotted one on 0.2/0.3.
  const authentication = connectionAuthentication(ctx)
  if (authentication !== undefined && typeof authentication.register === 'function') {
    ctx.effect(() => authentication.register({
      /**
       * Verify the TOTP session cookie for one request.
       * @param {object} request - the carrier headers and cancellation facts.
       * @returns {object|undefined} the browser Peer when the session is valid.
       */
      authenticate: (request) => {
        // Outside TOTP mode DSH's own authentication stays authoritative.
        if (!totpModeNow) return undefined
        const headers = new Headers(request.headers ?? {})
        const session = routes.sessionOf({ headers })
        if (session === undefined) return undefined
        const peer = ctx.connection?.browserPeer
        // A missing Peer means there is nothing to admit the request as; falling
        // through leaves DSH's own 401 rather than inventing an identity.
        return peer === undefined ? undefined : peer
      },
    }), 'gateway-totp: connection authentication provider')
  }

  // Let the verification form be reached over plain HTTP (DSH 0.3).
  //
  // A form POST from a page served over plain HTTP on a numeric host carries
  // `Origin: null`: the browser treats that origin as opaque, so it cannot name
  // it. DSH 0.3 runs every request through `webserver/authorize` before a route
  // is reached, and Connection's listener answers an untrusted Origin with 403
  // — before the plugin, and therefore before the code is ever checked. On 0.2
  // there is no route-level authorization and the form posts normally.
  //
  // This listener claims only the plugin's own verification path, and only
  // before any explicit deny, so it cannot widen access to the app: the form
  // itself still verifies the code, and every other path is left untouched.
  // `prepend` matters — Connection's listener is already registered, and `bail`
  // stops at the first verdict, so a listener placed after it never runs.
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.on('webserver/authorize', (request, policy) => {
      if (policy === 'deny') return undefined
      const url = request?.url
      const pathname = url instanceof URL ? url.pathname : new URL(String(url ?? request?.url ?? '/'), 'http://dsh.invalid').pathname
      if (pathname !== VERIFY_PATH) return undefined
      return { kind: 'allow' }
    }, { prepend: true })
  })

  // The gate itself (DSH 0.3).
  //
  // The seat decoration below is what gates on 0.2, where a page request falls
  // through to the fallback seat. On 0.3 `client-remote-connection` owns `/` as
  // an exact route, so no page request ever reaches the seat. The pre-routing
  // middleware runs before that lookup and sees every request, so the gate is
  // installed there and answers an unauthenticated navigation with the
  // verification form instead of letting DSH's login page or the shell through.
  //
  // Registering it unconditionally is safe on 0.2 as well: `shouldGate` is the
  // only thing that decides, and on 0.2 the seat decoration already answers the
  // same requests, so the short-circuit here is consistent rather than
  // duplicated — whichever runs first produces the same redirect.
  ctx.effect(() => installGate({
    ctx,
    isTotpMode: () => totpModeNow,
    hasSession: headers => routes.sessionOf({ headers: new Headers(headers ?? {}) }) !== undefined,
    mount: '',
  }), 'gateway-totp: page gate')

  // The seat decoration.
  //
  // `dsh-web-app` mounts `frontend-static` while its own fiber activates, and
  // that plugin claims the seat. Order across rows is not fixed, and wrapping
  // the seat before `frontend-static` registers would make its own
  // `registerFallback` throw and take the whole Web GUI down. So the wrapper is
  // installed *after* the seat is occupied, and reinstalled whenever a later
  // activation (the Connection reload performed on bind) replaces it.
  let decoration = undefined
  let seatWatch = undefined
  // Identity of this activation. A wrapper remembers whose it is so a later
  // activation can tell its own seat from one a previous activation left.
  const owner = Symbol('gateway-totp-activation')
  // Set while a Connection reload is in flight, so the seat watcher stands back
  // instead of wrapping a frontend that is still being rebuilt.
  let holding = false
  /** How long to leave the seat alone after asking for a Connection reload. */
  const RELOAD_SETTLE_MS = 1500

  /**
   * Install the wrapper if the seat is occupied.
   *
   * The seat is reinstalled on every activation rather than only when it looks
   * unwrapped: `signer.rotate()` changes the key a cookie must carry, and a
   * wrapper left over from a previous activation keeps verifying against the
   * old routes, so it would reject cookies the live routes just issued. The
   * tag alone cannot tell "mine, current" from "mine, stale", so the previous
   * wrapper is always displaced first.
   */
  const ensureDecoration = () => {
    if (holding) return false
    const seat = ctx.webServer.fallback
    if (seat === undefined || typeof seat !== 'object' || typeof seat.resource !== 'function') return false
    if (seat.__gatewayTotp === true && seat.__gatewayTotpOwner === owner) return true
    decoration?.dispose()
    decoration = installFallbackDecoration({
      webServer: ctx.webServer,
      isTotpMode: () => mode.isTotpMode(),
      totpModeNow: () => totpModeNow,
      sessionOf: request => Promise.resolve(routes.sessionOf(request)),
      bridgeNativeCookie: ({ request, response, session }) => withNativeCookie({
        root,
        connection: ctx.connection,
        request,
        response,
        sessionRemainingMs: session.exp * 1000 - Date.now(),
        secure: isSecureRequest(request.headers),
      }),
      admittedPeer: () => ctx.connection?.browserPeer,
      owner,
    })
    return true
  }

  /**
   * Release the seat and let `frontend-static` claim it again.
   *
   * A Connection reload tears the frontend plugin down and rebuilds it, and its
   * `registerFallback` throws while the seat is occupied. While our wrapper
   * holds the seat that throw leaves the reloaded frontend with no fallback at
   * all, so every later page request reaches our wrapper, delegates, and finds
   * nothing behind it (503). Giving the seat back before the reload is what
   * lets the rebuilt frontend re-register; the seat watcher re-wraps it.
   */
  const releaseSeat = () => {
    decoration?.dispose()
    decoration = undefined
    // Stop re-wrapping until the reload settled: the frontend plugin is torn
    // down and rebuilt during it, and wrapping a half-registered seat would
    // either clobber the rebuild or wrap a resource about to be disposed.
    holding = true
    setTimeout(() => { holding = false }, RELOAD_SETTLE_MS)
  }

  // The routes ask for this around every Connection reload they trigger.
  routes.beforeReload = releaseSeat
  mode.beforeReload = releaseSeat

  /** Watch the seat until it is wrapped, then keep watching cheaply. */
  const watchSeat = () => {
    if (seatWatch !== undefined) return
    // A plain Node interval, not the Cordis timer service: DSH 0.4 moved that
    // service to `std:timer` while 0.2/0.3 still provide `timer`, and `inject`
    // can only wait for one key on every supported line. The effect below
    // already owns the cleanup.
    seatWatch = setInterval(() => {
      refreshTotpMode()
      ensureDecoration()
    }, 250)
  }

  ctx.effect(() => {
    refreshTotpMode()
    ensureDecoration()
    watchSeat()
    return () => {
      if (seatWatch !== undefined) clearInterval(seatWatch)
      seatWatch = undefined
      decoration?.dispose()
      decoration = undefined
    }
  }, 'gateway-totp: fallback decoration')

  // The bind path reloads Connection, which re-claims the seat and drops the
  // wrapper; re-wrap at once rather than waiting for the next watchdog tick.
  routes.onModeSwitched = () => {
    // The seat's admission policy reads the cached flag, so it has to catch up
    // before the wrapper is reinstalled; the reload settles long after this
    // promise resolves.
    refreshTotpMode()
    ensureDecoration()
  }
  // Expose the card's bearer to pages admitted through DSH's authentication.
  ctx.on('webserver/index-inject', (table) => {
    table.push({
      kind: 'script',
      placement: 'head',
      text: 'globalThis.__DSH_GATEWAY_TOTP__={"api":"' + API_PREFIX + '","verify":"' + VERIFY_PATH + '"};',
    })
  })
}

/**
 * Bridge a Node request/response pair to the Fetch-shaped handler.
 * @param {object} routes - the route set.
 * @param {import('node:http').IncomingMessage} req - the request.
 * @param {import('node:http').ServerResponse} res - the response.
 * @param {(request: Request, context: object) => Promise<Response>} handle - the handler.
 * @returns {Promise<void>} resolves once the response is written.
 */
async function bridge(routes, req, res, handle) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'dsh.invalid'}`)
  const method = req.method ?? 'GET'
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    if (Array.isArray(value)) for (const item of value) headers.append(name, item)
    else headers.set(name, value)
  }
  /** @type {Buffer|undefined} */
  let body
  if (method !== 'GET' && method !== 'HEAD') {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 64 * 1024) {
        res.writeHead(413, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('payload too large\n')
        return
      }
      chunks.push(chunk)
    }
    body = Buffer.concat(chunks)
  }
  const socketAddress = req.socket?.remoteAddress
  const request = new Request(url, { method, headers, ...(body === undefined ? {} : { body }) })
  let response
  try {
    response = await handle(request, { socketAddress })
  } catch (error) {
    // Log the failure where an operator can find it; the wire answer stays a
    // bare `internal error` so no stack or environment detail leaves the Host.
    routes.logger?.warn?.(
      'gateway-totp: request failed: %s %s (%s)',
      req.method ?? 'GET',
      url.pathname,
      error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    )
    if (error instanceof Error && typeof error.stack === 'string') routes.logger?.debug?.(error.stack)
    response = new Response('internal error\n', {
      status: 500,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }
  const outHeaders = {}
  const setCookies = []
  for (const [name, value] of response.headers) {
    if (name.toLowerCase() === 'set-cookie') setCookies.push(value)
    else outHeaders[name] = value
  }
  if (setCookies.length > 0) outHeaders['set-cookie'] = setCookies
  const bytes = method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer())
  res.writeHead(response.status, outHeaders)
  res.end(bytes)
}

/**
 * Serve the verification route.
 * @param {object} routes - the route set.
 * @param {import('node:http').IncomingMessage} req - the request.
 * @param {import('node:http').ServerResponse} res - the response.
 * @returns {Promise<void>} resolves once written.
 */
async function handleVerify(routes, req, res) {
  const method = req.method ?? 'GET'
  if (method === 'GET' || method === 'HEAD') {
    await bridge(routes, req, res, (request, context) => routes.getVerify(request, context))
    return
  }
  if (method === 'POST') {
    await bridge(routes, req, res, async (request, context) => {
      const response = await routes.postVerify(request, context)
      return response
    })
    return
  }
  // Node's http layer gives the route every method; answer 405 with Allow.
  res.writeHead(405, { allow: 'GET, HEAD, POST', 'content-type': 'text/plain; charset=utf-8' })
  res.end('method not allowed\n')
}

/**
 * Serve the settings API.
 * @param {object} routes - the route set.
 * @param {import('node:http').IncomingMessage} req - the request.
 * @param {import('node:http').ServerResponse} res - the response.
 * @returns {Promise<void>} resolves once written.
 */
async function handleApi(routes, req, res) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'dsh.invalid'}`)
  const endpoint = url.pathname.startsWith(API_PREFIX) ? url.pathname.slice(API_PREFIX.length) : ''
  await bridge(routes, req, res, (request, context) => routes.handleApi(endpoint, request, context))
}
