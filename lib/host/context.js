/**
 * Read the application's root context across Cordis generations.
 *
 * The two supported Cordis lines disagree on where the root lives, and both
 * spellings are wrong on the other line rather than merely deprecated:
 *
 * - 4.1.0 (`@deepseek-ai/dsh` 0.2.x) stores it as an own property of every
 *   context: `ctx.root === app`. The `cordis.root` symbol does not exist, so a
 *   symbol read yields `undefined`.
 * - 4.2.x (`@deepseek-ai/dsh` 0.3.x and 0.4.x) makes `ctx` a service proxy: an
 *   undeclared property read throws, and `ctx.root` is either that error or
 *   `undefined`. The root is reachable as `ctx[Symbol.for('cordis.root')]`.
 *
 * Reading the wrong line's spelling therefore fails loudly on one side and
 * silently hands back `undefined` on the other, which is why the two are tried
 * in order and every result is checked to be the root before it is used.
 * @module dsh-gateway-totp/host/context
 */

/**
 * Symbol key Cordis 4.2 uses for the root context.
 *
 * `Symbol.for` is registry-backed, so the string key resolves to the same
 * symbol the runtime defines even across module instances.
 */
const ROOT_SYMBOL = Symbol.for('cordis.root')

/**
 * Whether a value looks like the root context.
 *
 * The root is the only context whose own symbol-keyed root slot points at
 * itself, so that identity is the check rather than a property probe: a child
 * context inherits the parent's `baseDir` and services and would otherwise be
 * indistinguishable.
 * @param {unknown} candidate - the value to test.
 * @returns {boolean} true when it is the root context.
 */
function isRootContext(candidate) {
  if (candidate === null || typeof candidate !== 'object') return false
  return /** @type {Record<symbol, unknown>} */ (candidate)[ROOT_SYMBOL] === candidate
}

/**
 * The root context for a plugin context, under either Cordis line.
 *
 * A 4.2 context throws on the undeclared `root` property, so that read is
 * guarded; a 4.1.0 context has no symbol slot at all, so the fallthrough is
 * the property. Neither read is trusted without {@link isRootContext}.
 * @param {object} ctx - any context of the application.
 * @returns {object} the root context.
 * @throws {Error} when the context belongs to neither supported line.
 */
export function rootContext(ctx) {
  /** @type {unknown} */
  let symbolic
  try {
    symbolic = /** @type {Record<symbol, unknown>} */ (ctx)[ROOT_SYMBOL]
  } catch {
    symbolic = undefined
  }
  if (isRootContext(symbolic)) return /** @type {object} */ (symbolic)

  /** @type {unknown} */
  let property
  try {
    property = /** @type {{ root?: unknown }} */ (ctx).root
  } catch {
    property = undefined
  }
  if (property !== null && typeof property === 'object') return /** @type {object} */ (property)

  throw new Error(
    'gateway-totp: cannot resolve the root context under this Cordis version '
    + '(expected either ctx[Symbol.for("cordis.root")] from 4.2 or ctx.root from 4.1)',
  )
}

/**
 * Read Connection's credential registry under either associated-service key.
 *
 * DSH 0.4 (`@deepseek-ai/cordis` 4.2.2) renamed associated service keys from
 * `connection.authentication` to `connection:authentication`. Its temporary
 * compatibility layer (P19) still normalizes dotted reads, but that layer is
 * scheduled for removal, while 0.2 and 0.3 only know the dotted key. Reading
 * the colon key first and falling back to the dotted one keeps the same
 * activation on every supported line without depending on the transition
 * layer — and without naming the service in `inject`, which would stop 0.2
 * from activating at all because it provides no such service.
 * @param {object} ctx - the plugin context.
 * @returns {object|undefined} the registry, when the runtime provides one.
 */
export function connectionAuthentication(ctx) {
  if (typeof ctx?.get !== 'function') return undefined
  return ctx.get('connection:authentication', false) ?? ctx.get('connection.authentication', false)
}

/**
 * Per-application memory of objects that must outlive one activation.
 *
 * Keyed off the root context, so the map lives exactly as long as the process
 * does and never leaks into a different application instance.
 */
const perApplication = new WeakMap()

/**
 * One {@link SessionSigner} per application.
 *
 * A plugin's `apply` can run more than once for the same Loader entry: DSH 0.3
 * re-runs it when an injected service is rebuilt. Signing keys have to survive
 * that, or every re-activation would silently invalidate the sessions the
 * previous one issued — and, worse, a request already in flight would be
 * verified against a key it was never signed with.
 * @param {object} root - the application's root context.
 * @param {() => object} create - builds the signer on first use.
 * @returns {object} the shared signer.
 */
export function sharedSigner(root, create) {
  const existing = perApplication.get(root)
  if (existing !== undefined) return existing
  const created = create()
  perApplication.set(root, created)
  return created
}
