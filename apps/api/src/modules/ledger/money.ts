/**
 * Exact money for the ledger (spec §4): NUMERIC(14,2), never a float.
 * Values are bigints of cents (scale 2). Invoice totals may be whole
 * shillings ("720"); ledger and allocations always store two decimals.
 */

export const LEDGER_SCALE = 2
const LEDGER_UNIT = 10n ** BigInt(LEDGER_SCALE)

export class LedgerInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LedgerInputError'
  }
}

/**
 * Parses a decimal money string into cents. Accepts "720", "720.00", "-150.50", "0.00".
 * Rejects numbers and any string that is not exact decimal text.
 */
export function parseLedgerMoney(value: unknown, field = 'amount_kes', options?: { allowZero?: boolean }): bigint {
  if (typeof value !== 'string') {
    throw new LedgerInputError(`${field} must be a decimal string, not ${typeof value}`)
  }
  const match = /^(-)?(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(value)
  if (!match || match[2] === undefined) {
    throw new LedgerInputError(`${field} must be a decimal with at most ${LEDGER_SCALE} places, got '${value}'`)
  }
  const negative = match[1] === '-'
  const integer = match[2]
  const fraction = (match[3] ?? '').padEnd(LEDGER_SCALE, '0')
  if (integer.length > 14 - LEDGER_SCALE) {
    throw new LedgerInputError(`${field} exceeds NUMERIC(14,2): '${value}'`)
  }
  const cents = BigInt(integer + fraction)
  if (cents === 0n && !options?.allowZero) {
    throw new LedgerInputError(`${field} must be non-zero, got '${value}'`)
  }
  return negative ? -cents : cents
}

/** Formats cents as a NUMERIC(14,2) string, e.g. -72000n → "-720.00". */
export function formatLedgerMoney(cents: bigint): string {
  const negative = cents < 0n
  const digits = (negative ? -cents : cents).toString().padStart(LEDGER_SCALE + 1, '0')
  const integer = digits.slice(0, digits.length - LEDGER_SCALE)
  const fraction = digits.slice(digits.length - LEDGER_SCALE)
  return `${negative ? '-' : ''}${integer}.${fraction}`
}

/** Whole-shilling convenience: "720" → "720.00". Rejects fractional input. */
export function wholeShillingsToLedgerMoney(value: string): string {
  if (!/^(0|[1-9]\d*)$/.test(value)) {
    throw new LedgerInputError(`whole shillings must be digits only, got '${value}'`)
  }
  return formatLedgerMoney(BigInt(value) * LEDGER_UNIT)
}

export function addMoney(a: bigint, b: bigint): bigint {
  return a + b
}

export function minMoney(a: bigint, b: bigint): bigint {
  return a < b ? a : b
}
