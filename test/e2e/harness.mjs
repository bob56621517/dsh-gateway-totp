/**
 * End-to-end harness: a real DSH process, real plugins, a real browser.
 *
 * The unit suites under `test/*.test.mjs` answer "does this module behave". They
 * cannot answer the question this harness exists for: "does the product still
 * work once these plugins are loaded together in one process". That question
 * has already been answered wrongly once — a plugin wrote a shape the shared
 * credentials provider rejects, and the failure surfaced in a *different*
 * plugin's sign-in as a bare `internal error`, with the process still running
 * and no log line to explain it. Nothing below the process boundary could have
 * caught it, because every unit passed.
 *
 * So every check here runs against:
 *
 * - a fresh `DSH_HOME`, so a run never touches the operator's real credentials;
 * - a fresh profile assembled from the plugins under test;
 * - a real `dsh web` process on a port nobody else uses;
 * - a real Chromium driven by Playwright, signing in and clicking.
 *
 * The two properties that make this worth the startup cost:
 *
 * 1. **Isolation** — each plugin's suite starts its own process, so one
 *    plugin's breakage cannot be mistaken for another's.
 * 2. **Coexistence** — the combined suite loads every plugin at once, which is
 *    the only way to reproduce a cross-plugin failure before a user does.
 *
 * Requires `@playwright/test` or the `playwright` package to be resolvable; set
 * `PLAYWRIGHT_MODULE` to point at an unusual install.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { tmpdir as nodeTmpdir } from 'node:os'
import { join } from 'node:path'

/** Where the `dsh` launcher lives. */
const DSH_BIN = process.env.DSH_BIN ?? '/home/dsh/app/bin/dsh'

/** Where to find Playwright when it is installed outside a project. */
const PLAYWRIGHT_CANDIDATES = [
  process.env.PLAYWRIGHT_MODULE,
  '/opt/npm-global/lib/node_modules/playwright/index.mjs',
  'playwright',
].filter((value) => typeof value === 'string' && value.length > 0)

/**
 * Resolve Playwright once, so a missing install fails with one clear message
 * instead of one per suite.
 * @returns {Promise<object>} the Playwright module.
 */
