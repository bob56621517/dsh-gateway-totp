# Gateway sign-in

Optional two-factor sign-in for the DeepSeek Harness Web GUI.

## What it does

While no authenticator is bound the plugin changes nothing: DSH keeps its own
sign-in, and the only addition is a settings page where you can set one up.

Once an authenticator is bound, opening the Web GUI asks for a 6-digit code.
You choose how long that browser stays signed in — the browser session, one
day, seven days, or thirty days. Every DSH restart invalidates all sessions
regardless of the chosen lifetime.

## Setup

1. Open **Settings → Gateway sign-in**.
2. Select **Set up an authenticator**.
3. Scan the QR code, or select **Show setup key** and enter the key by hand.
4. Enter the 6-digit code the app shows, choose how long this browser should
   stay signed in, and confirm.

Binding takes effect immediately: this browser is signed in without asking for
a second code, and DSH's own browser cookies are invalidated.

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

## Settings

The plugin row's `config` accepts:

| Field | Default | Meaning |
|---|---|---|
| `issuer` | `DSH` | Issuer shown by the authenticator app |
| `accountLabel` | `owner` | Account label shown by the authenticator app |
| `secureCookie` | `true` | Mark the session cookie `Secure` |
| `cookieName` | `dsh-gw-session` | Session cookie name |
| `defaultTtl` | `session` | Preselected lifetime |
| `maxFailures` | `5` | Failed codes before a lockout |
| `lockoutSeconds` | `900` | Lockout length |
| `rebindCooldownSeconds` | `60` | Reserved for the rebind flow |
| `sessionMaxAgeHours` | `12` | Server-side bound for the browser-session lifetime |
| `locale` | — | Force the verification page language (`en`, `zh`) |

## Limitations

- DSH's `/api` and WebSocket routes are named routes that a plugin cannot
  intercept. Their access still rests on DSH's own authentication, so a leaked
  startup URL remains usable against the API. Do not share that URL.
- The startup URL printed by DSH still carries its token even while the plugin
  is bound; a plugin cannot change what DSH prints.
- TOTP depends on the host clock. Keep NTP running.
- The TOTP secret is stored in `.credentials.yaml`, which is plain text
  protected by file permissions only; a backup of that file is a backup of the
  secret.
- Static assets remain public, matching DSH's own behaviour.

## Package layout

- `index.js` — Host entry: routes, mode switch, fallback decoration.
- `lib/host/*.js` — TOTP, session cookies, storage, mode, pages, QR encoder.
- `client.js` — Client entry: the settings page.
- `locale/*.json` — display metadata and card copy.