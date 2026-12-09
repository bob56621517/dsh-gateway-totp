/**
 * Server-rendered HTML for the two surfaces that are not the DSH settings card:
 * the verification page served by the fallback seat (§4.3), and the small
 * status page the settings card calls into.
 *
 * Everything is inline: no external stylesheet, font, script, or image, so the
 * page works on a host with no outbound network and can be served from the
 * fallback seat before any static asset is reachable.
 * @module dsh-gateway-totp/host/pages
 */

import { TTL_OPTIONS } from './session.js'

/**
 * Escape text for HTML element content and attribute values.
 * @param {unknown} value - text to escape.
 * @returns {string} the escaped text.
 */
export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Labels for one locale. Unknown locales fall back to English.
 */
const STRINGS = {
  en: {
    title: 'Sign in',
    heading: 'Two-factor verification',
    intro: 'Enter the 6-digit code from your authenticator app.',
    code: 'Verification code',
    lifetime: 'Stay signed in for',
    ttlSession: 'This browser session',
    ttl1d: '1 day',
    ttl7d: '7 days',
    ttl30d: '30 days',
    submit: 'Verify',
    invalidCode: 'Enter the 6 digits shown in your authenticator app.',
    wrongCode: 'That code is not valid. Check your authenticator and try again.',
    replayedCode: 'That code was already used. Wait for the next one.',
    locked: 'Too many failed attempts. Try again after {time}.',
    attemptsLeft: '{count} attempts left.',
    clockHint: 'If the code keeps failing, check that this machine\u2019s clock is correct.',
    wrongMethod: 'Method not allowed.',
  },
  zh: {
    title: '登录',
    heading: '两步验证',
    intro: '请输入认证器中的 6 位动态码。',
    code: '验证码',
    lifetime: '保持登录',
    ttlSession: '本次浏览器会话',
    ttl1d: '1 天',
    ttl7d: '7 天',
    ttl30d: '30 天',
    submit: '验证',
    invalidCode: '请输入认证器上的 6 位数字。',
    wrongCode: '验证码不正确，请检查认证器后重试。',
    replayedCode: '该验证码已被使用，请等待下一个。',
    locked: '尝试次数过多。请在 {time} 后重试。',
    attemptsLeft: '还可尝试 {count} 次。',
    clockHint: '如果反复失败，请确认本机时钟准确。',
    wrongMethod: '不支持的请求方法。',
  },
}

/**
 * Pick the label table for a locale tag.
 * @param {string|undefined} locale - an `Accept-Language` tag or config value.
 * @returns {object} that locale's labels.
 */
export function stringsFor(locale) {
  if (typeof locale === 'string' && locale.toLowerCase().startsWith('zh')) return STRINGS.zh
  return STRINGS.en
}