export async function loadPlaywright() {
  const failures = []
  for (const candidate of PLAYWRIGHT_CANDIDATES) {
    try {
      return await import(candidate)
    } catch (error) {
      failures.push(`${candidate}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  throw new Error(`e2e: Playwright is not available. Set PLAYWRIGHT_MODULE.\n${failures.join('\n')}`)
}

/**
 * The temp root for harness directories.
 *
 * `os.tmpdir()` honours TMPDIR, and this process inherits a sandbox value from
 * the service unit. `E2E_TMP_ROOT` overrides; otherwise `/tmp` is used, which
 * exists on every platform this harness targets and never lands in a sandbox
 * the run cannot clean up.
 * @returns {string} the temp root.
 */
function realTmpdir() {
  const configured = process.env.E2E_TMP_ROOT
  if (typeof configured === 'string' && configured.length > 0) return configured
  return nodeTmpdir().endsWith('dsh-tmp') ? '/tmp' : nodeTmpdir()
}

/**
 * Pick a port that is free right now.
 *
 * Binding port 0 and reading the assigned port races the DSH launcher for it,
 * so this probes a narrow range instead. A collision only costs a retry, which
 * `waitForReady` reports.
 * @param {number} [from] - first port to try.
 * @returns {Promise<number>} a port with nothing listening.
 */
export async function freePort(from = 3400) {
  for (let port = from; port < from + 200; port++) {
    const free = await new Promise((resolve) => {
      const probe = createServer()
      probe.once('error', () => resolve(false))
      probe.once('listening', () => probe.close(() => resolve(true)))
      probe.listen(port, '127.0.0.1')
    })
    if (free) return port
  }
  throw new Error('e2e: no free port in range')
}

/**
 * A DSH process with its own home, profile and port.
 */
export class DshInstance {
  /**
   * @param {object} options - instance options.
   * @param {string} [options.label] - short name used in logs and temp paths.
   * @param {string[]} [options.plugins] - plugin specifiers to install before start.
   * @param {string} [options.home] - reuse a home directory instead of a fresh one.
   */
  constructor({ label = 'dsh', plugins = [], home } = {}) {
    this.label = label
    this.plugins = plugins
    // `tmpdir()` honours TMPDIR, which the service unit points at a sandbox
    // directory that is not the run's own tree. Anchor the harness under the
    // system temp root explicitly so `dispose` can always reach it.
    this.root = home ?? join(realTmpdir(), `dsh-e2e-${label}-${process.pid}-${Date.now()}`)
    /** @type {import('node:child_process').ChildProcess|undefined} */
    this.process = undefined
    this.port = undefined
    this.launchUrl = undefined
    this.output = ''
  }

  /** Environment for every child process this harness starts. */
  get env() {
    return { ...process.env, DSH_HOME: this.home, TMPDIR: this.root }
  }

  /** The isolated harness home. */
  get home() {
    return join(this.root, 'HOME')
  }

  /** The log file the process writes. */
  get logFile() {
    return join(this.root, 'dsh.log')
  }

  /** Absolute base URL of the running instance. */
  get baseUrl() {
    return `http://127.0.0.1:${this.port}/`
  }

  /**
   * Install one plugin into this profile, the same way an operator would.
   *
   * The specifier is a normal `dsh plugin add` argument, so this exercises the
   * packaging path as well: a package that installs but does not load fails
   * here rather than in production.
   * @param {string} specifier - pnpm package specifier.
   * @param {number} [timeoutMs] - install timeout.
   * @returns {Promise<void>} resolves once installed.
   */
  async install(specifier, timeoutMs = 300_000) {
    const result = await runCommand(DSH_BIN, ['plugin', '--profile', 'web', 'add', specifier], {
      env: this.env,
      timeoutMs,
    })
    if (result.code !== 0) throw new SelfTestFailure(explainInstallFailure(specifier, result))
  }

  /**
   * Start the process and wait for its launch URL.
   *
   * A free-port probe is inherently racy — another process can take the port
   * between the probe and the bind — so a start that fails on `EADDRINUSE` is
   * retried on a new port rather than failing the suite.
   * @param {object} [options] - start options.
   * @param {number} [options.timeoutMs] - readiness timeout.
   * @param {number} [options.attempts] - how many ports to try.
   * @returns {Promise<void>} resolves once listening.
   */
  async start({ timeoutMs = 120_000, attempts = 4 } = {}) {
    mkdirSync(this.home, { recursive: true })
    mkdirSync(this.root, { recursive: true })
    let lastError
    for (let attempt = 0; attempt < attempts; attempt++) {
      this.port = await freePort(3400 + attempt * 17)
      const log = openSync(this.logFile, 'w')
      this.output = ''
      this.process = spawn(DSH_BIN, [
        'web',
        '--host', '127.0.0.1',
        '--port', String(this.port),
        '--no-open',
        '--public-url', this.baseUrl,
      ], {
        env: this.env,
        stdio: ['ignore', log, log],
        detached: true,
      })
      this.process.unref()
      try {
        await this.waitForLaunchUrl({ timeoutMs })
        return
      } catch (error) {
        lastError = error
        const message = error instanceof Error ? error.message : String(error)
        if (!message.includes('EADDRINUSE')) throw error
        // Lost the race for the port: stop what is left and try another.
        await this.stop()
      }
    }
    throw lastError
  }

  /**
   * Wait for the launcher to print the signed-in URL.
   *
   * The URL alone does not mean the app is up: the launcher prints it, then
   * activates plugins, and a required plugin that fails to activate ends the
   * process *after* the URL is already on disk. Waiting only for the URL would
   * then report a successful start for a process that is already gone, and the
   * first request would fail with a bare connection error. So this waits for
   * the URL and then for the process to still be alive and answering.
   * @param {object} options - wait options.
   * @param {number} options.timeoutMs - how long to wait.
   * @returns {Promise<string>} the launch URL.
   */
  async waitForLaunchUrl({ timeoutMs }) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (existsSync(this.logFile)) {
        this.output = readFileSync(this.logFile, 'utf8')
        const failure = /startup failed|Failed plugins|Cannot find module|ERR_/u.exec(this.output)
        if (failure !== null) {
          throw new Error(`e2e[${this.label}]: the process failed to start\n${this.output.slice(-3000)}`)
        }
        const match = /dsh web: (http:\/\/\S+\?token=\S+)/u.exec(this.output)
        if (match !== null) {
          this.launchUrl = match[1]
          await this.waitForListening({ deadline })
          return this.launchUrl
        }
      }
      if (!this.alive()) {
        throw new Error(`e2e[${this.label}]: the process exited before becoming ready\n${this.output.slice(-3000)}`)
      }
      await sleep(250)
    }
    throw new Error(`e2e[${this.label}]: no launch URL within ${timeoutMs}ms\n${this.output.slice(-3000)}`)
  }

  /**
   * Summarize why the process is not usable.
   *
   * A failed activation buries its cause in the middle of a long diagnostic
   * block, so the interesting lines are pulled forward instead of leaving an
   * operator to read three thousand characters.
   * @returns {string} the relevant excerpt.
   */
  describeFailure() {
    const lines = this.output.split('\n')
    const keep = []
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]
      if (/startup failed|Failed plugins|required plugin|Package:|Error:|Cannot find module|ERR_/u.test(line)) {
        keep.push(...lines.slice(index, index + 4))
      }
    }
    if (keep.length === 0) return this.output.slice(-2000)
    return [...new Set(keep)].join('\n').slice(0, 3000)
  }

  /**
   * Wait until the port accepts a connection and a page request is answered.
   *
   * A launcher that fails during plugin activation prints its URL and then
   * exits, so "listening" alone is not enough either — the process has to stay
   * up long enough to answer.
   * @param {object} options - wait options.
   * @param {number} options.deadline - epoch ms to give up at.
   * @returns {Promise<void>} resolves once the app answers.
   */
  async waitForListening({ deadline }) {
    while (Date.now() < deadline) {
      if (!this.alive()) {
        throw new Error(`e2e[${this.label}]: the process exited during startup\n${this.output.slice(-3000)}`)
      }
      this.output = existsSync(this.logFile) ? readFileSync(this.logFile, 'utf8') : ''
      if (/startup failed|Failed plugins/u.test(this.output)) {
        throw new Error(`e2e[${this.label}]: the process failed to start\n${this.output.slice(-3000)}`)
      }
      const reachable = await new Promise((resolve) => {
        const probe = createConnection({ host: '127.0.0.1', port: this.port })
        probe.once('connect', () => { probe.destroy(); resolve(true) })
        probe.once('error', () => resolve(false))
        probe.setTimeout(1000, () => { probe.destroy(); resolve(false) })
      })
      if (reachable) {
        // The port is open, but activation may still fail a moment later. Give
        // it a beat and require the process to have survived.
        await sleep(1500)
        if (!this.alive()) {
          this.output = existsSync(this.logFile) ? readFileSync(this.logFile, 'utf8') : this.output
          throw new Error(`e2e[${this.label}]: the process exited after listening\n${this.describeFailure()}`)
        }
        this.output = existsSync(this.logFile) ? readFileSync(this.logFile, 'utf8') : ''
        if (/startup failed|Failed plugins/u.test(this.output)) {
          throw new Error(`e2e[${this.label}]: the process failed to start\n${this.output.slice(-3000)}`)
        }
        return
      }
      await sleep(250)
    }
    throw new Error(`e2e[${this.label}]: nothing listening on ${String(this.port)}\n${this.output.slice(-3000)}`)
  }

  /**
   * Whether a fresh start of this same home boots cleanly.
   *
   * This is the check that a corrupted shared file would have failed: a plugin
   * can leave state behind that a live process tolerates and the next boot
   * cannot read. It starts a second process against the same home and requires
   * it to reach its launch URL.
   * @param {object} [options] - restart options.
   * @param {number} [options.timeoutMs] - readiness timeout.
   * @returns {Promise<DshInstance>} the restarted instance, sharing this home.
   */
  async restartCleanly({ timeoutMs = 120_000 } = {}) {
    await this.stop()
    const again = new DshInstance({ label: `${this.label}-restart`, home: this.root })
    await again.start({ timeoutMs })
    return again
  }

  /**
   * Stop the process and its children.
   * @returns {Promise<void>} resolves once gone.
   */
  async stop() {
    if (this.process?.pid !== undefined) {
      try {
        process.kill(-this.process.pid, 'SIGTERM')
      } catch {
        try {
          this.process.kill('SIGTERM')
        } catch {
          // Already gone.
        }
      }
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline && this.alive()) await sleep(200)
      if (this.alive()) {
        try {
          process.kill(-this.process.pid, 'SIGKILL')
        } catch {
          // Already gone.
        }
      }
    }
    this.process = undefined
  }

  /** Whether the child is still running. */
  alive() {
    return this.process !== undefined && this.process.exitCode === null && this.process.signalCode === null
  }

  /**
   * Remove the whole harness directory.
   *
   * `E2E_KEEP=1` leaves it in place so a failing run can be inspected: the
   * instance log and the plugin's own storage files are usually the only way
   * to see why a check failed on a process that has already exited.
   * @returns {Promise<void>} resolves once deleted.
   */
  async dispose() {
    await this.stop()
    if (process.env.E2E_KEEP === '1') {
      console.log(`e2e: kept ${this.root}`)
      return
    }
    rmSync(this.root, { recursive: true, force: true })
  }

  /**
   * Read the harness's own storage files, for assertions about what a plugin
   * wrote to disk.
   * @param {string} relativePath - path below the home directory.
   * @returns {string|undefined} the file text, when a file is present.
   */
  readFile(relativePath) {
    const target = join(this.home, relativePath)
    if (!existsSync(target)) return undefined
    try {
      return readFileSync(target, 'utf8')
    } catch {
      // A directory (or an unreadable file) is not "no file": report absence so
      // a caller's `undefined` check keeps meaning "not written".
      return undefined
    }
  }

  /**
   * Whether a path below the home directory exists at all.
   * @param {string} relativePath - path below the home directory.
   * @returns {boolean} true when present as a file or directory.
   */
  exists(relativePath) {
    return existsSync(join(this.home, relativePath))
  }

  /**
   * Write a file into the harness home, for seeding state a test needs.
   * @param {string} relativePath - path below the home directory.
   * @param {string} content - file text.
   * @returns {void}
   */
  writeFile(relativePath, content) {
    const target = join(this.home, relativePath)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, content, { mode: 0o600 })
  }
}

