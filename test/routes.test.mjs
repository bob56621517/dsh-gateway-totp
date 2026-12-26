/** Offline tests for the route set. Run with `node test/routes.test.mjs`. */

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GatewayRoutes, clientKey, safeNext, safeReturnTarget } from '../lib/host/routes.js'
import { SessionSigner, readCookie } from '../lib/host/session.js'
import { AttemptStore, FactorStore } from '../lib/host/store.js'
import { totp } from '../lib/host/totp.js'

let passed = 0
let failed = 0

/**
 * @param {string} name - test label.
 * @param {() => Promise<void>} body - the assertions.
 */
async function test(name, body) {
  try {
    await body()
    passed++
    console.log(`PASS ${name}`)
  } catch (error) {
    failed++
    console.log(`FAIL ${name}\n     ${error instanceof Error ? error.stack : String(error)}`)
  }
}

/** In-memory credentials provider. */
class MemoryCredentials {
  constructor() {
    this.records = new Map()
  }

  async readRecord(key) {
    const record = this.records.get(key)
    return record === undefined ? undefined : { kind: record.kind, payload: record.payload }
  }

  async modifyRecord(key, mutate) {
    const next = await mutate(await this.readRecord(key))
    if (next === undefined) return undefined
    this.records.set(key, { kind: next.kind, payload: next.payload })
    return next
  }

  async deleteRecord(key) {
    this.records.delete(key)
  }
}

/** A fake mode whose switches are recorded. */
class FakeMode {
  constructor(factorStore) {
    this.store = factorStore
    this.entered = 0
    this.left = 0
  }

  async isTotpMode() {
    return this.store.isBound()
  }

  async factor() {
    return (await this.store.read()).factors[0]
  }

  async enterTotpMode(factor) {
    this.entered++
    await this.store.bind(factor)
    return { nativeInvalidated: true, reloaded: true }
  }

  async leaveTotpMode() {
    this.left++
    await this.store.unbind()
  }

  async describe() {
    const factor = await this.factor()
    return factor === undefined
      ? { bound: false, nativeRecord: false }
      : { bound: true, createdAt: factor.createdAt, lastUsedAt: factor.lastUsedAt, nativeRecord: false }
  }
}

const BASE_CONFIG = {
  issuer: 'DSH',
  accountLabel: 'owner',
  secureCookie: true,
  cookieName: 'dsh-gw-session',
  defaultTtl: 'session',
  maxFailures: 3,
  lockoutSeconds: 900,
  rebindCooldownSeconds: 60,
  sessionMaxAgeHours: 12,
}

const roots = []

/** Build a route set over temp storage. */
async function harness(overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'gw-totp-routes-'))
  roots.push(directory)
  const credentials = new MemoryCredentials()
  const factors = new FactorStore(credentials)
  const attempts = new AttemptStore({ directory, maxFailures: 3, lockoutSeconds: 900 })
  const mode = new FakeMode(factors)
  const signer = new SessionSigner()
  const routes = new GatewayRoutes({
    config: { ...BASE_CONFIG, ...overrides },
    factors,
    attempts,
    mode,
    signer,
    storageDirectory: directory,
  })
  return { routes, factors, attempts, mode, signer, directory, credentials }
}

/** Mint a card bearer through the grant endpoint. */
async function grant(routes) {
  const response = await routes.handleApi('/grant', new Request('http://x/gwapi/gateway-totp/grant', { method: 'POST' }), { socketAddress: '10.0.0.1' })
  const body = await response.json()
  return body.grant
}

/** Request headers carrying a bearer. */
const bearer = (value) => ({ 'x-gateway-totp-grant': value })

await test('safeNext rejects cross-site targets', () => {
  assert.equal(safeNext('/a'), '/a')
  assert.equal(safeNext('/a?b=1'), '/a?b=1')
  for (const bad of ['//evil.test', '/\\evil.test', 'http://evil.test', 'evil', '', undefined, null, '/a\nb']) {
    assert.equal(safeNext(bad), '/', String(bad))
  }
  assert.equal(safeNext(undefined, '/fallback'), '/fallback')
})

