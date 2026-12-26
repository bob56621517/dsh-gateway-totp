/**
 * The gate, as a pre-routing middleware.
 *
 * DSH 0.3 changed where a page request is decided. `client-remote-connection`
 * registers an exact `/` route that authenticates inside itself and renders its
 * own login page, so the fallback seat — which this plugin wrapped on 0.2 —
 * never sees a page request at all. What every HTTP request does still pass
 * through is the `webserver/request` waterfall, which runs *before* the router
 * looks up a responder. That is the seam the gate uses on 0.3: an
 * unauthenticated page request is answered here, before any route can.
 *
 * The middleware is deliberately blind to who owns `/`. It only knows "this is
 * a page navigation, TOTP mode is on, and the browser has no session", which is
 * exactly the condition under which showing the shell is wrong.
 * @module dsh-gateway-totp/host/gate
 */

import {
  VERIFY_PATH,
  crossSiteBridgePage,
  isAssetPath,
  isCrossSiteNavigation,
  isPageMethod,
} from './fallback.js'

// The bridge page and the cross-site test live in `fallback.js` so the 0.2 seat
// wrapper and the 0.3 pre-routing gate produce the same response.
export { crossSiteBridgePage, isCrossSiteNavigation }

/**
 * Paths the plugin itself serves, which the gate must never answer.
 *
 * Redirecting the verification form to itself would make the gate unreachable.
 */
const GATE_PATHS = ['/__dsh_gate__', '/api', '/gwapi']

/**
 * Whether a path is owned by this plugin rather than by the app it gates.
 * @param {string} pathname - the request path.
 * @returns {boolean} true for the gate's own routes.
 */
export function isOwnPath(pathname) {
  return GATE_PATHS.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

/**
 * Decide whether the gate should answer this request instead of the app.
 *
 * A request is gated when all of these hold: it is a page navigation (not an
 * asset and not a non-GET method), TOTP mode is on, it targets no route the
 * plugin owns, and the browser carries no valid TOTP session.
 * @param {object} facts - request facts.
 * @param {string} facts.pathname - the request path.
 * @param {string} facts.method - the request method, uppercased.
 * @param {boolean} facts.totpMode - whether TOTP mode is on.
 * @param {boolean} facts.hasSession - whether the request carries a valid session.
 * @returns {boolean} true when the gate owns the response.
 */
export function shouldGate({ pathname, method, totpMode, hasSession }) {
  if (!totpMode || hasSession) return false
  if (!isPageMethod(method) || isAssetPath(pathname)) return false
  if (isOwnPath(pathname)) return false
  return true
}

/**
 * Install the gate on the webserver's pre-routing middleware.
 *
 * `webserver/request` listeners either own the response or call `next()`. This
 * one owns only the requests {@link shouldGate} claims and passes everything
 * else straight through, so DSH's own routing, authentication and assets are
 * untouched whenever the gate is off.
 * @param {object} options - collaborators.
 * @param {object} options.ctx - the plugin context the listener is registered on.
 * @param {(headers: object) => boolean} options.hasSession - whether these request headers carry a valid TOTP session.
 * @param {() => boolean} options.isTotpMode - whether TOTP mode is on right now.
 * @param {string} [options.mount] - mount prefix of the app, when served below `/`.
 * @returns {() => void} the disposer removing the middleware.
 */
export function installGate({ ctx, hasSession, isTotpMode, mount = '' }) {
  /**
   * Answer one request with the redirect to the verification form.
   * @param {import('node:http').IncomingMessage} req - the request.
   * @param {import('node:http').ServerResponse} res - the response.
   * @param {URL} url - the parsed request URL.
   * @returns {void}
   */
  const redirect = (req, res, url) => {
    const params = new URLSearchParams({ next: `${url.pathname}${url.search}` })
    const location = `${mount}${VERIFY_PATH}?${params.toString()}`
    if (isCrossSiteNavigation(req)) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      })
      res.end(crossSiteBridgePage(location))
      return
    }
    res.writeHead(302, {
      location,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    })
    res.end()
  }

  /**
   * The middleware itself.
   * @param {import('node:http').IncomingMessage} req - the request.
   * @param {import('node:http').ServerResponse} res - the response.
   * @param {() => void} next - hands the request to the router.
   * @returns {void}
   */
  const middleware = (req, res, next) => {
    let url
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'dsh.invalid'}`)
    } catch {
      next()
      return
    }
    let totpMode = false
    try {
      totpMode = isTotpMode()
    } catch {
      // A failing mode read must not open the page: fail closed.
      totpMode = true
    }
    const gated = shouldGate({
      pathname: url.pathname,
      method: (req.method ?? 'GET').toUpperCase(),
      totpMode,
      hasSession: hasSession(req.headers),
    })
    if (!gated) {
      next()
      return
    }
    redirect(req, res, url)
  }

  return ctx.on('webserver/request', middleware)
}
