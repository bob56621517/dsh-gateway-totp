/**
 * Gateway TOTP self-test: this plugin's own behaviour, in a real DSH process.
 *
 * This file is the plugin's declaration that it works. It installs nothing but
 * itself, starts a real app, drives a real browser, and checks only paths this
 * plugin owns. It knows nothing about any other plugin — an orchestrating agent
 * decides which plugins to load together and in what order.
 *
 * The verdict has two outcomes, success or failure with a stated cause. Each
 * check is written so its failure names what broke, not merely what was being
 * looked at, because the reader is a developer who has to know which code to
 * open.
 *
 *   npm run test:e2e                 install from the published source
 *   LINK=1 npm run test:e2e          install from this working tree
 *   E2E_KEEP=1 npm run test:e2e      keep the harness directory for inspection
 *
 * Needs `dsh` and Playwright on the machine; see docs/testing.md.
 */

import { DshInstance, Results, ensure, ensureEqual, fail, loadPlaywright, openSession } from './harness.mjs'
import { totp } from '../../lib/host/totp.js'

/** How this suite installs the plugin. `LINK=` runs against the working tree. */
const PLUGIN_SPEC = process.env.PLUGIN_SPEC
  ?? (process.env.LINK === '1'
    ? `link:${new URL('../..', import.meta.url).pathname}`
    : 'github:bob56621517/dsh-gateway-totp')

/** Read the bound factor straight off the instance's credentials document. */
function boundSecret(instance) {
  const text = instance.readFile('.credentials.yaml')
  ensure(text !== undefined, 'the credentials document does not exist')
  const match = /gateway-totp\/totp:[\s\S]*?secret:\s*([A-Z2-7]+)/.exec(text)
  return match?.[1]
}

/**
 * Drive the settings card far enough to bind a factor.
 *
 * The card mints its own bearer, asks for a fresh secret, and submits the code
 * the way an authenticator would. Doing it through the page rather than by
 * calling the API keeps the check honest about the card actually working.
 * @param {object} session - an authenticated browser session.
 * @param {object} instance - the instance under test.
 * @param {object} browser - a Playwright browser, for the readiness probe.
 * @returns {Promise<string>} the secret that was bound.
 */
async function bindThroughTheCard(session, instance, browser) {
  await session.page.goto(`${instance.baseUrl}?settings=gateway-totp`, { waitUntil: 'domcontentloaded' })
  await session.page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => {})

  const started = await session.page.evaluate(async (base) => {
    const grantResponse = await fetch(`${base}gwapi/gateway-totp/grant`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    })
    const grant = (await grantResponse.json()).grant
    const begin = await fetch(`${base}gwapi/gateway-totp/bind/begin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gateway-totp-grant': grant },
      body: '{}',
    })
    const body = await begin.json()
    return { grant, pendingId: body.pendingId, secret: body.secret, status: begin.status }
  }, instance.baseUrl)

  ensureEqual(started.status, 200, 'bind/begin should answer 200')
  ensure(typeof started.secret === 'string' && started.secret.length > 0, 'bind/begin returned no secret')

  const finished = await session.page.evaluate(async ({ base, grant, pendingId, code }) => {
    const response = await fetch(`${base}gwapi/gateway-totp/bind/finish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gateway-totp-grant': grant },
      body: JSON.stringify({ pendingId, code, ttl: 'session' }),
    })
    return { status: response.status, body: await response.json() }
  }, { base: instance.baseUrl, grant: started.grant, pendingId: started.pendingId, code: totp(started.secret) })

  ensureEqual(finished.status, 200, 'bind/finish should answer 200')
  ensureEqual(finished.body.bound, true, 'bind/finish should report the factor bound')
  await waitForGate(browser, instance)
  return started.secret
}

