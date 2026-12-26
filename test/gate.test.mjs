/** Offline tests for the pre-routing gate. Run with `node test/gate.test.mjs`. */

import assert from 'node:assert/strict'
import { crossSiteBridgePage, installGate, isCrossSiteNavigation, isOwnPath, shouldGate } from '../lib/host/gate.js'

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

await test('only a cross-site document GET gets the same-origin bridge', () => {
  assert.equal(isCrossSiteNavigation({ method: 'GET', headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' } }), true)
  assert.equal(isCrossSiteNavigation({ method: 'GET', headers: { 'sec-fetch-site': 'cross-site' } }), true)
  assert.equal(isCrossSiteNavigation({ method: 'GET', headers: { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'document' } }), false)
  assert.equal(isCrossSiteNavigation({ method: 'GET', headers: { 'sec-fetch-site': 'none', 'sec-fetch-dest': 'document' } }), false)
  assert.equal(isCrossSiteNavigation({ method: 'GET', headers: {} }), false)
  assert.equal(isCrossSiteNavigation({ method: 'POST', headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' } }), false)
  assert.equal(isCrossSiteNavigation({ method: 'GET', headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'empty' } }), false)
})

await test('the bridge page escapes its target and uses no script', () => {
  const page = crossSiteBridgePage('/v?next=%2F&x=1')
  assert.match(page, /http-equiv="refresh" content="0; url=\/v\?next=%2F&amp;x=1"/u)
  assert.match(page, /href="\/v\?next=%2F&amp;x=1"/u)
  assert.doesNotMatch(page, /<script/iu)
})

/** Mount the gate over a fake context and return its middleware. */
function mountGate(overrides = {}) {
  let middleware
  const ctx = {
    on(event, listener) {
      assert.equal(event, 'webserver/request')
      middleware = listener
      return () => {}
    },
  }
  installGate({
    ctx,
    hasSession: overrides.hasSession ?? (() => false),
    isTotpMode: overrides.isTotpMode ?? (() => true),
    mount: overrides.mount ?? '',
  })
  return middleware
}

/** Run the middleware against a minimal request/response pair. */
function callGate(middleware, req) {
  let status
  let headers
  let body = ''
  let nextCalled = false
  middleware({ method: 'GET', url: '/', headers: {}, ...req }, {
    writeHead(code, values) { status = code; headers = values },
    end(chunk) { body = chunk ?? '' },
  }, () => { nextCalled = true })
  return { status, headers, body, nextCalled }
}

await test('a direct open is redirected to the verification form', () => {
  const result = callGate(mountGate(), { headers: { host: 'dsh.test:3400' } })
  assert.equal(result.status, 302)
  assert.equal(result.headers.location, '/__dsh_gate__/verify?next=%2F')
})

await test('a cross-site open gets the bridge page so the verify entry is same-origin', () => {
  const result = callGate(mountGate(), {
    headers: { host: 'dsh.test:3400', 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' },
  })
  assert.equal(result.status, 200)
  assert.match(result.headers['content-type'], /text\/html/u)
  assert.equal(result.headers['cache-control'], 'no-store')
  assert.match(result.body, /http-equiv="refresh" content="0; url=\/__dsh_gate__\/verify\?next=%2F"/u)
})

await test('the gate passes requests through when TOTP mode is off', () => {
  const result = callGate(mountGate({ isTotpMode: () => false }), { headers: { host: 'dsh.test:3400' } })
  assert.equal(result.nextCalled, true)
  assert.equal(result.status, undefined)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