/** Shared page styling: plain, system-font, light/dark aware. */
const STYLE = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100vh; display: grid; place-items: center;
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  background: Canvas; color: CanvasText; padding: 24px;
}
main {
  width: 100%; max-width: 24rem; padding: 2rem;
  border: 1px solid color-mix(in srgb, CanvasText 14%, transparent);
  border-radius: 14px; background: color-mix(in srgb, Canvas 92%, CanvasText 8%);
}
h1 { margin: 0 0 .35rem; font-size: 1.25rem; line-height: 1.3; }
p.intro { margin: 0 0 1.25rem; font-size: .9rem; opacity: .75; }
label { display: block; font-size: .8rem; font-weight: 600; margin-bottom: .35rem; opacity: .8; }
input[type="text"] {
  width: 100%; padding: .7rem .8rem; font-size: 1.5rem; letter-spacing: .35em;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; text-align: center;
  border: 1px solid color-mix(in srgb, CanvasText 22%, transparent); border-radius: 9px;
  background: Canvas; color: CanvasText;
}
input[type="text"]:focus { outline: 2px solid color-mix(in srgb, CanvasText 45%, transparent); outline-offset: 1px; }
select {
  width: 100%; padding: .55rem .6rem; font-size: .9rem; border-radius: 9px;
  border: 1px solid color-mix(in srgb, CanvasText 22%, transparent);
  background: Canvas; color: CanvasText;
}
button {
  width: 100%; margin-top: 1.1rem; padding: .75rem; font-size: .95rem; font-weight: 600;
  border-radius: 9px; border: 1px solid color-mix(in srgb, CanvasText 25%, transparent);
  background: CanvasText; color: Canvas; cursor: pointer;
}
button:hover { opacity: .88; }
.field { margin-bottom: .9rem; }
.error {
  margin: 0 0 1rem; padding: .6rem .7rem; font-size: .85rem; border-radius: 8px;
  background: color-mix(in srgb, #d33 14%, transparent);
  border: 1px solid color-mix(in srgb, #d33 40%, transparent);
}
.hint { margin: .9rem 0 0; font-size: .75rem; opacity: .6; }
`.trim()

/**
 * Render a complete HTML document.
 * @param {object} options - document parts.
 * @param {string} options.title - the `<title>`.
 * @param {string} options.body - trusted markup for `<body>`.
 * @param {string} [options.lang] - the `lang` attribute.
 * @returns {string} the document.
 */
function document({ title, body, lang = 'en' }) {
  return '<!doctype html>'
    + `<html lang="${escapeHtml(lang)}">`
    + '<head>'
    + '<meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<meta name="robots" content="noindex, nofollow">'
    + '<meta name="color-scheme" content="light dark">'
    + `<title>${escapeHtml(title)}</title>`
    + `<style>${STYLE}</style>`
    + '</head>'
    + `<body>${body}</body>`
    + '</html>'
}

/**
 * Format a remaining lockout for display.
 * @param {number} milliseconds - time left.
 * @returns {string} a short duration such as `12 min 30 s`.
 */
export function formatDuration(milliseconds) {
  const total = Math.max(0, Math.ceil(milliseconds / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes === 0) return `${seconds}s`
  return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds}s`
}

/**
 * Render the verification page.
 * @param {object} [options] - page state.
 * @param {string} [options.locale] - locale tag.
 * @param {string} [options.next] - path to return to after success.
 * @param {string} [options.defaultTtl] - preselected lifetime.
 * @param {object} [options.error] - an error to show.
 * @param {'invalid'|'wrong'|'replayed'|'locked'|'method'} [options.error.kind] - error kind.
 * @param {number} [options.error.remaining] - attempts left, when applicable.
 * @param {number} [options.error.lockRemaining] - lockout left in ms.
 * @returns {string} the HTML document.
 */
export function verifyPage(options = {}) {
  const strings = stringsFor(options.locale)
  const ttlLabels = {
    session: strings.ttlSession,
    '1d': strings.ttl1d,
    '7d': strings.ttl7d,
    '30d': strings.ttl30d,
  }
  const selected = TTL_OPTIONS.includes(options.defaultTtl) ? options.defaultTtl : 'session'
  const optionsMarkup = TTL_OPTIONS
    .map(ttl => `<option value="${ttl}"${ttl === selected ? ' selected' : ''}>${escapeHtml(ttlLabels[ttl])}</option>`)
    .join('')

  let errorMarkup = ''
  const error = options.error
  if (error !== undefined) {
    let message = ''
    if (error.kind === 'invalid') message = strings.invalidCode
    else if (error.kind === 'wrong') message = strings.wrongCode
    else if (error.kind === 'replayed') message = strings.replayedCode
    else if (error.kind === 'locked') message = strings.locked.replace('{time}', formatDuration(error.lockRemaining ?? 0))
    else if (error.kind === 'method') message = strings.wrongMethod
    let suffix = ''
    if (error.kind === 'wrong' && typeof error.remaining === 'number' && error.remaining > 0) {
      suffix = ` ${strings.attemptsLeft.replace('{count}', String(error.remaining))}`
    }
    errorMarkup = `<p class="error" role="alert">${escapeHtml(message + suffix)}</p>`
  }

  const body = '<main>'
    + `<h1>${escapeHtml(strings.heading)}</h1>`
    + `<p class="intro">${escapeHtml(strings.intro)}</p>`
    + errorMarkup
    + '<form method="post" action="" autocomplete="off">'
    + `<input type="hidden" name="next" value="${escapeHtml(options.next ?? '/')}">`
    + `<div class="field"><label for="code">${escapeHtml(strings.code)}</label>`
    + '<input id="code" name="code" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="6" '
    + 'autocomplete="one-time-code" autocapitalize="off" spellcheck="false" autofocus required></div>'
    + `<div class="field"><label for="ttl">${escapeHtml(strings.lifetime)}</label>`
    + `<select id="ttl" name="ttl">${optionsMarkup}</select></div>`
    + `<button type="submit">${escapeHtml(strings.submit)}</button>`
    + '</form>'
    + `<p class="hint">${escapeHtml(strings.clockHint)}</p>`
    + '</main>'

  const lang = strings === STRINGS.zh ? 'zh-CN' : 'en'
  return document({ title: strings.title, body, lang })
}

/**
 * Render a plain message page, used for terminal states such as a bad method,
 * an invalid redirect target, or an unbound plugin.
 * @param {object} options - page state.
 * @param {string} options.title - the page title.
 * @param {string} options.message - the message body.
 * @returns {string} the HTML document.
 */
export function messagePage({ title, message }) {
  const body = '<main>'
    + `<h1>${escapeHtml(title)}</h1>`
    + `<p class="intro">${escapeHtml(message)}</p>`
    + '</main>'
  return document({ title, body })
}