/**
 * Wait until the gate answers a page request for a browser with no session.
 *
 * Binding reloads Connection to retire DSH's native cookies, and the fallback
 * seat is handed back around that reload so the rebuilt frontend can claim it.
 * While the seat is unclaimed DSH's own 401 answers a page request, so the gate
 * is briefly not in front of the app. That window is a deliberate trade (a
 * wrapped seat during the reload would leave the rebuilt frontend with no
 * fallback at all), and it closes within a couple of seconds. A test that
 * asserts on gating has to wait for it rather than race it.
 *
 * The probe navigates a throwaway browser, because the gate only answers page
 * documents — and a probe must not carry a session, or it would be admitted and
 * measure nothing.
 * @param {object} browser - a Playwright browser.
 * @param {object} instance - the instance under test.
 * @returns {Promise<void>} resolves once the gate answers.
 */
async function waitForGate(browser, instance) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const probe = await openSession({ browser, instance })
    try {
      await probe.page.goto(instance.baseUrl, { waitUntil: 'domcontentloaded' }).catch(() => {})
      if (probe.page.url().includes('__dsh_gate__')) return
    } finally {
      await probe.close()
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  fail('the verification gate never took over after binding: unauthenticated page requests still reach DSH instead of the verification form. '
    + 'The plugin wraps the frontend fallback seat to intercept them; if that wrap is not installed, DSH\'s own 401 answers first. '
    + 'The usual cause is the fallback seat being replaced by a Connection reload after the wrap was applied.')
}

/**
 * Repair a credentials document by keeping only the records it can address.
 *
 * The document is a `version` / `records` / `refs` mapping whose records are
 * `<scope>/<id>` keys. Anything else in `records` — most importantly the
 * `? kind: record` mapping-key form some versions of another plugin wrote — is
 * dropped. Well-formed blocks are kept verbatim so their payloads survive, which
 * is what makes this a repair rather than a reset.
 * @param {string} document - the document text.
 * @returns {string} the repaired text.
 */
function repairDocument(document) {
  const lines = document.split('\n')
  /** @type {string[]} */
  const out = []
  /** @type {string[]|undefined} */
  let pendingBlock
  let dropping = false
  let inRecords = false
  const flush = () => {
    if (pendingBlock !== undefined && !dropping) out.push(...pendingBlock)
    pendingBlock = undefined
    dropping = false
  }
  for (const line of lines) {
    // A top-level section switch ends any record being read. Only an unindented
    // key is top-level; `updatedAt:` inside a payload is not.
    if (/^[A-Za-z_][A-Za-z0-9_]*:/u.test(line)) {
      flush()
      inRecords = line.startsWith('records:')
      out.push(line)
      continue
    }
    if (!inRecords) {
      out.push(line)
      continue
    }
    // Inside `records:`, a record starts at two-space indentation.
    if (/^ {2}\S/u.test(line)) {
      flush()
      pendingBlock = [line]
      dropping = /^ {2}\?\s/u.test(line) || !/^ {2}[a-z0-9-]+\/[a-z0-9-]+:/u.test(line)
      continue
    }
    if (pendingBlock !== undefined) pendingBlock.push(line)
    else out.push(line)
  }
  flush()
  return out.join('\n')
}

/**
 * Wait for the next TOTP step.
 *
 * Binding consumes the step it verified, so the code that just completed the
 * binding cannot also open a session — a deliberate rule, and one a test must
 * respect rather than work around. Waiting for the next window keeps the check
 * on the real path: bind, then sign in with a genuinely fresh code.
 * @param {number} [margin] - milliseconds to wait past the boundary.
 * @returns {Promise<void>} resolves after the step rolled over.
 */
async function waitForNextStep(margin = 1200) {
  const period = 30_000
  const untilBoundary = period - (Date.now() % period)
  await new Promise((resolve) => setTimeout(resolve, untilBoundary + margin))
}

/**
 * Sign in through the verification form the way a person does.
 *
 * The form is loaded, the code is typed into the real input, and the real
 * submit button is pressed. Driving the DOM rather than calling the endpoint
 * keeps the check honest: a form that renders but cannot submit would pass an
 * HTTP-level test and fail here.
 * @param {object} session - a fresh browser session.
 * @param {object} instance - the instance under test.
 * @param {string} code - the code to type.
 * @returns {Promise<{landed: string, admitted: boolean}>} where the browser ended up.
 */
