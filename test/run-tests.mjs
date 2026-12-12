/**
 * The unit suite: every `test/*.test.mjs` file in one pass.
 *
 * These are module-level checks — pure functions, the route set over a fake
 * context, the store over an in-memory credentials provider. They are fast and
 * need no DSH process, so they run on every save.
 *
 * They deliberately do *not* try to answer "does the product work". That
 * question needs a real process with real plugins loaded, where a broken shape
 * written by one plugin can surface in another — see `test/e2e/`, run with
 * `npm run test:e2e`.
 *
 * Files are plain scripts that report their own pass/fail counts and set a
 * non-zero exit code on failure.
 */

import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const files = readdirSync(here).filter(name => name.endsWith('.test.mjs')).sort()

let failedFiles = 0
for (const file of files) {
  console.log(`\n=== ${file} ===`)
  const result = spawnSync(process.execPath, [join(here, file)], { stdio: 'inherit' })
  if (result.status !== 0) failedFiles++
}

console.log(`\n${files.length - failedFiles}/${files.length} test files passed`)
if (failedFiles > 0) process.exitCode = 1