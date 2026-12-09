# dsh-gateway-totp

Optional TOTP two-factor sign-in for the DeepSeek Harness Web GUI.

## What it does

While no authenticator is bound the plugin changes nothing: DSH keeps its own
sign-in, and the only addition is a settings page where you can set one up.

Once an authenticator is bound, opening the Web GUI asks for a 6-digit code.
You choose how long that browser stays signed in — the browser session, one
day, seven days, or thirty days. Every DSH restart invalidates all sessions
regardless of the chosen lifetime.

Binding also invalidates DSH's own browser cookies on every other device. The
browser that completes the binding, and any browser that later passes the code
check, receives a limited browser credential so the application backend keeps
working; that credential never outlives the sign-in lifetime you chose.

## Install

Either path works and neither depends on the other.

**From the command line** — `dsh plugin` forwards to pnpm inside the profile
directory, so a Git specifier is enough:

```sh
dsh plugin --profile web add github:OWNER/dsh-gateway-totp
```

**From the plugin catalog** — add the repository's `index.json` URL as an index
source in **Plugins → Add plugin**, then install from there:

```text
https://raw.githubusercontent.com/OWNER/dsh-gateway-totp/main/index.json
https://cdn.jsdelivr.net/gh/OWNER/dsh-gateway-totp@v0.1.0/index.json
```

**Pinned to one commit**:

```sh
dsh plugin --profile web add "git+https://github.com/OWNER/dsh-gateway-totp.git#<40-char-sha>"
```

The plugin is disabled after install; enable its row in **Plugins** to use it.

## Setup

1. Open **Settings → Gateway sign-in**.
2. Select **Set up an authenticator**.
3. Scan the QR code, or select **Show setup key** and enter the key by hand.
4. Enter the 6-digit code the app shows, choose how long this browser should
   stay signed in, and confirm.

Binding takes effect immediately: this browser stays signed in, and DSH's own
browser cookies stop working.

## Managing the binding

The same page shows when the authenticator was bound and when a code was last
used. Replacing the authenticator and turning two-factor sign-in off both
require the current 6-digit code.

## Recovering a lost authenticator

There is no in-page recovery, because that would weaken the second factor.
On the machine running DSH:

1. Edit `~/.dsh/.credentials.yaml` and delete the `gateway-totp/totp` record.
2. Restart DSH.
3. Sign in with the URL DSH prints at startup, then bind a new authenticator.

## How it works

The plugin owns three things, and nothing else:

- **A page guard.** The plugin wraps the Web frontend's fallback route: an
  unauthenticated page request is redirected to the verification form, while
  bundles and other assets stay public exactly as DSH serves them.
- **A mode switch.** Binding stores the factor, deletes DSH's browser signing
  record, and reloads the Connection plugin so every live cookie stops
  verifying. Unbinding reverses it.
- **A backend hand-off.** `/api` and the Remote socket are named routes that no
  plugin can intercept, so a browser that passes the code check also receives a
  browser credential minted with the lifetime bound above. A browser that fails
  the check never reaches the application.

Nothing in DSH is patched or replaced.

## Settings

The plugin row's `config` accepts:

| Field | Default | Meaning |
|---|---|---|
| `issuer` | `DSH` | Issuer shown by the authenticator app |
| `accountLabel` | `owner` | Account label shown by the authenticator app |
| `secureCookie` | `true` | Mark cookies `Secure` |
| `cookieName` | `dsh-gw-session` | Session cookie name |
| `defaultTtl` | `session` | Preselected lifetime |
| `maxFailures` | `5` | Failed codes before a lockout |
| `lockoutSeconds` | `900` | Lockout length |
| `sessionMaxAgeHours` | `12` | Server-side bound for the browser-session lifetime |
| `locale` | — | Force the verification page language (`en`, `zh`) |
| `invalidateLaunchToken` | `false` | Also retire the startup token when binding, so a printed startup URL stops working. Reads a Connection field, so it is off by default |

## Limitations

- The startup URL printed by DSH still carries its token even while the plugin
  is bound, and that URL still exchanges for a working cookie. Set
  `invalidateLaunchToken: true` to retire that token at binding time; without
  it, do not share the startup URL. The token is regenerated on every restart,
  so it has to be retired again after one.
- The backend hand-off reads the signing state Connection keeps in memory. If a
  future DSH release renames it, no credential is minted and the backend
  answers 401 — the plugin fails closed, and you can still recover through the
  steps above.
- TOTP depends on the host clock. Keep NTP running.
- The secret lives in `.credentials.yaml`, which is plain text protected by file
  permissions only; a backup of that file is a backup of every credential.
- Lockouts are counted per client address as reported by the proxy in
  `X-Forwarded-For`; without a proxy that sets it, every client shares the
  address the socket carries.

## Package layout

- `index.js` — Host entry: routes, mode switch, seat management.
- `lib/host/*.js` — TOTP, session cookies, storage, mode, pages, QR encoder,
  fallback guard, backend hand-off.
- `lib/client/settings.js` — the settings card source.
- `client.js` — Client entry generated from that source by
  `scripts/build-client.mjs`.
- `locale/*.json` — display metadata and card copy.

## Development

```sh
node test/run-tests.mjs     # 135 assertions, no dependencies
node scripts/build-client.mjs   # regenerate client.js after editing the card
```

## License

MIT