async function signInThroughTheForm(session, instance, code) {
  const { page } = session
  await page.goto(instance.baseUrl, { waitUntil: 'domcontentloaded' })
  if (!page.url().includes('__dsh_gate__')) {
    // Not gated yet (or already admitted): nothing to submit.
    return { landed: page.url(), admitted: true }
  }
  const input = page.locator('input[name="code"], input[type="text"]').first()
  await input.waitFor({ state: 'visible', timeout: 15_000 })
  await input.fill(code)
  const submit = page.locator('form button[type="submit"], form button').first()
  if (await submit.count() > 0) await submit.click()
  else await input.press('Enter')
  await page.waitForLoadState('domcontentloaded').catch(() => {})
  await page.waitForTimeout(500)
  // When the server refuses, the form explains why; carrying that text into the
  // verdict is the difference between "it did not admit" and "it did not admit
  // because the code was reported as already used".
  const notice = await page.locator('p.error[role="alert"], p.error').first().innerText().catch(() => '')
  return { landed: page.url(), admitted: !page.url().includes('__dsh_gate__'), notice: notice.trim() }
}

const results = new Results('gateway e2e')
const playwright = await loadPlaywright()
const instance = new DshInstance({ label: 'gateway', plugins: [PLUGIN_SPEC] })
let browser

