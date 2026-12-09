/**
 * Offline unit tests for the pure Host modules. Run with `node test/totp.test.mjs`.
 * No test framework: this package ships without devDependencies.
 */

import assert from 'node:assert/strict'
import {
  base32Decode,
  base32Encode,
  generateSecret,
  hotp,
  hotpStep,
  otpauthUri,
  totp,
  verifyCode,
} from '../lib/host/totp.js'

let passed = 0
let failed = 0

/**
 * @param {string} name - test label.
 * @param {() => void} body - the assertions.
 */
function test(name, body) {
  try {
    body()
    passed++
    console.log(`PASS ${name}`)
  } catch (error) {
    failed++
    console.log(`FAIL ${name}\n     ${error instanceof Error ? error.message : String(error)}`)
  }
}

// RFC 6238 Appendix B: the SHA-1 secret is ASCII "12345678901234567890".
// The published vectors carry 8 digits; a 6-digit TOTP is their low-6 residue,
// because dynamic truncation keeps only 31 bits.
const RFC_SEED = base32Encode(Buffer.from('12345678901234567890', 'utf8'))
const RFC_VECTORS = [
  [59, '287082'],
  [1111111109, '081804'],
  [1111111111, '050471'],
  [1234567890, '005924'],
  [2000000000, '279037'],
  [20000000000, '353130'],
]

test('RFC 6238 SHA-1 vectors (low 6 digits)', () => {
  for (const [seconds, expected] of RFC_VECTORS) {
    assert.equal(hotp(RFC_SEED, Math.floor(seconds / 30)), expected, `t=${seconds}`)
  }
})

test('base32 round-trips arbitrary bytes', () => {
  const bytes = Buffer.from(Array.from({ length: 20 }, (_, index) => (index * 37) & 0xff))
  assert.deepEqual(base32Decode(base32Encode(bytes)), bytes)
})

test('base32 tolerates case, spaces and padding', () => {
  assert.equal(base32Decode('gez dgnb vgy3tqojq ====').length, 10)
})

test('base32 rejects a character outside the alphabet', () => {
  assert.throws(() => base32Decode('ABC1'), TypeError)
})

test('generateSecret is 20 bytes of base32', () => {
  const secret = generateSecret()
  assert.match(secret, /^[A-Z2-7]+$/u)
  assert.equal(base32Decode(secret).length, 20)
  assert.notEqual(generateSecret(), secret)
})

test('hotpStep counts 30-second steps', () => {
  assert.equal(hotpStep(0), 0)
  assert.equal(hotpStep(29_999), 0)
  assert.equal(hotpStep(30_000), 1)
})

test('totp agrees with hotp at the same instant', () => {
  const now = 1_800_000_000_000
  assert.equal(totp(RFC_SEED, now), hotp(RFC_SEED, hotpStep(now)))
})

test('verifyCode accepts the current step and reports it', () => {
  const secret = generateSecret()
  const now = 1_800_000_000_000
  const result = verifyCode(secret, totp(secret, now), { now })
  assert.equal(result.ok, true)
  assert.equal(result.step, hotpStep(now))
})

test('verifyCode accepts one step either side', () => {
  const secret = generateSecret()
  const now = 1_800_000_000_000
  assert.equal(verifyCode(secret, totp(secret, now - 30_000), { now }).ok, true)
  assert.equal(verifyCode(secret, totp(secret, now + 30_000), { now }).ok, true)
})

test('verifyCode rejects two steps away', () => {
  const secret = generateSecret()
  const now = 1_800_000_000_000
  assert.equal(verifyCode(secret, totp(secret, now - 60_000), { now }).ok, false)
})

test('verifyCode refuses a replayed step', () => {
  const secret = generateSecret()
  const now = 1_800_000_000_000
  const code = totp(secret, now)
  const first = verifyCode(secret, code, { now })
  const again = verifyCode(secret, code, { now, lastStep: first.step })
  assert.equal(again.ok, false)
  assert.equal(again.reason, 'replayed')
})

