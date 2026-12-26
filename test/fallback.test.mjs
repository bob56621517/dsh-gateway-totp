/** Offline tests for the fallback decoration. Run with `node test/fallback.test.mjs`. */

import assert from 'node:assert/strict'
import {
  VERIFY_PATH,
  installFallbackDecoration,
  isAssetPath,
  isPageMethod,
  verificationRedirect,
} from '../lib/host/fallback.js'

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

/** A stand-in webserver exposing only the seat. */
function seat(resource) {
  return { fallback: resource === undefined ? undefined : { resource } }
}

const OK = (body = 'app') => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } })

await test('assets are recognised by extension', () => {
  assert.equal(isAssetPath('/plugins/a/client.js'), true)
  assert.equal(isAssetPath('/assets/x.css'), true)
  assert.equal(isAssetPath('/favicon.ico'), true)
  assert.equal(isAssetPath('/x/logo.svg'), true)
  assert.equal(isAssetPath('/'), false)
  assert.equal(isAssetPath('/session/abc'), false)
  assert.equal(isAssetPath('/.well-known'), false)
  assert.equal(isAssetPath(''), false)
})

await test('only GET and HEAD carry page navigation', () => {
  assert.equal(isPageMethod('GET'), true)
  assert.equal(isPageMethod('HEAD'), true)
  assert.equal(isPageMethod('POST'), false)
  assert.equal(isPageMethod('OPTIONS'), false)
})

await test('the redirect carries next and no cache', () => {
  const response = verificationRedirect({ pathname: '/session/abc', search: '?x=1' })
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const location = response.headers.get('location')
  assert.ok(location.startsWith(`${VERIFY_PATH}?`))
  assert.equal(new URLSearchParams(location.split('?')[1]).get('next'), '/session/abc?x=1')
})

await test('a cross-site page request gets the same-origin bridge page', async () => {
  const response = verificationRedirect({ pathname: '/', search: '', crossSite: true })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /text\/html/u)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const html = await response.text()
  assert.match(html, /http-equiv="refresh" content="0; url=\/__dsh_gate__\/verify\?next=%2F"/u)
  assert.doesNotMatch(html, /<script/iu)
})

await test('an unbound mode delegates the page to DSH', async () => {
  const calls = []
  const svc = seat((request, peer) => { calls.push(peer); return OK('native') })
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(false),
    sessionOf: () => Promise.resolve(undefined),
  })
  const response = await svc.fallback.resource(new Request('http://x/'), undefined)
  assert.equal(await response.text(), 'native')
  assert.deepEqual(calls, [undefined])
  decoration.dispose()
})

await test('a bound, unauthenticated page request is redirected', async () => {
  const svc = seat(() => OK('native'))
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(true),
    sessionOf: () => Promise.resolve(undefined),
  })
  const response = await svc.fallback.resource(new Request('http://x/session/abc'), undefined)
  assert.equal(response.status, 302)
  assert.match(response.headers.get('location'), /next=%2Fsession%2Fabc/u)
  decoration.dispose()
})

await test('a bound, unauthenticated cross-site page request gets the bridge page', async () => {
  const svc = seat(() => OK('native'))
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(true),
    sessionOf: () => Promise.resolve(undefined),
  })
  const response = await svc.fallback.resource(new Request('http://x/', {
    headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' },
  }), undefined)
  assert.equal(response.status, 200)
  assert.match(await response.text(), /http-equiv="refresh"/u)
  decoration.dispose()
})

await test('a bound, authenticated request reaches DSH as an admitted peer', async () => {
  // `frontend-static` runs DSH's own authentication for index requests, which
  // rejects a TOTP session. An admitted session must therefore arrive with a
  // non-empty Peer, the shape an in-process read uses.
  const seen = []
  const svc = seat((request, peer) => { seen.push(peer); return OK('native') })
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(true),
    sessionOf: () => Promise.resolve({ exp: Math.floor(Date.now() / 1000) + 3600 }),
  })
  const response = await svc.fallback.resource(new Request('http://x/'), undefined)
  assert.equal(await response.text(), 'native')
  assert.equal(seen.length, 1)
  assert.notEqual(seen[0], undefined)
  decoration.dispose()
})

