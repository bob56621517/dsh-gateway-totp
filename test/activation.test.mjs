/**
 * Offline tests for mounting the plugin without the Cordis timer service.
 *
 * DSH 0.4 moved the timer service to `std:timer`, while 0.2/0.3 provide
 * `timer`; Cordis `inject` only waits for required services, so no single key
 * works on every supported line. The seat watchdog therefore uses a plain
 * Node interval. These tests fail if a service dependency or timer helper is
 * reintroduced, because the stand-in context below offers none.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, inject } from '../index.js'
import { API_PREFIX, VERIFY_PATH } from '../lib/host/routes.js'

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

/**
 * A minimal Cordis-like context with no timer service.
 * @param {object} [options] - fake installation options.
 * @param {boolean} [options.legacyRoot] - use the Cordis 4.1 `ctx.root` slot.
 * @param {boolean} [options.connectionAuth] - provide the Connection registry.
 * @returns {object} the fake root context plus recorded calls.
 */
function fakeRoot({ legacyRoot = false, connectionAuth = true } = {}) {
  const routes = []
  const listeners = []
  const providers = []
  const disposers = []
  const root = {
    baseDir: mkdtempSync(join(tmpdir(), 'gateway-totp-activation-')),
    logger: { warn() {}, debug() {}, info() {} },
    credentials: {
      readRecord: async () => undefined,
      modifyRecord: async () => {},
      deleteRecord: async () => {},
    },
    webServer: {
      fallback: undefined,
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
    connection: { browserPeer: undefined },
    get(key) {
      if (!connectionAuth) return false
      if (key !== 'connection:authentication') return false
      return {
        register(provider) {
          providers.push(provider)
          return () => {}
        },
      }
    },
    on(name, listener) {
      listeners.push({ name, listener })
      return () => {}
    },
    inject(_deps, callback) {
      callback(root)
    },
    effect(run) {
      const dispose = run()
      disposers.push(dispose)
      return typeof dispose === 'function' ? dispose : () => {}
    },
    // A timer helper would not exist on a context that never injected the
    // timer service; make an accidental call fail loudly instead of silently.
    interval() {
      throw new Error('the plugin must not call ctx.interval() without injecting the timer service')
    },
    timeout() {
      throw new Error('the plugin must not call ctx.timeout() without injecting the timer service')
    },
  }
  if (legacyRoot) root.root = root
  else root[ROOT] = root
  return {
    root,
    routes,
    listeners,
    providers,
    cleanup() {
      for (const dispose of disposers) if (typeof dispose === 'function') dispose()
      rmSync(root.baseDir, { recursive: true, force: true })
    },
  }
}

await test('the plugin no longer declares the relocated timer service', () => {
  assert.ok(Array.isArray(inject))
  assert.ok(inject.includes('webServer'))
  assert.ok(inject.includes('credentials'))
  assert.ok(inject.includes('connection'))
  assert.ok(!inject.includes('timer'), '0.2/0.3 spell the timer service timer')
  assert.ok(!inject.includes('std:timer'), '0.4 spells the timer service std:timer')
})

await test('the plugin activates without a timer service and mounts both routes', async () => {
  const fake = fakeRoot()
  try {
    apply(fake.root, {})
    const paths = fake.routes.map(route => route.path)
    assert.ok(paths.includes(VERIFY_PATH), 'verification route was not registered')
    assert.ok(paths.includes(API_PREFIX), 'settings API route was not registered')
    const verify = fake.routes.find(route => route.path === VERIFY_PATH)
    assert.equal(verify.kind, 'exact')
    assert.equal(verify.auth, 'anonymous')
    assert.equal(fake.providers.length, 1, 'Connection authentication provider was not registered')
    assert.ok(fake.listeners.some(listener => listener.name === 'webserver/authorize'))
    assert.ok(fake.listeners.some(listener => listener.name === 'webserver/request'))
    // Let the native watchdog tick once; a missing/incorrect timer would either
    // throw during apply or keep an unowned interval alive past cleanup.
    await new Promise(resolve => setTimeout(resolve, 320))
  } finally {
    fake.cleanup()
  }
})

await test('the plugin activates on a legacy Cordis root with no Connection registry', () => {
  const fake = fakeRoot({ legacyRoot: true, connectionAuth: false })
  try {
    apply(fake.root, {})
    assert.ok(fake.routes.some(route => route.path === VERIFY_PATH))
    assert.ok(fake.routes.some(route => route.path === API_PREFIX))
    assert.equal(fake.providers.length, 0)
  } finally {
    fake.cleanup()
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
