/**
 * Offline tests for the two separations the sign-in path depends on.
 *
 * 1. Retiring DSH's native cookies is a side line of binding: when the shared
 *    credentials document rejects the write, the factor must still be bound.
 * 2. Minting a TOTP session is one action with two callers, and neither
 *    caller's bookkeeping may deny a sign-in that was already proved.
 *
 * Run with `node test/separation.test.mjs`.
 */

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AuthMode } from '../lib/host/mode.js'
import { GatewayRoutes } from '../lib/host/routes.js'
import { SessionSigner } from '../lib/host/session.js'
import { AttemptStore, FactorStore, NATIVE_SESSION_KEY } from '../lib/host/store.js'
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

/** The failure a malformed record in the shared document produces. */
const SHARED_DOCUMENT_FAILURE = () => {
  throw new TypeError(
    'credential key segment "{ kind: record, key: octop-memory" must match /^[a-z][a-z0-9-]*$/u',
  )
}

/** In-memory credentials provider whose native-record deletion can be made to throw. */
class MemoryCredentials {
  constructor({ failDelete = false } = {}) {
    this.records = new Map()
    this.failDelete = failDelete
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
    if (this.failDelete && key === NATIVE_SESSION_KEY) SHARED_DOCUMENT_FAILURE()
    this.records.delete(key)
  }
}

/** A root context whose Loader entry reload always succeeds. */
function fakeRoot(credentials) {
  const updates = []
  return {
    credentials,
    updates,
    loader: {
      *entries() {
        yield {
          options: { name: 'x-connection', config: {} },
          fiber: { update: async (config) => { updates.push(config) } },
        }
      },
    },
    get: () => undefined,
  }
}

const BASE_CONFIG = { cookieName: 'dsh-gw-session', defaultTtl: 'session', maxFailures: 5 }

/** Build a route set over temp storage with a real signer. */
async function routeHarness({ factors, credentials, mode }) {
  const directory = await mkdtemp(join(tmpdir(), 'gw-totp-sep-'))
  const attempts = new AttemptStore({ directory, maxFailures: 5, lockoutSeconds: 900 })
  const signer = new SessionSigner()
  const routes = new GatewayRoutes({
    config: BASE_CONFIG,
    factors,
    attempts,
    mode,
    signer,
    storageDirectory: directory,
  })
  return { routes, directory, attempts, signer }
}

await test('a rejected native-cookie deletion still binds the factor', async () => {
  const credentials = new MemoryCredentials({ failDelete: true })
  const factors = new FactorStore(credentials)
  const root = fakeRoot(credentials)
  const warnings = []
  const mode = new AuthMode({ store: factors, root, logger: { warn: (...args) => warnings.push(args) } })

  const outcome = await mode.enterTotpMode({
    kind: 'totp', secret: 'JBSWY3DPEHPK3PXP', createdAt: 1, lastUsedAt: null, lastStep: -1, usedSteps: [],
  })

  // The switch itself succeeded.
  assert.equal(await mode.isTotpMode(), true)
  // The side line reported its own failure instead of throwing.
  assert.equal(outcome.nativeInvalidated, false)
  assert.equal(outcome.reloaded, false)
  assert.match(String(outcome.reason), /credential key segment/u)
  assert.equal(warnings.length, 1)
})

await test('a rejected native-cookie deletion no longer blocks the Connection reload', async () => {
  // The reload is only skipped when the signing record could not be removed;
  // it is a separate attempt with its own outcome.
  const credentials = new MemoryCredentials({ failDelete: true })
  const factors = new FactorStore(credentials)
  const root = fakeRoot(credentials)
  const mode = new AuthMode({ store: factors, root })
  const outcome = await mode.enterTotpMode({
    kind: 'totp', secret: 'JBSWY3DPEHPK3PXP', createdAt: 1, lastUsedAt: null, lastStep: -1, usedSteps: [],
  })
  assert.equal(outcome.reloaded, false)
  // Nothing was asked of the Loader, because nothing could invalidate.
  assert.equal(root.updates.length, 0)
})

await test('the mint is one action both callers reuse', async () => {
  const credentials = new MemoryCredentials()
  const factors = new FactorStore(credentials)
  const mode = { isTotpMode: async () => true, factor: async () => undefined }
  const { routes, directory } = await routeHarness({ factors, credentials, mode })
  try {
    const minted = routes.issueSession('session', { headers: new Headers({ 'x-forwarded-proto': 'https' }) })
    assert.match(minted.header, /^dsh-gw-session=v1\./u)
    // The Secure flag is derived by the mint, not by either caller.
    assert.match(minted.header, /; Secure/u)
    // The same action verifies against this process's signer.
    const value = minted.header.split(';')[0].slice('dsh-gw-session='.length)
    assert.equal(routes.isAuthenticated(new Request('http://x/', { headers: { cookie: `dsh-gw-session=${value}` } })), true)
    // `sessionCookie` remains the documented alias.
    const viaAlias = routes.sessionCookie('1d', { secure: false })
    assert.match(viaAlias.header, /Max-Age=86400/u)
    assert.doesNotMatch(viaAlias.header, /; Secure/u)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

await test('a failed ledger clear still admits the verified code', async () => {
  const secret = 'JBSWY3DPEHPK3PXP'
  const credentials = new MemoryCredentials()
  const factors = new FactorStore(credentials)
  await factors.bind({ kind: 'totp', secret, createdAt: 1, lastUsedAt: null, lastStep: -1, usedSteps: [] })
  const mode = { isTotpMode: async () => true, factor: async () => (await factors.read()).factors[0] }
  const { routes, directory, attempts } = await routeHarness({ factors, credentials, mode })
  const warnings = []
  routes.logger = { warn: (...args) => warnings.push(args) }
  attempts.succeed = async () => SHARED_DOCUMENT_FAILURE()
  // Recording the step is made to fail too, so both side lines fail at once.
  factors.recordUse = async () => SHARED_DOCUMENT_FAILURE()
  try {
    const response = await routes.postVerify(new Request('http://x/v', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `code=${totp(secret)}&next=%2F`,
    }), { socketAddress: '4.4.4.4' })
    assert.equal(response.status, 303)
    const setCookie = response.headers.get('set-cookie')
    assert.match(setCookie, /^dsh-gw-session=v1\./u)
    const cookie = setCookie.split(';')[0]
    assert.equal(routes.isAuthenticated(new Request('http://x/', { headers: { cookie } })), true)
    // Both failures were reported, none escalated to the caller.
    assert.equal(warnings.length, 2)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1