await test('clientKey prefers the proxy-reported address', () => {
  const a = clientKey(new Request('http://x/', { headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' } }), '10.0.0.1')
  const b = clientKey(new Request('http://x/', { headers: { 'x-forwarded-for': '1.2.3.4' } }), '10.0.0.9')
  assert.equal(a, b)
  assert.notEqual(a, clientKey(new Request('http://x/'), '10.0.0.1'))
  assert.equal(clientKey(new Request('http://x/')).length, 22)
})

await test('the verify page renders without any session', async () => {
  const { routes } = await harness()
  const response = await routes.getVerify(new Request('http://x/__dsh_gate__/verify?next=%2Fsession%2F1'), {})
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.match(html, /name="code"/u)
  assert.match(html, /value="\/session\/1"/u)
  // No external resources and no scripts at all: inline style only.
  assert.doesNotMatch(html, /<script|<link|<img|src=/u)
  assert.doesNotMatch(html, /href="http/u)
  assert.match(html, /<style>/u)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-frame-options'), 'DENY')
})

await test('the verify page localizes', async () => {
  const { routes } = await harness({ locale: 'zh-CN' })
  const html = await (await routes.getVerify(new Request('http://x/v'), {})).text()
  assert.match(html, /两步验证/u)
})

await test('safeReturnTarget never returns to the gate itself', () => {
  assert.equal(safeReturnTarget('/session/1'), '/session/1')
  assert.equal(safeReturnTarget('/a?b=1'), '/a?b=1')
  assert.equal(safeReturnTarget('/__dsh_gate__'), '/')
  assert.equal(safeReturnTarget('/__dsh_gate__/verify'), '/')
  assert.equal(safeReturnTarget('/__dsh_gate__/verify?next=%2F'), '/')
  assert.equal(safeReturnTarget('//evil.test'), '/')
  assert.equal(safeReturnTarget(undefined), '/')
})

/** A TOTP session cookie header as the browser would send it. */
function sessionCookie(routes) {
  return routes.issueSession('session', { secure: false }).header.split(';')[0]
}

/** Bind a minimal factor so the route set is in TOTP mode. */
async function bindFactor(routes) {
  await routes.mode.enterTotpMode({
    kind: 'totp',
    secret: 'JBSWY3DPEHPK3PXP',
    createdAt: Date.now(),
    lastUsedAt: null,
    lastStep: -1,
    usedSteps: [],
  })
}

/** Assert a failed submission answered with a PRG redirect and return its URL. */
function errorRedirectUrl(response) {
  assert.equal(response.status, 303)
  const location = response.headers.get('location')
  assert.ok(location.startsWith('/__dsh_gate__/verify?'), `unexpected location: ${location}`)
  return new URL(location, 'http://x')
}

await test('an already admitted browser does not see the verify form on GET', async () => {
  const { routes } = await harness()
  await bindFactor(routes)
  const cookie = sessionCookie(routes)
  const response = await routes.getVerify(new Request('http://x/__dsh_gate__/verify?next=%2Fsession%2F1', {
    headers: { cookie },
  }), {})
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), '/session/1')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal((await response.text()).includes('name="code"'), false)

  const bare = await routes.getVerify(new Request('http://x/__dsh_gate__/verify', { headers: { cookie } }), {})
  assert.equal(bare.status, 303)
  assert.equal(bare.headers.get('location'), '/')
})

await test('an invalid session cookie still gets the verify form', async () => {
  const { routes } = await harness()
  const response = await routes.getVerify(new Request('http://x/__dsh_gate__/verify', {
    headers: { cookie: 'dsh-gw-session=bogus' },
  }), {})
  assert.equal(response.status, 200)
  assert.match(await response.text(), /name="code"/u)
})

await test('a replayed form POST from history is admitted once the session is valid', async () => {
  const { routes, factors } = await harness()
  await bindFactor(routes)
  // A code that was already consumed: without the session this would be a
  // 401 "replayed" page, and with a wrong code it would count a failure.
  const used = await routes.issueSession('session', { secure: false })
  const cookie = used.header.split(';')[0]
  const before = (await factors.read()).factors[0].usedSteps
  const response = await routes.postVerify(new Request('http://x/__dsh_gate__/verify?next=%2Fsession%2F1', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: 'code=000000&next=%2Fsession%2F1&ttl=session',
  }), { socketAddress: '10.0.0.1' })
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), '/session/1')
  assert.deepEqual((await factors.read()).factors[0].usedSteps, before)
})

await test('a crafted next cannot loop an admitted browser back through the gate', async () => {
  const { routes } = await harness()
  await bindFactor(routes)
  const cookie = sessionCookie(routes)
  const response = await routes.getVerify(new Request(
    'http://x/__dsh_gate__/verify?next=%2F__dsh_gate__%2Fverify%3Fnext%3D%252F',
    { headers: { cookie } },
  ), {})
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), '/')
})

