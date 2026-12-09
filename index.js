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
import { SessionSigner, TTL_OPTIONS } from './lib/host/session.js'
import { GatewayRoutes, API_PREFIX, VERIFY_PATH } from './lib/host/routes.js'
import { installFallbackDecoration } from './lib/host/fallback.js'
import { withNativeCookie } from './lib/host/bridge.js'
import { canInvalidateLaunchToken, invalidateLaunchToken } from './lib/host/launch-token.js'

/** Services this plugin needs before it can serve anything. */
export const inject = ['webServer', 'credentials', 'timer', 'connection']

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
    secureCookie: flag(source.secureCookie, true),
    cookieName: text(source.cookieName, 'dsh-gw-session'),
    defaultTtl: TTL_OPTIONS.includes(source.defaultTtl) ? source.defaultTtl : 'session',
    maxFailures: integer(source.maxFailures, 5, 1),
    lockoutSeconds: integer(source.lockoutSeconds, 900, 1),
    rebindCooldownSeconds: integer(source.rebindCooldownSeconds, 60, 0),
    invalidateLaunchToken: flag(source.invalidateLaunchToken, false),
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
  const root = ctx.root
  const storageDirectory = join(root.baseDir ?? process.env.DSH_HOME ?? '.', 'storages', 'gateway-totp')

  const factors = new FactorStore(root.credentials)
  const attempts = new AttemptStore({
    directory: storageDirectory,
    maxFailures: config.maxFailures,
    lockoutSeconds: config.lockoutSeconds,
  })
  const signer = new SessionSigner()
  const mode = new AuthMode({ store: factors, root, logger })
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
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: VERIFY_PATH,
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

  /** Install the wrapper if the seat is occupied and still unwrapped. */
  const ensureDecoration = () => {
    const seat = ctx.webServer.fallback
    if (seat === undefined || typeof seat !== 'object' || typeof seat.resource !== 'function') return false
    if (seat.__gatewayTotp === true) return true
    decoration?.dispose()
    decoration = installFallbackDecoration({
      webServer: ctx.webServer,
      isTotpMode: () => mode.isTotpMode(),
      sessionOf: request => Promise.resolve(routes.sessionOf(request)),
      bridgeNativeCookie: ({ request, response, session }) => withNativeCookie({
        root,
        connection: ctx.connection,
        request,
        response,
        sessionRemainingMs: session.exp * 1000 - Date.now(),
        secure: config.secureCookie,
      }),
      admittedPeer: () => ctx.connection?.browserPeer,
    })
    return true
  }

  /** Watch the seat until it is wrapped, then keep watching cheaply. */
  const watchSeat = () => {
    if (seatWatch !== undefined) return
    seatWatch = ctx.interval(() => {
      ensureDecoration()
    }, 250)
  }

  ctx.effect(() => {
    ensureDecoration()
    watchSeat()
    return () => {
      seatWatch?.()
      seatWatch = undefined
      decoration?.dispose()
      decoration = undefined
    }
  }, 'gateway-totp: fallback decoration')

  // The bind path reloads Connection, which re-claims the seat and drops the
  // wrapper; re-wrap at once rather than waiting for the next watchdog tick.
  routes.onModeSwitched = () => { ensureDecoration() }
  // Only wired when the Host exposes the token field; the bind path treats a
  // missing invalidator as "leave the token alone" and reports it.
  if (canInvalidateLaunchToken(root)) routes.tokenInvalidator = () => invalidateLaunchToken(root)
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
    routes.logger?.warn?.(error, 'gateway-totp: request failed')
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
    await bridge(routes, req, res, (request, context) => routes.postVerify(request, context))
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