/**
 * Explain a failed plugin install as a cause.
 *
 * Installing is a network operation against GitHub or an npm registry, and its
 * most common failure is a transient one that has nothing to do with the code
 * under test. Reporting it as a plain "install failed" sends a developer
 * looking at their diff for a problem that is not there, so the transport and
 * packaging causes are separated from each other here.
 * @param {string} specifier - what was being installed.
 * @param {{code: number, stdout: string, stderr: string}} result - the command result.
 * @returns {string} a stated cause.
 */
function explainInstallFailure(specifier, result) {
  const output = `${result.stdout}\n${result.stderr}`
  const detail = output.split('\n').filter((line) => /error|ERR_|failed|×/iu.test(line)).slice(-4).join('\n') || output.slice(-800)
  if (/GnuTLS|TLS connection|Could not resolve host|EAI_AGAIN|ETIMEDOUT|ECONNRESET|socket hang up/iu.test(output)) {
    return `installing ${specifier} could not reach the registry or GitHub. This is a network failure, not a fault in the plugin under test; re-run the suite.\n${detail}`
  }
  if (/EADDRINUSE/iu.test(output)) {
    return `installing ${specifier} failed on a port conflict left by an earlier run; stop the stray process and re-run.\n${detail}`
  }
  if (/ERR_PNPM|peer dependency/iu.test(output)) {
    return `installing ${specifier} failed while resolving packages, so the plugin cannot be loaded from this specifier at all.\n${detail}`
  }
  return `installing ${specifier} failed with exit code ${String(result.code)}.\n${detail}`
}