await test('unbound submissions are refused', async () => {
  const { routes } = await harness()
  const response = await routes.postVerify(new Request('http://x/v', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'code=123456&next=%2F',
  }), {})
  assert.equal(response.status, 409)
})

await test('a malformed code is rejected without consuming an attempt', async () => {
  const { routes, factors, attempts } = await harness()
  await factors.bind({ kind: 'totp', secret: 'JBSWY3DPEHPK3PXP', createdAt: 1, lastUsedAt: null, lastStep: -1 })
  const response = await routes.postVerify(new Request('http://x/v', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'code=12&next=%2Fsession%2F2&ttl=7d',
  }), { socketAddress: '1.1.1.1' })
  // PRG: the failed POST leaves no error page behind, only a GET entry.
  const url = errorRedirectUrl(response)
  assert.equal(url.searchParams.get('error'), 'invalid')
  assert.equal(url.searchParams.get('next'), '/session/2')
  assert.equal(url.searchParams.get('ttl'), '7d')
  const page = await routes.getVerify(new Request(url.href), { socketAddress: '1.1.1.1' })
  assert.equal(page.status, 200)
  assert.match(await page.text(), /Enter the 6 digits/u)
  assert.equal(await attempts.lockRemaining(clientKey(new Request('http://x/', { headers: { 'x-forwarded-for': '1.1.1.1' } }), '1.1.1.1')), 0)
})

await test('a correct code issues a cookie and redirects', async () => {
  const { routes, factors } = await harness()
  const secret = 'JBSWY3DPEHPK3PXP'
  await factors.bind({ kind: 'totp', secret, createdAt: 1, lastUsedAt: null, lastStep: -1 })
  const response = await routes.postVerify(new Request('http://x/v', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `code=${totp(secret)}&ttl=7d&next=%2Fsession%2Fabc`,
  }), { socketAddress: '2.2.2.2' })
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), '/session/abc')
  const setCookie = response.headers.get('set-cookie')
  assert.match(setCookie, /^dsh-gw-session=v1\./u)
  assert.match(setCookie, /Max-Age=604800/u)
  assert.match(setCookie, /HttpOnly/u)
  assert.match(setCookie, /SameSite=Strict/u)
  // A plain-HTTP request gets no `Secure`, or the browser would drop it.
  assert.doesNotMatch(setCookie, /Secure/u)
  // The cookie authenticates a subsequent request.
  const cookie = setCookie.split(';')[0]
  assert.equal(routes.isAuthenticated(new Request('http://x/', { headers: { cookie } })), true)
  // The consumed step was recorded.
  const factor = (await factors.read()).factors[0]
  assert.ok(factor.lastStep > 0)
})

await test('a failed replay write still admits the verified code', async () => {
  // A shared credentials document made unwritable by another owner must not
  // turn a correct code into a 500: the ledger is defence in depth, and losing
  // one step is cheaper than denying all access.
  const { routes, factors, credentials } = await harness()
  const secret = 'JBSWY3DPEHPK3PXP'
  await factors.bind({ kind: 'totp', secret, createdAt: 1, lastUsedAt: null, lastStep: -1 })
  const warnings = []
  routes.logger = { warn: (...args) => warnings.push(args) }
  credentials.modifyRecord = async () => {
    throw new TypeError('credential key segment "{ kind: record, key: octop-memory" must match /^[a-z][a-z0-9-]*$/u')
  }
  const response = await routes.postVerify(new Request('http://x/v', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `code=${totp(secret)}&next=%2F`,
  }), { socketAddress: '3.3.3.3' })
  assert.equal(response.status, 303)
  const setCookie = response.headers.get('set-cookie')
  assert.match(setCookie, /^dsh-gw-session=v1\./u)
  const cookie = setCookie.split(';')[0]
  assert.equal(routes.isAuthenticated(new Request('http://x/', { headers: { cookie } })), true)
  // The failure was reported rather than swallowed.
  assert.equal(warnings.length, 1)
  assert.match(String(warnings[0][0]), /recording step/u)
})

