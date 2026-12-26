/** Offline tests for cross-Cordis context helpers. Run with `node test/context.test.mjs`. */

import assert from 'node:assert/strict'
import { connectionAuthentication, rootContext } from '../lib/host/context.js'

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

const ROOT = Symbol.for('cordis.root')

await test('a Cordis 4.2 context resolves its root through the root symbol', () => {
  /** @type {Record<symbol, unknown>} */
  const root = {}
  root[ROOT] = root
  const ctx = { [ROOT]: root }
  assert.equal(rootContext(ctx), root)
})

await test('a Cordis 4.1 context resolves its root through the own property', () => {
  const root = {}
  const ctx = { root }
  assert.equal(rootContext(ctx), root)
})

await test('a context from neither line is rejected loudly', () => {
  assert.throws(() => rootContext({}), /cannot resolve the root context/u)
})

/** A context whose `get` behaves like Cordis: absent services read as undefined. */
function ctxWith(services) {
  return {
    get(name, strict) {
      assert.equal(strict, false, 'the optional service must be read non-strictly')
      return services[name]
    },
  }
}

await test('on DSH 0.4 the colon-spelled associated key is read', () => {
  const registry = { register: () => () => {} }
  assert.equal(connectionAuthentication(ctxWith({ 'connection:authentication': registry })), registry)
})

await test('on DSH 0.3 the dotted associated key is read when the colon key is absent', () => {
  const registry = { register: () => () => {} }
  assert.equal(connectionAuthentication(ctxWith({ 'connection.authentication': registry })), registry)
})

await test('the colon key wins when a runtime exposes both spellings', () => {
  const colon = { register: () => () => {} }
  const dotted = { register: () => () => {} }
  assert.equal(connectionAuthentication(ctxWith({
    'connection:authentication': colon,
    'connection.authentication': dotted,
  })), colon)
})

await test('on DSH 0.2 a missing registry reads as undefined instead of throwing', () => {
  assert.equal(connectionAuthentication(ctxWith({})), undefined)
  assert.equal(connectionAuthentication({}), undefined)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
