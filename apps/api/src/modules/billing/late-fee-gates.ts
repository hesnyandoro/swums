/**
 * INV-12 safe-to-run gates for the late-fee job (spec §5.1).
 *
 * (a) mpesa-inbox backlogCount > 0, or open R2 dead letters; if backlogCount is
 *     unreadable, fall back to "raw callback in R2 with no Payment row".
 * (b) undismissed UNMATCHED payments with paid_at before the due-date cut-off.
 * (c) statement covered_through on/after due_date and clean PAYBILL/STK_PUSH
 *     reconciliation (no unresolved differences dated up to the due date).
 */

import type { LateFeeGate } from '@swums/api-contract'
import {
  DEAD_LETTER_PREFIX,
  listDeadLettersFromR2,
  parseDeadLetterKey,
  readHandledMarker,
} from '../payments/dead-letters'
import { dueDateExclusiveEnd } from './late-fee-cutoff'
import type { SqlClient } from '../ledger'

export type QueueBacklogReader = {
  /** Cloudflare queue metrics backlogCount. May throw when unreadable. */
  backlogCount(): Promise<number>
}

export type LateFeeGateDeps = {
  client: SqlClient
  objects: R2Bucket
  /** Due date for the cycle under evaluation (YYYY-MM-DD). */
  dueDate: string
  queueBacklog?: QueueBacklogReader | null
}

export type LateFeeGateEvaluation = {
  blocking: LateFeeGate[]
  details: {
    backlogCount: number | null
    backlogUnreadable: boolean
    rawCallbackOrphans: number
    openDeadLetters: number
    undismissedUnmatched: number
    coveredThrough: string | null
    reconciliationDifferences: number
  }
}

const RAW_CALLBACK_PREFIX = 'raw-callbacks/'

/**
 * Extract TransID / CheckoutRequestID from an R2 raw-callback key.
 * Key shape: raw-callbacks/YYYY-MM-DD/<id>.json
 */
export function rawCallbackCorrelationId(key: string): string | null {
  const match = /^raw-callbacks\/\d{4}-\d{2}-\d{2}\/([^/]+)\.json$/.exec(key)
  return match?.[1] ?? null
}

/** Count raw-callback objects in R2 that have no matching Payment.transaction_ref. */
export async function countRawCallbacksWithoutPayment(
  client: SqlClient,
  objects: R2Bucket,
): Promise<number> {
  let cursor: string | undefined
  let orphans = 0
  for (;;) {
    const listed = await objects.list({
      prefix: RAW_CALLBACK_PREFIX,
      cursor,
      limit: 500,
    })
    for (const object of listed.objects) {
      if (!object.key.endsWith('.json')) continue
      const correlationId = rawCallbackCorrelationId(object.key)
      if (!correlationId) continue
      const payment = await client.query<{ id: string }>(
        `SELECT id FROM payments WHERE transaction_ref = $1 LIMIT 1`,
        [correlationId],
      )
      if (!payment.rows[0]) orphans += 1
    }
    if (!listed.truncated) break
    cursor = listed.cursor
  }
  return orphans
}

/** Open dead letters: objects under dead-letter/ with no handled marker. */
export async function countOpenDeadLetters(objects: R2Bucket): Promise<number> {
  const open = await listDeadLettersFromR2({
    objects,
    openOnly: true,
    limit: 1000,
  })
  // Also walk remaining pages when truncated.
  let total = open.items.length
  let cursor = open.next_cursor
  while (cursor) {
    const page = await listDeadLettersFromR2({
      objects,
      openOnly: true,
      limit: 1000,
      cursor,
    })
    total += page.items.length
    cursor = page.next_cursor
  }
  // Defensive: ensure keys parse as dead letters (list already filters).
  return total
}

/**
 * Evaluate all three safe-to-run gates. Returns every blocking gate (may be
 * more than one). Empty `blocking` means safe to post fees.
 */
