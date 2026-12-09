/**
 * Offline tests for the QR encoder.
 *
 * Correctness is judged by decoding the rendered matrix with an independent
 * decoder rather than by comparing module-by-module with another encoder:
 * reference encoders differ in mask choice and format-bit spellings while all
 * of them decode. When `jsqr` is unavailable (it is a verification-only tool,
 * never a runtime dependency) these tests fall back to structural checks.
 *
 * Run with `node test/qr.test.mjs`.
 */

import assert from 'node:assert/strict'
import { encodeQr, qrSvg } from '../lib/host/qr.js'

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

/** @type {((matrix: boolean[][]) => string|null)|undefined} */
let decode
try {
  const module = await import('jsqr')
  const jsQR = module.default ?? module
  decode = (matrix) => {
    const scale = 4
    const border = 4
    const n = matrix.length
    const dim = (n + border * 2) * scale
    const data = new Uint8ClampedArray(dim * dim * 4).fill(255)
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (!matrix[y][x]) continue
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const index = (((y + border) * scale + dy) * dim + ((x + border) * scale + dx)) * 4
            data[index] = 0
            data[index + 1] = 0
            data[index + 2] = 0
          }
        }
      }
    }
    const result = jsQR(data, dim, dim)
    return result === null || result === undefined ? null : result.data
  }
  console.log('note: decoding with jsqr\n')
} catch {
  console.log('note: jsqr not installed; structural checks only\n')
}

test('a size-1 symbol with the standard finder patterns', () => {
  const { size, modules } = encodeQr('x'.repeat(10))
  assert.equal(size, 21)
  assert.equal(modules.length, 21)
  // Finder corners are dark, their inner ring light.
  assert.equal(modules[0][0], true)
  assert.equal(modules[1][1], false)
  assert.equal(modules[0][20], true)
  assert.equal(modules[20][0], true)
  // Timing pattern alternates from the eighth module.
  assert.equal(modules[6][8], true)
  assert.equal(modules[6][9], false)
  assert.equal(modules[6][10], true)
})

test('the symbol grows with the payload', () => {
  const sizes = [10, 30, 60, 100, 150, 200].map(length => encodeQr('a'.repeat(length)).size)
  for (let index = 1; index < sizes.length; index++) {
    assert.ok(sizes[index] >= sizes[index - 1], `size regressed at ${index}: ${sizes.join(',')}`)
  }
  assert.equal(sizes[0], 21)
})

test('an oversized payload is rejected rather than mis-encoded', () => {
  assert.throws(() => encodeQr('z'.repeat(500)), RangeError)
})

test('encoding is deterministic', () => {
  const first = encodeQr('otpauth://totp/DSH:owner?secret=ABCDEF')
  const second = encodeQr('otpauth://totp/DSH:owner?secret=ABCDEF')
  assert.deepEqual(first, second)
})

test('the matrix is square and boolean', () => {
  const { size, modules } = encodeQr('otpauth://totp/DSH:owner?secret=JBSWY3DPEHPK3PXP')
  assert.equal(modules.length, size)
  for (const row of modules) {
    assert.equal(row.length, size)
    for (const cell of row) assert.equal(typeof cell, 'boolean')
  }
})

test('qrSvg renders a standalone element', () => {
  const svg = qrSvg('otpauth://totp/DSH:owner?secret=JBSWY3DPEHPK3PXP')
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/u)
  assert.match(svg, /<\/svg>$/u)
  assert.match(svg, /role="img"/u)
  assert.match(svg, /<path d="M/u)
  // No external references of any kind.
  assert.doesNotMatch(svg, /href=|<image|url\(/u)
})

test('qrSvg honours scale and border', () => {
  const small = qrSvg('hello', { scale: 2, border: 1 })
  const large = qrSvg('hello', { scale: 6, border: 4 })
  const width = (svg) => Number(/width="(\d+)"/u.exec(svg)[1])
  assert.equal(width(small), (21 + 2) * 2)
  assert.equal(width(large), (21 + 8) * 6)
})

if (decode !== undefined) {
  const roundTrips = [
    'otpauth://totp/DSH:owner?secret=JBSWY3DPEHPK3PXP&issuer=DSH&algorithm=SHA1&digits=6&period=30',
    'Hello, world!',
    'a'.repeat(60),
    'a'.repeat(100),
    'http://127.0.0.1:3081/?token=abcdefghijklmnopqrstuvwxyz0123456789',
    'x'.repeat(200),
    'TOTP &#60;test&#62; with unicode 中文',
  ]
  for (const text of roundTrips) {
    test(`decodes ${JSON.stringify(text.slice(0, 32))}${text.length > 32 ? '…' : ''}`, () => {
      const { modules } = encodeQr(text)
      assert.equal(decode(modules), text)
    })
  }
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1