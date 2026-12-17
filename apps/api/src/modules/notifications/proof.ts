/**
 * Delivery-proof cut-off predicate (spec §4, §7.2; INV-14 / INV-11 style).
 *
 * A cut-off "on the Nth" means before 00:00 Africa/Nairobi on the following day:
 * compare delivered_at / recorded_at with `< (cutoff_date + 1 day)` at
 * 00:00 Africa/Nairobi — never a "23:59:59" literal.
 */

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Exclusive end instant for a calendar cut-off date in Africa/Nairobi:
 * 00:00 on (cutoffDate + 1 day). Timestamps strictly before this count.
 *
 * Kenya observes UTC+3 year-round, so we build `+03:00` explicitly rather than
 * a local "23:59:59" end-of-day literal.
 */
export function proofCutoffExclusiveEnd(proofCutoffDate: string): Date {
  const match = DATE_ONLY.exec(proofCutoffDate.trim())
  if (!match) {
    throw new Error(`proof_cutoff_date must be YYYY-MM-DD (got ${proofCutoffDate})`)
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  // UTC noon on the cut-off day, then advance one calendar day via Date.UTC
  // (handles month/year rollover), then take that day's 00:00 Africa/Nairobi.
  const nextUtc = new Date(Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0))
  const y = nextUtc.getUTCFullYear()
  const m = String(nextUtc.getUTCMonth() + 1).padStart(2, '0')
  const d = String(nextUtc.getUTCDate()).padStart(2, '0')
  const end = new Date(`${y}-${m}-${d}T00:00:00+03:00`)
  if (Number.isNaN(end.getTime())) {
    throw new Error(`failed to build proof cut-off end for ${proofCutoffDate}`)
  }
  return end
}

export function isBeforeProofCutoff(
  instant: Date | string | null | undefined,
  proofCutoffDate: string,
): boolean {
  if (instant === null || instant === undefined) return false
  const when = instant instanceof Date ? instant : new Date(instant)
  if (Number.isNaN(when.getTime())) return false
  return when.getTime() < proofCutoffExclusiveEnd(proofCutoffDate).getTime()
}

export type DeliveryProofInput = {
  /** Invoice.proof_cutoff_date (YYYY-MM-DD). */
  proofCutoffDate: string
  /** SMS path: last DLR status. DELIVERED means Success. */
  dlrStatus?: string | null
  /** SMS path: stamped once on first Success (INV-14). */
  deliveredAt?: Date | string | null
  /** Channel of the notice row. */
  channel?: string | null
  /** MANUAL path: stamped at record time (cannot back-date). */
  recordedAt?: Date | string | null
}

/**
 * Whether a notification counts as delivery proof for a cycle.
 * - SMS / other: dlr_status === 'Success' and delivered_at before exclusive end.
 * - MANUAL: recorded_at before exclusive end.
 * A report at or after the boundary does not count.
 */
export function countsAsDeliveryProof(input: DeliveryProofInput): boolean {
  if (input.channel === 'MANUAL') {
    return isBeforeProofCutoff(input.recordedAt, input.proofCutoffDate)
  }
  if (input.dlrStatus !== 'Success') return false
  return isBeforeProofCutoff(input.deliveredAt, input.proofCutoffDate)
}
