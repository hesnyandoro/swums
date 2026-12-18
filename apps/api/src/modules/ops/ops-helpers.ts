/**
 * §12 operational alert helpers for cron / admin invocation (B2.10).
 *
 * Each helper is a pure query + alert dispatch. They do not send SMS through
 * the Notification outbox (alert SMS is DB-independent via AlertDispatcher).
 */

import type { Clock } from '../../clock'
import { DUMP_MARKER_PREFIX } from '../billing/dump-gate'
import type { SqlClient } from '../ledger/types'
import {
  alertReceiptsOver48h,
  alertReconciliationFailure,
  alertStaleDump,
  alertUnmatchedBacklog,
  type AlertDispatcher,
} from '../notifications/alerts'

export const RECEIPT_OVER_48H_MS = 48 * 60 * 60 * 1000
export const UNMATCHED_ALERT_HOURS = 24
/** Spec §12: alert when there is no new nightly dump for 26 hours. */
export const STALE_DUMP_MAX_AGE_MS = 26 * 60 * 60 * 1000

export type ReceiptOver48hResult = {
  count: number
  checkedAt: string
  alerted: boolean
}

/** Count PENDING RECEIPT rows older than 48 hours and alert when count > 0. */
export async function checkReceiptsOver48h(
  client: SqlClient,
  deps: { clock: Clock; alerts?: AlertDispatcher },
): Promise<ReceiptOver48hResult> {
  const checkedAt = deps.clock.now().toISOString()
  const cutoff = new Date(deps.clock.now().getTime() - RECEIPT_OVER_48H_MS)
  const result = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM notifications
      WHERE kind = 'RECEIPT'
        AND channel = 'SMS'
        AND status = 'PENDING'
        AND created_at <= $1::timestamptz`,
    [cutoff.toISOString()],
  )
  const count = Number(result.rows[0]?.count ?? '0')
  const alerted = count > 0
  if (alerted) {
    alertReceiptsOver48h(deps.alerts, { count, checkedAt })
  }
  return { count, checkedAt, alerted }
}

export type UnmatchedBacklogResult = {
  count: number
  olderThanHours: number
  checkedAt: string
  alerted: boolean
}

/** Undismissed UNMATCHED payments older than 24 hours (spec §12). */
export async function checkUnmatchedBacklog(
  client: SqlClient,
  deps: { clock: Clock; alerts?: AlertDispatcher; olderThanHours?: number },
): Promise<UnmatchedBacklogResult> {
  const olderThanHours = deps.olderThanHours ?? UNMATCHED_ALERT_HOURS
  const checkedAt = deps.clock.now().toISOString()
  const cutoff = new Date(deps.clock.now().getTime() - olderThanHours * 60 * 60 * 1000)
  const result = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM payments
      WHERE status = 'UNMATCHED'
        AND dismissed_at IS NULL
        AND created_at <= $1::timestamptz`,
    [cutoff.toISOString()],
  )
  const count = Number(result.rows[0]?.count ?? '0')
  const alerted = count > 0
  if (alerted) {
    alertUnmatchedBacklog(deps.alerts, { count, olderThanHours, checkedAt })
  }
  return { count, olderThanHours, checkedAt, alerted }
}

export type ReconciliationFailureInput = {
  statementId?: string | null
  message: string
  differenceCount?: number
}

/** Cron/admin helper: fire a reconciliation-failure alert. */
export function reportReconciliationFailure(
  alerts: AlertDispatcher | undefined,
  input: ReconciliationFailureInput,
): void {
  alertReconciliationFailure(alerts, {
    statementId: input.statementId ?? null,
    message: input.message,
    differenceCount: input.differenceCount,
  })
}

export type StaleDumpCheckResult = {
  ok: boolean
  reason?: 'missing' | 'too_old' | 'too_small'
  latestKey: string | null
  ageHours: number | null
  alerted: boolean
}

const STAMP_IN_KEY = /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)/

function stampFromKey(key: string): Date | null {
  const match = STAMP_IN_KEY.exec(key)
  if (!match?.[1]) return null
  const parsed = new Date(match[1])
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

/**
 * Spec §12 stale-dump helper: no verified dump marker within 26 hours, or the
 * newest dump is far smaller than the previous one.
 */
export async function checkStaleDump(
  objects: R2Bucket,
  deps: {
    clock: Clock
    alerts?: AlertDispatcher
    maxAgeMs?: number
    /** Relative size floor vs previous dump (e.g. 0.5 = half). */
    minSizeRatio?: number
  },
): Promise<StaleDumpCheckResult> {
  const maxAgeMs = deps.maxAgeMs ?? STALE_DUMP_MAX_AGE_MS
  const minSizeRatio = deps.minSizeRatio ?? 0.5
  const listed = await objects.list({ prefix: DUMP_MARKER_PREFIX, limit: 100 })
  const sorted = [...listed.objects].sort((a, b) => b.uploaded.getTime() - a.uploaded.getTime())

  if (sorted.length === 0) {
    alertStaleDump(deps.alerts, {
      reason: 'missing',
      message: 'No verified dump marker found in R2.',
      latestKey: null,
      ageHours: null,
    })
    return { ok: false, reason: 'missing', latestKey: null, ageHours: null, alerted: true }
  }

  const latest = sorted[0]!
  const stamped = stampFromKey(latest.key) ?? latest.uploaded
  const ageMs = deps.clock.now().getTime() - stamped.getTime()
  const ageHours = Math.round((ageMs / (60 * 60 * 1000)) * 10) / 10

  if (ageMs > maxAgeMs) {
    alertStaleDump(deps.alerts, {
      reason: 'too_old',
      message: `Latest dump ${latest.key} is ${ageHours}h old (limit ${maxAgeMs / 3600000}h).`,
      latestKey: latest.key,
      ageHours,
    })
    return { ok: false, reason: 'too_old', latestKey: latest.key, ageHours, alerted: true }
  }

  const previous = sorted[1]
  if (previous && previous.size > 0 && latest.size < previous.size * minSizeRatio) {
    alertStaleDump(deps.alerts, {
      reason: 'too_small',
      message: `Latest dump ${latest.key} size ${latest.size} is far smaller than previous ${previous.size}.`,
      latestKey: latest.key,
      ageHours,
    })
    return { ok: false, reason: 'too_small', latestKey: latest.key, ageHours, alerted: true }
  }

  return { ok: true, latestKey: latest.key, ageHours, alerted: false }
}