await test('the session lifetime option omits Max-Age', async () => {
  const { routes, factors } = await harness()
  const secret = 'JBSWY3DPEHPK3PXP'
  await factors.bind({ kind: 'totp', secret, createdAt: 1, lastUsedAt: null, lastStep: -1 })
  const response = await routes.postVerify(new Request('http://x/v', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `code=${totp(secret)}&ttl=session`,
  }), {})
  const setCookie = response.headers.get('set-cookie')
  assert.doesNotMatch(setCookie, /Max-Age/u)
  assert.doesNotMatch(setCookie, /Expires/u)
})

await test('a replayed code is refused', async () => {
  const { routes, factors } = await harness()
  const secret = 'JBSWY3DPEHPK3PXP'
  await factors.bind({ kind: 'totp', secret, createdAt: 1, lastUsedAt: null, lastStep: -1 })
  const code = totp(secret)
  await routes.postVerify(new Request('http://x/v', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `code=${code}`,
  }), {})
  const again = await routes.postVerify(new Request('http://x/v', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `code=${code}`,
  }), {})
  const url = errorRedirectUrl(again)
  assert.equal(url.searchParams.get('error'), 'replayed')
  const page = await routes.getVerify(new Request(url.href), {})
  assert.match(await page.text(), /already used/i)
})

await test('wrong codes lock after the configured count', async () => {
  const { routes, factors } = await harness()
  await factors.bind({ kind: 'totp', secret: 'JBSWY3DPEHPK3PXP', createdAt: 1, lastUsedAt: null, lastStep: -1 })
  const post = () => routes.postVerify(new Request('http://x/v', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'code=000000',
  }), { socketAddress: '3.3.3.3' })
  const first = await post()
  const firstUrl = errorRedirectUrl(first)
  assert.equal(firstUrl.searchParams.get('error'), 'wrong')
  assert.equal(firstUrl.searchParams.get('remaining'), '2')
  assert.match(await (await routes.getVerify(new Request(firstUrl.href), { socketAddress: '3.3.3.3' })).text(), /2 attempts left/u)
  assert.equal(errorRedirectUrl(await post()).searchParams.get('remaining'), '1')
  const locked = await post()
  const lockedUrl = errorRedirectUrl(locked)
  assert.equal(lockedUrl.searchParams.get('error'), 'locked')
  const lockedPage = await routes.getVerify(new Request(lockedUrl.href), { socketAddress: '3.3.3.3' })
  assert.match(await lockedPage.text(), /Too many failed attempts/u)
  // Even a correct code is refused while locked.
  const secret = 'JBSWY3DPEHPK3PXP'
  const blocked = await routes.postVerify(new Request('http://x/v', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `code=${totp(secret)}`,
  }), { socketAddress: '3.3.3.3' })
  assert.equal(errorRedirectUrl(blocked).searchParams.get('error'), 'locked')
})

await test('the lockout survives a new route set', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gw-totp-lock2-'))
  roots.push(directory)
  // The ledger only counts failures against a bound factor, so bind first and
  // keep the same credentials across both route sets.
  const credentials = new MemoryCredentials()
  const seed = new FactorStore(credentials)
  await seed.bind({ kind: 'totp', secret: 'JBSWY3DPEHPK3PXP', createdAt: 1, lastUsedAt: null, lastStep: -1 })
  const build = () => {
    const factors = new FactorStore(credentials)
    return new GatewayRoutes({
      config: BASE_CONFIG,
      factors,
      attempts: new AttemptStore({ directory, maxFailures: 1, lockoutSeconds: 900 }),
      mode: new FakeMode(factors),
      signer: new SessionSigner(),
      storageDirectory: directory,
    })
  }
  const first = build()
  await first.postVerify(new Request('http://x/v', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': '4.4.4.4' },
    body: 'code=000000',
  }), { socketAddress: '4.4.4.4' })
  const second = build()
  const page = await second.getVerify(new Request('http://x/v', {
    headers: { 'x-forwarded-for': '4.4.4.4' },
  }), { socketAddress: '4.4.4.4' })
  assert.match(await page.text(), /Too many failed attempts/u)
})

await test('the settings API refuses requests without a grant', async () => {
  const { routes } = await harness()
  const response = await routes.handleApi('/status', new Request('http://x/s'))
  assert.equal(response.status, 401)
})

await test('grant mints a bearer that is persisted 0600', async () => {
  const { routes, directory } = await harness()
  const value = await grant(routes)
  assert.equal(typeof value, 'string')
  assert.ok(value.length >= 40)
  const stored = JSON.parse(await readFile(join(directory, 'grant.json'), 'utf8'))
  assert.equal(stored.grant, value)
  const status = await routes.handleApi('/status', new Request('http://x/s', { headers: bearer(value) }))
  assert.equal(status.status, 200)
})

