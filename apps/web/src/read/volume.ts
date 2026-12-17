/**
 * D5 / spec §4: a field reading is NUMERIC(12,3). That is nine whole digits
 * and at most three decimal dials, for example 1234.567.
 * The meter's black dials (`dial_digits`) further limit the whole part.
 */

export const DECIMAL_DIALS = 3
export const MAX_WHOLE_DIGITS = 9

/** Device warning only. The server decides HIGH_CONSUMPTION (spec §8.1). */
export const HIGH_USE_M3 = 50

const VOLUME = /^(0|[1-9][0-9]*)(\.[0-9]{1,3})?$/

export type VolumeIssue = 'empty' | 'whole' | 'decimal' | 'precision'

export function digitsOnly(value: string): string {
  return value.replace(/\D/g, '')
}

export function wholeDigitLimit(dialDigits: number): number {
  const dials = Number.isFinite(dialDigits) ? Math.trunc(dialDigits) : 1
  return Math.min(Math.max(dials, 1), MAX_WHOLE_DIGITS)
}

/**
 * Combine the black-dial and red-dial fields into a VolumeM3 string.
 * Leading zeros on the whole dials are display padding and are stripped.
 */
export function readingFromDials(
  wholeRaw: string,
  decimalRaw: string,
  dialDigits: number,
): { ok: true; value: string } | { ok: false; issue: VolumeIssue } {
  const whole = digitsOnly(wholeRaw)
  const decimal = digitsOnly(decimalRaw)
  if (whole.length === 0) return { ok: false, issue: 'empty' }
  if (whole.length > wholeDigitLimit(dialDigits)) return { ok: false, issue: 'whole' }
  if (decimal.length > DECIMAL_DIALS) return { ok: false, issue: 'decimal' }
  const normalizedWhole = whole.replace(/^0+(?=\d)/, '')
  const value = decimal.length > 0 ? `${normalizedWhole}.${decimal}` : normalizedWhole
  if (!VOLUME.test(value)) return { ok: false, issue: 'precision' }
  return { ok: true, value }
}

/** Scale a VolumeM3 string to thousandths so comparisons stay exact. */
export function toThousandths(value: string): number | null {
  if (!VOLUME.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  const padded = `${fraction}000`.slice(0, 3)
  const scaled = Number(whole) * 1000 + Number(padded)
  if (!Number.isSafeInteger(scaled)) return null
  return scaled
}

export type Movement = 'ok' | 'high' | 'rollover' | 'negative'

/**
 * Advisory only. Rollover consumption is (10^dial_digits − previous) + current.
 * A lower reading near the top of the dials is treated as rollover; any other
 * drop is a negative warning. The server sets the exception code.
 */
export function classifyMovement(current: string, previous: string | null, dialDigits: number): Movement {
  if (!previous) return 'ok'
  const next = toThousandths(current)
  const prev = toThousandths(previous)
  if (next === null || prev === null) return 'ok'
  if (next < prev) {
    const capacity = 10 ** wholeDigitLimit(dialDigits) * 1000
    const nearTop = prev >= capacity * 0.8
    const nearBottom = next <= capacity * 0.2
    return nearTop && nearBottom ? 'rollover' : 'negative'
  }
  if ((next - prev) / 1000 > HIGH_USE_M3) return 'high'
  return 'ok'
}

export function formatVolume(value: string, dialDigits?: number): string {
  const [whole = '0', fraction = ''] = value.split('.')
  const paddedWhole = dialDigits ? whole.padStart(wholeDigitLimit(dialDigits), '0') : whole
  return `${paddedWhole}.${`${fraction}000`.slice(0, 3)}`
}
