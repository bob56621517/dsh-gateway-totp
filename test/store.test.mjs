/** Offline tests for the store module. Run with `node test/store.test.mjs`. */

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AttemptStore,
  FACTOR_KEY,
  NATIVE_SESSION_KEY,
  FactorStore,
  credentialKey,
  emptyFactorStore,
  parseFactorStore,
} from '../lib/host/store.js'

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

/** In-memory stand-in for `ctx.credentials`. */
class MemoryCredentials {
  constructor() {
    /** @type {Map<string, {kind: string, payload: unknown}>} */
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

const FACTOR = (secret = 'JBSWY3DPEHPK3PXP') => ({
  kind: 'totp', secret, createdAt: 1_800_000_000_000, lastUsedAt: null, lastStep: -1,
})

await test('credentialKey builds the documented joined form', () => {
  assert.equal(credentialKey('gateway-totp', 'totp'), 'gateway-totp/totp')
  assert.equal(credentialKey('client-connection', 'browser-session'), 'client-connection/browser-session')
})

await test('the two fixed keys match the design', () => {
  assert.equal(FACTOR_KEY, 'gateway-totp/totp')
  assert.equal(NATIVE_SESSION_KEY, 'client-connection/browser-session')
})

await test('emptyFactorStore carries no factors', () => {
  const store = emptyFactorStore()
  assert.deepEqual(store.factors, [])
  assert.equal(store.updatedAt, null)
})

await test('parseFactorStore rejects unusable payloads', () => {
  assert.equal(parseFactorStore(undefined), null)
  assert.equal(parseFactorStore(null), null)
  assert.equal(parseFactorStore('x'), null)
  assert.equal(parseFactorStore([]), null)
  assert.equal(parseFactorStore({}), null)
  assert.equal(parseFactorStore({ factors: 'no' }), null)
})

await test('parseFactorStore drops malformed entries but keeps valid ones', () => {
  const parsed = parseFactorStore({
    factors: [
      { kind: 'totp', secret: 'ABC', createdAt: 5 },
      { kind: 'totp', secret: '', createdAt: 5 },
      { kind: 'other', secret: 'DEF', createdAt: 5 },
      { kind: 'totp', secret: 'GHI', createdAt: 'nope' },
    ],
    updatedAt: 9,
  })
  assert.equal(parsed.factors.length, 1)
  assert.equal(parsed.factors[0].secret, 'ABC')
  assert.equal(parsed.factors[0].lastStep, -1)
  assert.equal(parsed.updatedAt, 9)
})

await test('a fresh store is unbound', async () => {
  const store = new FactorStore(new MemoryCredentials())
  assert.equal(await store.isBound(), false)
  assert.deepEqual((await store.read()).factors, [])
})

await test('bind then read round-trips', async () => {
  const credentials = new MemoryCredentials()
  const store = new FactorStore(credentials)
  await store.bind(FACTOR())
  assert.equal(await store.isBound(), true)
  const record = await credentials.readRecord(FACTOR_KEY)
  assert.equal(record.kind, 'grant')
  const read = await store.read()
  assert.equal(read.factors.length, 1)
  assert.equal(read.factors[0].secret, 'JBSWY3DPEHPK3PXP')
  assert.equal(read.factors[0].kind, 'totp')
})

await test('recordUse advances the consumed step and the use time', async () => {
  const store = new FactorStore(new MemoryCredentials())
  await store.bind(FACTOR())
  await store.recordUse(600_000_001, 1_800_000_123_000)
  let factor = (await store.read()).factors[0]
  assert.equal(factor.lastStep, 600_000_001)
  assert.equal(factor.lastUsedAt, 1_800_000_123_000)
  // A lower step never rewinds the replay marker.
  await store.recordUse(5, 1_800_000_999_000)
  factor = (await store.read()).factors[0]
  assert.equal(factor.lastStep, 600_000_001)
  assert.equal(factor.lastUsedAt, 1_800_000_999_000)
})

await test('recordUse keeps an exact window of consumed steps', async () => {
  const store = new FactorStore(new MemoryCredentials())
  await store.bind(FACTOR())
  await store.recordUse(100)
  await store.recordUse(101)
  await store.recordUse(100)
  const factor = (await store.read()).factors[0]
  assert.deepEqual(factor.usedSteps, [100, 101])
  assert.equal(factor.lastStep, 101)
})

await test('recordUse bounds the step window', async () => {
  const store = new FactorStore(new MemoryCredentials())
  await store.bind(FACTOR())
  for (let step = 0; step < 20; step++) await store.recordUse(step)
  const factor = (await store.read()).factors[0]
  assert.equal(factor.usedSteps.length, 8)
  assert.equal(factor.usedSteps.at(-1), 19)
})

await test('recordUse is a no-op while unbound', async () => {
  const store = new FactorStore(new MemoryCredentials())
  await store.recordUse(1)
  assert.equal(await store.isBound(), false)
})

await test('unbind removes the factor', async () => {
  const credentials = new MemoryCredentials()
  const store = new FactorStore(credentials)
  await store.bind(FACTOR())
  await store.unbind()
  assert.equal(await store.isBound(), false)
  assert.equal(await credentials.readRecord(FACTOR_KEY), undefined)
})

await test('bind replaces rather than appends', async () => {
  const store = new FactorStore(new MemoryCredentials())
  await store.bind(FACTOR('AAAA'))
  await store.bind(FACTOR('BBBB'))
  const read = await store.read()
  assert.equal(read.factors.length, 1)
  assert.equal(read.factors[0].secret, 'BBBB')
})

await test('deleteNativeSession reports whether a record was removed', async () => {
  const credentials = new MemoryCredentials()
  const store = new FactorStore(credentials)
  assert.equal(await store.deleteNativeSession(), false)
  await credentials.modifyRecord(NATIVE_SESSION_KEY, async () => ({ kind: 'grant', payload: { version: 1 } }))
  assert.equal(await store.deleteNativeSession(), true)
  assert.equal(await credentials.readRecord(NATIVE_SESSION_KEY), undefined)
})

const directory = await mkdtemp(join(tmpdir(), 'gw-totp-attempts-'))

await test('the ledger file is created 0600', async () => {
  const attempts = new AttemptStore({ directory })
  await attempts.fail('1.2.3.4')
  const info = await stat(join(directory, 'attempts.json'))
  assert.equal(info.mode & 0o777, 0o600)
  const text = await readFile(join(directory, 'attempts.json'), 'utf8')
  assert.deepEqual(Object.keys(JSON.parse(text)), ['1.2.3.4'])
})

await test('an unreadable ledger reads as empty', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'gw-totp-empty-'))
  const attempts = new AttemptStore({ directory: scratch })
  assert.equal(await attempts.lockRemaining('nobody'), 0)
  await rm(scratch, { recursive: true, force: true })
})

