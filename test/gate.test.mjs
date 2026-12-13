/** Offline tests for the pre-routing gate. Run with `node test/gate.test.mjs`. */

import assert from 'node:assert/strict'
import { isOwnPath, shouldGate } from '../lib/host/gate.js'

let passed = 0
let failed = 0

/**
 * @param {string} name - test label.
 * @param {() => Promise<void>|void} body - the assertions.
 */
async function test(name, body) {
  try {
    await body()
    passed++
    console.log(`PASS ${name}`)
  } catch (error) {
    failed++
    console.log(`FAIL ${name}\n     ${error instanceof Error ? error.message : String(error)}`)
  }
}

await test('a page navigation without a session is gated in TOTP mode', () => {
  assert.equal(shouldGate({ pathname: '/', method: 'GET', totpMode: true, hasSession: false }), true)
  assert.equal(shouldGate({ pathname: '/session/1', method: 'GET', totpMode: true, hasSession: false }), true)
  assert.equal(shouldGate({ pathname: '/', method: 'HEAD', totpMode: true, hasSession: false }), true)
})

await test('nothing is gated outside TOTP mode', () => {
  assert.equal(shouldGate({ pathname: '/', method: 'GET', totpMode: false, hasSession: false }), false)
})

await test('a browser with a session is never gated', () => {
  assert.equal(shouldGate({ pathname: '/', method: 'GET', totpMode: true, hasSession: true }), false)
})

await test('assets are left to DSH, because the page cannot render without them', () => {
  for (const pathname of ['/assets/index-abc.js', '/assets/index-abc.css', '/favicon.svg', '/icon.png']) {
    assert.equal(shouldGate({ pathname, method: 'GET', totpMode: true, hasSession: false }), false, pathname)
  }
})

await test('the gate never answers its own routes', () => {
  for (const pathname of ['/__dsh_gate__', '/__dsh_gate__/verify', '/gwapi/gateway-totp/grant', '/api/session']) {
    assert.equal(isOwnPath(pathname), true, pathname)
    assert.equal(shouldGate({ pathname, method: 'GET', totpMode: true, hasSession: false }), false, pathname)
  }
})

await test('commands that are not page navigations are left alone', () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    assert.equal(shouldGate({ pathname: '/', method, totpMode: true, hasSession: false }), false, method)
  }
})

await test('a path that merely starts with an owned prefix is not owned', () => {
  // `/apix` must not be mistaken for `/api`.
  assert.equal(isOwnPath('/apix/session'), false)
  assert.equal(shouldGate({ pathname: '/apix/session', method: 'GET', totpMode: true, hasSession: false }), true)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
