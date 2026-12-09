/**
 * Durable state for the plugin: the TOTP factor in `ctx.credentials` and the
 * per-IP attempt ledger under `$DSH_HOME/storages/gateway-totp/attempts.json`.
 *
 * The ledger is a separate file because every write of a credentials record
 * rewrites the whole YAML document (§7).
 * @module dsh-gateway-totp/host/store
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** Credential scope of this plugin; must match the key grammar `[a-z][a-z0-9-]*`. */
export const CREDENTIAL_SCOPE = 'gateway-totp'
/** Credential id holding the TOTP factor. */
export const FACTOR_ID = 'totp'

/**
 * Build the `<scope>/<id>` credential key.
 *
 * The plugin cannot import `credentialKey` from `@deepseek-ai/dsh-credentials`:
 * a plugin outside the DSH installation fails that specifier at runtime
 * (`ERR_MODULE_NOT_FOUND`, see docs/verification.md). The grammar is two
 * lowercase hyphenated segments, so the joined form is the whole contract.
 * @param {string} scope - owning plugin scope.
 * @param {string} id - the plugin's own key.
 * @returns {string} the joined credential key.
 */
export function credentialKey(scope, id) {
  return /** @type {any} */ (`${scope}/${id}`)
}

/** The key holding the TOTP factor. */
export const FACTOR_KEY = credentialKey(CREDENTIAL_SCOPE, FACTOR_ID)

/** Key of the DSH native browser-signing record deleted on bind (§5). */
export const NATIVE_SESSION_KEY = credentialKey('client-connection', 'browser-session')

/**
 * @typedef {object} TotpFactor
 * @property {'totp'} kind - factor kind.
 * @property {string} secret - base32 secret.
 * @property {number} createdAt - epoch ms of the binding.
 * @property {number|null} lastUsedAt - epoch ms of the last successful code, if any.
 * @property {number} lastStep - highest TOTP step consumed, kept for display and for
 * records written before `usedSteps` existed.
 * @property {number[]} usedSteps - exact steps consumed, which is what replay
 * protection actually checks.
 */

/**
 * @typedef {object} FactorStore
 * @property {TotpFactor[]} factors - bound factors; at most one today.
 * @property {number|null} updatedAt - epoch ms of the last change.
 */

/** An empty store, for a first run. */
export function emptyFactorStore() {
  return { factors: [], updatedAt: null }
}

/**
 * Validate a stored record payload.
 * @param {unknown} payload - raw payload from the credentials provider.
 * @returns {FactorStore|null} the store, or null when the shape is unusable.
 */
export function parseFactorStore(payload) {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null
  const raw = /** @type {Record<string, unknown>} */ (payload)
  if (!Array.isArray(raw.factors)) return null
  /** @type {TotpFactor[]} */
  const factors = []
  for (const entry of raw.factors) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue
    const factor = /** @type {Record<string, unknown>} */ (entry)
    if (factor.kind !== 'totp' || typeof factor.secret !== 'string' || factor.secret.length === 0) continue
    if (!Number.isSafeInteger(factor.createdAt)) continue
    factors.push({
      kind: 'totp',
      secret: factor.secret,
      createdAt: /** @type {number} */ (factor.createdAt),
      lastUsedAt: Number.isSafeInteger(factor.lastUsedAt) ? /** @type {number} */ (factor.lastUsedAt) : null,
      lastStep: Number.isSafeInteger(factor.lastStep) ? /** @type {number} */ (factor.lastStep) : -1,
      usedSteps: Array.isArray(factor.usedSteps)
        ? factor.usedSteps.filter(value => Number.isSafeInteger(value))
        : [],
    })
  }
  return {
    factors,
    updatedAt: Number.isSafeInteger(raw.updatedAt) ? /** @type {number} */ (raw.updatedAt) : null,
  }
}

/** Read/write wrapper over the credential record. */
export class FactorStore {
  /**
   * @param {object} credentials - `ctx.credentials`, the Host credential provider.
   */
  constructor(credentials) {
    this.credentials = credentials
  }

