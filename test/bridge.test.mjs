/**
 * Offline tests for the DSH cookie bridge.
 *
 * The critical property is byte compatibility: the minted cookie must equal
 * what `BrowserAuth` itself would produce, because DSH verifies it with its own
 * code and this plugin may not change that code.
 * Run with `node test/bridge.test.mjs`.
 */

import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import {
  audienceFor,
  hasNativeSession,
  mintNativeCookie,
  nativeCookieName,
  nativeSigningState,
  serializeNativeCookie,
  withNativeCookie,
} from '../lib/host/bridge.js'

let passed = 0
let failed = 0

/**
 * @param {string} name - test label.
 * @param {() => void} body - the assertions.
 */
function test(name, body) {
  try {
    body()
    passed++
    console.log(`PASS ${name}`)
  } catch (error) {
    failed++
    console.log(`FAIL ${name}\n     ${error instanceof Error ? error.stack : String(error)}`)
  }
}

const SECRET = Buffer.alloc(32, 0x2a)
const DAY = 24 * 60 * 60 * 1000

/** A stand-in for `HostConnectionService`. */
function fakeConnection({ secret = SECRET, maxAgeMilliseconds = 30 * DAY, accepts = false } = {}) {
  return {
    browserAuth: { secret, maxAgeMilliseconds },
    requestRejection: () => (accepts ? undefined : 401),
  }
}

/** A root whose `connection` is the given double. */
function fakeRoot(connection) {
  return { get: name => (name === 'connection' ? connection : undefined) }
}

/**
 * The exact encoding `BrowserAuth.encodeCookie` performs, written out here so
 * the test does not import DSH internals: that is precisely what the minted
 * value has to match.
 * @param {object} payload - the cookie payload.
 * @param {Buffer} secret - signing key.
 * @returns {string} the cookie value.
 */
function referenceCookieValue(payload, secret) {
  const encode = buffer => buffer.toString('base64')
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
  const body = encode(Buffer.from(JSON.stringify(payload), 'utf8'))
  return `v1.${body}.${encode(createHmac('sha256', secret).update(body).digest())}`
}

test('the cookie name matches the Host derivation', () => {
  const authority = 'dsh.example.com'
  const expected = `dsh-auth-${createHash('sha256').update(authority).digest('base64')
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')}`
  assert.equal(nativeCookieName(authority), expected)
})

test('minted cookies are byte-identical to BrowserAuth output', () => {
  const now = 1_800_000_000_000
  const lifetime = 7 * DAY
  const minted = mintNativeCookie({
    secret: SECRET, audience: '10.0.0.1:3080', lifetimeMilliseconds: lifetime, now,
  })
  const expected = referenceCookieValue({
    version: 1,
    authority: '10.0.0.1:3080',
    issuedAt: now,
    expiresAt: now + lifetime,
  }, SECRET)
  assert.equal(minted.value, expected)
  assert.equal(minted.expiresAt, now + lifetime)
})

test('the minted payload carries exactly the Connection fields', () => {
  const now = 1_800_000_000_000
  const minted = mintNativeCookie({
    secret: SECRET, audience: 'a.example', lifetimeMilliseconds: DAY, now,
  })
  const body = minted.value.split('.')[1]
  const payload = JSON.parse(Buffer.from(body.replaceAll('-', '+').replaceAll('_', '/'), 'base64').toString('utf8'))
  assert.deepEqual(Object.keys(payload).sort(), ['authority', 'expiresAt', 'issuedAt', 'version'])
  assert.equal(payload.version, 1)
  assert.equal(payload.authority, 'a.example')
})

test('a different key yields a different signature', () => {
  const now = 1_800_000_000_000
  const a = mintNativeCookie({ secret: SECRET, audience: 'x', lifetimeMilliseconds: DAY, now })
  const b = mintNativeCookie({ secret: Buffer.alloc(32, 9), audience: 'x', lifetimeMilliseconds: DAY, now })
  assert.notEqual(a.value.split('.')[2], b.value.split('.')[2])
})

test('the audience binds the request authority', () => {
  assert.equal(audienceFor('h:1'), 'h:1')
  assert.equal(audienceFor('dsh.sxyz.top'), 'dsh.sxyz.top')
})

test('signing state is read from the Connection service', () => {
  const state = nativeSigningState(fakeRoot(fakeConnection()))
  assert.ok(state)
  assert.equal(state.maxAgeMilliseconds, 30 * DAY)
  assert.equal(state.secret.byteLength, 32)
})

test('unusable signing state reads as absent rather than throwing', () => {
  assert.equal(nativeSigningState(fakeRoot(undefined)), undefined)
  assert.equal(nativeSigningState(fakeRoot({})), undefined)
  assert.equal(nativeSigningState(fakeRoot({ browserAuth: { secret: 'not-a-buffer', maxAgeMilliseconds: DAY } })), undefined)
  assert.equal(nativeSigningState(fakeRoot({ browserAuth: { secret: SECRET, maxAgeMilliseconds: -1 } })), undefined)
  const throwing = { get: () => { throw new Error('no loader') } }
  assert.equal(nativeSigningState(throwing), undefined)
})

