/**
 * Minimal QR Code encoder (byte mode, error-correction level M) rendered as an
 * inline SVG.
 *
 * The design forbids network or third-party CDN assets, and the DSH
 * installation ships no QR library, so this module implements the parts of
 * ISO/IEC 18004 the binding card needs: versions 1–10, byte mode, level M, and
 * the eight data masks. Sizes beyond version 10 (a 300-character URI) are
 * rejected rather than silently mis-encoded.
 * @module dsh-gateway-totp/host/qr
 */

/** Level M parameters per version index (version 1 = index 0). */
const LEVEL_M = [
  // total codewords, EC codewords per block, block groups [count, dataCodewords]
  [26, 10, [[1, 16]]],
  [44, 16, [[1, 28]]],
  [70, 26, [[1, 44]]],
  [100, 18, [[2, 32]]],
  [134, 24, [[2, 43]]],
  [172, 16, [[4, 27]]],
  [196, 18, [[4, 31]]],
  [242, 22, [[2, 38], [2, 39]]],
  [292, 22, [[3, 36], [2, 37]]],
  [346, 26, [[4, 43], [1, 44]]],
]

/** Byte-mode capacity in bytes per version, level M. */
const BYTE_CAPACITY = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213]

/** Alignment-pattern center coordinates per version index. */
const ALIGNMENT_CENTERS = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
]

/** Format-information bit pattern per level; M is 0b00. */
const LEVEL_M_FORMAT_BITS = 0b00

/**
 * Reed-Solomon generator polynomial for `degree` error-correction codewords.
 * @param {number} degree - number of EC codewords.
 * @returns {number[]} coefficients, highest degree first.
 */
function reedSolomonDivisor(degree) {
  const result = new Array(degree).fill(0)
  result[degree - 1] = 1
  let root = 1
  for (let index = 0; index < degree; index++) {
    for (let coefficient = 0; coefficient < result.length; coefficient++) {
      result[coefficient] = multiply(result[coefficient], root)
      if (coefficient + 1 < result.length) result[coefficient] ^= result[coefficient + 1]
    }
    root = multiply(root, 0x02)
  }
  return result
}

/**
 * GF(256) multiplication under the QR polynomial 0x11D.
 * @param {number} x - left operand.
 * @param {number} y - right operand.
 * @returns {number} the product.
 */
function multiply(x, y) {
  let z = 0
  for (let shift = 7; shift >= 0; shift--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d)
    z ^= ((y >>> shift) & 1) * x
  }
  return z & 0xff
}

/**
 * Compute the error-correction codewords of one block.
 * @param {number[]} data - data codewords.
 * @param {number} degree - EC codeword count.
 * @returns {number[]} the EC codewords.
 */
function reedSolomonRemainder(data, degree) {
  const divisor = reedSolomonDivisor(degree)
  const result = new Array(degree).fill(0)
  for (const byte of data) {
    const factor = byte ^ result.shift()
    result.push(0)
    for (let index = 0; index < degree; index++) result[index] ^= multiply(divisor[index], factor)
  }
  return result
}

/**
 * Append `bits` of `value` to a bit array.
 * @param {number[]} bits - destination.
 * @param {number} value - value to append.
 * @param {number} length - bit count.
 * @returns {void}
 */
function appendBits(bits, value, length) {
  for (let index = length - 1; index >= 0; index--) bits.push((value >>> index) & 1)
}

/**
 * Choose the smallest version holding this many bytes.
 * @param {number} bytes - payload length.
 * @returns {number} the version, 1–10.
 * @throws {RangeError} when the payload needs a larger symbol.
 */
function chooseVersion(bytes) {
  for (let version = 1; version <= BYTE_CAPACITY.length; version++) {
    if (bytes <= BYTE_CAPACITY[version - 1]) return version
  }
  throw new RangeError(`qr: payload of ${bytes} bytes exceeds the version-10 capacity`)
}

/**
 * Build the data and error-correction codewords.
 * @param {string} text - payload; encoded as UTF-8 bytes.
 * @param {number} version - symbol version, 1–10.
 * @returns {{data: number[], ec: number[][]}} interleaved codeword groups.
 */