/**
 * Run one command to completion.
 * @param {string} command - executable.
 * @param {string[]} args - arguments.
 * @param {object} options - options.
 * @param {NodeJS.ProcessEnv} options.env - environment.
 * @param {number} options.timeoutMs - timeout.
 * @returns {Promise<{code: number, stdout: string, stderr: string}>} the result.
 */
function runCommand(command, args, { env, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr.on('data', (chunk) => { stderr += String(chunk) })
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } }, timeoutMs)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? 1, stdout, stderr })
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ code: 1, stdout, stderr: `${stderr}\n${error.message}` })
    })
  })
}

/**
 * Open a fresh browser context that can drive one instance.
 *
 * Each context gets its own storage, which is what makes "a second browser" a
 * real second browser rather than a second tab sharing cookies.
 * @param {object} options - browser options.
 * @param {object} options.browser - a Playwright browser.
 * @param {DshInstance} options.instance - the instance to drive.
 * @returns {Promise<object>} the context plus helpers.
 */
export async function openSession({ browser, instance }) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true })
  const page = await context.newPage()
  /** @type {string[]} */
  const consoleErrors = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
  return {
    context,
    page,
    consoleErrors,
    baseUrl: instance.baseUrl,

    /**
     * Load the launch URL so DSH exchanges the token for its own cookie.
     * @returns {Promise<void>} resolves once the app rendered.
     */
    async signInNatively() {
      await page.goto(instance.launchUrl, { waitUntil: 'domcontentloaded', timeout: 90_000 })
      await page.waitForLoadState('networkidle', { timeout: 90_000 }).catch(() => {})
    },

    /**
     * Whether this browser now reaches the shell rather than a redirect.
     * @returns {Promise<boolean>} true when the app shell rendered.
     */
    async seesShell() {
      const url = page.url()
      if (url.includes('__dsh_gate__')) return false
      const body = await page.evaluate(() => document.body?.innerText ?? '')
      return body.trim().length > 0
    },

    /** Release the browser context. */
    async close() {
      await context.close().catch(() => {})
    },
  }
}

