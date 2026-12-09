/**
 * dsh-gateway-totp — Client half.
 *
 * Registers one settings page under `settings.section`. The card binds an
 * authenticator, or manages an existing binding, through the plugin's own
 * `/gwapi/gateway-totp` API.
 *
 * This is one self-contained file on purpose: a dynamic Client half is loaded
 * by specifier from the host's module table, which resolves only registered
 * package rows, so it cannot import a subpath of its own package. React
 * arrives through `require('react')` from the page's single copy, and the
 * locale dictionaries are inlined for the same reason.
 *
 * Generated from `lib/client/settings.js` and `locale/*.json` by
 * `scripts/build-client.mjs`; edit those sources, not this file.
 */

window.__ModuleLoader__.load({
  id: 'dsh-gateway-totp',
  factory(require) {
    const React = require('react')
    const { createElement: h } = React

    /** Locale dictionaries, flat `dotted.key` maps as the locale service expects. */
    const dictionaries = {
      "en": {
        "meta.title": "Gateway sign-in",
        "meta.description": "Optional two-factor sign-in: while no authenticator is bound nothing changes; once bound, opening the Web GUI requires a 6-digit code and every DSH restart invalidates the sessions.",
        "meta.detail": "docs/DETAIL.md",
        "section.label": "Gateway sign-in",
        "section.title": "Gateway sign-in",
        "section.intro": "Adds a 6-digit authenticator code to the Web GUI sign-in. Bind an authenticator to turn it on; remove the binding to go back to DSH's own sign-in.",
        "state.loading": "Loading status…",
        "state.unbound": "Not bound",
        "state.bound": "Bound",
        "state.boundAt": "Bound {date}",
        "state.lastUsed": "Last code used {date}",
        "state.neverUsed": "No code used yet",
        "state.nativeRecord": "DSH's own browser cookies are still valid.",
        "state.noNativeRecord": "DSH's own browser cookies were invalidated when you bound.",
        "bind.button": "Set up an authenticator",
        "bind.heading": "Scan this code",
        "bind.hint": "Open your authenticator app and scan the QR code, or enter the key by hand.",
        "bind.secretLabel": "Setup key",
        "bind.showSecret": "Show setup key",
        "bind.hideSecret": "Hide setup key",
        "bind.codeLabel": "6-digit code from the app",
        "bind.confirm": "Turn on two-factor sign-in",
        "bind.cancel": "Cancel",
        "bind.expired": "The setup code expired. Start again.",
        "bind.remaining": "{count} attempts left.",
        "manage.heading": "Two-factor sign-in is on",
        "manage.rebind": "Replace authenticator",
        "manage.rebindHint": "Enter your current 6-digit code first.",
        "manage.unbind": "Turn off two-factor sign-in",
        "manage.unbindHint": "Enter your current 6-digit code. You will go back to DSH's own sign-in.",
        "manage.codeLabel": "Current 6-digit code",
        "errors.generic": "Something went wrong. Try again.",
        "errors.invalid": "Enter the 6 digits shown in your authenticator app.",
        "errors.mismatch": "That code is not valid. Check your authenticator and try again.",
        "errors.replayed": "That code was already used. Wait for the next one.",
        "errors.locked": "Too many failed attempts. Try again in {time}.",
        "errors.pendingExpired": "The setup code expired. Start again.",
        "errors.tooMany": "Too many failed attempts. Start again.",
        "errors.grant": "This page could not reach the plugin. Reload DSH and try again.",
        "errors.reloadNote": "The binding is saved, but DSH could not reload its sign-in service; existing browser cookies stay valid until the next DSH restart.",
        "done.bound": "Two-factor sign-in is on.",
        "done.unbound": "Two-factor sign-in is off.",
        "ttl.session": "This browser session",
        "ttl.1d": "1 day",
        "ttl.7d": "7 days",
        "ttl.30d": "30 days",
        "manage.revokeAll": "Sign out all browsers",
        "manage.revokeAllHint": "Enter your current 6-digit code. Every browser is signed out and must sign in again. Your authenticator stays bound.",
        "manage.revokeAllConfirm": "Sign out everywhere",
        "done.revokedAll": "All browsers were signed out. Sign in again with a code.",
        "errors.revokeNote": "The binding is intact, but the sign-out could not be completed; existing sessions stay valid until the next DSH restart.",
        "bind.lifetime": "How long this browser stays signed in",
        "bind.lifetimeHint": "Controls the login cookie only. Your authenticator stays bound until you remove it."
      },
      "zh": {
        "meta.title": "网关登录",
        "meta.description": "可选的登录两步验证：未绑定认证器时不改变任何行为；绑定后打开 Web GUI 需要 6 位动态码，DSH 每次重启都会使已登录会话失效。",
        "meta.detail": "docs/DETAIL.md",
        "section.label": "网关登录",
        "section.title": "网关登录",
        "section.intro": "为 Web GUI 登录增加一层 6 位认证器动态码。绑定认证器即开启；解除绑定即回到 DSH 原生登录。",
        "state.loading": "正在读取状态…",
        "state.unbound": "未绑定",
        "state.bound": "已绑定",
        "state.boundAt": "绑定于 {date}",
        "state.lastUsed": "最近一次使用 {date}",
        "state.neverUsed": "尚未使用过动态码",
        "state.nativeRecord": "DSH 原生浏览器 cookie 仍然有效。",
        "state.noNativeRecord": "绑定后 DSH 原生浏览器 cookie 已失效。",
        "bind.button": "开始绑定认证器",
        "bind.heading": "扫描这个二维码",
        "bind.hint": "用认证器 App 扫描二维码，或手动输入密钥。",
        "bind.secretLabel": "设置密钥",
        "bind.showSecret": "显示设置密钥",
        "bind.hideSecret": "隐藏设置密钥",
        "bind.codeLabel": "App 中的 6 位动态码",
        "bind.confirm": "开启两步验证",
        "bind.cancel": "取消",
        "bind.expired": "设置码已过期，请重新开始。",
        "bind.remaining": "还可尝试 {count} 次。",
        "manage.heading": "两步验证已开启",
        "manage.rebind": "更换认证器",
        "manage.rebindHint": "请先输入当前有效的 6 位动态码。",
        "manage.unbind": "关闭两步验证",
        "manage.unbindHint": "请输入当前有效的 6 位动态码。之后将回到 DSH 原生登录。",
        "manage.codeLabel": "当前 6 位动态码",
        "errors.generic": "操作失败，请重试。",
        "errors.invalid": "请输入认证器上的 6 位数字。",
        "errors.mismatch": "验证码不正确，请检查认证器后重试。",
        "errors.replayed": "该验证码已被使用，请等待下一个。",
        "errors.locked": "尝试次数过多，请在 {time} 后重试。",
        "errors.pendingExpired": "设置码已过期，请重新开始。",
        "errors.tooMany": "尝试次数过多，请重新开始。",
        "errors.grant": "本页无法连接插件，请刷新 DSH 后重试。",
        "errors.reloadNote": "绑定已保存，但 DSH 未能重载登录服务；现有浏览器 cookie 将在下次 DSH 重启前继续有效。",
        "done.bound": "两步验证已开启。",
        "done.unbound": "两步验证已关闭。",
        "ttl.session": "本次浏览器会话",
        "ttl.1d": "1 天",
        "ttl.7d": "7 天",
        "ttl.30d": "30 天",
        "manage.revokeAll": "退出所有浏览器",
        "manage.revokeAllHint": "请输入当前 6 位动态码。所有浏览器都会退出，需要重新登录。认证器绑定保留。",
        "manage.revokeAllConfirm": "全部退出",
        "done.revokedAll": "所有浏览器已退出，请重新输码登录。",
        "errors.revokeNote": "绑定完好，但退出未能完成；现有会话将在下次 DSH 重启前继续有效。",
        "bind.lifetime": "本浏览器保持登录多久",
        "bind.lifetimeHint": "只控制登录 cookie 的有效期。认证器绑定会一直保留，直到你主动解除。"
      }
    }


/**
 * React is supplied by the browser module table through `client.js`; this
 * module never imports it, so the page keeps one React.
 */
/**
 * Install the React namespace this module renders with.
 * @param {object} namespace - the `react` module face.
 * @returns {void}
 */

/** Locale namespace owned by this plugin. */
const NS = 'gateway-totp'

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
function GatewayTotpCard({ t }) {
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
function GatewayTotpSection(props) {
  const t = props?.t ?? (key => key)
  return GatewayTotpCard({ t })
}


    /**
     * Register the settings page.
     * @param {object} ctx - the Client plugin context.
     * @returns {void}
     */
    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, dictionaries), 'gateway-totp: dictionaries')
      ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'gateway-totp',
        order: 30,
        label: () => t('section.label'),
        locale: NS,
      }, props => GatewayTotpSection({ ...props, t }))), 'gateway-totp: settings section')
    }

    return {
      inject: ['slots', 'locale'],
      apply,
    }
  },
})