await test('failures accumulate and lock at the threshold', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'gw-totp-lock-'))
  const attempts = new AttemptStore({ directory: scratch, maxFailures: 3, lockoutSeconds: 60 })
  const now = 1_800_000_000_000
  assert.deepEqual(await attempts.fail('ip', now), { failures: 1, remaining: 2, lockedUntil: 0 })
  assert.deepEqual(await attempts.fail('ip', now + 1000), { failures: 2, remaining: 1, lockedUntil: 0 })
  const third = await attempts.fail('ip', now + 2000)
  assert.equal(third.failures, 3)
  assert.equal(third.remaining, 0)
  assert.equal(third.lockedUntil, now + 2000 + 60_000)
  assert.equal(await attempts.lockRemaining('ip', now + 2000), 60_000)
  assert.equal(await attempts.lockRemaining('ip', now + 999_999), 0)
  await rm(scratch, { recursive: true, force: true })
})

await test('a lockout survives a new store instance', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'gw-totp-persist-'))
  const now = 1_800_000_000_000
  const first = new AttemptStore({ directory: scratch, maxFailures: 1, lockoutSeconds: 900 })
  await first.fail('ip', now)
  const second = new AttemptStore({ directory: scratch, maxFailures: 1, lockoutSeconds: 900 })
  assert.equal(await second.lockRemaining('ip', now), 900_000)
  await rm(scratch, { recursive: true, force: true })
})

await test('an expired lockout starts a fresh count', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'gw-totp-expire-'))
  const now = 1_800_000_000_000
  const attempts = new AttemptStore({ directory: scratch, maxFailures: 2, lockoutSeconds: 10 })
  await attempts.fail('ip', now)
  await attempts.fail('ip', now + 1)
  const after = await attempts.fail('ip', now + 20_000)
  assert.equal(after.failures, 1)
  assert.equal(after.lockedUntil, 0)
  await rm(scratch, { recursive: true, force: true })
})

await test('succeed clears the row', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'gw-totp-clear-'))
  const attempts = new AttemptStore({ directory: scratch })
  await attempts.fail('ip')
  await attempts.succeed('ip')
  assert.equal(await attempts.lockRemaining('ip'), 0)
  const text = await readFile(join(scratch, 'attempts.json'), 'utf8')
  assert.deepEqual(JSON.parse(text), {})
  await rm(scratch, { recursive: true, force: true })
})

await test('clients are counted independently', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'gw-totp-isolated-'))
  const attempts = new AttemptStore({ directory: scratch, maxFailures: 2, lockoutSeconds: 60 })
  await attempts.fail('a')
  await attempts.fail('a')
  assert.equal(await attempts.lockRemaining('b'), 0)
  await rm(scratch, { recursive: true, force: true })
})

await test('concurrent failures serialize', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'gw-totp-race-'))
  const attempts = new AttemptStore({ directory: scratch, maxFailures: 100, lockoutSeconds: 60 })
  await Promise.all(Array.from({ length: 10 }, () => attempts.fail('ip')))
  const text = await readFile(join(scratch, 'attempts.json'), 'utf8')
  assert.equal(JSON.parse(text).ip.failures, 10)
  await rm(scratch, { recursive: true, force: true })
})

await rm(directory, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1