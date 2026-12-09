/**
 * The settings card: bind an authenticator, or manage an existing binding.
 *
 * It renders inside the DSH settings page's `settings.section` slot, so it
 * appears only to a user who is already signed in. Every call it makes goes to
 * the plugin's own `/gwapi/gateway-totp` prefix, authenticated by the bearer
 * the Host hands out through `/gwapi/gateway-totp/grant`.
 * @module dsh-gateway-totp/client/settings
 */

/**
 * React is supplied by the browser module table through `client.js`; this
 * module never imports it, so the page keeps one React.
 */
/**
 * Install the React namespace this module renders with.
 * @param {object} namespace - the `react` module face.
 * @returns {void}
 */
export function useReact(namespace) {
  React = namespace
}

/** Locale namespace owned by this plugin. */
export const NS = 'gateway-totp'

/** Where the Host mounted the plugin API. */
const DEFAULT_API = '/gwapi/gateway-totp'

/**
 * Resolve the API prefix the Host injected into the page.
 * @returns {string} the prefix.
 */
function apiBase() {
  const injected = globalThis.__DSH_GATEWAY_TOTP__
  return typeof injected?.api === 'string' && injected.api.length > 0 ? injected.api : DEFAULT_API
}

/** The four lifetime options, mirroring the Host. */
const TTL_VALUES = ['session', '1d', '7d', '30d']

/* ------------------------------------------------------------------ *
 * Styles: one <style> element per mounted card, using host theme tokens *
 * ------------------------------------------------------------------ */

const STYLE = `
.gw-totp-root { display: flex; flex-direction: column; gap: 14px; }
.gw-totp-intro { margin: 0; font-size: 13px; line-height: 1.5; color: var(--dsw-alias-text-secondary, color-mix(in srgb, CanvasText 68%, transparent)); }
.gw-totp-card { border: 1px solid var(--dsw-alias-border, color-mix(in srgb, CanvasText 14%, transparent)); border-radius: 10px; padding: 14px; display: flex; flex-direction: column; gap: 12px; }
.gw-totp-heading { margin: 0; font-size: 14px; font-weight: 600; }
.gw-totp-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.gw-totp-status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--dsw-alias-border, color-mix(in srgb, CanvasText 18%, transparent)); }
.gw-totp-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; opacity: .55; }
.gw-totp-dot.on { opacity: 1; background: #16a34a; }
.gw-totp-meta { margin: 0; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-text-secondary, color-mix(in srgb, CanvasText 66%, transparent)); }
.gw-totp-qr { align-self: center; background: #fff; padding: 8px; border-radius: 8px; line-height: 0; }
.gw-totp-qr svg { display: block; width: 180px; height: 180px; }
.gw-totp-hint { margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-text-secondary, color-mix(in srgb, CanvasText 66%, transparent)); }
.gw-totp-label { display: block; font-size: 12px; font-weight: 600; margin-bottom: 4px; }
.gw-totp-input { width: 100%; padding: 8px 10px; font-size: 18px; letter-spacing: .3em; text-align: center; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; border-radius: 8px; border: 1px solid var(--dsw-alias-border, color-mix(in srgb, CanvasText 22%, transparent)); background: var(--dsw-alias-surface, Canvas); color: inherit; }
.gw-totp-input:focus { outline: 2px solid var(--dsw-alias-focus, color-mix(in srgb, CanvasText 40%, transparent)); outline-offset: 1px; }
.gw-totp-select { width: 100%; padding: 7px 9px; font-size: 13px; border-radius: 8px; border: 1px solid var(--dsw-alias-border, color-mix(in srgb, CanvasText 22%, transparent)); background: var(--dsw-alias-surface, Canvas); color: inherit; }
.gw-totp-secret { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; word-break: break-all; padding: 8px 10px; border-radius: 8px; background: color-mix(in srgb, CanvasText 6%, transparent); }
.gw-totp-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.gw-totp-button { padding: 7px 13px; font-size: 13px; font-weight: 600; border-radius: 8px; cursor: pointer; border: 1px solid var(--dsw-alias-border, color-mix(in srgb, CanvasText 22%, transparent)); background: transparent; color: inherit; }
.gw-totp-button:hover:not(:disabled) { background: color-mix(in srgb, CanvasText 6%, transparent); }
.gw-totp-button.primary { background: var(--dsw-alias-accent, CanvasText); color: var(--dsw-alias-accent-contrast, Canvas); border-color: transparent; }
.gw-totp-button.danger { color: #b91c1c; border-color: color-mix(in srgb, #b91c1c 40%, transparent); }
.gw-totp-button:disabled { opacity: .5; cursor: default; }
.gw-totp-error { margin: 0; font-size: 12px; line-height: 1.5; padding: 8px 10px; border-radius: 8px; color: #b91c1c; background: color-mix(in srgb, #b91c1c 10%, transparent); border: 1px solid color-mix(in srgb, #b91c1c 30%, transparent); }
.gw-totp-notice { margin: 0; font-size: 12px; line-height: 1.5; padding: 8px 10px; border-radius: 8px; color: #166534; background: color-mix(in srgb, #16a34a 10%, transparent); border: 1px solid color-mix(in srgb, #16a34a 30%, transparent); }
@media (prefers-color-scheme: dark) {
  .gw-totp-error { color: #fca5a5; }
  .gw-totp-notice { color: #86efac; }
  .gw-totp-button.danger { color: #fca5a5; }
}
`