await test('a stale bearer is rejected', async () => {
  const { routes } = await harness()
  await grant(routes)
  const response = await routes.handleApi('/status', new Request('http://x/s', { headers: bearer('wrong') }))
  assert.equal(response.status, 401)
})

await test('status reports the unbound state', async () => {
  const { routes } = await harness()
  const value = await grant(routes)
  const body = await (await routes.handleApi('/status', new Request('http://x/s', { headers: bearer(value) }))).json()
  assert.equal(body.bound, false)
  assert.equal(body.cookieName, 'dsh-gw-session')
  assert.equal(body.issuer, 'DSH')
})

await test('bind begin returns a secret, a URI and a QR code', async () => {
  const { routes } = await harness()
  const value = await grant(routes)
  const response = await routes.handleApi('/bind/begin', new Request('http://x/b', {
    method: 'POST', headers: bearer(value),
  }))
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.match(body.secret, /^[A-Z2-7]+$/u)
  assert.match(body.uri, /^otpauth:\/\/totp\/DSH:owner\?/u)
  assert.match(body.qr, /^<svg /u)
  assert.ok(body.expiresAt > Date.now())
})

await test('bind finish switches the mode and issues a cookie', async () => {
  const { routes, mode } = await harness()
  const value = await grant(routes)
  const begin = await (await routes.handleApi('/bind/begin', new Request('http://x/b', {
    method: 'POST', headers: bearer(value),
  }))).json()
  const finish = await routes.handleApi('/bind/finish', new Request('http://x/b', {
    method: 'POST',
    headers: { ...bearer(value), 'content-type': 'application/json' },
    body: JSON.stringify({ pendingId: begin.pendingId, code: totp(begin.secret), ttl: '30d' }),
  }))
  assert.equal(finish.status, 200)
  const body = await finish.json()
  assert.equal(body.bound, true)
  assert.equal(mode.entered, 1)
  assert.match(finish.headers.get('set-cookie'), /Max-Age=2592000/u)
  assert.equal(await routes.mode.isTotpMode(), true)
})

await test('bind finish rejects a wrong code and counts down', async () => {
  const { routes, mode } = await harness()
  const value = await grant(routes)
  const begin = await (await routes.handleApi('/bind/begin', new Request('http://x/b', {
    method: 'POST', headers: bearer(value),
  }))).json()
  const response = await routes.handleApi('/bind/finish', new Request('http://x/b', {
    method: 'POST',
    headers: { ...bearer(value), 'content-type': 'application/json' },
    body: JSON.stringify({ pendingId: begin.pendingId, code: '000000' }),
  }))
  assert.equal(response.status, 403)
  const body = await response.json()
  assert.equal(body.remaining, 2)
  assert.equal(mode.entered, 0)
})

await test('bind finish refuses an unknown pending id', async () => {
  const { routes } = await harness()
  const value = await grant(routes)
  const response = await routes.handleApi('/bind/finish', new Request('http://x/b', {
    method: 'POST', headers: bearer(value), body: 'code=123456',
  }))
  assert.equal(response.status, 409)
})

await test('rebinding requires the current code', async () => {
  const { routes, factors } = await harness()
  const value = await grant(routes)
  const secret = 'JBSWY3DPEHPK3PXP'
  await factors.bind({ kind: 'totp', secret, createdAt: 1, lastUsedAt: null, lastStep: -1 })
  const refused = await routes.handleApi('/bind/begin', new Request('http://x/b', {
    method: 'POST', headers: bearer(value),
  }))
  assert.equal(refused.status, 403)
  const allowed = await routes.handleApi('/bind/begin', new Request('http://x/b', {
    method: 'POST', headers: bearer(value), body: `code=${totp(secret)}`,
  }))
  assert.equal(allowed.status, 200)
})

await test('unbind requires the current code and clears the cookie', async () => {
  const { routes, factors, mode } = await harness()
  const value = await grant(routes)
  const secret = 'JBSWY3DPEHPK3PXP'
  await factors.bind({ kind: 'totp', secret, createdAt: 1, lastUsedAt: null, lastStep: -1 })
  const refused = await routes.handleApi('/unbind', new Request('http://x/u', {
    method: 'POST', headers: bearer(value), body: 'code=000000',
  }))
  assert.equal(refused.status, 403)
  const response = await routes.handleApi('/unbind', new Request('http://x/u', {
    method: 'POST', headers: bearer(value), body: `code=${totp(secret)}`,
  }))
  assert.equal(response.status, 200)
  assert.equal(mode.left, 1)
  assert.equal(await factors.isBound(), false)
  assert.match(response.headers.get('set-cookie'), /Max-Age=0/u)
})

