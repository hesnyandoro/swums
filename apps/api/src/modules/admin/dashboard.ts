/**
 * B3.03 admin dashboard lists: stale receipts (>48h) and late-fee block state (INV-12).
 */

import type { Dashboard, LateFeeGate, LateFeeJobOutcome } from '@swums/api-contract'
import type { Clock } from '../../clock'
import {
  countOpenDeadLetters,
  evaluateLateFeeGates,
  type QueueBacklogReader,
} from '../billing/late-fee-gates'
import type { SqlClient } from '../ledger'
import { formatTimestamp } from './time'

const STALE_RECEIPT_MS = 48 * 60 * 60 * 1000

export type DashboardDeps = {
  client: SqlClient
  clock: Clock
  objects?: R2Bucket | null
  queueBacklog?: QueueBacklogReader | null
  /** Whether the caller may force-run late fees (owner / late_fee:force). */
  forceRunAvailable: boolean
}

export async function getAdminDashboard(deps: DashboardDeps): Promise<Dashboard> {
  const now = deps.clock.now()
  const today = deps.clock.todayNairobi()

  const settings = await deps.client.query<{ due_day: number }>(
    `SELECT due_day
       FROM billing_settings
      WHERE effective_from <= $1::date
      ORDER BY effective_from DESC
      LIMIT 1`,
    [today],
  )
  const dueDay = settings.rows[0]?.due_day ?? 15
  // Due date for the current month cycle (YYYY-MM-dueDay).
  const [y, m] = today.split('-').map(Number) as [number, number]
  const dueDate = `${y}-${String(m).padStart(2, '0')}-${String(dueDay).padStart(2, '0')}`

  const evaluation = await evaluateLateFeeGates({
    client: deps.client,
    objects: deps.objects ?? emptyR2(),
    dueDate,
    queueBacklog: deps.queueBacklog ?? null,
  })
  const backlog = evaluation.details.backlogCount
  // Without R2, ignore dead-letter / queue gates that cannot be evaluated.
  const gates: LateFeeGate[] = deps.objects
    ? evaluation.blocking
    : evaluation.blocking.filter((g) => g !== 'OPEN_DEAD_LETTERS' && g !== 'QUEUE_BACKLOG')

  const lastRun = await deps.client.query<{
    run_at: Date | string
    outcome: LateFeeJobOutcome
    blocking_gates: LateFeeGate[]
  }>(
    `SELECT run_at, outcome, blocking_gates
       FROM late_fee_job_runs
      ORDER BY run_at DESC
      LIMIT 1`,
  )
  const last = lastRun.rows[0]
  // Prefer live gate evaluation; fall back to last skip gates when live is clear but last was SKIPPED.
  const blocked = gates.length > 0
  // Surface last skip gates when currently clear so the dashboard still explains the last block.
  const displayGates = blocked ? gates : last?.outcome === 'SKIPPED' ? (last.blocking_gates ?? []) : gates

  const cutoff = new Date(now.getTime() - STALE_RECEIPT_MS)
  const stale = await deps.client.query<{
    notification_id: string
    payment_id: string
    account_number: string
    created_at: Date | string
  }>(
    `SELECT n.id AS notification_id, n.payment_id, a.account_number, n.created_at
       FROM notifications n
       JOIN payments p ON p.id = n.payment_id
       LEFT JOIN accounts a ON a.id = p.account_id
      WHERE n.kind = 'RECEIPT'
        AND n.status = 'PENDING'
        AND n.created_at < $1::timestamptz
        AND n.payment_id IS NOT NULL
      ORDER BY n.created_at ASC
      LIMIT 100`,
    [cutoff.toISOString()],
  )

  const unmatched = await deps.client.query<{ count: string }>(
    `SELECT count(*)::text AS count
       FROM payments
      WHERE status = 'UNMATCHED' AND dismissed_at IS NULL`,
  )

  const heartbeat = await deps.client.query<{ beat_at: Date | string }>(
    `SELECT beat_at FROM heartbeat WHERE id = 1`,
  )

  let openDeadLetters = 0
  if (deps.objects) {
    openDeadLetters = await countOpenDeadLetters(deps.objects)
  }

  return {
    late_fee_block: {
      blocked,
      gates: displayGates,
      last_run_at: last ? formatTimestamp(last.run_at) : null,
      last_outcome: last?.outcome ?? null,
      force_run_available: deps.forceRunAvailable,
    },
    stale_receipts: stale.rows.map((row) => {
      const created = row.created_at instanceof Date ? row.created_at : new Date(row.created_at)
      const ageMs = Math.max(0, now.getTime() - created.getTime())
      return {
        notification_id: row.notification_id,
        payment_id: row.payment_id,
        account_number: row.account_number ?? 'UNMATCHED',
        created_at: formatTimestamp(row.created_at),
        age_hours: Math.floor(ageMs / (60 * 60 * 1000)),
      }
    }),
    open_dead_letters: openDeadLetters,
    undismissed_unmatched: Number(unmatched.rows[0]?.count ?? '0'),
    queue_backlog: backlog,
    last_heartbeat_at: heartbeat.rows[0] ? formatTimestamp(heartbeat.rows[0].beat_at) : null,
  }
}

function emptyR2(): R2Bucket {
  return {
    async list() {
      return { objects: [], truncated: false, delimitedPrefixes: [] } as unknown as R2Objects
    },
    async get() {
      return null
    },
    async head() {
      return null
    },
    async put() {
      return { key: '' } as R2Object
    },
    async delete() {
      /* no-op */
    },
  } as unknown as R2Bucket
}