function encodeCodewords(text, version) {
  const bytes = [...Buffer.from(text, 'utf8')]
  const [totalCodewords, ecPerBlock, groups] = LEVEL_M[version - 1]
  const dataCodewords = groups.reduce((sum, [count, length]) => sum + count * length, 0)
  /** @type {number[]} */
  const bits = []
  appendBits(bits, 0b0100, 4)
  appendBits(bits, bytes.length, version <= 9 ? 8 : 16)
  for (const byte of bytes) appendBits(bits, byte, 8)
  const capacityBits = dataCodewords * 8
  appendBits(bits, 0, Math.min(4, capacityBits - bits.length))
  while (bits.length % 8 !== 0) bits.push(0)
  /** @type {number[]} */
  const data = []
  for (let index = 0; index < bits.length; index += 8) {
    let byte = 0
    for (let offset = 0; offset < 8; offset++) byte = (byte << 1) | bits[index + offset]
    data.push(byte)
  }
  for (let pad = 0xec; data.length < dataCodewords; pad ^= 0xec ^ 0x11) data.push(pad)

  /** @type {number[][]} */
  const blocks = []
  let offset = 0
  for (const [count, length] of groups) {
    for (let block = 0; block < count; block++) {
      const chunk = data.slice(offset, offset + length)
      offset += length
      blocks.push(chunk)
    }
  }
  const ecBlocks = blocks.map(block => reedSolomonRemainder(block, ecPerBlock))
  // Interleave data codewords, then EC codewords, as the standard requires.
  /** @type {number[]} */
  const interleaved = []
  const longest = Math.max(...blocks.map(block => block.length))
  for (let index = 0; index < longest; index++) {
    for (const block of blocks) if (index < block.length) interleaved.push(block[index])
  }
  for (let index = 0; index < ecPerBlock; index++) {
    for (const block of ecBlocks) if (index < block.length) interleaved.push(block[index])
  }
  if (interleaved.length !== totalCodewords) {
    throw new Error(`qr: interleaved ${interleaved.length} codewords, expected ${totalCodewords}`)
  }
  return { data: interleaved, ec: ecBlocks }
}

/**
 * A QR symbol under construction.
 */
class Symbol_ {
  /**
   * @param {number} version - symbol version.
   */
  constructor(version) {
    this.version = version
    this.size = version * 4 + 17
    /** @type {boolean[][]} */
    this.modules = Array.from({ length: this.size }, () => new Array(this.size).fill(false))
    /** @type {boolean[][]} */
    this.isFunction = Array.from({ length: this.size }, () => new Array(this.size).fill(false))
  }

  /**
   * Set one module, optionally marking it as function pattern.
   * @param {number} x - column.
   * @param {number} y - row.
   * @param {boolean} dark - whether the module is dark.
   * @param {boolean} [isFunction] - whether this is a function module.
   * @returns {void}
   */
  set(x, y, dark, isFunction = false) {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return
    this.modules[y][x] = dark
    if (isFunction) this.isFunction[y][x] = true
  }

