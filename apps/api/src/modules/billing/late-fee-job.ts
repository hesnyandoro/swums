/**
 * Late-fee job orchestration (B2.09 / INV-12).
 *
 * Evaluates safe-to-run gates, logs every outcome, fires the 20th block alert,
 * supports owner force-run with audited reason, and applies fees when clear.
 */

import type { LateFeeGate, LateFeeJobOutcome } from '@swums/api-contract'
import type { Clock } from '../../clock'
import type { AlertDispatcher } from '../notifications/alerts'
import { enqueueSmsOutbox } from '../notifications/queue'
import type { SqlClient } from '../ledger'
import {
  addCalendarDays,
  dateInSameMonth,
  dayOfMonth,
  lastDayOfMonth,
} from './late-fee-cutoff'
import { applyLateFeesForDate } from './late-fee-engine'
import {
  evaluateLateFeeGates,
  type QueueBacklogReader,
} from './late-fee-gates'

export type LateFeeJobRunDto = {
  id: string
  run_at: string
  as_of_date: string
  outcome: LateFeeJobOutcome
  blocking_gates: LateFeeGate[]
  fees_applied: number
  run_by: string | null
  reason: string | null
}

export class LateFeeJobError extends Error {
  readonly code: 'OWNER_ONLY' | 'VALIDATION_FAILED' | 'NOT_FOUND' | 'CONFLICT'

  constructor(code: LateFeeJobError['code'], message: string) {
    super(message)
    this.name = 'LateFeeJobError'
    this.code = code
  }
}

export type LateFeeJobSettings = {
  dueDay: number
  lateFeeDay: number
  lateFeeBlockAlertDays: number
}

export type RunLateFeeJobInput = {
  client: SqlClient
  objects: R2Bucket
  clock: Clock
  /** Manual / force actor. Null for cron. */
  actor?: { staffId: string; email: string; role: string } | null
  force?: boolean
  reason?: string | null
  /** Override as-of calendar date (YYYY-MM-DD). Defaults to clock.todayNairobi(). */
  asOfDate?: string | null
  queueBacklog?: QueueBacklogReader | null
  alerts?: AlertDispatcher | null
  /** Optional SMS queue for post-commit LATE_FEE_NOTICE enqueue. */
  smsOutbox?: Queue<import('../notifications/queue').SmsOutboxMessage> | null
  withTransaction: <T>(work: () => Promise<T>) => Promise<T>
  requestId?: string | null
}

async function loadSettings(client: SqlClient, asOfDate: string): Promise<LateFeeJobSettings> {
  const result = await client.query<{
    due_day: number
    late_fee_day: number
    late_fee_block_alert_days: number
  }>(
    `SELECT due_day, late_fee_day, late_fee_block_alert_days
       FROM billing_settings
      WHERE effective_from <= $1::date
      ORDER BY effective_from DESC
      LIMIT 1`,
    [asOfDate],
  )
  const row = result.rows[0]
  return {
    dueDay: row?.due_day ?? 15,
    lateFeeDay: row?.late_fee_day ?? 16,
    lateFeeBlockAlertDays: row?.late_fee_block_alert_days ?? 4,
  }
}

function formatTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  return date.toISOString().replace(/\.000Z$/, 'Z')
}

async function insertJobRun(
  client: SqlClient,
  input: {
    asOfDate: string
    outcome: LateFeeJobOutcome
    blockingGates: LateFeeGate[]
    feesApplied: number
    runBy: string | null
    reason: string | null
    runAt: Date
  },
): Promise<LateFeeJobRunDto> {
  const inserted = await client.query<{
    id: string
    run_at: Date | string
    as_of_date: string
    outcome: LateFeeJobOutcome
    blocking_gates: LateFeeGate[]
    fees_applied: number
    run_by_email: string | null
    reason: string | null
  }>(
    `INSERT INTO late_fee_job_runs (
       run_at, as_of_date, outcome, blocking_gates, fees_applied, run_by, reason
     ) VALUES (
       $1::timestamptz, $2::date, $3, $4::text[], $5, $6, $7
     )
     RETURNING id, run_at, as_of_date::text AS as_of_date, outcome,
               blocking_gates, fees_applied, reason,
               (SELECT email FROM staff_users WHERE id = run_by) AS run_by_email`,
    [
      input.runAt.toISOString(),
      input.asOfDate,
      input.outcome,
      input.blockingGates,
      input.feesApplied,
      input.runBy,
      input.reason,
    ],
  )
  const row = inserted.rows[0]
  if (!row) throw new Error('late_fee_job_runs insert returned no row')
  return {
    id: row.id,
    run_at: formatTimestamp(row.run_at),
    as_of_date: row.as_of_date.slice(0, 10),
    outcome: row.outcome,
    blocking_gates: row.blocking_gates ?? [],
    fees_applied: Number(row.fees_applied),
    run_by: row.run_by_email,
    reason: row.reason,
  }
}

