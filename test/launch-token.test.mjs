/** Offline tests for the opt-in launch-token invalidation. Run with `node test/launch-token.test.mjs`. */

import assert from 'node:assert/strict'
import {
  browserAuthOf,
  canInvalidateLaunchToken,
  invalidateLaunchToken,
} from '../lib/host/launch-token.js'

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

/** A root exposing a fake Connection. */
function rootWith(auth) {
  return { get: name => (name === 'connection' ? { browserAuth: auth } : undefined) }
}

test('the auth instance is found through the Connection service', () => {
  const auth = { launchToken: 'abc', secret: Buffer.alloc(32), maxAgeMilliseconds: 1 }
  assert.equal(browserAuthOf(rootWith(auth)), auth)
})

test('a missing Connection or field reads as unavailable', () => {
  assert.equal(browserAuthOf({ get: () => undefined }), undefined)
  assert.equal(browserAuthOf({ get: () => ({}) }), undefined)
  assert.equal(browserAuthOf({ get: () => { throw new Error('x') } }), undefined)
  assert.equal(canInvalidateLaunchToken({ get: () => undefined }), false)
  assert.equal(canInvalidateLaunchToken(rootWith({})), false)
})

test('a present token field is reported as invalidatable', () => {
  assert.equal(canInvalidateLaunchToken(rootWith({ launchToken: 'abc' })), true)
})

test('invalidating replaces the token', () => {
  const auth = { launchToken: 'original-token' }
  const outcome = invalidateLaunchToken(rootWith(auth))
  assert.equal(outcome.invalidated, true)
  assert.notEqual(auth.launchToken, 'original-token')
  // Same shape the Host generates: unpadded base64url of 32 bytes.
  assert.match(auth.launchToken, /^[A-Za-z0-9_-]{43}$/u)
})

test('two invalidations produce different tokens', () => {
  const auth = { launchToken: 'original' }
  invalidateLaunchToken(rootWith(auth))
  const first = auth.launchToken
  invalidateLaunchToken(rootWith(auth))
  assert.notEqual(auth.launchToken, first)
})

test('a missing field is reported rather than silently skipped', () => {
  const outcome = invalidateLaunchToken(rootWith({}))
  assert.equal(outcome.invalidated, false)
  assert.equal(outcome.reason, 'token-field-missing')
})

test('an absent Connection is reported', () => {
  const outcome = invalidateLaunchToken({ get: () => undefined })
  assert.equal(outcome.invalidated, false)
  assert.equal(outcome.reason, 'connection-unavailable')
})

test('a read-only field is reported, not thrown', () => {
  const auth = {}
  Object.defineProperty(auth, 'launchToken', { value: 'fixed', writable: false, configurable: false })
  const outcome = invalidateLaunchToken(rootWith(auth))
  assert.equal(outcome.invalidated, false)
  assert.equal(typeof outcome.reason, 'string')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1