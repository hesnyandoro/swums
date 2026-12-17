/**
 * Receipt SMS sweeper (B2.02 / INV-15, spec §5.3).
 *
 * A Worker crash between payment commit and enqueue leaves RECEIPT rows in
 * PENDING. Every run enqueues PENDING RECEIPT rows older than 15 minutes and
 * younger than 48 hours. Re-enqueue is safe: the consumer skips SENT.
 */

import type { Clock } from '../../clock'
import type { SqlClient } from '../ledger/types'
import { buildSmsOutboxMessage, type SmsOutboxMessage } from './queue'
import { RECEIPT_SWEEPER_MAX_AGE_MS, RECEIPT_SWEEPER_MIN_AGE_MS } from './retry'

export type ReceiptSweeperSummary = {
  scanned: number
  enqueued: number
  failed: number
}

export type ReceiptSweeperDeps = {
  clock: Clock
  /** Minimal queue surface so tests can pass `{ send: vi.fn() }`. */
  queue: { send: (body: SmsOutboxMessage) => Promise<unknown> }
  /** Override enqueue for tests. */
  enqueue?: (notificationId: string) => Promise<void>
}

export async function listReceiptsNeedingEnqueue(
  client: SqlClient,
  now: Date,
  options?: { limit?: number },
): Promise<string[]> {
  const minCreated = new Date(now.getTime() - RECEIPT_SWEEPER_MAX_AGE_MS)
  const maxCreated = new Date(now.getTime() - RECEIPT_SWEEPER_MIN_AGE_MS)
  const limit = options?.limit ?? 100
  const result = await client.query<{ id: string }>(
    `SELECT id FROM notifications
     WHERE kind = 'RECEIPT'
       AND channel = 'SMS'
       AND status = 'PENDING'
       AND created_at > $1::timestamptz
       AND created_at <= $2::timestamptz
     ORDER BY created_at ASC
     LIMIT $3`,
    [minCreated.toISOString(), maxCreated.toISOString(), limit],
  )
  return result.rows.map((row) => row.id)
}

export async function runReceiptSweeper(
  client: SqlClient,
  deps: ReceiptSweeperDeps,
): Promise<ReceiptSweeperSummary> {
  const now = deps.clock.now()
  const ids = await listReceiptsNeedingEnqueue(client, now)
  let enqueued = 0
  let failed = 0

  for (const id of ids) {
    try {
      if (deps.enqueue) {
        await deps.enqueue(id)
      } else {
        const message = buildSmsOutboxMessage(id, now)
        await deps.queue.send(message)
      }
      enqueued += 1
    } catch {
      failed += 1
    }
  }

  return { scanned: ids.length, enqueued, failed }
}
