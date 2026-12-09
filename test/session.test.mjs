/** Offline unit tests for the session cookie module. Run with `node test/session.test.mjs`. */

import assert from 'node:assert/strict'
import {
  SESSION_TTL_SECONDS,
  SessionSigner,
  TTL_OPTIONS,
  clearCookie,
  coerceTtl,
  isTtlOption,
  readCookie,
  serializeCookie,
  ttlSeconds,
} from '../lib/host/session.js'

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
    console.log(`FAIL ${name}\n     ${error instanceof Error ? error.message : String(error)}`)
  }
}

const NOW = 1_800_000_000_000

test('four lifetime options', () => {
  assert.deepEqual([...TTL_OPTIONS], ['session', '1d', '7d', '30d'])
  assert.equal(isTtlOption('7d'), true)
  assert.equal(isTtlOption('2d'), false)
  assert.equal(isTtlOption(undefined), false)
})

test('coerceTtl falls back', () => {
  assert.equal(coerceTtl('7d'), '7d')
  assert.equal(coerceTtl('bogus'), 'session')
  assert.equal(coerceTtl('bogus', '1d'), '1d')
  assert.equal(coerceTtl(undefined, 'also-bogus'), 'session')
})

test('ttlSeconds matches the table', () => {
  assert.equal(ttlSeconds('session'), SESSION_TTL_SECONDS)
  assert.equal(ttlSeconds('1d'), 86_400)
  assert.equal(ttlSeconds('7d'), 604_800)
  assert.equal(ttlSeconds('30d'), 2_592_000)
})

test('issue then verify round-trips for every option', () => {
  const signer = new SessionSigner()
  for (const ttl of TTL_OPTIONS) {
    const { value, payload } = signer.issue({ ttl, now: NOW })
    assert.equal(payload.ttl, ttl)
    const verified = signer.verify(value, NOW)
    assert.ok(verified, `verify failed for ${ttl}`)
    assert.equal(verified.ttl, ttl)
    assert.equal(verified.epoch, signer.epoch)
  }
})

test('cookie value has the documented shape', () => {
  const signer = new SessionSigner()
  const { value } = signer.issue({ ttl: 'session', now: NOW })
  const parts = value.split('.')
  assert.equal(parts.length, 3)
  assert.equal(parts[0], 'v1')
  assert.match(parts[1], /^[A-Za-z0-9_-]+$/u)
  assert.match(parts[2], /^[A-Za-z0-9_-]+$/u)
})

test('expiry follows the option', () => {
  const signer = new SessionSigner()
  const session = signer.issue({ ttl: 'session', now: NOW }).payload
  assert.equal(session.exp - session.iat, SESSION_TTL_SECONDS)
  const oneDay = signer.issue({ ttl: '1d', now: NOW }).payload
  assert.equal(oneDay.exp - oneDay.iat, 86_400)
})

test('a cookie expires at its bound', () => {
  const signer = new SessionSigner()
  const { value } = signer.issue({ ttl: '1d', now: NOW })
  assert.ok(signer.verify(value, NOW + 86_399_000))
  assert.equal(signer.verify(value, NOW + 86_400_000), null)
})

test('a tampered payload fails the signature', () => {
  const signer = new SessionSigner()
  const { value } = signer.issue({ ttl: '1d', now: NOW })
  const [version, body, signature] = value.split('.')
  const payload = JSON.parse(Buffer.from(body.replaceAll('-', '+').replaceAll('_', '/'), 'base64').toString('utf8'))
  payload.exp += 10 ** 7
  const forgedBody = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
  assert.equal(signer.verify(`${version}.${forgedBody}.${signature}`, NOW), null)
})

test('a tampered signature fails', () => {
  const signer = new SessionSigner()
  const { value } = signer.issue({ ttl: '7d', now: NOW })
  const [version, body, signature] = value.split('.')
  const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1)
  assert.equal(signer.verify(`${version}.${body}.${flipped}`, NOW), null)
})

test('another process key rejects the cookie', () => {
  const first = new SessionSigner()
  const second = new SessionSigner()
  const { value } = first.issue({ ttl: '30d', now: NOW })
  assert.equal(second.verify(value, NOW), null)
})

test('another epoch rejects the cookie even with the same key', () => {
  const key = Buffer.alloc(32, 7)
  const first = new SessionSigner({ key, epoch: 'epoch-a' })
  const second = new SessionSigner({ key, epoch: 'epoch-b' })
  const { value } = first.issue({ ttl: '30d', now: NOW })
  assert.equal(second.verify(value, NOW), null)
  assert.ok(first.verify(value, NOW))
})

test('garbage values are rejected quietly', () => {
  const signer = new SessionSigner()
  for (const value of ['', 'x', 'v1', 'v1.a', 'v1..', 'v1.a.b', 'v2.a.b', 'not-a-cookie', 'v1.%%%.###']) {
    assert.equal(signer.verify(value, NOW), null, `expected null for ${JSON.stringify(value)}`)
  }
  assert.equal(signer.verify(undefined, NOW), null)
  assert.equal(signer.verify(null, NOW), null)
})

test('a future-dated cookie is rejected', () => {
  const signer = new SessionSigner()
  const { value } = signer.issue({ ttl: '1d', now: NOW })
  assert.equal(signer.verify(value, NOW - 5_000), null)
})

test('serializeCookie marks Secure and HttpOnly', () => {
  const header = serializeCookie({
    name: 'dsh-gw-session', value: 'v1.a.b', ttl: '1d', expiresAt: 1_800_086_400, maxAgeSeconds: 86_400, secure: true,
  })
  assert.match(header, /^dsh-gw-session=v1\.a\.b;/u)
  assert.match(header, /Path=\//u)
  assert.match(header, /HttpOnly/u)
  assert.match(header, /SameSite=Strict/u)
  assert.match(header, /Max-Age=86400/u)
  assert.match(header, /Expires=/u)
  assert.match(header, /Secure/u)
})

test('serializeCookie omits Secure when configured off', () => {
  const header = serializeCookie({ name: 'c', value: 'v', ttl: 'session', secure: false })
  assert.doesNotMatch(header, /Secure/u)
})

test('a session cookie carries no Max-Age or Expires', () => {
  const header = serializeCookie({
    name: 'c', value: 'v', ttl: 'session', expiresAt: 1_800_000_000, maxAgeSeconds: 43_200, secure: true,
  })
  assert.doesNotMatch(header, /Max-Age/u)
  assert.doesNotMatch(header, /Expires/u)
})

test('clearCookie expires immediately', () => {
  const header = clearCookie('dsh-gw-session')
  assert.match(header, /^dsh-gw-session=;/u)
  assert.match(header, /Max-Age=0/u)
  assert.match(header, /Expires=Thu, 01 Jan 1970/u)
})

test('readCookie extracts one value among many', () => {
  const header = 'a=1; dsh-gw-session=v1.abc.def; b=2'
  assert.equal(readCookie(header, 'dsh-gw-session'), 'v1.abc.def')
  assert.equal(readCookie(header, 'missing'), undefined)
  assert.equal(readCookie(undefined, 'dsh-gw-session'), undefined)
  assert.equal(readCookie('malformed', 'x'), undefined)
})

test('readCookie keeps values containing equals signs', () => {
  assert.equal(readCookie('token=a=b=c; x=1', 'token'), 'a=b=c')
})

test('epochs differ between instances', () => {
  assert.notEqual(new SessionSigner().epoch, new SessionSigner().epoch)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1