async function insertAudit(
  client: SqlClient,
  input: {
    staffId: string | null
    action: string
    entityId: string
    reason?: string | null
    newValues?: Record<string, unknown> | null
    requestId?: string | null
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (
       actor_kind, actor_staff_id, action, entity_type, entity_id, reason, new_values, request_id
     ) VALUES (
       $1, $2, $3, 'late_fee_job_run', $4, $5, $6::jsonb, $7
     )`,
    [
      input.staffId ? 'STAFF' : 'SYSTEM',
      input.staffId,
      input.action,
      input.entityId,
      input.reason ?? null,
      input.newValues ? JSON.stringify(input.newValues) : null,
      input.requestId ?? null,
    ],
  )
}

function maybeAlertLateFeeBlocked(
  dispatcher: AlertDispatcher | null | undefined,
  input: {
    asOfDate: string
    blockAlertDay: number
    blockingGates: LateFeeGate[]
  },
): void {
  if (!dispatcher) return
  if (dayOfMonth(input.asOfDate) !== input.blockAlertDay) return
  if (input.blockingGates.length === 0) return
  try {
    void dispatcher.dispatch({
      kind: 'late_fee_block',
      asOfDate: input.asOfDate,
      blockAlertDay: input.blockAlertDay,
      gates: input.blockingGates,
    })
  } catch {
    // Alert path must not break the job.
  }
}

/**
 * True when the automatic cron should consider running late fees:
 * late_fee_day ≤ day ≤ last day of the due-date month.
 */
export function isLateFeeJobWindow(asOfDate: string, settings: LateFeeJobSettings): boolean {
  const day = dayOfMonth(asOfDate)
  const last = dayOfMonth(lastDayOfMonth(asOfDate))
  return day >= settings.lateFeeDay && day <= last
}

/**
 * Run the late-fee job. Manual runs after the 31st still use the same gates
 * (never silently bypass). Owner force-run requires late_fee:force (ADMIN).
 */
export async function runLateFeeJob(input: RunLateFeeJobInput): Promise<LateFeeJobRunDto> {
  const force = input.force === true
  const asOfDate = (input.asOfDate?.trim() || input.clock.todayNairobi()).slice(0, 10)
  const runAt = input.clock.now()
  const settings = await loadSettings(input.client, asOfDate)
  const dueDate = dateInSameMonth(asOfDate, settings.dueDay)
  const blockAlertDay = settings.lateFeeDay + settings.lateFeeBlockAlertDays

  if (force) {
    const role = input.actor?.role
    // Owner-only: ADMIN holds late_fee:force (spec: system owner). Non-owner
    // roles (clerk/reader/manager/support) and missing actor → OWNER_ONLY.
    if (role !== 'ADMIN') {
      throw new LateFeeJobError('OWNER_ONLY', 'Only the system owner can force a late-fee run')
    }
    const reason = input.reason?.trim() ?? ''
    if (reason.length < 3) {
      throw new LateFeeJobError('VALIDATION_FAILED', 'Force run requires a non-empty reason')
    }
  }

  const gates = await evaluateLateFeeGates({
    client: input.client,
    objects: input.objects,
    dueDate,
    queueBacklog: input.queueBacklog ?? null,
  })

  if (!force && gates.blocking.length > 0) {
    const run = await insertJobRun(input.client, {
      asOfDate,
      outcome: 'SKIPPED',
      blockingGates: gates.blocking,
      feesApplied: 0,
      runBy: input.actor?.staffId ?? null,
      reason: null,
      runAt,
    })
    await insertAudit(input.client, {
      staffId: input.actor?.staffId ?? null,
      action: 'late_fee_job.skipped',
      entityId: run.id,
      newValues: {
        blocking_gates: gates.blocking,
        details: gates.details,
        due_date: dueDate,
      },
      requestId: input.requestId,
    })
    maybeAlertLateFeeBlocked(input.alerts, {
      asOfDate,
      blockAlertDay,
      blockingGates: gates.blocking,
    })
    return run
  }

  const summary = await applyLateFeesForDate(input.client, {
    asOfDate,
    postedAt: runAt,
    actorStaffId: input.actor?.staffId ?? null,
    withTransaction: input.withTransaction,
  })

  const outcome: LateFeeJobOutcome = force ? 'FORCED' : 'APPLIED'
  const reason = force ? (input.reason?.trim() ?? null) : null
  const run = await insertJobRun(input.client, {
    asOfDate,
    outcome,
    blockingGates: force ? gates.blocking : [],
    feesApplied: summary.applied,
    runBy: input.actor?.staffId ?? null,
    reason,
    runAt,
  })

  await insertAudit(input.client, {
    staffId: input.actor?.staffId ?? null,
    action: force ? 'late_fee_job.forced' : 'late_fee_job.applied',
    entityId: run.id,
    reason,
    newValues: {
      fees_applied: summary.applied,
      examined: summary.examined,
      blocking_gates_bypassed: force ? gates.blocking : [],
      due_date: dueDate,
    },
    requestId: input.requestId,
  })

  if (input.smsOutbox) {
    for (const notificationId of summary.notificationIds) {
      try {
        await enqueueSmsOutbox(input.smsOutbox, notificationId)
      } catch (error) {
        console.info(
          JSON.stringify({
            event: 'late_fee_notice.enqueue_failed',
            notificationId,
            message: error instanceof Error ? error.message : String(error),
          }),
        )
      }
    }
  }

  return run
}

/** Cron helper: run only inside the late-fee day window; still enforces gates. */
export async function runLateFeeJobIfDue(input: RunLateFeeJobInput): Promise<LateFeeJobRunDto | null> {
  const asOfDate = (input.asOfDate?.trim() || input.clock.todayNairobi()).slice(0, 10)
  const settings = await loadSettings(input.client, asOfDate)
  if (!isLateFeeJobWindow(asOfDate, settings)) {
    return null
  }
  return runLateFeeJob({ ...input, asOfDate, force: false })
}

/** Block-alert calendar day for tests: late_fee_day + late_fee_block_alert_days. */
export function lateFeeBlockAlertDate(asOfDate: string, settings: LateFeeJobSettings): string {
  return dateInSameMonth(asOfDate, settings.lateFeeDay + settings.lateFeeBlockAlertDays)
}

export { addCalendarDays }
