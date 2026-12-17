/**
 * Half-open Africa/Nairobi cut-off helpers for late-fee lateness (INV-11).
 *
 * A cut-off "on the Nth" means before 00:00 Africa/Nairobi on the following day:
 * compare paid_at / credited_at / delivered_at with `< (cutoff_date + 1 day)` at
 * 00:00 Africa/Nairobi — never a "23:59:59" literal (spec §7.2).
 *
 * Reuses the same calendar arithmetic as the INV-14 proof helper.
 */

import { proofCutoffExclusiveEnd } from '../notifications/proof'

/**
 * Exclusive end of the due-date day in Africa/Nairobi:
 * 00:00:00.000 on (due_date + 1 day). Allocations with credited_at strictly
 * before this instant count for the past-state lateness test.
 */
export function dueDateExclusiveEnd(dueDate: string): Date {
  return proofCutoffExclusiveEnd(dueDate)
}

/** Alias kept for call sites that talk about "lateness cut-off". */
export const latenessCutoffExclusiveEnd = dueDateExclusiveEnd

export function isBeforeDueDateCutoff(
  instant: Date | string | null | undefined,
  dueDate: string,
): boolean {
  if (instant === null || instant === undefined) return false
  const when = instant instanceof Date ? instant : new Date(instant)
  if (Number.isNaN(when.getTime())) return false
  return when.getTime() < dueDateExclusiveEnd(dueDate).getTime()
}

/** Add calendar days to a YYYY-MM-DD date (UTC noon arithmetic for month rollover). */
export function addCalendarDays(dateOnly: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOnly.trim())
  if (!match) throw new Error(`date must be YYYY-MM-DD (got ${dateOnly})`)
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const next = new Date(Date.UTC(year, month - 1, day + days, 12, 0, 0, 0))
  const y = next.getUTCFullYear()
  const m = String(next.getUTCMonth() + 1).padStart(2, '0')
  const d = String(next.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Last calendar day of the month containing `dateOnly` (YYYY-MM-DD). */
export function lastDayOfMonth(dateOnly: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOnly.trim())
  if (!match) throw new Error(`date must be YYYY-MM-DD (got ${dateOnly})`)
  const year = Number(match[1])
  const month = Number(match[2])
  // Day 0 of next month = last day of this month.
  const last = new Date(Date.UTC(year, month, 0, 12, 0, 0, 0))
  const y = last.getUTCFullYear()
  const m = String(last.getUTCMonth() + 1).padStart(2, '0')
  const d = String(last.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Day-of-month (1–31) from a YYYY-MM-DD Africa/Nairobi calendar date. */
export function dayOfMonth(dateOnly: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOnly.trim())
  if (!match || match[3] === undefined) throw new Error(`date must be YYYY-MM-DD (got ${dateOnly})`)
  return Number(match[3])
}

/** Build YYYY-MM-DD for day `day` in the same month as `dateOnly`. */
export function dateInSameMonth(dateOnly: string, day: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOnly.trim())
  if (!match) throw new Error(`date must be YYYY-MM-DD (got ${dateOnly})`)
  const year = Number(match[1])
  const month = Number(match[2])
  const last = Number(lastDayOfMonth(dateOnly).slice(8, 10))
  const clamped = Math.min(Math.max(1, day), last)
  return `${year}-${String(month).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`
}