/**
 * Self-test results: one verdict, and a reason when the verdict is failure.
 *
 * A self-test answers exactly one question — does this plugin still work — and
 * has exactly two outcomes. There is no "skipped", no "warning", no partial
 * credit: an optional or downgraded result is one nobody acts on, and the whole
 * point of the suite is that somebody acts. When it fails, the reason is the
 * deliverable, because the caller is a developer who has to know which code to
 * open.
 *
 * The reason is phrased as a cause, not a symptom: "the verification form did
 * not appear within 20s" is a symptom; "the gate did not take over after
 * binding, most often because DSH's fallback seat is still held by the frontend
 * during the Connection reload" is a cause. Checks are written to fail with the
 * cause, because guessing from a symptom is what made the last incident take an
 * hour to diagnose.
 */
export class Results {
  /**
   * @param {string} name - the plugin under test, as it appears in the verdict.
   */
  constructor(name) {
    this.name = name
    /** @type {Array<{label: string, ok: boolean, reason?: string}>} */
    this.entries = []
    this.startedAt = Date.now()
  }

  /**
   * Run one check.
   * @param {string} label - what is being verified, phrased as a behaviour.
   * @param {() => Promise<void>|void} body - the check.
   * @returns {Promise<boolean>} whether it passed.
   */
  async check(label, body) {
    const started = Date.now()
    try {
      await body()
      this.entries.push({ label, ok: true })
      console.log(`  ok    ${label} (${Date.now() - started}ms)`)
      return true
    } catch (error) {
      const reason = error instanceof SelfTestFailure
        ? error.message
        : error instanceof Error
          ? `${error.message}\n${(error.stack ?? '').split('\n').slice(1, 4).join('\n')}`
          : String(error)
      this.entries.push({ label, ok: false, reason })
      console.log(`  FAIL  ${label}\n        ${reason.split('\n').join('\n        ')}`)
      return false
    }
  }

  /**
   * The verdict, as one line a caller can act on.
   * @returns {{ok: boolean, plugin: string, failures: Array<{label: string, reason: string}>, durationMs: number}}
   * the outcome.
   */
  verdict() {
    const failures = this.entries
      .filter((entry) => !entry.ok)
      .map((entry) => ({ label: entry.label, reason: entry.reason ?? '' }))
    return {
      ok: failures.length === 0,
      plugin: this.name,
      failures,
      durationMs: Date.now() - this.startedAt,
    }
  }

  /**
   * Print the verdict and set the exit code on failure.
   * @returns {boolean} whether the plugin passed.
   */
  report() {
    const verdict = this.verdict()
    const seconds = (verdict.durationMs / 1000).toFixed(0)
    console.log('')
    if (verdict.ok) {
      console.log(`SELF-TEST PASS  ${verdict.plugin}  (${this.entries.length} checks, ${seconds}s)`)
      return true
    }
    console.log(`SELF-TEST FAIL  ${verdict.plugin}  (${verdict.failures.length} of ${this.entries.length} checks failed, ${seconds}s)`)
    for (const failure of verdict.failures) {
      console.log(`\n  fail: ${failure.label}`)
      console.log(`  reason: ${failure.reason}`)
    }
    process.exitCode = 1
    return false
  }
}

/**
 * A failure with a stated cause.
 *
 * Thrown instead of a bare `Error` when the check knows why it failed, so the
 * reported reason is the cause and not the assertion that noticed it.
 */
export class SelfTestFailure extends Error {
  /**
   * @param {string} reason - what went wrong, as a cause.
   */
  constructor(reason) {
    super(reason)
    this.name = 'SelfTestFailure'
  }
}

/**
 * Fail a check with a stated cause.
 * @param {string} reason - what went wrong, and why it matters.
 * @returns {never} never returns.
 */
export function fail(reason) {
  throw new SelfTestFailure(reason)
}

/**
 * Assert a condition.
 * @param {unknown} condition - the condition.
 * @param {string} message - failure message.
 * @returns {void}
 */
export function ensure(condition, message) {
  if (!condition) throw new SelfTestFailure(message)
}

/**
 * Assert two values are equal.
 * @param {unknown} actual - the actual value.
 * @param {unknown} expected - the expected value.
 * @param {string} message - failure context.
 * @returns {void}
 */
export function ensureEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new SelfTestFailure(`${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`)
  }
}

/**
 * Sleep.
 * @param {number} ms - milliseconds.
 * @returns {Promise<void>} resolves after the delay.
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}