await test('a rejected request never reaches the resource', async () => {
  let calls = 0
  const svc = seat(() => { calls++; return OK('native') })
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(true),
    sessionOf: () => Promise.resolve(undefined),
  })
  const response = await svc.fallback.resource(new Request('http://x/'), undefined)
  assert.equal(response.status, 302)
  assert.equal(calls, 0)
  decoration.dispose()
})

await test('assets stay public while bound', async () => {
  const svc = seat(() => OK('bundle'))
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(true),
    sessionOf: () => Promise.resolve(undefined),
  })
  const response = await svc.fallback.resource(new Request('http://x/plugins/a/client.js'), undefined)
  assert.equal(response.status, 200)
  decoration.dispose()
})

await test('gate paths are never intercepted', async () => {
  const svc = seat(() => OK('gate'))
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(true),
    sessionOf: () => Promise.resolve(undefined),
  })
  for (const path of ['/__dsh_gate__/verify', '/api/x', '/api']) {
    const response = await svc.fallback.resource(new Request(`http://x${path}`), undefined)
    assert.equal(response.status, 200, path)
  }
  decoration.dispose()
})

await test('in-process reads bypass the gate', async () => {
  const svc = seat(() => OK('peer-read'))
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(true),
    sessionOf: () => Promise.resolve(undefined),
  })
  const response = await svc.fallback.resource(new Request('http://x/'), { id: 'peer' })
  assert.equal(await response.text(), 'peer-read')
  decoration.dispose()
})

await test('a failing mode read fails closed', async () => {
  const svc = seat(() => OK('native'))
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.reject(new Error('boom')),
    sessionOf: () => Promise.resolve(undefined),
  })
  const response = await svc.fallback.resource(new Request('http://x/'), undefined)
  assert.equal(response.status, 302)
  decoration.dispose()
})

await test('a failing auth read fails closed', async () => {
  const svc = seat(() => OK('native'))
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(true),
    sessionOf: () => Promise.reject(new Error('boom')),
  })
  const response = await svc.fallback.resource(new Request('http://x/'), undefined)
  assert.equal(response.status, 302)
  decoration.dispose()
})

await test('dispose restores the previous seat', async () => {
  const original = { resource: () => OK('native') }
  const svc = { fallback: original }
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(false),
    sessionOf: () => Promise.resolve(undefined),
  })
  assert.notEqual(svc.fallback, original)
  decoration.dispose()
  assert.equal(svc.fallback, original)
})

await test('dispose leaves a newer owner alone', async () => {
  const svc = seat(() => OK('native'))
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(false),
    sessionOf: () => Promise.resolve(undefined),
  })
  const newer = { resource: () => OK('newer') }
  svc.fallback = newer
  decoration.dispose()
  assert.equal(svc.fallback, newer)
})

await test('an empty seat at activation still adopts the later occupant', async () => {
  // `frontend-static` may register after this plugin: the wrapper must pick
  // the live seat up per request instead of answering 503 forever.
  const svc = seat(undefined)
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(false),
    sessionOf: () => Promise.resolve(undefined),
  })
  svc.fallback = { resource: () => OK('late-occupant') }
  const response = await svc.fallback.resource(new Request('http://x/'), undefined)
  assert.equal(await response.text(), 'late-occupant')
  decoration.dispose()
})

await test('an empty seat with no later occupant answers 503', async () => {
  const svc = seat(undefined)
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(false),
    sessionOf: () => Promise.resolve(undefined),
  })
  const response = await svc.fallback.resource(new Request('http://x/'), undefined)
  assert.equal(response.status, 503)
  decoration.dispose()
})

await test('a handler-shaped seat is not adopted but the gate still applies', async () => {
  const handler = () => {}
  const svc = { fallback: handler }
  const decoration = installFallbackDecoration({
    webServer: svc,
    isTotpMode: () => Promise.resolve(true),
    sessionOf: () => Promise.resolve(undefined),
  })
  // No resource to delegate to, so an authenticated-mode page request still
  // redirects rather than falling back to a handler this wrapper cannot call.
  const redirect = await svc.fallback.resource(new Request('http://x/session/1'), undefined)
  assert.equal(redirect.status, 302)
  decoration.dispose()
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