test('verifyCode refuses a step at or below the recorded one', () => {
  const secret = generateSecret()
  const now = 1_800_000_000_000
  const earlier = hotpStep(now) - 1
  const result = verifyCode(secret, hotp(secret, earlier), { now, lastStep: earlier })
  assert.equal(result.reason, 'replayed')
})

test('a T+1 login does not lock out the current window', () => {
  // The authenticator can show the next code while the client is a beat ahead.
  // Accepting that code must not then refuse the genuine code for window T.
  const secret = generateSecret()
  const now = 1_800_000_000_000
  const next = verifyCode(secret, totp(secret, now + 30_000), { now })
  assert.equal(next.ok, true)
  const current = verifyCode(secret, totp(secret, now), { now, usedSteps: [next.step] })
  assert.equal(current.ok, true)
})

test('using T then T+1 does not make T replayable again', () => {
  const secret = generateSecret()
  const now = 1_800_000_000_000
  const first = verifyCode(secret, totp(secret, now), { now })
  const second = verifyCode(secret, totp(secret, now + 30_000), { now, usedSteps: [first.step] })
  assert.equal(second.ok, true)
  const replay = verifyCode(secret, totp(secret, now), { now, usedSteps: [first.step, second.step] })
  assert.equal(replay.ok, false)
  assert.equal(replay.reason, 'replayed')
})

test('the exact consumed step is refused', () => {
  const secret = generateSecret()
  const now = 1_800_000_000_000
  const code = totp(secret, now)
  const first = verifyCode(secret, code, { now })
  const again = verifyCode(secret, code, { now, usedSteps: [first.step] })
  assert.equal(again.reason, 'replayed')
})

test('verifyCode rejects malformed input without touching the secret', () => {
  const secret = generateSecret()
  assert.equal(verifyCode(secret, '', { now: 0 }).reason, 'malformed')
  assert.equal(verifyCode(secret, '12345', { now: 0 }).reason, 'malformed')
  assert.equal(verifyCode(secret, '1234567', { now: 0 }).reason, 'malformed')
  assert.equal(verifyCode(secret, 'abcdef', { now: 0 }).reason, 'malformed')
  assert.equal(verifyCode(secret, '123 456', { now: 0 }).reason, 'malformed')
})

test('verifyCode trims surrounding whitespace', () => {
  const secret = generateSecret()
  const now = 1_800_000_000_000
  assert.equal(verifyCode(secret, `  ${totp(secret, now)}\n`, { now }).ok, true)
})

test('verifyCode reports mismatch for a wrong code', () => {
  const secret = generateSecret()
  const now = 1_800_000_000_000
  const wrong = totp(secret, now) === '000000' ? '111111' : '000000'
  assert.equal(verifyCode(secret, wrong, { now }).reason, 'mismatch')
})

test('verifyCode ignores negative candidate steps', () => {
  const secret = generateSecret()
  const result = verifyCode(secret, totp(secret, 0), { now: 0 })
  assert.equal(result.ok, true)
  assert.equal(result.step, 0)
})

test('otpauthUri carries the fixed parameters', () => {
  const uri = otpauthUri({ secret: 'JBSWY3DPEHPK3PXP', issuer: 'DSH', account: 'owner' })
  const parsed = new URL(uri)
  assert.equal(parsed.protocol, 'otpauth:')
  assert.equal(parsed.host, 'totp')
  assert.equal(parsed.pathname.replace(/^\/+/u, ''), 'DSH:owner')
  assert.equal(parsed.searchParams.get('secret'), 'JBSWY3DPEHPK3PXP')
  assert.equal(parsed.searchParams.get('issuer'), 'DSH')
  assert.equal(parsed.searchParams.get('algorithm'), 'SHA1')
  assert.equal(parsed.searchParams.get('digits'), '6')
  assert.equal(parsed.searchParams.get('period'), '30')
})

test('otpauthUri defaults its labels', () => {
  const uri = otpauthUri({ secret: 'JBSWY3DPEHPK3PXP' })
  assert.equal(new URL(uri).searchParams.get('issuer'), 'DSH')
  assert.match(uri, /DSH:owner/u)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1