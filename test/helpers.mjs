/** Shared test helpers: a TOTP code that never collides with replay state. */
import { hotpStep, totp } from '../lib/host/totp.js'

/**
 * A code for the *next* time step, so a test never waits 31 s or trips the
 * replay guard that refuses an already-consumed step.
 * @param {string} secret - base32 secret.
 * @returns {string} the next step's 6-digit code.
 */
export function freshCode(secret) {
  return totp(secret, (hotpStep() + 1) * 30_000)
}
