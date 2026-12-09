/**
 * Run every offline test file in one pass. Files are plain scripts that report
 * their own pass/fail counts and set a non-zero exit code on failure.
 *
 * Usage: `node test/run-tests.mjs`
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