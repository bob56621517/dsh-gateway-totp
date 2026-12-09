/**
 * The fallback seat decoration (§8.2).
 *
 * `dsh-host-frontend-static` owns the webserver's single fallback seat and
 * answers every unmatched request from the SPA dist. In TOTP mode this module
 * takes that seat over with a wrapper that:
 *
 * - lets non-page requests (bundles, styles, images, favicons) through, because
 *   the page cannot render without them and DSH itself serves them publicly;
 * - answers an unauthenticated request for a page document with a redirect to
 *   the verification route, so the native cookie — valid or not — never
 *   reveals the shell.
 *
 * Outside TOTP mode the wrapper delegates everything, so behaviour is exactly
 * DSH's own.
 * @module dsh-gateway-totp/host/fallback
 */

/** Route serving the verification form and its POST. */
export const VERIFY_PATH = '/__dsh_gate__/verify'

/** Extensions whose responses are assets rather than page documents. */
const ASSET_EXTENSIONS = new Set([
  '.js', '.mjs', '.css', '.map', '.json', '.txt', '.ico', '.png', '.jpg', '.jpeg',
  '.gif', '.svg', '.webp', '.avif', '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.wasm', '.mp3', '.mp4', '.webmanifest',
])

/**
 * Whether a request path names a static asset rather than a page.
 *
 * The SPA dist serves one shell for every unmatched path, so "is this a page"
 * cannot be decided from the response. The path is the only signal, and DSH
 * already answers assets publicly, so treating them as public preserves the
 * native exposure rather than widening it.
 * @param {string} pathname - the request path.
 * @returns {boolean} true when the path names an asset.
 */
export function isAssetPath(pathname) {
  if (typeof pathname !== 'string' || pathname.length === 0) return false
  const lastSlash = pathname.lastIndexOf('/')
  const name = lastSlash === -1 ? pathname : pathname.slice(lastSlash + 1)
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return false
  return ASSET_EXTENSIONS.has(name.slice(dot).toLowerCase())
}

/**
 * Whether the request method can carry a page navigation.
 * @param {string} method - the request method.
 * @returns {boolean} true for GET and HEAD.
 */
export function isPageMethod(method) {
  return method === 'GET' || method === 'HEAD'
}

/**
 * Build the redirect that sends a browser to the verification page.
 * @param {object} options - request facts.
 * @param {string} options.pathname - the path the browser asked for.
 * @param {string} options.search - the query string, including `?`, if any.
 * @param {string} [options.mount] - mount prefix of the app, when served below `/`.
 * @returns {Response} the redirect response.
 */
export function verificationRedirect({ pathname, search, mount = '' }) {
  const target = `${pathname}${search ?? ''}`
  const params = new URLSearchParams({ next: target })
  const location = `${mount}${VERIFY_PATH}?${params.toString()}`
  return new Response(null, {
    status: 302,
    headers: {
      location,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    },
  })
}

/**
 * The answer when no previous seat exists to delegate to.
 * @returns {Response} a 503 response.
 */
