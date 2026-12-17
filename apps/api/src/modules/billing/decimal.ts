/**
 * Exact decimal arithmetic for billing (spec §4: NUMERIC, never a float).
 * Values are bigints scaled by 10^scale: volumes in 0.001 m³, rates and
 * fixed charges in cents, charges in 0.00001 KSh (rate cents × milli-m³).
 */

export const VOLUME_SCALE = 3
export const RATE_SCALE = 2
export const AMOUNT_SCALE = VOLUME_SCALE + RATE_SCALE

const AMOUNT_UNIT = 10n ** BigInt(AMOUNT_SCALE)

export class BillingInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BillingInputError'
  }
}

/**
 * Parses a non-negative decimal string such as "6.001" into a scaled bigint.
 * Numbers are rejected so a float can never reach the money path.
 */
export function parseDecimal(value: unknown, field: string, scale: number, maxIntegerDigits: number): bigint {
  if (typeof value !== 'string') {
    throw new BillingInputError(`${field} must be a decimal string, not ${typeof value}`)
  }
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value)
  if (!match || match[1] === undefined) {
    throw new BillingInputError(`${field} must be a non-negative decimal, got '${value}'`)
  }
  const integer = match[1].replace(/^0+(?=\d)/, '')
  const fraction = match[2] ?? ''
  if (integer.length > maxIntegerDigits) {
    throw new BillingInputError(`${field} has more than ${maxIntegerDigits} integer digits: '${value}'`)
  }
  if (fraction.length > scale) {
    throw new BillingInputError(`${field} has more than ${scale} decimal places: '${value}'`)
  }
  return BigInt(integer + fraction.padEnd(scale, '0'))
}

/** Formats a scaled bigint with exactly `scale` decimals, e.g. 25410n at scale 3 is "25.410". */
export function formatFixed(value: bigint, scale: number): string {
  const negative = value < 0n
  const digits = (negative ? -value : value).toString().padStart(scale + 1, '0')
  const integer = digits.slice(0, digits.length - scale)
  const fraction = digits.slice(digits.length - scale)
  return `${negative ? '-' : ''}${integer}${scale > 0 ? `.${fraction}` : ''}`
}

/**
 * Formats an amount (scale 5) at full precision, with at least two decimals
 * and trailing zeros beyond the second trimmed: 720.135, 787.50, 3370.00.
 */
export function formatAmount(amount: bigint): string {
  return formatFixed(amount, AMOUNT_SCALE).replace(/(\.\d{2}\d*?)0+$/, '$1')
}

/** Half-up to the whole shilling. Ties move away from zero; billing totals are never negative. */
export function roundHalfUpToShilling(amount: bigint): bigint {
  const half = AMOUNT_UNIT / 2n
  const magnitude = amount < 0n ? -amount : amount
  const rounded = ((magnitude + half) / AMOUNT_UNIT) * AMOUNT_UNIT
  return amount < 0n ? -rounded : rounded
}

/** a × numerator ÷ denominator, rounded half-up; all operands non-negative. */
export function mulDivHalfUp(a: bigint, numerator: bigint, denominator: bigint): bigint {
  return (2n * a * numerator + denominator) / (2n * denominator)
}