  /**
   * Read the persisted factors.
   * @returns {Promise<FactorStore>} the store; empty when absent or unreadable.
   */
  async read() {
    const record = await this.credentials.readRecord(FACTOR_KEY)
    if (record === undefined) return emptyFactorStore()
    return parseFactorStore(record.payload) ?? emptyFactorStore()
  }

  /**
   * Whether a TOTP factor is bound. This is the plugin's whole mode switch.
   * @returns {Promise<boolean>} true when at least one factor exists.
   */
  async isBound() {
    const store = await this.read()
    return store.factors.length > 0
  }

  /**
   * Persist the bound factors.
   * @param {TotpFactor[]} factors - the factors to store.
   * @returns {Promise<void>} resolves once written.
   */
  async write(factors) {
    const store = { factors, updatedAt: Date.now() }
    const payload = JSON.parse(JSON.stringify(store))
    await this.credentials.modifyRecord(FACTOR_KEY, () => Promise.resolve({ kind: 'grant', payload }))
  }

  /**
   * Replace the single bound factor.
   * @param {TotpFactor} factor - the new factor.
   * @returns {Promise<void>} resolves once written.
   */
  async bind(factor) {
    await this.write([factor])
  }

  /**
   * Record a successful code: the consumed step and the use time.
   * @param {number} step - the step that was consumed.
   * @param {number} [now] - epoch ms of the use.
   * @returns {Promise<void>} resolves once written.
   */
  async recordUse(step, now = Date.now()) {
    const store = await this.read()
    if (store.factors.length === 0) return
    const factor = store.factors[0]
    factor.lastStep = Math.max(factor.lastStep, step)
    // Keep a bounded window of exact steps: it only has to outlive the widest
    // acceptance window, so a few entries cover every replayable code.
    const previous = Array.isArray(factor.usedSteps) ? factor.usedSteps : []
    factor.usedSteps = [...new Set([...previous, step])].slice(-8)
    factor.lastUsedAt = now
    await this.write(store.factors)
  }

  /**
   * Remove every factor, returning the plugin to the native mode.
   * @returns {Promise<void>} resolves once removed.
   */
  async unbind() {
    await this.credentials.deleteRecord(FACTOR_KEY)
  }

  /**
   * Delete DSH's own browser-signing record so every native cookie stops
   * verifying (§5 step 2).
   *
   * Deleting the record alone does not help while the process lives: Connection
   * holds its secret in memory (docs/verification.md V1). The caller must also
   * ask Connection to reload, which mints a fresh secret.
   * @returns {Promise<boolean>} true when a record was removed.
   */
  async deleteNativeSession() {
    const existing = await this.credentials.readRecord(NATIVE_SESSION_KEY)
    await this.credentials.deleteRecord(NATIVE_SESSION_KEY)
    return existing !== undefined
  }
}

/**
 * @typedef {object} AttemptEntry
 * @property {number} failures - consecutive failures.
 * @property {number} lockedUntil - epoch ms the lockout ends; 0 when not locked.
 * @property {number} updatedAt - epoch ms of the last change.
 */

/**
 * Per-client attempt ledger persisted outside the credentials document.
 *
 * The design keys counting by source IP (§4.1). Behind the TLS proxy the
 * socket address is the proxy, so the key is the client address the proxy
 * reports when present, falling back to the socket address.
 */
export class AttemptStore {
  /**
   * @param {object} options - storage location and policy.
   * @param {string} options.directory - directory holding `attempts.json`.
   * @param {number} [options.maxFailures] - failures before the lockout.
   * @param {number} [options.lockoutSeconds] - lockout length.
   */
  constructor({ directory, maxFailures = 5, lockoutSeconds = 900 }) {
    this.path = join(directory, 'attempts.json')
    this.maxFailures = Math.max(1, Math.trunc(maxFailures))
    this.lockoutMs = Math.max(1, Math.trunc(lockoutSeconds)) * 1000
    /** @type {Promise<void>} */
    this.queue = Promise.resolve()
  }