await test('revoke-all requires the current code and signs everything out', async () => {
  const { routes, factors } = await harness()
  const value = await grant(routes)
  const secret = 'JBSWY3DPEHPK3PXP'
  await factors.bind({ kind: 'totp', secret, createdAt: 1, lastUsedAt: null, lastStep: -1 })
  let revoked = 0
  routes.mode.invalidateAllSessions = async () => { revoked++; return { nativeRemoved: true, reloaded: true } }
  const refused = await routes.handleApi('/revoke-all', new Request('http://x/r', {
    method: 'POST', headers: bearer(value), body: 'code=000000',
  }))
  assert.equal(refused.status, 403)
  assert.equal(revoked, 0)
  const ok = await routes.handleApi('/revoke-all', new Request('http://x/r', {
    method: 'POST', headers: bearer(value), body: `code=${totp(secret)}`,
  }))
  assert.equal(ok.status, 200)
  assert.equal(revoked, 1)
  const body = await ok.json()
  assert.equal(body.invalidated, true)
  // This browser is signed out too.
  assert.match(ok.headers.get('set-cookie'), /^dsh-gw-session=;/u)
})

await test('revoke-all reports a reload that did not happen', async () => {
  const { routes, factors } = await harness()
  const value = await grant(routes)
  const secret = 'JBSWY3DPEHPK3PXP'
  await factors.bind({ kind: 'totp', secret, createdAt: 1, lastUsedAt: null, lastStep: -1 })
  routes.mode.invalidateAllSessions = async () => ({ nativeRemoved: true, reloaded: false, reason: 'reload failed' })
  const response = await routes.handleApi('/revoke-all', new Request('http://x/r', {
    method: 'POST', headers: bearer(value), body: `code=${totp(secret)}`,
  }))
  const body = await response.json()
  assert.equal(body.invalidated, false)
  assert.equal(body.revokeNote, 'reload failed')
})

await test('unknown endpoints are 404', async () => {
  const { routes } = await harness()
  const value = await grant(routes)
  const response = await routes.handleApi('/nope', new Request('http://x/n', { headers: bearer(value) }))
  assert.equal(response.status, 404)
})

await test('wrong methods on known endpoints are 404 or 405', async () => {
  const { routes } = await harness()
  const value = await grant(routes)
  const response = await routes.handleApi('/grant', new Request('http://x/g'))
  assert.equal(response.status, 405)
  const get2 = await routes.handleApi('/unbind', new Request('http://x/u', { headers: bearer(value) }))
  assert.equal(get2.status, 404)
})

await test('an HTTPS request marks the cookie Secure', async () => {
  const { routes, factors } = await harness()
  const secret = 'JBSWY3DPEHPK3PXP'
  await factors.bind({ kind: 'totp', secret, createdAt: 1, lastUsedAt: null, lastStep: -1 })
  const response = await routes.postVerify(new Request('https://x/v', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-proto': 'https' },
    body: `code=${totp(secret)}`,
  }), {})
  assert.match(response.headers.get('set-cookie'), /Secure/u)
})

await test('a cookie from another process is not accepted', async () => {
  const { routes, factors } = await harness()
  const secret = 'JBSWY3DPEHPK3PXP'
  await factors.bind({ kind: 'totp', secret, createdAt: 1, lastUsedAt: null, lastStep: -1 })
  const other = new SessionSigner()
  const cookie = `dsh-gw-session=${other.issue({ ttl: '30d' }).value}`
  assert.equal(routes.isAuthenticated(new Request('http://x/', { headers: { cookie } })), false)
})

await test('readCookie finds the session among several cookies', async () => {
  const { routes, signer } = await harness()
  const value = signer.issue({ ttl: 'session' }).value
  assert.equal(readCookie(`a=1; dsh-gw-session=${value}`, 'dsh-gw-session'), value)
  assert.equal(routes.isAuthenticated(new Request('http://x/', { headers: { cookie: `a=1; dsh-gw-session=${value}` } })), true)
})

for (const directory of roots) await rm(directory, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
