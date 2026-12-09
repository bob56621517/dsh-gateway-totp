import { readFileSync, writeFileSync } from 'node:fs'

const root = '/home/dsh/dsh_plugins/dsh-gateway-totp'
let body = readFileSync(`${root}/lib/client/settings.js`, 'utf8')
// Drop the module header and the ES module surface so the body can live in the factory.
body = body.replace(/^\/\*\*[\s\S]*?\*\/\n/, '')
body = body.replace(/export function useReact\([\s\S]*?\n\}\n/, '')
body = body.replace('export const NS =', 'const NS =')
body = body.replace(/export (function|const|class) /g, '$1 ')
body = body.replace(/\bReact\.(useState|useEffect|useCallback|useMemo|useRef)\(/g, 'React.$1(')

const en = JSON.parse(readFileSync(`${root}/locale/en.json`, 'utf8'))
const zh = JSON.parse(readFileSync(`${root}/locale/zh.json`, 'utf8'))

const header = `/**
 * dsh-gateway-totp — Client half.
 *
 * Registers one settings page under \`settings.section\`. The card binds an
 * authenticator, or manages an existing binding, through the plugin's own
 * \`/gwapi/gateway-totp\` API.
 *
 * This is one self-contained file on purpose: a dynamic Client half is loaded
 * by specifier from the host's module table, which resolves only registered
 * package rows, so it cannot import a subpath of its own package. React
 * arrives through \`require('react')\` from the page's single copy, and the
 * locale dictionaries are inlined for the same reason.
 *
 * Generated from \`lib/client/settings.js\` and \`locale/*.json\` by
 * \`scripts/build-client.mjs\`; edit those sources, not this file.
 */

window.__ModuleLoader__.load({
  id: 'dsh-gateway-totp',
  factory(require) {
    const React = require('react')
    const { createElement: h } = React

    /** Locale dictionaries, flat \`dotted.key\` maps as the locale service expects. */
    const dictionaries = ${JSON.stringify({ en, zh }, null, 2).split('\n').map((line, i) => (i === 0 ? line : '    ' + line)).join('\n')}

`

const footer = `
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
`
writeFileSync(`${root}/client.js`, header + body + footer)
console.log('client.js rebuilt')