test('a session DSH already accepts is not re-minted', () => {
  assert.equal(hasNativeSession({ connection: fakeConnection({ accepts: true }), headers: new Headers() }), true)
  assert.equal(hasNativeSession({ connection: fakeConnection({ accepts: false }), headers: new Headers() }), false)
  assert.equal(hasNativeSession({
    connection: { requestRejection: () => { throw new Error('boom') } }, headers: new Headers(),
  }), false)
})

test('serialized cookies match the Host attributes', () => {
  const header = serializeNativeCookie({
    name: 'n', value: 'v', expiresAt: 1_800_000_086_400, lifetimeMilliseconds: DAY, secure: true,
  })
  assert.match(header, /^n=v; Max-Age=86400; Path=\/; Expires=/u)
  assert.match(header, /HttpOnly; SameSite=Strict; Secure$/u)
  assert.doesNotMatch(serializeNativeCookie({ name: 'n', value: 'v', expiresAt: 0, lifetimeMilliseconds: DAY, secure: false }), /Secure/u)
})

test('a page response gains the cookie for an admitted session', () => {
  const connection = fakeConnection()
  const request = new Request('http://h/', { headers: { host: 'h' } })
  const response = withNativeCookie({
    root: fakeRoot(connection), connection, request,
    response: new Response('<html></html>', { headers: { 'content-type': 'text/html' } }),
    sessionRemainingMs: 3 * DAY,
  })
  const cookies = response.headers.getSetCookie()
  assert.equal(cookies.length, 1)
  assert.match(cookies[0], /^dsh-auth-/u)
  assert.equal(response.headers.get('cache-control'), 'no-store')
})

test('the minted lifetime is capped by the TOTP session', () => {
  const connection = fakeConnection()
  const request = new Request('http://h/', { headers: { host: 'h' } })
  const response = withNativeCookie({
    root: fakeRoot(connection), connection, request,
    response: new Response('x'), sessionRemainingMs: 60_000,
  })
  // Max-Age reflects the session bound, not DSH's 30 days.
  assert.match(response.headers.getSetCookie()[0], /Max-Age=59|Max-Age=60/u)
})

test('DSH\'s own shorter lifetime still wins', () => {
  const connection = fakeConnection({ maxAgeMilliseconds: 1000 })
  const request = new Request('http://h/', { headers: { host: 'h' } })
  const response = withNativeCookie({
    root: fakeRoot(connection), connection, request,
    response: new Response('x'), sessionRemainingMs: 30 * DAY,
  })
  assert.match(response.headers.getSetCookie()[0], /Max-Age=1/u)
})

test('no cookie is minted without usable inputs', () => {
  const connection = fakeConnection()
  const request = new Request('http://h/', { headers: { host: 'h' } })
  const cases = [
    { root: fakeRoot(undefined), sessionRemainingMs: DAY },
    { root: fakeRoot(connection), sessionRemainingMs: 0 },
    { root: fakeRoot(connection), sessionRemainingMs: Number.NaN },
  ]
  for (const extra of cases) {
    const response = withNativeCookie({ root: extra.root, connection, request, response: new Response('x'), sessionRemainingMs: extra.sessionRemainingMs })
    assert.equal(response.headers.getSetCookie().length, 0)
  }
  const noHost = withNativeCookie({
    root: fakeRoot(connection), connection, request: new Request('http://h/'),
    response: new Response('x'), sessionRemainingMs: DAY,
  })
  assert.equal(noHost.headers.getSetCookie().length, 0)
})

test('a response that already sets cookies is left alone', () => {
  const connection = fakeConnection()
  const request = new Request('http://h/', { headers: { host: 'h' } })
  const original = new Response('x', { headers: { 'set-cookie': 'other=1' } })
  const response = withNativeCookie({
    root: fakeRoot(connection), connection, request, response: original, sessionRemainingMs: DAY,
  })
  assert.equal(response, original)
})

test('a request DSH already admits gains no extra cookie', () => {
  const connection = fakeConnection({ accepts: true })
  const request = new Request('http://h/', { headers: { host: 'h' } })
  const response = withNativeCookie({
    root: fakeRoot(connection), connection, request, response: new Response('x'), sessionRemainingMs: DAY,
  })
  assert.equal(response.headers.getSetCookie().length, 0)
})

test('the guarded path leaves the body readable', async () => {
  const connection = fakeConnection()
  const request = new Request('http://h/', { headers: { host: 'h' } })
  const response = withNativeCookie({
    root: fakeRoot(connection), connection, request,
    response: new Response('<p>hi</p>'), sessionRemainingMs: DAY,
  })
  assert.equal(await response.text(), '<p>hi</p>')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1