/* ------------------------------------------------------------------ *
 * Transport                                                            *
 * ------------------------------------------------------------------ */

/**
 * Call the plugin API.
 * @param {string} endpoint - path below the prefix.
 * @param {object} [options] - call options.
 * @param {'GET'|'POST'} [options.method] - HTTP method.
 * @param {object} [options.body] - JSON body.
 * @param {string} [options.grant] - the card bearer.
 * @returns {Promise<{status: number, data: object}>} the parsed result.
 */
async function callApi(endpoint, options = {}) {
  const headers = {}
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  if (options.grant !== undefined) headers['x-gateway-totp-grant'] = options.grant
  const response = await fetch(`${apiBase()}${endpoint}`, {
    method: options.method ?? 'GET',
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  })
  let data = {}
  try {
    data = await response.json()
  } catch {
    data = {}
  }
  return { status: response.status, data }
}

/**
 * Re-request the current page.
 *
 * `replace` keeps the signed-out view out of the history stack, so pressing
 * Back cannot land on the now-unauthorised page. The document itself is
 * unreachable without a cookie once the Host has cleared it, which is how the
 * browser ends up on the verification form.
 * @returns {void}
 */
function reloadPage() {
  try {
    globalThis.location?.replace?.(globalThis.location.pathname + globalThis.location.search)
  } catch {
    try {
      globalThis.location?.reload?.()
    } catch {
      // No navigation surface (tests, SSR): the caller's notice still stands.
    }
  }
}

/**
 * Open a card session: mint the bearer this page may use.
 * @returns {Promise<string>} the bearer.
 * @throws {Error} when the Host refuses.
 */
async function openGrant() {
  const { status, data } = await callApi('/grant', { method: 'POST', body: {} })
  if (status !== 200 || typeof data.grant !== 'string') {
    throw new Error(data.error === 'locked' ? 'locked' : 'grant')
  }
  return data.grant
}

/* ------------------------------------------------------------------ *
 * Formatting                                                           *
 * ------------------------------------------------------------------ */

/**
 * Format a lockout for display.
 * @param {number} milliseconds - time left.
 * @returns {string} a short duration.
 */
