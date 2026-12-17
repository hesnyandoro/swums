/**
 * Constant-time string compare for path tokens and webhook secrets (INV-02).
 * Never use `===` on secrets. Length mismatch is handled without an early
 * return that skips the byte loop: both sides are compared over the longer
 * length, and a length XOR is folded into the result.
 */
export function timingSafeEqualString(expected: string, provided: string): boolean {
  const a = encoder.encode(expected)
  const b = encoder.encode(provided)
  const len = Math.max(a.byteLength, b.byteLength, 1)
  let diff = a.byteLength ^ b.byteLength

  for (let i = 0; i < len; i += 1) {
    const av = i < a.byteLength ? (a[i] as number) : 0
    const bv = i < b.byteLength ? (b[i] as number) : 0
    diff |= av ^ bv
  }

  return diff === 0
}

const encoder = new TextEncoder()
