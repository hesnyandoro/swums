/**
 * Africa's Talking delivery-report application (B2.03 / INV-14).
 *
 * The HTTP handler writes Postgres directly — never a queue consumer — so
 * delivered_at reflects the wall time the first final Success was received.
 */

import type { Clock } from '../../clock'
import type { SqlClient } from '../ledger/types'
import {
  maybeAlertAtDlrFailure,
  type AlertDispatcher,
} from './alerts'

/** Delivery-report statuses documented in spec §4 / §5.5. */
export const DLR_STATUSES = [
  'Sent',
  'Submitted',
  'Buffered',
  'Rejected',
  'Success',
  'Failed',
  'AbsentSubscriber',
  'Expired',
] as const

export type DlrStatus = (typeof DLR_STATUSES)[number]

export type DlrPayload = {
  /** Africa's Talking message id → notifications.provider_message_id. */
  id: string
  status: string
  phoneNumber?: string | null
  networkCode?: string | null
  failureReason?: string | null
  retryCount?: string | number | null
  /** Optional; AT may omit. Stored when present. */
  cost?: string | null
}

export type ApplyDlrResult =
  | {
      outcome: 'updated'
      notificationId: string
      dlrStatus: string
      deliveredAt: Date | string | null
      firstSuccess: boolean
    }
  | { outcome: 'unknown_provider_message_id'; providerMessageId: string }

export type ApplyDlrDeps = {
  clock: Clock
  alerts?: AlertDispatcher
}

const FAILURE_STATUSES = new Set(['Rejected', 'Failed'])

export function normalizeDlrPayload(raw: Record<string, unknown>): DlrPayload {
  const id = String(raw.id ?? '').trim()
  const status = String(raw.status ?? '').trim()
  return {
    id,
    status,
    phoneNumber:
      raw.phoneNumber === undefined || raw.phoneNumber === null
        ? null
        : String(raw.phoneNumber),
    networkCode:
      raw.networkCode === undefined || raw.networkCode === null
        ? null
        : String(raw.networkCode),
    failureReason:
      raw.failureReason === undefined || raw.failureReason === null || raw.failureReason === ''
        ? null
        : String(raw.failureReason),
    retryCount:
      raw.retryCount === undefined || raw.retryCount === null
        ? null
        : typeof raw.retryCount === 'number' || typeof raw.retryCount === 'string'
          ? raw.retryCount
          : String(raw.retryCount),
    cost:
      raw.cost === undefined || raw.cost === null || raw.cost === ''
        ? null
        : String(raw.cost),
  }
}

/**
 * Apply one delivery report to the matching Notification row.
 *
 * - Sets dlr_status (and dlr_failure_reason for Rejected/Failed).
 * - On Success: delivered_at = COALESCE(delivered_at, $now) — first stamp only.
 * - Optional cost is written when provided.
 * - Unknown provider_message_id is an idempotent no-op (caller returns 200).
 */
export async function applyDeliveryReport(
  client: SqlClient,
  payload: DlrPayload,
  deps: ApplyDlrDeps,
): Promise<ApplyDlrResult> {
  const providerMessageId = payload.id.trim()
  if (!providerMessageId) {
    return { outcome: 'unknown_provider_message_id', providerMessageId: '' }
  }

  const now = deps.clock.now()
  const nowIso = now.toISOString()
  const dlrStatus = payload.status.trim()
  const failureReason = FAILURE_STATUSES.has(dlrStatus) ? payload.failureReason : null
  const stampDelivered = dlrStatus === 'Success'

  const applied = await client.query<{
    id: string
    delivered_at: Date | string | null
    dlr_status: string | null
    previous_delivered_at: Date | string | null
  }>(
    `WITH before AS (
       SELECT id, delivered_at AS previous_delivered_at
       FROM notifications
       WHERE provider_message_id = $1
       FOR UPDATE
     ),
     updated AS (
       UPDATE notifications n
       SET dlr_status = $2,
           dlr_failure_reason = CASE
             WHEN $2 IN ('Rejected', 'Failed') THEN $3
             ELSE n.dlr_failure_reason
           END,
           cost = COALESCE($4, n.cost),
           delivered_at = CASE
             WHEN $5::boolean THEN COALESCE(n.delivered_at, $6::timestamptz)
             ELSE n.delivered_at
           END,
           updated_at = $6::timestamptz
       FROM before
       WHERE n.id = before.id
       RETURNING n.id, n.delivered_at, n.dlr_status, before.previous_delivered_at
     )
     SELECT id, delivered_at, dlr_status, previous_delivered_at
     FROM updated`,
    [
      providerMessageId,
      dlrStatus,
      failureReason,
      payload.cost,
      stampDelivered,
      nowIso,
    ],
  )

  const row = applied.rows[0]
  if (!row) {
    return { outcome: 'unknown_provider_message_id', providerMessageId }
  }

  const firstSuccess =
    stampDelivered &&
    (row.previous_delivered_at === null || row.previous_delivered_at === undefined)

  maybeAlertAtDlrFailure(deps.alerts, {
    dlrStatus,
    providerMessageId,
    failureReason: payload.failureReason,
    notificationId: row.id,
    phone: payload.phoneNumber,
  })

  return {
    outcome: 'updated',
    notificationId: row.id,
    dlrStatus: row.dlr_status ?? dlrStatus,
    deliveredAt: row.delivered_at,
    firstSuccess,
  }
}
