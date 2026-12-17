import { readingMonth } from './catchup'
import { BillingRunError } from './errors'

/**
 * On the 1st of month M in Africa/Nairobi, the closing reading month is the
 * previous calendar month (billed on the 1st for the prior 25th round).
 * Example: 2027-02-01 → closing period 2027-01.
 */
export function closingBillingPeriod(todayNairobi: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayNairobi)
  if (!match) {
    throw new BillingRunError('VALIDATION_FAILED', `todayNairobi must be YYYY-MM-DD, got '${todayNairobi}'`)
  }
  const year = Number(match[1])
  const month = Number(match[2])
  if (month === 1) {
    return `${String(year - 1).padStart(4, '0')}-12`
  }
  return `${String(year).padStart(4, '0')}-${String(month - 1).padStart(2, '0')}`
}

/** True when today (Nairobi) is the 1st — the only day cron creates a DRAFT. */
export function isBillingRunCronDay(todayNairobi: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayNairobi)
  return match?.[3] === '01'
}

/**
 * Round date (always a 25th) for a billing_period YYYY-MM.
 * Period 2027-01 → 2027-01-25.
 */
export function periodRoundDate(billingPeriod: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(billingPeriod)) {
    throw new BillingRunError('VALIDATION_FAILED', `billing_period must be YYYY-MM, got '${billingPeriod}'`)
  }
  return `${billingPeriod}-25`
}

/** Inverse of periodRoundDate; asserts the 25th. */
export function periodFromRoundDate(roundDate: string): string {
  return readingMonth(roundDate)
}
