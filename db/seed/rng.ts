/**
 * Deterministic PRNG (mulberry32) for synthetic fixtures.
 * Same seed → same sequence. Never used for cryptography.
 */

export type Rng = {
  next(): number
  int(minInclusive: number, maxInclusive: number): number
  pick<T>(items: readonly T[]): T
}

export function createRng(seed: number): Rng {
  let state = seed >>> 0
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int(minInclusive, maxInclusive) {
      if (maxInclusive < minInclusive) throw new Error('rng.int: max < min')
      const span = maxInclusive - minInclusive + 1
      return minInclusive + Math.floor(next() * span)
    },
    pick(items) {
      if (items.length === 0) throw new Error('rng.pick: empty')
      return items[Math.floor(next() * items.length)]!
    },
  }
}

/** Stable UUID from a namespace string (not RFC random; fixtures only). */
export function uuidFromKey(key: string): string {
  const hash = fnv1a128(key)
  // Version 4 / variant 10 bits, so the string still looks like a UUID.
  hash[6] = (hash[6]! & 0x0f) | 0x40
  hash[8] = (hash[8]! & 0x3f) | 0x80
  const hex = [...hash].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function fnv1a128(input: string): number[] {
  // Two 64-bit FNV-1a passes over UTF-8 give 16 deterministic bytes without crypto deps.
  const bytes = new TextEncoder().encode(input)
  let a = 0x811c9dc5
  let b = 0x811c9dc5 ^ 0xa5a5a5a5
  let c = 0x811c9dc5 ^ 0x3c3c3c3c
  let d = 0x811c9dc5 ^ 0x5a5a5a5a
  for (const byte of bytes) {
    a = Math.imul(a ^ byte, 0x01000193) >>> 0
    b = Math.imul(b ^ byte, 0x01000193) >>> 0
    c = Math.imul(c ^ (byte + 1), 0x01000193) >>> 0
    d = Math.imul(d ^ (byte + 3), 0x01000193) >>> 0
  }
  const out: number[] = []
  for (const word of [a, b, c, d]) {
    out.push((word >>> 24) & 0xff, (word >>> 16) & 0xff, (word >>> 8) & 0xff, word & 0xff)
  }
  return out
}