  /**
   * Draw one finder pattern with its separator.
   * @param {number} cx - center column.
   * @param {number} cy - center row.
   * @returns {void}
   */
  drawFinder(cx, cy) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy))
        this.set(cx + dx, cy + dy, distance !== 2 && distance !== 4, true)
      }
    }
  }

  /**
   * Draw the alignment patterns for this version.
   * @returns {void}
   */
  drawAlignment() {
    const centers = ALIGNMENT_CENTERS[this.version - 1]
    for (const cy of centers) {
      for (const cx of centers) {
        // Skip the three corners occupied by finder patterns.
        if ((cx === 6 && cy === 6) || (cx === 6 && cy === this.size - 7) || (cx === this.size - 7 && cy === 6)) continue
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            this.set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1, true)
          }
        }
      }
    }
  }

  /**
   * Draw timing patterns.
   * @returns {void}
   */
  drawTiming() {
    for (let index = 8; index < this.size - 8; index++) {
      const dark = index % 2 === 0
      this.set(index, 6, dark, true)
      this.set(6, index, dark, true)
    }
  }

  /**
   * Draw the format-information bits for level M.
   * @param {number} mask - mask index 0–7.
   * @returns {void}
   */
  drawFormat(mask) {
    const data = (LEVEL_M_FORMAT_BITS << 3) | mask
    let remainder = data
    for (let index = 0; index < 10; index++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537)
    const bits = ((data << 10) | remainder) ^ 0x5412
    const bit = index => ((bits >>> index) & 1) !== 0
    // First copy, around the top-left finder.
    for (let index = 0; index <= 5; index++) this.set(8, index, bit(index), true)
    this.set(8, 7, bit(6), true)
    this.set(8, 8, bit(7), true)
    this.set(7, 8, bit(8), true)
    for (let index = 9; index < 15; index++) this.set(14 - index, 8, bit(index), true)
    // Second copy, split between the other two finders: bits 0–7 run right to
    // left along row 8 beneath the top-right finder, and the column below the
    // top-left finder carries bits 9–14 followed by the always-dark module.
    for (let index = 0; index < 8; index++) this.set(this.size - 1 - index, 8, bit(index), true)
    for (let index = 9; index < 15; index++) this.set(8, this.size - 15 + index, bit(index), true)
    this.set(8, this.size - 8, true, true)
  }

  /**
   * Draw the dark module and the version information for versions >= 7.
   * @returns {void}
   */
  drawVersion() {
    if (this.version < 7) return
    let remainder = this.version
    for (let index = 0; index < 12; index++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25)
    const bits = (this.version << 12) | remainder
    const bit = index => ((bits >>> index) & 1) !== 0
    for (let index = 0; index < 18; index++) {
      const a = this.size - 11 + (index % 3)
      const b = Math.floor(index / 3)
      this.set(a, b, bit(index), true)
      this.set(b, a, bit(index), true)
    }
  }

  /**
   * Place the interleaved codewords in the zigzag order.
   * @param {number[]} codewords - data followed by EC codewords.
   * @returns {void}
   */
  drawCodewords(codewords) {
    let index = 0
    for (let right = this.size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5
      for (let vertical = 0; vertical < this.size; vertical++) {
        for (let column = 0; column < 2; column++) {
          const x = right - column
          // Two-column stripes alternate their scan direction. Counting the
          // column pairs to the right of the skipped timing column (6) gives
          // the stripe index; even stripes scan upward, odd ones downward.
          const stripe = Math.floor((this.size - 1 - right + (right < 6 ? 1 : 0)) / 2)
          const upward = stripe % 2 === 0
          const y = upward ? this.size - 1 - vertical : vertical
          if (this.isFunction[y][x]) continue
          if (index < codewords.length * 8) {
            this.modules[y][x] = ((codewords[index >>> 3] >>> (7 - (index & 7))) & 1) !== 0
            index++
          }
        }
      }
    }
  }

  /**
   * Apply one data mask in place.
   * @param {number} mask - mask index 0–7.
   * @returns {void}
   */
  applyMask(mask) {
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (this.isFunction[y][x]) continue
        let invert
        switch (mask) {
          case 0: invert = (x + y) % 2 === 0; break
          case 1: invert = y % 2 === 0; break
          case 2: invert = x % 3 === 0; break
          case 3: invert = (x + y) % 3 === 0; break
          case 4: invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break
          case 5: invert = ((x * y) % 2) + ((x * y) % 3) === 0; break
          case 6: invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break
          case 7: invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0; break
          default: throw new RangeError(`qr: invalid mask ${mask}`)
        }
        if (invert) this.modules[y][x] = !this.modules[y][x]
      }
    }
  }

  /**
   * Penalty score used to pick the least-busy mask.
   * @returns {number} the score; lower is better.
   */
  penalty() {
    const size = this.size
    let score = 0
    const line = (getter) => {
      for (let a = 0; a < size; a++) {
        let run = 1
        let previous = getter(a, 0)
        for (let b = 1; b < size; b++) {
          const current = getter(a, b)
          if (current === previous) {
            run++
            if (run === 5) score += 3
            else if (run > 5) score += 1
          } else {
            previous = current
            run = 1
          }
        }
      }
    }
    line((row, column) => this.modules[row][column])
    line((column, row) => this.modules[row][column])
    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const top = this.modules[y][x]
        if (top === this.modules[y][x + 1] && top === this.modules[y + 1][x] && top === this.modules[y + 1][x + 1]) {
          score += 3
        }
      }
    }
    let dark = 0
    for (const row of this.modules) for (const module of row) if (module) dark++
    const total = size * size
    score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10
    return score
  }
}

/**
 * Encode text into a QR module matrix.
 * @param {string} text - payload.
 * @returns {{size: number, modules: boolean[][]}} the matrix, true = dark.
 */
export function encodeQr(text) {
  const version = chooseVersion(Buffer.byteLength(text, 'utf8'))
  const { data } = encodeCodewords(text, version)
  let best = null
  let bestScore = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const symbol = new Symbol_(version)
    symbol.drawFinder(3, 3)
    symbol.drawFinder(symbol.size - 4, 3)
    symbol.drawFinder(3, symbol.size - 4)
    symbol.drawAlignment()
    symbol.drawTiming()
    symbol.drawVersion()
    symbol.drawFormat(mask)
    symbol.drawCodewords(data)
    symbol.applyMask(mask)
    symbol.drawFormat(mask)
    const score = symbol.penalty()
    if (score < bestScore) {
      bestScore = score
      best = symbol
    }
  }
  if (best === null) throw new Error('qr: no mask produced a symbol')
  return { size: best.size, modules: best.modules.map(row => [...row]) }
}

/**
 * Render a QR symbol as a standalone SVG element.
 * @param {string} text - payload.
 * @param {object} [options] - rendering options.
 * @param {number} [options.scale] - pixels per module.
 * @param {number} [options.border] - quiet-zone width in modules.
 * @returns {string} the SVG markup, safe to inline in a document.
 */
export function qrSvg(text, options = {}) {
  const scale = options.scale ?? 5
  const border = options.border ?? 4
  const { size, modules } = encodeQr(text)
  const extent = (size + border * 2) * scale
  const path = []
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!modules[y][x]) continue
      path.push(`M${(x + border) * scale} ${(y + border) * scale}h${scale}v${scale}h${-scale}z`)
    }
  }
  const label = 'TOTP enrollment QR code'
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${extent} ${extent}" width="${extent}" height="${extent}" role="img" aria-label="${label}" shape-rendering="crispEdges"><rect width="${extent}" height="${extent}" fill="#fff"/><path d="${path.join('')}" fill="#000"/></svg>`
}