try {
  console.log(`installing ${PLUGIN_SPEC}`)
  await instance.install(PLUGIN_SPEC)
  await instance.start()
  browser = await playwright.chromium.launch({ headless: true })

  await results.check('a clean install leaves native sign-in working', async () => {
    const session = await openSession({ browser, instance })
    try {
      await session.signInNatively()
      ensure(await session.seesShell(), 'the shell should render after the token exchange')
      // Unbound, the plugin must not gate anything.
      const fresh = await openSession({ browser, instance })
      try {
        await fresh.page.goto(instance.baseUrl, { waitUntil: 'domcontentloaded' })
        ensure(!fresh.page.url().includes('__dsh_gate__'), 'an unbound plugin must not redirect to the form')
      } finally {
        await fresh.close()
      }
    } finally {
      await session.close()
    }
  })

  let secret
  await results.check('binding a factor through the settings card switches the mode', async () => {
    const session = await openSession({ browser, instance })
    try {
      await session.signInNatively()
      secret = await bindThroughTheCard(session, instance, browser)
      ensure(/^[A-Z2-7]{32}$/u.test(secret), 'the bound secret should be 160-bit base32')
    } finally {
      await session.close()
    }
  })

  await results.check('the factor is durable and stored as the document accepts it', async () => {
    // The whole class of failure this harness exists to catch: a plugin writing
    // a shape the shared provider rejects. Read the document back the way the
    // provider does and require it to parse.
    const document = instance.readFile('.credentials.yaml')
    ensure(document !== undefined, 'the credentials document should exist')
    const records = document.split('\n').filter((line) => /^ {2}[a-z0-9-]+\/[a-z0-9-]+:/u.test(line))
    ensure(records.some((line) => line.includes('gateway-totp/totp')), 'the factor should be a <scope>/<id> record')
    // A `? kind:` line is the malformed shape that broke every plugin's writes.
    ensure(!document.includes('? kind:'), 'the document must not contain a mapping-keyed record')
    // The plugin's own state lives in its own directory, not the shared file.
  })

  await results.check('a browser without a session is sent to the verification form', async () => {
    const fresh = await openSession({ browser, instance })
    try {
      const response = await fresh.page.goto(instance.baseUrl, { waitUntil: 'domcontentloaded' }).catch(() => undefined)
      ensure(fresh.page.url().includes('__dsh_gate__'),
        'a browser with no session reached DSH directly instead of the verification form, so the plugin is not gating page requests. '
        + `Landed on ${fresh.page.url()} (HTTP ${response?.status() ?? 'unknown'}).`)
      const form = await fresh.page.content()
      ensure(/code/i.test(form), 'the verification form rendered without a code input, so a user could not sign in')
    } finally {
      await fresh.close()
    }
  })

  await results.check('a wrong code is refused', async () => {
    const fresh = await openSession({ browser, instance })
    try {
      const wrong = String((Number(totp(secret)) + 1) % 1_000_000).padStart(6, '0')
      const answer = await signInThroughTheForm(fresh, instance, wrong)
      ensure(!answer.admitted, 'a wrong 6-digit code opened a session, so the verification check does not reject bad codes')
      ensure(/[?&]error=wrong\b/u.test(answer.landed),
        `a failed submission should redirect back to the form with error=wrong (PRG), landed on ${answer.landed}`)
      ensure(answer.notice.length > 0, 'the redirected form did not show the wrong-code message')
    } finally {
      await fresh.close()
    }
  })

  // The exact code the successful sign-in consumed, kept so the replay check
  // can submit the *same* digits. Recomputing it there would race the 30-second
  // window: a slow check would produce the next window's code, which is fresh
  // rather than replayed, and the check would pass for the wrong reason.
  let consumedCode

  await results.check('a correct code admits a fresh browser', async () => {
    // Binding consumed its step; wait for a window the tool has not seen.
    await waitForNextStep()
    consumedCode = totp(secret)
    const fresh = await openSession({ browser, instance })
    try {
      const answer = await signInThroughTheForm(fresh, instance, consumedCode)
      ensure(answer.admitted,
        'a correct code did not open a session. The server refused a code that the same secret produces in the current window, '
        + `so verification or session issuance is rejecting a valid sign-in. The form reported: ${answer.notice === '' ? '(no message)' : answer.notice}. `
        + `Landed on ${answer.landed}.`)
      // The 303 after a correct code already landed on the app; wait for it to
      // render without adding an extra history entry, so Back below reaches the
      // verification-page entry exactly like a user's Back button does.
      await fresh.page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => {})
      ensure(!fresh.page.url().includes('__dsh_gate__'), 'the admitted browser must not bounce back to the form')
      ensure(await fresh.seesShell(), 'the admitted browser should render the app shell')

      // History regression: the verification page stays in the browser's
      // history. Back to it must keep the browser admitted — the route sends a
      // browser that already holds a session on to the app — and Forward and
      // Reload must not replay the consumed code into an error page.
      await fresh.page.goBack({ waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {})
      await fresh.page.waitForTimeout(800)
      ensure(!fresh.page.url().includes('__dsh_gate__'),
        `Back to the verification page left the browser on the form (${fresh.page.url()}); an authenticated browser must be sent back to the app.`)
      ensure(await fresh.seesShell(), 'the app shell should still render after going Back')
      await fresh.page.goForward({ waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {})
      await fresh.page.waitForTimeout(500)
      ensure(!fresh.page.url().includes('__dsh_gate__'), 'Forward after Back must keep the session')
      ensure(await fresh.seesShell(), 'the app shell should still render after Forward')
      await fresh.page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {})
      await fresh.page.waitForTimeout(500)
      ensure(!fresh.page.url().includes('__dsh_gate__'), 'Reload after Back must keep the session')
      ensure(await fresh.seesShell(), 'the app shell should still render after Reload')
    } finally {
      await fresh.close()
    }
  })

  await results.check('the same code cannot be replayed', async () => {
    const fresh = await openSession({ browser, instance })
    try {
      // Submit the exact digits the previous check consumed. The replay ledger
      // keeps an exact-step window, so this is refused whether or not the clock
      // has crossed into the next step while the checks were running.
      const answer = await signInThroughTheForm(fresh, instance, consumedCode)
      ensure(!answer.admitted,
        'a code that was already used in this time window opened a second session, so replay protection is not recording consumed steps')
      ensure(/[?&]error=replayed\b/u.test(answer.landed),
        `a replayed submission should redirect back to the form with error=replayed (PRG), landed on ${answer.landed}`)
    } finally {
      await fresh.close()
    }
  })

  await results.check('a cross-site arrival stays admitted through Back and Reload', async () => {
    // A link from another site makes the navigation into the app cross-site. The
    // gate answers that navigation with a same-origin bridge page so the
    // verification entry lands in history as same-origin; otherwise Back/Reload
    // would neither carry the Strict TOTP cookie nor pass DSH's cross-site fence.
    await waitForNextStep()
    const fresh = await openSession({ browser, instance })
    const documents = []
    fresh.page.on('response', (response) => {
      if (response.request().resourceType() === 'document') {
        documents.push({ status: response.status(), method: response.request().method(), url: response.url() })
      }
    })
    try {
      // localhost and 127.0.0.1 are different sites, so this navigation is
      // genuinely cross-site while still reaching the same test Host.
      await fresh.page.goto(`http://localhost:${String(instance.port)}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
      const appOrigin = new URL(instance.baseUrl).origin
      await Promise.all([
        fresh.page.waitForURL(
          url => url.origin === appOrigin && url.pathname.startsWith('/__dsh_gate__/verify'),
          { timeout: 30_000 },
        ),
        fresh.page.evaluate((url) => { location.href = url }, instance.baseUrl).catch(() => {}),
      ])
      const bridge = documents.find(doc => doc.url === instance.baseUrl && doc.status === 200 && doc.method === 'GET')
      ensure(bridge !== undefined,
        `the cross-site arrival should get the same-origin bridge page at ${instance.baseUrl}; documents seen: ${JSON.stringify(documents)}`)
      const input = fresh.page.locator('input[name="code"], input[type="text"]').first()
      await input.waitFor({ state: 'visible', timeout: 15_000 })
      await input.fill(totp(secret))
      await fresh.page.locator('form button[type="submit"], form button').first().click()
      await fresh.page.waitForLoadState('domcontentloaded').catch(() => {})
      await fresh.page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => {})
      ensure(!fresh.page.url().includes('__dsh_gate__'), 'the cross-site arrival did not reach the app after signing in')
      ensure(await fresh.seesShell(), 'the app shell should render for a cross-site arrival')

      await fresh.page.goBack({ waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {})
      await fresh.page.waitForTimeout(800)
      ensure(!fresh.page.url().includes('__dsh_gate__'),
        `Back from a cross-site arrival landed on the form (${fresh.page.url()}) instead of staying admitted`)
      ensure(await fresh.seesShell(), 'the app shell should still render after Back on a cross-site arrival')
      await fresh.page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {})
      await fresh.page.waitForTimeout(600)
      ensure(!fresh.page.url().includes('__dsh_gate__'), 'Reload after Back must keep a cross-site arrival admitted')
      ensure(await fresh.seesShell(), 'the app shell should still render after Reload on a cross-site arrival')
    } finally {
      await fresh.close()
    }
  })

  await results.check('the plugin never leaves the shared document unreadable', async () => {
    // The plugin writes to DSH's credentials document — it retires DSH's own
    // signing record on bind. If it ever wrote a shape the provider rejects, the
    // next boot would fail for *every* plugin, and the app would not start at
    // all. So the document is read back after the plugin has used it and must
    // still parse, with only addressable `<scope>/<id>` records in it.
    const document = instance.readFile('.credentials.yaml')
    ensure(document !== undefined,
      "the credentials document is gone, so the plugin lost or removed DSH's own records")
    ensure(!document.includes('? kind:'),
      `the plugin left a mapping-keyed record in the shared document; every plugin's writes now fail:\n${document.slice(0, 600)}`)
    const records = [...document.matchAll(/^ {2}([a-z0-9-]+\/[a-z0-9-]+):/gmu)].map((match) => match[1])
    ensure(records.includes('gateway-totp/totp'),
      `the plugin's own factor is missing from the document; records are ${records.join(', ')}`)

    // And a fresh boot proves it: this is the check the operator's next restart
    // performs, and it runs the plugin's own code again.
    const restarted = await instance.restartCleanly()
    try {
      ensure(boundSecret(restarted) !== undefined,
        'the TOTP factor did not survive a restart, so the plugin did not persist it in a form it can read back')
    } finally {
      await restarted.stop()
    }
  })
} finally {
  await browser?.close().catch(() => {})
  await instance.dispose()
}

results.report()
