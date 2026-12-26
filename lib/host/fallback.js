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
 * @param {boolean} [options.crossSite] - whether the navigation came from another site.
 * @returns {Response} the redirect response.
 */
export function verificationRedirect({ pathname, search, mount = '', crossSite = false }) {
  const target = `${pathname}${search ?? ''}`
  const params = new URLSearchParams({ next: target })
  const location = `${mount}${VERIFY_PATH}?${params.toString()}`
  if (crossSite) {
    return new Response(crossSiteBridgePage(location), {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      },
    })
  }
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

/** Paths the plugin owns, which never take the page-request policy. */
const GATE_PATHS = ['/__dsh_gate__', '/api', '/gwapi']

/**
 * Escape text for an HTML attribute or body.
 * @param {string} text - raw text.
 * @returns {string} escaped text.
 */
function escapeHtml(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/**
 * Build the small same-origin bridge page used for a cross-site navigation.
 *
 * A redirect straight from a cross-site link keeps the cross-site marker on
 * the history entry it creates: the browser withholds `SameSite=Strict`
 * cookies when Back/Reload returns to it, and DSH's own trust fence refuses a
 * cross-site `/` reload with 403. A same-origin meta refresh makes the
 * verification page a same-origin entry instead, so Back/Reload carry the TOTP
 * session and DSH sees an ordinary same-origin request.
 * @param {string} location - absolute-path URL to the verification page.
 * @returns {string} the HTML document.
 */
export function crossSiteBridgePage(location) {
  const target = escapeHtml(location)
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<meta name="robots" content="noindex, nofollow">'
    + `<meta http-equiv="refresh" content="0; url=${target}">`
    + '<title>Verification</title></head>'
    + `<body><p>Continuing to <a href="${target}">two-factor verification</a>…</p></body></html>`
}

/**
 * Read one request header from a Node request or a Fetch request.
 * @param {object} input - the request.
 * @param {string} name - lower-case header name.
 * @returns {string|undefined} the header value.
 */
function headerOf(input, name) {
  const headers = input?.headers
  if (headers === undefined || headers === null) return undefined
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined
  return headers[name]
}

/**
 * Whether a request is a document navigation initiated by another site.
 *
 * Browsers attach this marker to the navigation itself (including its
 * redirects); a direct open, bookmark, or reload of a same-origin entry does
 * not carry it.
 * @param {object} input - a Node request or a Fetch request.
 * @returns {boolean} true for a cross-site document GET.
 */
export function isCrossSiteNavigation(input) {
  const method = (input?.method ?? 'GET').toUpperCase()
  const site = headerOf(input, 'sec-fetch-site')
  const destination = headerOf(input, 'sec-fetch-dest')
  return method === 'GET'
    && site === 'cross-site'
    && (destination === undefined || destination === 'document')
}

/**
 * Read a displaced seat's own admission policy for one request.
 *
 * A seat that declares no `auth` is DSH 0.2, where authentication happened
 * inside the resource; `"anonymous"` is the policy that lets this wrapper's
 * resource run and reproduce it. A seat that declares one is DSH 0.3, and its
 * policy is what that seat would have applied had it never been displaced.
 * @param {unknown} seat - the seat this wrapper displaced.
 * @param {Request} request - the request being admitted.
 * @returns {string} the policy to apply.
 */
function policyOf(seat, request) {
  const auth = seat !== null && typeof seat === 'object' ? seat.auth : undefined
  if (typeof auth === 'function') return auth(request)
  return 'anonymous'
}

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
  webServer, isTotpMode, totpModeNow, sessionOf, bridgeNativeCookie, admittedPeer, mount = '', owner,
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
    /**
     * The seat's admission policy.
     *
     * DSH 0.3 stopped letting a seat resource do its own gating: it reads an
     * `auth` policy off the seat and runs `webserver/authorize` *before* the
     * resource is called, defaulting a missing policy to `"required"`. A
     * wrapper that omits this therefore hands every page request to DSH's own
     * browser authentication, whose 401 arrives before the redirect below can
     * be produced — the gate silently stops existing.
     *
     * The policy cannot simply be `"anonymous"` either: on 0.3 the resource
     * itself performs no authentication, so an anonymous seat would serve the
     * shell to a browser with no session at all. Instead this follows the seat
     * it displaced for everything that seat did not gate, and answers
     * `"anonymous"` only for a page request in TOTP mode — precisely the
     * request the resource below then admits on a TOTP session or redirects.
     *
     * A page request outside TOTP mode, and every asset, API and gate path,
     * keeps the displaced seat's own policy.
     *
     * On 0.2 seats have no `auth` field and the extra property is ignored,
     * leaving the original in-resource authentication in charge.
     * @param {Request} request - the request being admitted.
     * @returns {string} the policy DSH should apply.
     */
    auth: (request) => {
      const url = new URL(request.url)
      if (isAssetPath(url.pathname) || !isPageMethod(request.method)) return policyOf(displaced, request)
      if (GATE_PATHS.some(prefix => url.pathname === prefix || url.pathname.startsWith(prefix))) {
        return policyOf(displaced, request)
      }
      // Fail closed the other way: if the mode cannot be read synchronously the
      // displaced policy stays in force, which is the stricter answer.
      return totpModeNow?.() === true ? 'anonymous' : policyOf(displaced, request)
    },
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
      return verificationRedirect({
        pathname: url.pathname,
        search: url.search,
        mount,
        crossSite: isCrossSiteNavigation(request),
      })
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
