/**
 * 1st-of-month DRAFT billing-run helper (spec §7.3 Step 1).
 * Cron creates a DRAFT for the closing YYYY-MM period if none exists.
 * Cron never posts invoices and never sends bills.
 */

import type { SqlClient } from '../ledger/types'
import { BillingRunError } from './errors'
import { closingBillingPeriod, isBillingRunCronDay } from './period'
import { createBillingRun, getBillingRun, type BillingRunDto } from './run'

export {
  closingBillingPeriod,
  isBillingRunCronDay,
  periodFromRoundDate,
  periodRoundDate,
} from './period'

export type EnsureDraftResult =
  | { created: true; run: BillingRunDto }
  | { created: false; run: BillingRunDto | null; reason: 'not_cron_day' | 'already_exists' }

/**
 * Idempotent cron step: on the 1st, create a DRAFT for the closing period when
 * no non-cancelled run exists. Never transitions past DRAFT.
 */
export async function ensureDraftBillingRunForClosingPeriod(
  client: SqlClient,
  input: { todayNairobi: string },
): Promise<EnsureDraftResult> {
  if (!isBillingRunCronDay(input.todayNairobi)) {
    return { created: false, run: null, reason: 'not_cron_day' }
  }

  const billingPeriod = closingBillingPeriod(input.todayNairobi)
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM billing_runs
      WHERE billing_period = $1 AND status <> 'CANCELLED'
      LIMIT 1`,
    [billingPeriod],
  )
  if (existing.rows[0]) {
    const run = await getBillingRun(client, existing.rows[0].id)
    return { created: false, run, reason: 'already_exists' }
  }

  try {
    const run = await createBillingRun(client, {
      billingPeriod,
      // Cron has no staff actor; initiated_by stays null until an admin calculates.
      actorStaffId: null,
      actorEmail: 'cron',
    })
    return { created: true, run }
  } catch (error) {
    if (error instanceof BillingRunError && error.code === 'RUN_EXISTS') {
      return { created: false, run: null, reason: 'already_exists' }
    }
    throw error
  }
}