function dshUnavailable() {
  return new Response('dsh web frontend is not available\n', {
    status: 503,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/**
 * Extract the resource function from a seat value.
 * @param {unknown} seat - whatever the webserver holds.
 * @returns {((request: Request, peer: unknown) => Promise<Response>)|undefined} the resource.
 */
function resourceOf(seat) {
  if (seat === undefined || seat === null) return undefined
  if (typeof seat === 'object' && 'resource' in seat && typeof seat.resource === 'function') {
    return seat.resource
  }
  return undefined
}

/** A stand-in Peer used only when the Host exposes no browser Peer. */
const FALLBACK_PEER = Object.freeze({ gatewayTotpAdmitted: true })

/**
 * Claim the fallback seat with a mode-aware wrapper.
 *
 * `frontend-static` runs DSH's own browser authentication for every index
 * request, which rejects a TOTP session because DSH's cookies were invalidated
 * when the binding was made. An admitted TOTP session therefore reaches the
 * previous resource with an in-process Peer, the same shape an in-process read
 * uses, which tells `frontend-static` that the caller already admitted the
 * request. The Peer never leaves this module: it is the module's own constant,
 * not a context handed in by a caller.
 * @param {object} options - collaborators.
 * @param {object} options.webServer - `ctx.webServer`.
 * @param {() => Promise<boolean>} options.isTotpMode - current mode.
 * @param {(request: Request) => Promise<object|undefined>} options.sessionOf - the request's TOTP session payload, when valid.
 * @param {(input: object) => Response} [options.bridgeNativeCookie] - decorates an admitted page response with DSH's own browser cookie.
 * @param {() => unknown} [options.admittedPeer] - the Peer an admitted browser request should read as, normally `ctx.connection.browserPeer`.
 * @param {string} [options.mount] - mount prefix.
 * @returns {{dispose: () => void, adopted: () => boolean}} the installed wrapper.
 */
export function installFallbackDecoration({
  webServer, isTotpMode, sessionOf, bridgeNativeCookie, admittedPeer, mount = '', owner,
}) {
  const displaced = webServer.fallback
  // A previous activation may have left its own wrapper in the seat. Adopting
  // that resource would delegate into a stale signer (and into a wrapper that
  // delegates back here), so it is never adopted.
  let adoptedResource = displaced?.__gatewayTotp === true ? undefined : resourceOf(displaced)

  const delegated = async (request, peer) => {
    const live = webServer.fallback
    if (live !== wrapped) {
      const resource = resourceOf(live)
      // A reload can leave this very wrapper registered as the seat; delegating
      // to it would re-enter `resource`, recurse until the stack overflows, and
      // surface as 400 to a caller that had already been admitted.
      if (resource !== undefined && resource !== wrapped.resource) return resource(request, peer)
    }
    if (adoptedResource !== undefined && adoptedResource !== wrapped.resource) {
      return adoptedResource(request, peer)
    }
    return dshUnavailable()
  }

  const wrapped = {
    resource: async (request, peer) => {
      const url = new URL(request.url)
      // In-process reads already passed their caller's admission check.
      if (peer !== undefined) return delegated(request, peer)
      const isGatePath = url.pathname.startsWith('/__dsh_gate__')
        || url.pathname === '/api'
        || url.pathname.startsWith('/api/')
        || url.pathname === '/gwapi'
        || url.pathname.startsWith('/gwapi/')
      if (isGatePath) return delegated(request, peer)
      if (!isPageMethod(request.method) || isAssetPath(url.pathname)) return delegated(request, peer)
      let totp = false
      try {
        totp = await isTotpMode()
      } catch {
        // A failing mode read must not open the page: fail closed.
        totp = true
      }
      if (!totp) return delegated(request, peer)
      let session
      try {
        session = await sessionOf(request)
      } catch {
        session = undefined
      }
      // An admitted TOTP session reads the page as an already-authorized
      // in-process caller; an unauthenticated one never reaches the shell. The
      // Peer must be the Host's real browser Peer, because the index render
      // passes it to every injection subscriber.
      if (session !== undefined) {
        const response = await delegated(request, admittedPeer?.() ?? FALLBACK_PEER)
        // The shell needs DSH's own cookie for `/api` and the Remote socket,
        // which no plugin can intercept; mint it for this browser only.
        return bridgeNativeCookie === undefined
          ? response
          : bridgeNativeCookie({ request, response, session })
      }
      return verificationRedirect({ pathname: url.pathname, search: url.search, mount })
    },
  }
  // Tag the wrapper so the seat manager can tell its own work from a fresh
  // registration by `frontend-static`.
  wrapped.__gatewayTotp = true
  wrapped.__gatewayTotpOwner = owner

  webServer.fallback = wrapped
  return {
    adopted: () => adoptedResource !== undefined || resourceOf(webServer.fallback) !== undefined,
    dispose() {
      // Only give the seat back while this wrapper still holds it. Writing the
      // old seat unconditionally would clobber a newer registration that landed
      // during a reload, which is exactly how the frontend gets lost.
      if (webServer.fallback === wrapped) webServer.fallback = displaced
    },
  }
}
