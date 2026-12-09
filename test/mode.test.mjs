/** Offline tests for the mode module. Run with `node test/mode.test.mjs`. */

import assert from 'node:assert/strict'
import { AuthMode, CONNECTION_PACKAGE, findEntry, reloadConnection } from '../lib/host/mode.js'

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
    console.log(`FAIL ${name}\n     ${error instanceof Error ? error.message : String(error)}`)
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

/** A minimal root context with a Loader and credentials. */
function fakeRoot({ entries = [], credentials = new MemoryCredentials() } = {}) {
  const calls = []
  return {
    calls,
    credentials,
    loader: {
      entries: () => entries,
    },
    // `AuthMode.describe` reads `root.credentials`.
    get credentialsService() {
      return credentials
    },
    registerEntry(entry) {
      entries.push(entry)
    },
  }
}

/** An entry whose fiber records updates. */
function fakeEntry(name, { failUpdate = false } = {}) {
  const state = { updates: 0 }
  return {
    state,
    options: { id: 'include:connection', name, config: { trustedHosts: [] } },
    fiber: {
      async update(config, noSave) {
        state.updates++
        state.lastConfig = config
        state.lastNoSave = noSave
        if (failUpdate) throw new Error('reload failed')
      },
    },
  }
}

/** A store double over the same credentials. */
class FakeStore {
  constructor(credentials) {
    this.credentials = credentials
  }

  async read() {
    const record = await this.credentials.readRecord('gateway-totp/totp')
    return record === undefined ? { factors: [] } : record.payload
  }

  async isBound() {
    return (await this.read()).factors.length > 0
  }

  async bind(factor) {
    await this.credentials.modifyRecord('gateway-totp/totp', async () => ({ kind: 'grant', payload: { factors: [factor] } }))
  }

  async unbind() {
    await this.credentials.deleteRecord('gateway-totp/totp')
  }

  async deleteNativeSession() {
    const existing = await this.credentials.readRecord('client-connection/browser-session')
    await this.credentials.deleteRecord('client-connection/browser-session')
    return existing !== undefined
  }
}

const FACTOR = { kind: 'totp', secret: 'JBSWY3DPEHPK3PXP', createdAt: 1, lastUsedAt: null, lastStep: -1 }

await test('findEntry matches by package name, not id', () => {
  const root = fakeRoot({ entries: [fakeEntry('other'), fakeEntry(CONNECTION_PACKAGE)] })
  const found = findEntry(root, CONNECTION_PACKAGE)
  assert.ok(found)
  assert.equal(found.entry.options.name, CONNECTION_PACKAGE)
})

await test('findEntry tolerates a missing Loader', () => {
  assert.equal(findEntry({}, CONNECTION_PACKAGE), undefined)
})

await test('reloadConnection updates the connection entry', async () => {
  const entry = fakeEntry(CONNECTION_PACKAGE)
  const root = fakeRoot({ entries: [entry] })
  const outcome = await reloadConnection(root)
  assert.equal(outcome.reloaded, true)
  assert.equal(entry.state.updates, 1)
  // `true` suppresses the persistence notification.
  assert.equal(entry.state.lastNoSave, true)
})

await test('reloadConnection reports a missing entry', async () => {
  const outcome = await reloadConnection(fakeRoot({ entries: [] }))
  assert.equal(outcome.reloaded, false)
  assert.equal(outcome.reason, 'entry-missing')
})

await test('reloadConnection reports a failing update', async () => {
  const root = fakeRoot({ entries: [fakeEntry(CONNECTION_PACKAGE, { failUpdate: true })] })
  const outcome = await reloadConnection(root)
  assert.equal(outcome.reloaded, false)
  assert.match(outcome.reason, /reload failed/u)
})

await test('unbound is not TOTP mode', async () => {
  const credentials = new MemoryCredentials()
  const mode = new AuthMode({ store: new FakeStore(credentials), root: fakeRoot({ credentials }) })
  assert.equal(await mode.isTotpMode(), false)
  assert.equal(await mode.factor(), undefined)
  assert.equal((await mode.describe()).bound, false)
})

await test('binding switches the mode and drops the native record', async () => {
  const credentials = new MemoryCredentials()
  await credentials.modifyRecord('client-connection/browser-session', async () => ({ kind: 'grant', payload: { version: 1 } }))
  const entry = fakeEntry(CONNECTION_PACKAGE)
  const root = fakeRoot({ entries: [entry], credentials })
  const mode = new AuthMode({ store: new FakeStore(credentials), root })

  const outcome = await mode.enterTotpMode(FACTOR)
  assert.equal(outcome.nativeInvalidated, true)
  assert.equal(outcome.reloaded, true)
  assert.equal(await mode.isTotpMode(), true)
  assert.equal(await credentials.readRecord('client-connection/browser-session'), undefined)
  assert.equal(entry.state.updates, 1)

  const described = await mode.describe()
  assert.equal(described.bound, true)
  assert.equal(described.createdAt, 1)
  assert.equal(described.nativeRecord, false)
})

await test('a reload failure still leaves the plugin bound', async () => {
  const credentials = new MemoryCredentials()
  const warnings = []
  const root = fakeRoot({ entries: [fakeEntry(CONNECTION_PACKAGE, { failUpdate: true })], credentials })
  const mode = new AuthMode({
    store: new FakeStore(credentials),
    root,
    logger: { warn: (...args) => warnings.push(args) },
  })
  const outcome = await mode.enterTotpMode(FACTOR)
  assert.equal(outcome.reloaded, false)
  assert.equal(await mode.isTotpMode(), true)
  assert.equal(warnings.length, 1)
})

await test('invalidateAllSessions rotates the TOTP signer', async () => {
  const credentials = new MemoryCredentials()
  const root = fakeRoot({ entries: [fakeEntry(CONNECTION_PACKAGE)], credentials })
  let rotations = 0
  const signer = { rotate: () => { rotations++ } }
  const mode = new AuthMode({ store: new FakeStore(credentials), root, signer })
  const outcome = await mode.invalidateAllSessions()
  assert.equal(outcome.reloaded, true)
  assert.equal(rotations, 1)
  assert.equal(await credentials.readRecord('client-connection/browser-session'), undefined)
})

await test('invalidateAllSessions keeps the factor bound', async () => {
  const credentials = new MemoryCredentials()
  const root = fakeRoot({ entries: [fakeEntry(CONNECTION_PACKAGE)], credentials })
  const mode = new AuthMode({
    store: new FakeStore(credentials), root, signer: { rotate: () => {} },
  })
  await mode.enterTotpMode(FACTOR)
  await mode.invalidateAllSessions()
  // Signing every browser out must not undo the enrollment.
  assert.equal(await mode.isTotpMode(), true)
})

await test('leaving the mode drops the factor', async () => {
  const credentials = new MemoryCredentials()
  const root = fakeRoot({ entries: [fakeEntry(CONNECTION_PACKAGE)], credentials })
  const mode = new AuthMode({ store: new FakeStore(credentials), root })
  await mode.enterTotpMode(FACTOR)
  await mode.leaveTotpMode()
  assert.equal(await mode.isTotpMode(), false)
})

await test('describe reports the native record when present', async () => {
  const credentials = new MemoryCredentials()
  await credentials.modifyRecord('client-connection/browser-session', async () => ({ kind: 'grant', payload: { version: 1 } }))
  const mode = new AuthMode({ store: new FakeStore(credentials), root: fakeRoot({ credentials }) })
  assert.equal((await mode.describe()).nativeRecord, true)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1