export async function evaluateLateFeeGates(deps: LateFeeGateDeps): Promise<LateFeeGateEvaluation> {
  const blocking: LateFeeGate[] = []
  const cutoff = dueDateExclusiveEnd(deps.dueDate)

  let backlogCount: number | null = null
  let backlogUnreadable = false
  let rawCallbackOrphans = 0

  // --- Gate (a): queue backlog / open dead letters ---
  if (deps.queueBacklog) {
    try {
      backlogCount = await deps.queueBacklog.backlogCount()
      if (backlogCount > 0) {
        blocking.push('QUEUE_BACKLOG')
      }
    } catch {
      backlogUnreadable = true
      rawCallbackOrphans = await countRawCallbacksWithoutPayment(deps.client, deps.objects)
      if (rawCallbackOrphans > 0) {
        blocking.push('QUEUE_BACKLOG')
      }
    }
  } else {
    // No metrics reader: treat as unreadable and use the R2 fallback.
    backlogUnreadable = true
    rawCallbackOrphans = await countRawCallbacksWithoutPayment(deps.client, deps.objects)
    if (rawCallbackOrphans > 0) {
      blocking.push('QUEUE_BACKLOG')
    }
  }

  const openDeadLetters = await countOpenDeadLetters(deps.objects)
  if (openDeadLetters > 0) {
    blocking.push('OPEN_DEAD_LETTERS')
  }

  // --- Gate (b): undismissed UNMATCHED before cut-off ---
  const unmatched = await deps.client.query<{ count: string }>(
    `SELECT count(*)::text AS count
       FROM payments
      WHERE status = 'UNMATCHED'
        AND dismissed_at IS NULL
        AND paid_at < $1::timestamptz`,
    [cutoff.toISOString()],
  )
  const undismissedUnmatched = Number(unmatched.rows[0]?.count ?? '0')
  if (undismissedUnmatched > 0) {
    blocking.push('UNDISMISSED_UNMATCHED')
  }

  // --- Gate (c): statement coverage + clean PAYBILL/STK_PUSH reconciliation ---
  const statement = await deps.client.query<{
    id: string
    covered_through: string
  }>(
    `SELECT id, covered_through::text AS covered_through
       FROM statement_imports
      WHERE covered_through >= $1::date
      ORDER BY covered_through DESC, imported_at DESC
      LIMIT 1`,
    [deps.dueDate],
  )
  const coveredThrough = statement.rows[0]?.covered_through?.slice(0, 10) ?? null
  if (!coveredThrough) {
    blocking.push('STATEMENT_NOT_COVERED')
  }

  let reconciliationDifferences = 0
  if (coveredThrough && statement.rows[0]) {
    // Unresolved differences dated up to the due date: statement rows or
    // PAYBILL/STK_PUSH payments with paid_at before due exclusive end that are
    // not reconciled, or amount mismatches. Reuse live matching against the
    // covering statement via difference_count when clean; otherwise recompute
    // unpaid mismatches in scope.
    const diffs = await deps.client.query<{ count: string }>(
      `WITH covering AS (
         SELECT id, covered_through
           FROM statement_imports
          WHERE id = $1
       ),
       statement_only AS (
         SELECT sr.transaction_ref
           FROM statement_rows sr
           JOIN covering c ON c.id = sr.statement_id
          WHERE sr.paid_at < $2::timestamptz
            AND NOT EXISTS (
              SELECT 1 FROM payments p
               WHERE p.transaction_ref = sr.transaction_ref
                 AND p.method IN ('PAYBILL', 'STK_PUSH')
            )
       ),
       payment_only AS (
         SELECT p.transaction_ref
           FROM payments p
           CROSS JOIN covering c
          WHERE p.method IN ('PAYBILL', 'STK_PUSH')
            AND p.status IN ('CONFIRMED', 'UNMATCHED')
            AND p.paid_at < $2::timestamptz
            AND p.paid_at::date <= c.covered_through
            AND p.reconciled_at IS NULL
       ),
       amount_mismatch AS (
         SELECT sr.transaction_ref
           FROM statement_rows sr
           JOIN payments p ON p.transaction_ref = sr.transaction_ref
           JOIN covering c ON c.id = sr.statement_id
          WHERE p.method IN ('PAYBILL', 'STK_PUSH')
            AND sr.paid_at < $2::timestamptz
            AND p.amount_kes <> sr.amount_kes
       )
       SELECT (
         (SELECT count(*) FROM statement_only) +
         (SELECT count(*) FROM payment_only) +
         (SELECT count(*) FROM amount_mismatch)
       )::text AS count`,
      [statement.rows[0].id, cutoff.toISOString()],
    )
    reconciliationDifferences = Number(diffs.rows[0]?.count ?? '0')
    if (reconciliationDifferences > 0) {
      blocking.push('RECONCILIATION_DIFFERENCE')
    }
  }

  return {
    blocking: [...new Set(blocking)],
    details: {
      backlogCount,
      backlogUnreadable,
      rawCallbackOrphans,
      openDeadLetters,
      undismissedUnmatched,
      coveredThrough,
      reconciliationDifferences,
    },
  }
}

/** True when any open dead-letter key exists (used by tests / dashboard helpers). */
export async function hasOpenDeadLetter(objects: R2Bucket, key: string): Promise<boolean> {
  if (!parseDeadLetterKey(key) || !key.startsWith(DEAD_LETTER_PREFIX)) return false
  const marker = await readHandledMarker(objects, key)
  return marker === null
}
