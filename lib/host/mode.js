/**
 * Authentication mode: the single place that decides whether the plugin takes
 * over, and the state transitions behind bind and unbind (§5).
 *
 * Mode is derived, never stored: bound factors exist -> TOTP mode, otherwise
 * the plugin stays out of the way and DSH authenticates natively.
 * @module dsh-gateway-totp/host/mode
 */

import { NATIVE_SESSION_KEY } from './store.js'

/** DSH package whose Loader entry owns browser authentication. */
export const CONNECTION_PACKAGE = '@deepseek-ai/dsh-client-connection'

/**
 * Find the Loader entry of a package by name.
 *
 * Matching is by package name, not by entry id: the composed id of the
 * Connection row is `include:connection` in the shipped Web profile, and that
 * spelling is a composition detail this plugin must not depend on.
 * @param {object} root - the root context, carrying the Loader service.
 * @param {string} packageName - exact package name to locate.
 * @returns {{entry: object}|undefined} the entry, when present.
 */
export function findEntry(root, packageName) {
  const loader = root.loader
  if (loader === undefined) return undefined
  for (const entry of loader.entries()) {
    if (entry.options?.name === packageName) return { entry }
  }
  return undefined
}

/**
 * Ask Connection to reload so `BrowserAuth.create()` runs again.
 *
 * Deleting the durable record alone does not invalidate live cookies: the
 * signing secret is loaded into memory when Connection activates and stays
 * there (docs/verification.md V1). Reloading re-runs activation, which mints a
 * fresh secret from the now-missing record, so every cookie signed before this
 * point stops verifying.
 * @param {object} root - the root context.
 * @returns {Promise<{reloaded: boolean, reason?: string}>} the outcome.
 */
export async function reloadConnection(root) {
  const found = findEntry(root, CONNECTION_PACKAGE)
  if (found === undefined) return { reloaded: false, reason: 'entry-missing' }
  const fiber = found.entry.fiber
  if (fiber === undefined) return { reloaded: false, reason: 'fiber-missing' }
  try {
    await fiber.update(found.entry.options.config ?? {}, true)
    return { reloaded: true }
  } catch (error) {
    return { reloaded: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Owner of the plugin's authentication mode.
 */
export class AuthMode {
  /**
   * @param {object} options - collaborators.
   * @param {object} options.store - a `FactorStore`.
   * @param {object} options.root - the root context, for the Loader.
   * @param {object} options.logger - a Cordis logger; optional.
   */
  constructor({ store, root, logger, signer }) {
    this.store = store
    this.root = root
    this.logger = logger
    /** TOTP session signer, rotated to retire its cookies on demand. */
    this.signer = signer
    /** Called just before a Connection reload, to hand the fallback seat back. */
    this.beforeReload = undefined
  }

  /**
   * Whether the plugin owns authentication right now.
   * @returns {Promise<boolean>} true when a TOTP factor is bound.
   */
  async isTotpMode() {
    return this.store.isBound()
  }

  /**
   * Read the single bound factor.
   * @returns {Promise<object|undefined>} the factor, when bound.
   */
  async factor() {
    const store = await this.store.read()
    return store.factors[0]
  }

  /**
   * Switch into TOTP mode (§5).
   *
   * Order matters: the factor is persisted first so a crash mid-switch leaves
   * the plugin in a state the user can still recover from with the DSH launch
   * URL, and the native cookies are invalidated before the caller issues the
   * TOTP cookie. The connection reload is best-effort: when it fails the
   * caller still refuses native cookies at the fallback seat, and the record
   * deletion takes effect at the next process start.
   * @param {object} factor - the factor to persist.
   * @returns {Promise<{nativeInvalidated: boolean, reloaded: boolean, reason?: string}>}
   * what happened to the native credentials.
   */
  async enterTotpMode(factor) {
    await this.store.bind(factor)
    const removed = await this.store.deleteNativeSession()
    const outcome = await reloadConnection(this.root)
    if (!outcome.reloaded) {
      this.logger?.warn?.(
        'gateway-totp: bound, but Connection did not reload (%s); native cookies stay valid until the next restart',
        outcome.reason,
      )
    }
    return { nativeInvalidated: removed, reloaded: outcome.reloaded, reason: outcome.reason }
  }

  /**
   * Invalidate every issued browser credential, this device included.
   *
   * DSH's cookies stop verifying once its signing record is gone and Connection
   * has reloaded; TOTP sessions stop verifying because a reload also rotates
   * this plugin's own per-activation signing key. Neither alone is enough: the
   * record deletion only takes effect on the next activation.
   * @returns {Promise<{nativeRemoved: boolean, reloaded: boolean, reason?: string}>}
   * what the Host reported.
   */
  async invalidateAllSessions() {
    const nativeRemoved = await this.store.deleteNativeSession()
    // Rotate our own key first: reloading Connection does not restart this
    // activation, so the signer would otherwise keep every TOTP cookie valid.
    this.signer?.rotate()
    // Hand the fallback seat back: the reload rebuilds the frontend plugin, and
    // its `registerFallback` throws while the seat is occupied. Without this the
    // rebuilt frontend ends up with no fallback and every page answers 503.
    this.beforeReload?.()
    const outcome = await reloadConnection(this.root)
    if (!outcome.reloaded) {
      this.logger?.warn?.(
        'gateway-totp: sessions were not fully invalidated (%s); they stay valid until the next restart',
        outcome.reason,
      )
    }
    return { nativeRemoved, reloaded: outcome.reloaded, reason: outcome.reason }
  }

  /**
   * Leave TOTP mode (§5, reverse).
   *
   * Dropping the factor is what turns the plugin off; the caller clears the
   * TOTP cookie in the same response. DSH recreates its own signing record on
   * the next activation, which is when the launch-token URL becomes usable
   * again.
   * @returns {Promise<void>} resolves once the factor is gone.
   */
  async leaveTotpMode() {
    await this.store.unbind()
  }

  /**
   * Describe the mode for the settings card.
   * @returns {Promise<{bound: boolean, createdAt?: number, lastUsedAt?: number|null, nativeRecord: boolean}>}
   * the current state.
   */
  async describe() {
    const factor = await this.factor()
    const nativeRecord = this.root.credentials === undefined
      ? false
      : (await this.root.credentials.readRecord(NATIVE_SESSION_KEY)) !== undefined
    if (factor === undefined) return { bound: false, nativeRecord }
    return {
      bound: true,
      createdAt: factor.createdAt,
      lastUsedAt: factor.lastUsedAt,
      nativeRecord,
    }
  }
}