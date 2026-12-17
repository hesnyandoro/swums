/**
 * STK Query job and EXPIRED rule (B1.16 / spec §5.3).
 *
 * After 60 seconds with no receipt callback, query Daraja (retries at 2, 5, 10
 * minutes). Query never creates a Payment. After 15 minutes (expires_at) the
 * intent becomes EXPIRED. A late callback that still carries a receipt posts
 * through B1.13 ingest regardless of EXPIRED (money must not be lost).
 *
 * Uses Clock / AsOfClock so timings are deterministic in tests.
 */

import type { Clock } from '../../clock'
import type { SqlClient } from '../ledger/types'
import {
  mapDarajaResultToIntentStatus,
  type DarajaStkClient,
} from './daraja-client'
import {
  STK_QUERY_RETRY_AFTER_MS,
  type PaymentIntentRow,
} from './stk-push'

export type StkQueryJobDeps = {
  clock: Clock
  daraja: DarajaStkClient
  /** Override listing for tests. */
  listCandidates?: (client: SqlClient, now: Date) => Promise<PaymentIntentRow[]>
}

export type StkQueryJobSummary = {
  examined: number
  queried: number
  expired: number
  updated: number
  errors: number
}

type RawIntentRow = {
  id: string
  account_id: string
  amount_kes: string
  phone: string
  checkout_request_id: string
  merchant_request_id: string | null
  status: string
  result_code: string | null
  payment_id: string | null
  created_at: Date | string
  expires_at: Date | string
  query_attempts: number
}

function mapRow(row: RawIntentRow): PaymentIntentRow {
  return {
    id: row.id,
    account_id: row.account_id,
    amount_kes: row.amount_kes,
    phone: row.phone,
    checkout_request_id: row.checkout_request_id,
    merchant_request_id: row.merchant_request_id,
    status: row.status as PaymentIntentRow['status'],
    result_code: row.result_code,
    payment_id: row.payment_id,
    created_at: row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
    expires_at: row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at),
    query_attempts: Number(row.query_attempts ?? 0),
  }
}

/** How many Query windows have elapsed for this intent age. */
export function dueQueryAttempts(ageMs: number): number {
  let due = 0
  for (const threshold of STK_QUERY_RETRY_AFTER_MS) {
    if (ageMs >= threshold) due += 1
    else break
  }
  return due
}

export async function listStkQueryCandidates(
  client: SqlClient,
  now: Date,
): Promise<PaymentIntentRow[]> {
  const result = await client.query<RawIntentRow>(
    `SELECT id, account_id, amount_kes::text AS amount_kes, phone,
            checkout_request_id, merchant_request_id, status, result_code,
            payment_id, created_at, expires_at, query_attempts
       FROM payment_intents
      WHERE status IN ('INITIATED', 'PENDING')
        AND checkout_request_id NOT LIKE 'local:%'
      ORDER BY created_at ASC`,
  )
  return result.rows.map(mapRow).filter((intent) => {
    const ageMs = now.getTime() - intent.created_at.getTime()
    if (now.getTime() >= intent.expires_at.getTime()) return true
    return dueQueryAttempts(ageMs) > intent.query_attempts
  })
}

async function markExpired(
  client: SqlClient,
  intent: PaymentIntentRow,
  now: Date,
): Promise<void> {
  await client.query(
    `UPDATE payment_intents
        SET status = 'EXPIRED',
            result_code = COALESCE(result_code, 'EXPIRED'),
            updated_at = $2::timestamptz
      WHERE id = $1
        AND status IN ('INITIATED', 'PENDING')`,
    [intent.id, now.toISOString()],
  )
}

async function applyQueryResult(
  client: SqlClient,
  intent: PaymentIntentRow,
  update: {
    status: 'SUCCESS' | 'FAILED' | 'CANCELLED' | 'PENDING'
    resultCode: string
    queryAttempts: number
    now: Date
  },
): Promise<void> {
  if (update.status === 'PENDING') {
    await client.query(
      `UPDATE payment_intents
          SET query_attempts = $2,
              result_code = $3,
              updated_at = $4::timestamptz
        WHERE id = $1
          AND status IN ('INITIATED', 'PENDING')`,
      [intent.id, update.queryAttempts, update.resultCode, update.now.toISOString()],
    )
    return
  }

  await client.query(
    `UPDATE payment_intents
        SET status = $2,
            result_code = $3,
            query_attempts = $4,
            updated_at = $5::timestamptz
      WHERE id = $1
        AND status IN ('INITIATED', 'PENDING')`,
    [
      intent.id,
      update.status,
      update.resultCode,
      update.queryAttempts,
      update.now.toISOString(),
    ],
  )
}

/**
 * Process one pending intent: EXPIRE or Query Daraja and reconcile status.
 * Never inserts a Payment (spec §5.3).
 */
export async function processStkQueryIntent(
  client: SqlClient,
  intent: PaymentIntentRow,
  deps: StkQueryJobDeps,
): Promise<'expired' | 'queried' | 'updated' | 'skipped'> {
  const now = deps.clock.now()

  if (now.getTime() >= intent.expires_at.getTime()) {
    await markExpired(client, intent, now)
    return 'expired'
  }

  const ageMs = now.getTime() - intent.created_at.getTime()
  const due = dueQueryAttempts(ageMs)
  if (due <= intent.query_attempts) {
    return 'skipped'
  }

  const query = await deps.daraja.stkQuery({
    checkoutRequestId: intent.checkout_request_id,
  })
  const attempts = intent.query_attempts + 1

  if (query.stillPending) {
    await applyQueryResult(client, intent, {
      status: 'PENDING',
      resultCode: String(query.resultCode),
      queryAttempts: attempts,
      now,
    })
    return 'queried'
  }

  const status = mapDarajaResultToIntentStatus(query.resultCode)
  await applyQueryResult(client, intent, {
    status,
    resultCode: String(query.resultCode),
    queryAttempts: attempts,
    now,
  })
  return 'updated'
}

/**
 * Run the STK Query / EXPIRED sweep. Caller supplies a SqlClient (typically
 * one short transaction per intent, or a single connection with per-intent txns).
 */
export async function runStkQueryJob(
  client: SqlClient,
  deps: StkQueryJobDeps,
): Promise<StkQueryJobSummary> {
  const now = deps.clock.now()
  const list = deps.listCandidates ?? listStkQueryCandidates
  const candidates = await list(client, now)

  const summary: StkQueryJobSummary = {
    examined: candidates.length,
    queried: 0,
    expired: 0,
    updated: 0,
    errors: 0,
  }

  for (const intent of candidates) {
    try {
      await client.query('BEGIN')
      try {
        const outcome = await processStkQueryIntent(client, intent, deps)
        await client.query('COMMIT')
        if (outcome === 'expired') summary.expired += 1
        else if (outcome === 'queried') summary.queried += 1
        else if (outcome === 'updated') summary.updated += 1
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw error
      }
    } catch (error) {
      summary.errors += 1
      console.error(
        JSON.stringify({
          event: 'stk_query.intent_error',
          intentId: intent.id,
          message: error instanceof Error ? error.message : 'unknown',
        }),
      )
    }
  }

  return summary
}