function formatDuration(milliseconds) {
  const total = Math.max(0, Math.ceil(milliseconds / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes === 0) return `${seconds}s`
  return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds}s`
}

/**
 * Format a timestamp for display.
 * @param {number|null|undefined} value - epoch ms.
 * @param {string} locale - the active locale tag.
 * @returns {string} the formatted date, or an empty string.
 */
function formatDate(value, locale) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
  } catch {
    return new Date(value).toISOString()
  }
}

/* ------------------------------------------------------------------ *
 * Components                                                           *
 * ------------------------------------------------------------------ */

/**
 * The card body.
 * @param {object} props - slot props.
 * @param {() => string} props.t - locale lookup bound to this namespace.
 * @returns {object} the element tree.
 */
export function GatewayTotpCard({ t }) {
  const [grant, setGrant] = React.useState(undefined)
  const [status, setStatus] = React.useState(undefined)
  const [error, setError] = React.useState(undefined)
  const [notice, setNotice] = React.useState(undefined)
  const [busy, setBusy] = React.useState(false)
  const [mode, setMode] = React.useState('idle')
  const [pending, setPending] = React.useState(undefined)
  const [showSecret, setShowSecret] = React.useState(false)
  const [code, setCode] = React.useState('')
  const [ttl, setTtl] = React.useState('session')
  const [manageCode, setManageCode] = React.useState('')
  const [manageAction, setManageAction] = React.useState(undefined)
  const inputRef = React.useRef(undefined)
  const mounted = React.useRef(true)

  React.useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const localeTag = React.useMemo(() => {
    try {
      return (typeof document !== 'undefined' && document.documentElement.lang) || undefined
    } catch {
      return undefined
    }
  }, [])

  /** Translate one key, replacing `{name}` placeholders. */
  const tr = React.useCallback((key, variables) => {
    let text = t(key)
    if (variables !== undefined) {
      for (const [name, value] of Object.entries(variables)) text = text.replaceAll(`{${name}}`, String(value))
    }
    return text
  }, [t])

  /** Report a failure using the server's reason when it is known. */
  const showFailure = React.useCallback((data, fallbackKey = 'generic') => {
    const reason = data?.error
    if (reason === 'locked') {
      setError(tr('errors.locked', { time: formatDuration(data.lockRemaining ?? 0) }))
      return
    }
    if (reason === 'pending-expired') { setError(tr('errors.pendingExpired')); return }
    if (reason === 'too-many') { setError(tr('errors.tooMany')); return }
    if (reason === 'grant-required') { setError(tr('errors.grant')); return }
    if (reason === 'invalid') { setError(tr('errors.invalid')); return }
    if (reason === 'mismatch') { setError(tr('errors.mismatch')); return }
    if (reason === 'replayed') { setError(tr('errors.replayed')); return }
    if (typeof data?.remaining === 'number' && data.remaining > 0) {
      setError(`${tr('errors.mismatch')} ${tr('bind.remaining', { count: data.remaining })}`)
      return
    }
    setError(tr(fallbackKey))
  }, [tr])

  const refresh = React.useCallback(async (bearer) => {
    const { status: httpStatus, data } = await callApi('/status', { grant: bearer })
    if (httpStatus === 401) {
      // The bearer rotates whenever the card reloads the Host page.
      const fresh = await openGrant()
      setGrant(fresh)
      const retry = await callApi('/status', { grant: fresh })
      if (retry.status === 200) { setStatus(retry.data); setTtl(retry.data.defaultTtl ?? 'session') }
      return
    }
    if (httpStatus === 200) { setStatus(data); setTtl(data.defaultTtl ?? 'session') }
  }, [])

  React.useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const bearer = await openGrant()
        if (cancelled) return
        setGrant(bearer)
        await refresh(bearer)
      } catch (failure) {
        if (cancelled) return
        setError(tr(failure instanceof Error && failure.message === 'locked' ? 'errors.locked' : 'errors.grant', { time: '…' }))
      }
    })()
    return () => { cancelled = true }
  }, [refresh, tr])

  const startBind = React.useCallback(async (withCode) => {
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const { status: httpStatus, data } = await callApi('/bind/begin', {
        method: 'POST', grant, body: withCode === undefined ? {} : { code: withCode },
      })
      if (httpStatus !== 200) { showFailure(data); return }
      setPending(data)
      setCode('')
      setShowSecret(false)
      setMode('binding')
      setManageAction(undefined)
    } catch {
      setError(tr('errors.generic'))
    } finally {
      setBusy(false)
    }
  }, [grant, showFailure, tr])

  const finishBind = React.useCallback(async () => {
    if (pending === undefined) return
    setBusy(true)
    setError(undefined)
    try {
      const { status: httpStatus, data } = await callApi('/bind/finish', {
        method: 'POST', grant, body: { pendingId: pending.pendingId, code, ttl },
      })
      if (httpStatus !== 200) { showFailure(data); return }
      setMode('idle')
      setPending(undefined)
      setCode('')
      setNotice(data.connectionReloaded === false ? `${tr('done.bound')} ${tr('errors.reloadNote')}` : tr('done.bound'))
      await refresh(grant)
    } catch {
      setError(tr('errors.generic'))
    } finally {
      setBusy(false)
    }
  }, [code, grant, pending, refresh, showFailure, tr, ttl])

  const unbind = React.useCallback(async () => {
    setBusy(true)
    setError(undefined)
    try {
      const { status: httpStatus, data } = await callApi('/unbind', {
        method: 'POST', grant, body: { code: manageCode },
      })
      if (httpStatus !== 200) { showFailure(data); return }
      setManageAction(undefined)
      setManageCode('')
      setNotice(tr('done.unbound'))
      await refresh(grant)
    } catch {
      setError(tr('errors.generic'))
    } finally {
      setBusy(false)
    }
  }, [grant, manageCode, refresh, showFailure, tr])

  const revokeAll = React.useCallback(async () => {
    setBusy(true)
    setError(undefined)
    try {
      const { status: httpStatus, data } = await callApi('/revoke-all', {
        method: 'POST', grant, body: { code: manageCode },
      })
      if (httpStatus !== 200) { showFailure(data); return }
      // The Host has already invalidated every cookie, this browser's included.
      // Only a real navigation makes the browser act on that: it re-requests the
      // page, the Host finds no valid cookie, and the verification form is what
      // comes back. Leaving the live SPA on screen would show a settings card
      // that still says "bound" while the credential behind it is already dead,
      // so the reload is the outcome, not a decoration.
      setNotice(tr('done.revokedAll'))
      reloadPage()
    } catch {
      setError(tr('errors.generic'))
      setBusy(false)
    }
  }, [grant, manageCode, showFailure, tr])

  React.useEffect(() => {
    if (mode === 'binding') inputRef.current?.focus()
  }, [mode])

  if (status === undefined && error === undefined) {
    return h('div', { className: 'gw-totp-root' }, h('style', null, STYLE), h('p', { className: 'gw-totp-hint' }, tr('state.loading')))
  }

  const bound = status?.bound === true

  const statusRow = h('div', { className: 'gw-totp-row' },
    h('span', { className: 'gw-totp-status' },
      h('span', { className: `gw-totp-dot${bound ? ' on' : ''}` }),
      bound ? tr('state.bound') : tr('state.unbound')),
    bound && status.createdAt !== null && status.createdAt !== undefined
      ? h('span', { className: 'gw-totp-meta' }, tr('state.boundAt', { date: formatDate(status.createdAt, localeTag) }))
      : null)

  const meta = bound
    ? h('p', { className: 'gw-totp-meta' },
      (typeof status.lastUsedAt === 'number'
        ? tr('state.lastUsed', { date: formatDate(status.lastUsedAt, localeTag) })
        : tr('state.neverUsed')),
      ' · ',
      status.nativeRecord ? tr('state.nativeRecord') : tr('state.noNativeRecord'))
    : null

  const errorBlock = error === undefined ? null : h('p', { className: 'gw-totp-error', role: 'alert' }, error)
  const noticeBlock = notice === undefined ? null : h('p', { className: 'gw-totp-notice', role: 'status' }, notice)

  const ttlSelect = h('div', null,
    h('label', { className: 'gw-totp-label', htmlFor: 'gw-totp-ttl' }, tr('bind.lifetime')),
    h('select', {
      id: 'gw-totp-ttl', className: 'gw-totp-select', value: ttl,
      onChange: event => setTtl(event.target.value),
    }, TTL_VALUES.map(value => h('option', { key: value, value }, tr(`ttl.${value}`)))),
    h('p', { className: 'gw-totp-hint' }, tr('bind.lifetimeHint')))

  const bindingPanel = pending === undefined ? null : h('div', { className: 'gw-totp-card' },
    h('h3', { className: 'gw-totp-heading' }, tr('bind.heading')),
    h('p', { className: 'gw-totp-hint' }, tr('bind.hint')),
    h('div', { className: 'gw-totp-qr', dangerouslySetInnerHTML: { __html: pending.qr } }),
    h('div', null,
      h('label', { className: 'gw-totp-label' }, tr('bind.secretLabel')),
      h('div', { className: 'gw-totp-secret' }, showSecret ? pending.secret : '•••••••• •••••••• •••••••• ••••••••')),
    h('div', { className: 'gw-totp-actions' },
      h('button', {
        type: 'button', className: 'gw-totp-button',
        onClick: () => setShowSecret(value => !value),
      }, showSecret ? tr('bind.hideSecret') : tr('bind.showSecret'))),
    h('div', null,
      h('label', { className: 'gw-totp-label', htmlFor: 'gw-totp-code' }, tr('bind.codeLabel')),
      h('input', {
        id: 'gw-totp-code', ref: inputRef, className: 'gw-totp-input', value: code,
        inputMode: 'numeric', autoComplete: 'one-time-code', maxLength: 6, placeholder: '000000',
        onChange: event => setCode(event.target.value.replace(/\D/gu, '').slice(0, 6)),
        onKeyDown: event => { if (event.key === 'Enter' && code.length === 6 && !busy) void finishBind() },
      })),
    ttlSelect,
    h('div', { className: 'gw-totp-actions' },
      h('button', {
        type: 'button', className: 'gw-totp-button primary',
        disabled: busy || code.length !== 6, onClick: () => void finishBind(),
      }, tr('bind.confirm')),
      h('button', {
        type: 'button', className: 'gw-totp-button',
        disabled: busy,
        onClick: () => { setMode('idle'); setPending(undefined); setCode(''); setError(undefined) },
      }, tr('bind.cancel'))))

  const managePanel = bound ? h('div', { className: 'gw-totp-card' },
    h('h3', { className: 'gw-totp-heading' }, tr('manage.heading')),
    meta,
    manageAction === undefined ? h('div', { className: 'gw-totp-actions' },
      h('button', {
        type: 'button', className: 'gw-totp-button primary', disabled: busy,
        onClick: () => { setManageAction('rebind'); setManageCode('') },
      }, tr('manage.rebind')),
      h('button', {
        type: 'button', className: 'gw-totp-button danger', disabled: busy,
        onClick: () => { setManageAction('unbind'); setManageCode('') },
      }, tr('manage.unbind')),
      h('button', {
        type: 'button', className: 'gw-totp-button', disabled: busy,
        onClick: () => { setManageAction('revokeAll'); setManageCode('') },
      }, tr('manage.revokeAll')),

    ) : h('div', null,
      h('p', { className: 'gw-totp-hint' }, tr(
        manageAction === 'rebind' ? 'manage.rebindHint'
          : manageAction === 'revokeAll' ? 'manage.revokeAllHint'
            : 'manage.unbindHint',
      )),
      h('label', { className: 'gw-totp-label', htmlFor: 'gw-totp-manage-code' }, tr('manage.codeLabel')),
      h('input', {
        id: 'gw-totp-manage-code', className: 'gw-totp-input', value: manageCode,
        inputMode: 'numeric', autoComplete: 'one-time-code', maxLength: 6, placeholder: '000000',
        onChange: event => setManageCode(event.target.value.replace(/\D/gu, '').slice(0, 6)),
        onKeyDown: event => {
          if (event.key !== 'Enter' || manageCode.length !== 6 || busy) return
          if (manageAction === 'rebind') void startBind(manageCode)
          else if (manageAction === 'revokeAll') void revokeAll()
          else void unbind()
        },
      }),
      h('div', { className: 'gw-totp-actions', style: { marginTop: '10px' } },
        h('button', {
          type: 'button',
          className: `gw-totp-button ${manageAction === 'unbind' || manageAction === 'revokeAll' ? 'danger' : 'primary'}`,
          disabled: busy || manageCode.length !== 6,
          onClick: () => {
            if (manageAction === 'rebind') void startBind(manageCode)
            else if (manageAction === 'revokeAll') void revokeAll()
            else void unbind()
          },
        }, tr(manageAction === 'rebind'
          ? 'manage.rebind'
          : manageAction === 'revokeAll' ? 'manage.revokeAllConfirm' : 'manage.unbind')),
        h('button', {
          type: 'button', className: 'gw-totp-button', disabled: busy,
          onClick: () => { setManageAction(undefined); setManageCode(''); setError(undefined) },
        }, tr('bind.cancel'))))
  ) : null

  const idlePanel = !bound && mode === 'idle' ? h('div', { className: 'gw-totp-card' },
    h('h3', { className: 'gw-totp-heading' }, tr('state.unbound')),
    h('p', { className: 'gw-totp-hint' }, tr('section.intro')),
    h('div', { className: 'gw-totp-actions' },
      h('button', {
        type: 'button', className: 'gw-totp-button primary', disabled: busy,
        onClick: () => void startBind(undefined),
      }, tr('bind.button')))) : null

  return h('div', { className: 'gw-totp-root' },
    h('style', null, STYLE),
    h('p', { className: 'gw-totp-intro' }, tr('section.intro')),
    statusRow,
    errorBlock,
    noticeBlock,
    idlePanel,
    managePanel,
    mode === 'binding' ? bindingPanel : null)
}

/**
 * The component as the slot system expects it: props carry the locale lookup
 * the plugin registers, and nothing else is required.
 * @param {object} props - slot props.
 * @returns {object} the element tree.
 */
export function GatewayTotpSection(props) {
  const t = props?.t ?? (key => key)
  return GatewayTotpCard({ t })
}

