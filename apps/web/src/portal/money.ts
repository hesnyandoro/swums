/** Whole shillings only. Digits, optional grouping commas. No decimals. */
const WHOLE = /^(0|[1-9][0-9]*)$/

export function parseWholeShillings(input: string): string | null {
  const compact = input.replace(/[\s,]/g, '')
  if (!WHOLE.test(compact)) return null
  return compact
}

/**
 * Online STK can pay up to the current balance, in whole shillings.
 * A credit (negative) or a balance under KSh 1 has nothing to pay.
 */
export function payableWholeShillings(balance: string): string | null {
  const match = /^(-?)(0|[1-9][0-9]*)\.(\d{2})$/.exec(balance)
  if (!match) return null
  if (match[1] === '-') return null
  const whole = match[2]
  if (!whole || whole === '0') return null
  return whole
}

export function withinBalance(amount: string, payable: string): boolean {
  return BigInt(amount) >= 1n && BigInt(amount) <= BigInt(payable)
}