  /**
   * Serialize read-modify-write, because two submissions can overlap.
   * @template T
   * @param {() => Promise<T>} task - the work to serialize.
   * @returns {Promise<T>} the task result.
   */
  #serial(task) {
    const run = this.queue.then(task, task)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Read the ledger file.
   * @returns {Promise<Record<string, AttemptEntry>>} entries by client key.
   */
  async #load() {
    /** @type {unknown} */
    let parsed
    try {
      parsed = JSON.parse(await readFile(this.path, 'utf8'))
    } catch {
      return {}
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const table = /** @type {Record<string, unknown>} */ (parsed)
    /** @type {Record<string, AttemptEntry>} */
    const out = {}
    for (const [key, value] of Object.entries(table)) {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
      const entry = /** @type {Record<string, unknown>} */ (value)
      if (!Number.isSafeInteger(entry.failures) || !Number.isSafeInteger(entry.lockedUntil)) continue
      out[key] = {
        failures: /** @type {number} */ (entry.failures),
        lockedUntil: /** @type {number} */ (entry.lockedUntil),
        updatedAt: Number.isSafeInteger(entry.updatedAt) ? /** @type {number} */ (entry.updatedAt) : 0,
      }
    }
    return out
  }

  /**
   * Persist the ledger atomically at 0600.
   * @param {Record<string, AttemptEntry>} table - entries to write.
   * @returns {Promise<void>} resolves once written.
   */
  async #save(table) {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
    const temporary = `${this.path}.${process.pid}.tmp`
    // Prune entries that carry neither a live lock nor recent failures, so the
    // file cannot grow without bound across many client addresses.
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
    for (const [key, entry] of Object.entries(table)) {
      if (entry.lockedUntil <= Date.now() && entry.failures === 0 && entry.updatedAt < cutoff) delete table[key]
    }
    await writeFile(temporary, `${JSON.stringify(table, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, this.path)
  }

  /**
   * Remaining lockout for a client.
   * @param {string} clientKey - the client identifier.
   * @param {number} [now] - epoch ms.
   * @returns {Promise<number>} milliseconds left, 0 when not locked.
   */
  async lockRemaining(clientKey, now = Date.now()) {
    const table = await this.#load()
    const entry = table[clientKey]
    if (entry === undefined) return 0
    return Math.max(0, entry.lockedUntil - now)
  }

  /**
   * Count one failed attempt and lock the client when the limit is reached.
   * @param {string} clientKey - the client identifier.
   * @param {number} [now] - epoch ms.
   * @returns {Promise<{failures: number, remaining: number, lockedUntil: number}>}
   * the new failure count, attempts still available, and the lockout end.
   */
  fail(clientKey, now = Date.now()) {
    return this.#serial(async () => {
      const table = await this.#load()
      const entry = table[clientKey] ?? { failures: 0, lockedUntil: 0, updatedAt: now }
      // A lockout that already expired starts a fresh count.
      if (entry.lockedUntil !== 0 && entry.lockedUntil <= now) {
        entry.failures = 0
        entry.lockedUntil = 0
      }
      entry.failures += 1
      entry.updatedAt = now
      if (entry.failures >= this.maxFailures) {
        entry.lockedUntil = now + this.lockoutMs
      }
      table[clientKey] = entry
      await this.#save(table)
      return {
        failures: entry.failures,
        remaining: Math.max(0, this.maxFailures - entry.failures),
        lockedUntil: entry.lockedUntil,
      }
    })
  }

  /**
   * Clear the ledger row after a success.
   * @param {string} clientKey - the client identifier.
   * @returns {Promise<void>} resolves once cleared.
   */
  succeed(clientKey) {
    return this.#serial(async () => {
      const table = await this.#load()
      if (table[clientKey] === undefined) return
      delete table[clientKey]
      await this.#save(table)
    })
  }
}