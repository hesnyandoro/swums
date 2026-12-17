/**
 * Volume / dial helpers for meter readings (Decision D5: NUMERIC(12,3)).
 * Strings only — never float — so dial values round-trip exactly.
 */

import { ReadingsError } from './errors'

const VOLUME_RE = /^(0|[1-9][0-9]*)(\.[0-9]{1,3})?$/

/** Parse a non-negative volume string with at most 3 decimals into milli-m³. */
export function parseVolumeM3(value: string, field = 'reading_value'): bigint {
  if (!VOLUME_RE.test(value)) {
    throw new ReadingsError(
      'VALIDATION_FAILED',
      `${field} must be a non-negative decimal with at most 3 places (NUMERIC(12,3))`,
    )
  }
  const [integerPart, fractionPart = ''] = value.split('.')
  const integer = integerPart.replace(/^0+(?=\d)/, '') || '0'
  if (integer.length > 9) {
    throw new ReadingsError('VALIDATION_FAILED', `${field} exceeds NUMERIC(12,3) integer capacity`)
  }
  return BigInt(integer + fractionPart.padEnd(3, '0'))
}

/** Format milli-m³ as a fixed 3-decimal string (e.g. 1250.500). */
export function formatVolumeM3(milli: bigint): string {
  const negative = milli < 0n
  const digits = (negative ? -milli : milli).toString().padStart(4, '0')
  const integer = digits.slice(0, digits.length - 3)
  const fraction = digits.slice(digits.length - 3)
  return `${negative ? '-' : ''}${integer}.${fraction}`
}

/** Normalize any accepted VolumeM3 string to exactly 3 decimals. */
export function normalizeVolumeM3(value: string, field = 'reading_value'): string {
  return formatVolumeM3(parseVolumeM3(value, field))
}

/**
 * Dial face capacity is 10^dial_digits whole units (spec §4, §8.1).
 * Fractional dials still must stay below that whole-digit ceiling.
 */
export function assertFitsDials(valueM3: string, dialDigits: number, field = 'reading_value'): void {
  if (!Number.isInteger(dialDigits) || dialDigits < 1 || dialDigits > 9) {
    throw new ReadingsError('VALIDATION_FAILED', 'dial_digits must be between 1 and 9')
  }
  const milli = parseVolumeM3(valueM3, field)
  const maxMilli = 10n ** BigInt(dialDigits) * 1000n
  if (milli < 0n || milli >= maxMilli) {
    throw new ReadingsError(
      'VALIDATION_FAILED',
      `${field} ${valueM3} does not fit ${dialDigits}-digit dials`,
    )
  }
}

/** pg returns numeric as string; normalize null/undefined safely. */
export function volumeFromDb(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  return normalizeVolumeM3(value)
}
