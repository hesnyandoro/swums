/**
 * 29th reader-sync check (B2.10, spec §8.1 / §12).
 *
 * Mid-morning Africa/Nairobi on the 29th: alert if active billable accounts
 * (not CLOSED / not EXCLUDED) are missing a reading for the closing billing
 * period. NO_ACCESS and METER_FAULTY readings count as synced. Uses AsOfClock
 * via deps.clock — never raw `new Date()`.
 */

import type { Clock } from '../../clock'
import type { SqlClient } from '../ledger/types'
import {
  alertReaderSyncMissing,
  type AlertDispatcher,
} from '../notifications/alerts'

export const READER_SYNC_DAY = 29

export type ReaderSyncCheckResult =
  | {
      ran: false
      reason: 'not_reader_sync_day'
      asOfDate: string
    }
  | {
      ran: true
      asOfDate: string
      billingPeriod: string
      missingCount: number
      accountNumbers: string[]
      alerted: boolean
    }

export type ReaderSyncCheckDeps = {
  clock: Clock
  alerts?: AlertDispatcher
  /**
   * Force the check regardless of calendar day (tests), or pin an explicit
   * Africa/Nairobi YYYY-MM-DD. When omitted, uses clock.todayNairobi() and
   * only runs on the 29th.
   */
  forceDate?: string
  /** When true, run even if the day is not the 29th (pairs with forceDate). */
  force?: boolean
}

/** Closing reading period YYYY-MM for a Nairobi calendar date on/after the 29th. */
export function readerSyncBillingPeriod(todayNairobi: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayNairobi.trim())
  if (!match || match[1] === undefined || match[2] === undefined) {
    throw new Error(`invalid Nairobi date: ${todayNairobi}`)
  }
  return `${match[1]}-${match[2]}`
}

export function isReaderSyncDay(todayNairobi: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayNairobi.trim())
  if (!match || match[3] === undefined) return false
  return Number(match[3]) === READER_SYNC_DAY
}

/**
 * Find ACTIVE (billable) accounts with an INSTALLED meter on an open assignment
 * that have no synced reading for the period's round_date (…-25).
 * CLOSED and any non-ACTIVE status (including a future EXCLUDED) are skipped.
 */
export async function listAccountsMissingReaderSync(
  client: SqlClient,
  billingPeriod: string,
): Promise<{ accountId: string; accountNumber: string }[]> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(billingPeriod)) {
    throw new Error(`billingPeriod must be YYYY-MM, got '${billingPeriod}'`)
  }
  const roundDate = `${billingPeriod}-25`

  const result = await client.query<{ account_id: string; account_number: string }>(
    `SELECT a.id AS account_id, a.account_number
       FROM accounts a
       INNER JOIN meter_assignments ma
         ON ma.account_id = a.id AND ma.to_date IS NULL
       INNER JOIN meters m
         ON m.id = ma.meter_id AND m.status = 'INSTALLED'
      WHERE a.status = 'ACTIVE'
        AND a.status NOT IN ('CLOSED', 'EXCLUDED')
        AND NOT EXISTS (
          SELECT 1 FROM meter_readings mr
           WHERE mr.meter_id = m.id
             AND mr.round_date = $1::date
             AND (
               mr.exception_code IN ('NO_ACCESS', 'METER_FAULTY')
               OR mr.status IN ('PENDING', 'APPROVED', 'REREAD_REQUESTED', 'SUPERSEDED')
             )
        )
      ORDER BY a.account_number`,
    [roundDate],
  )

  return result.rows.map((row) => ({
    accountId: row.account_id,
    accountNumber: row.account_number,
  }))
}

/**
 * Daily-cron entry: no-ops on non-29th days unless `force` / `forceDate` is set.
 * Fires a §12 operational alert with counts and account numbers (no PII secrets).
 */
export async function runReaderSyncCheck(
  client: SqlClient,
  deps: ReaderSyncCheckDeps,
): Promise<ReaderSyncCheckResult> {
  const asOfDate = deps.forceDate ?? deps.clock.todayNairobi()
  // force / forceDate let tests run off-calendar; February with no 29th simply
  // never hits this job via the daily cron.
  const shouldRun = deps.force === true || deps.forceDate !== undefined || isReaderSyncDay(asOfDate)
  if (!shouldRun) {
    return { ran: false, reason: 'not_reader_sync_day', asOfDate }
  }

  const billingPeriod = readerSyncBillingPeriod(asOfDate)
  const missing = await listAccountsMissingReaderSync(client, billingPeriod)
  const accountNumbers = missing.map((m) => m.accountNumber)

  let alerted = false
  if (missing.length > 0) {
    alertReaderSyncMissing(deps.alerts, {
      asOfDate,
      billingPeriod,
      missingCount: missing.length,
      accountNumbers,
    })
    alerted = true
  }

  return {
    ran: true,
    asOfDate,
    billingPeriod,
    missingCount: missing.length,
    accountNumbers,
    alerted,
  }
}
