/**
 * Kenyan numbers the resident may type: 07…, 01…, or +254….
 * Spaces and hyphens are ignored. The wire format is E.164.
 */

const LOCAL = /^0([17]\d{8})$/
const E164 = /^\+254([17]\d{8})$/
const E164_BARE = /^254([17]\d{8})$/

export function normalizeKenyanPhone(input: string): string | null {
  const compact = input.replace(/[\s-]/g, '')
  const local = LOCAL.exec(compact)
  if (local?.[1]) return `+254${local[1]}`
  const international = E164.exec(compact)
  if (international?.[1]) return `+254${international[1]}`
  const bare = E164_BARE.exec(compact)
  if (bare?.[1]) return `+254${bare[1]}`
  return null
}

/** +254712345678 → 0712 345 678. */
export function formatLocalPhone(e164: string): string {
  const normalized = normalizeKenyanPhone(e164)
  if (!normalized) return e164
  const local = `0${normalized.slice(4)}`
  return `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}`
}
