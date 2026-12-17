/**
 * Notification outbox claim + Africa's Talking dispatch (B2.02 / INV-15).
 *
 * - Skips already-SENT rows (idempotent; never double-sends).
 * - Claims PENDING (or stuck SENDING) → SENDING before the provider call.
 * - Transient failures schedule next_attempt_at with backoff; permanent / exhausted → FAILED.
 * - Keeps the row on every path (never deletes).
 */

import type { Clock } from '../../clock'
import type { SqlClient } from '../ledger/types'
import {
  AfricasTalkingError,
  type AfricasTalkingSmsClient,
} from './africastalking'
import { maybeAlertAtSendStatus, type AlertDispatcher } from './alerts'
import {
  SMS_DEFAULT_MAX_ATTEMPTS,
  SMS_SENDING_STALE_MS,
  smsRetryDelaySeconds,
} from './retry'
import { renderSmsBody } from './templates'

export type NotificationRow = {
  id: string
  account_id: string | null
  period: string | null
  kind: string
  channel: string
  status: string
  provider_message_id: string | null
  provider_status_code: string | null
  dlr_status: string | null
  dlr_failure_reason: string | null
  delivered_at: Date | string | null
  payment_id: string | null
  recorded_by: string | null
  recorded_at: Date | string | null
  created_at: Date | string
  updated_at: Date | string
  to_phone: string | null
  body: string | null
  attempt_count: number
  max_attempts: number
  next_attempt_at: Date | string | null
  sending_at: Date | string | null
  last_error: string | null
  cost: string | null
}

export type DispatchOutcome =
  | { status: 'sent'; notificationId: string; providerMessageId: string }
  | { status: 'skipped_sent'; notificationId: string }
  | { status: 'skipped_not_ready'; notificationId: string }
  | { status: 'failed'; notificationId: string; reason: string }
  | { status: 'retry_scheduled'; notificationId: string; delaySeconds: number; reason: string }
  | { status: 'not_found'; notificationId: string }

export type DispatchDeps = {
  clock: Clock
  sms: AfricasTalkingSmsClient
  /** Optional; §12 non-100/101/102 send status alerts (DB-independent). */
  alerts?: AlertDispatcher
}

async function loadNotification(client: SqlClient, id: string): Promise<NotificationRow | null> {
  const result = await client.query<NotificationRow>(
    `SELECT id, account_id, period, kind, channel, status,
            provider_message_id, provider_status_code, dlr_status, dlr_failure_reason,
            delivered_at, payment_id, recorded_by, recorded_at, created_at, updated_at,
            to_phone, body, attempt_count, max_attempts, next_attempt_at, sending_at,
            last_error, cost
     FROM notifications WHERE id = $1`,
    [id],
  )
  return result.rows[0] ?? null
}

/**
 * Claim one SMS row for send. Returns null when already SENT, not claimable yet,
 * wrong channel, or missing.
 */
export async function claimNotificationForSend(
  client: SqlClient,
  notificationId: string,
  now: Date,
): Promise<NotificationRow | null> {
  const staleBefore = new Date(now.getTime() - SMS_SENDING_STALE_MS)
  const result = await client.query<NotificationRow>(
    `UPDATE notifications
     SET status = 'SENDING',
         sending_at = $2::timestamptz,
         attempt_count = attempt_count + 1,
         last_error = NULL,
         updated_at = $2::timestamptz
     WHERE id = $1
       AND channel = 'SMS'
       AND (
         (status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= $2::timestamptz))
         OR (status = 'SENDING' AND sending_at IS NOT NULL AND sending_at <= $3::timestamptz)
       )
     RETURNING id, account_id, period, kind, channel, status,
               provider_message_id, provider_status_code, dlr_status, dlr_failure_reason,
               delivered_at, payment_id, recorded_by, recorded_at, created_at, updated_at,
               to_phone, body, attempt_count, max_attempts, next_attempt_at, sending_at,
               last_error, cost`,
    [notificationId, now.toISOString(), staleBefore.toISOString()],
  )
  return result.rows[0] ?? null
}

async function resolvePhoneAndBody(
  client: SqlClient,
  row: NotificationRow,
): Promise<{ phone: string; body: string }> {
  let phone = row.to_phone
  let accountNumber: string | null = null
  let amountKes: string | null = null

  if (row.account_id) {
    const account = await client.query<{ account_number: string; phone: string | null }>(
      `SELECT a.account_number, c.phone
       FROM accounts a
       JOIN customers c ON c.id = a.customer_id
       WHERE a.id = $1`,
      [row.account_id],
    )
    accountNumber = account.rows[0]?.account_number ?? null
    if (!phone) phone = account.rows[0]?.phone ?? null
  }

  if (row.payment_id) {
    const payment = await client.query<{ amount_kes: string }>(
      `SELECT trim(trailing '.' from trim(trailing '0' from amount_kes::text)) AS amount_kes
       FROM payments WHERE id = $1`,
      [row.payment_id],
    )
    amountKes = payment.rows[0]?.amount_kes ?? null
  }

  if (!phone) {
    throw new AfricasTalkingError('No destination phone for SMS notification', {
      code: 'AT_NO_PHONE',
      transient: false,
    })
  }

  const body =
    row.body?.trim() ||
    renderSmsBody(row.kind, {
      accountNumber,
      period: row.period,
      amountKes,
    })

  // Persist resolved destination/body for auditability on retries.
  if (!row.to_phone || !row.body) {
    await client.query(
      `UPDATE notifications
       SET to_phone = COALESCE(to_phone, $2),
           body = COALESCE(body, $3),
           updated_at = now()
       WHERE id = $1`,
      [row.id, phone, body],
    )
  }

  return { phone, body }
}

async function markSent(
  client: SqlClient,
  notificationId: string,
  result: { providerMessageId: string; statusCode: number; cost: string | null },
  now: Date,
): Promise<void> {
  await client.query(
    `UPDATE notifications
     SET status = 'SENT',
         provider_message_id = $2,
         provider_status_code = $3,
         cost = $4,
         last_error = NULL,
         next_attempt_at = NULL,
         updated_at = $5::timestamptz
     WHERE id = $1 AND status = 'SENDING'`,
    [
      notificationId,
      result.providerMessageId,
      String(result.statusCode),
      result.cost,
      now.toISOString(),
    ],
  )
}

async function markFailed(
  client: SqlClient,
  notificationId: string,
  reason: string,
  statusCode: number | null,
  now: Date,
): Promise<void> {
  await client.query(
    `UPDATE notifications
     SET status = 'FAILED',
         last_error = $2,
         provider_status_code = COALESCE($3, provider_status_code),
         next_attempt_at = NULL,
         updated_at = $4::timestamptz
     WHERE id = $1`,
    [notificationId, reason.slice(0, 500), statusCode !== null ? String(statusCode) : null, now.toISOString()],
  )
}

async function scheduleRetry(
  client: SqlClient,
  row: NotificationRow,
  reason: string,
  statusCode: number | null,
  now: Date,
): Promise<{ delaySeconds: number }> {
  const attempts = row.attempt_count
  const maxAttempts = row.max_attempts > 0 ? row.max_attempts : SMS_DEFAULT_MAX_ATTEMPTS
  if (attempts >= maxAttempts) {
    await markFailed(client, row.id, `exhausted after ${attempts} attempts: ${reason}`, statusCode, now)
    return { delaySeconds: 0 }
  }
  const delaySeconds = smsRetryDelaySeconds(attempts)
  const next = new Date(now.getTime() + delaySeconds * 1000)
  await client.query(
    `UPDATE notifications
     SET status = 'PENDING',
         last_error = $2,
         provider_status_code = COALESCE($3, provider_status_code),
         next_attempt_at = $4::timestamptz,
         updated_at = $5::timestamptz
     WHERE id = $1`,
    [
      row.id,
      reason.slice(0, 500),
      statusCode !== null ? String(statusCode) : null,
      next.toISOString(),
      now.toISOString(),
    ],
  )
  return { delaySeconds }
}

/**
 * Dispatch one notification by id. Idempotent: SENT rows are skipped without
 * calling Africa's Talking.
 */
export async function dispatchNotification(
  client: SqlClient,
  notificationId: string,
  deps: DispatchDeps,
): Promise<DispatchOutcome> {
  const now = deps.clock.now()
  const existing = await loadNotification(client, notificationId)
  if (!existing) return { status: 'not_found', notificationId }
  if (existing.channel !== 'SMS') {
    return { status: 'skipped_not_ready', notificationId }
  }
  if (existing.status === 'SENT') {
    return { status: 'skipped_sent', notificationId }
  }
  if (existing.status === 'FAILED') {
    return { status: 'failed', notificationId, reason: existing.last_error ?? 'already FAILED' }
  }

  const claimed = await claimNotificationForSend(client, notificationId, now)
  if (!claimed) {
    // Race: another worker claimed it, or next_attempt_at is still in the future.
    const again = await loadNotification(client, notificationId)
    if (again?.status === 'SENT') return { status: 'skipped_sent', notificationId }
    return { status: 'skipped_not_ready', notificationId }
  }

  try {
    const { phone, body } = await resolvePhoneAndBody(client, claimed)
    const result = await deps.sms.send({
      to: phone,
      message: body,
      correlationId: claimed.id,
    })
    // Spec §12: alert outside {100, 101, 102} even on an otherwise accepted send.
    maybeAlertAtSendStatus(deps.alerts, result.statusCode, {
      notificationId: claimed.id,
      providerMessageId: result.providerMessageId,
      status: result.status,
    })
    await markSent(
      client,
      claimed.id,
      {
        providerMessageId: result.providerMessageId,
        statusCode: result.statusCode,
        cost: result.cost,
      },
      now,
    )
    return {
      status: 'sent',
      notificationId: claimed.id,
      providerMessageId: result.providerMessageId,
    }
  } catch (error) {
    const atError =
      error instanceof AfricasTalkingError
        ? error
        : new AfricasTalkingError(error instanceof Error ? error.message : String(error), {
            code: 'AT_UNKNOWN',
            transient: true,
            cause: error,
          })

    maybeAlertAtSendStatus(deps.alerts, atError.statusCode, {
      notificationId: claimed.id,
      status: atError.message,
    })

    if (!atError.transient) {
      await markFailed(client, claimed.id, atError.message, atError.statusCode, now)
      return { status: 'failed', notificationId: claimed.id, reason: atError.message }
    }

    const { delaySeconds } = await scheduleRetry(
      client,
      claimed,
      atError.message,
      atError.statusCode,
      now,
    )
    if (delaySeconds === 0) {
      return { status: 'failed', notificationId: claimed.id, reason: atError.message }
    }
    return {
      status: 'retry_scheduled',
      notificationId: claimed.id,
      delaySeconds,
      reason: atError.message,
    }
  }
}

/** Claim and dispatch up to `limit` due PENDING/stuck-SENDING SMS rows (batch wake-up). */
export async function dispatchDueNotifications(
  client: SqlClient,
  deps: DispatchDeps,
  options?: { limit?: number },
): Promise<DispatchOutcome[]> {
  const now = deps.clock.now()
  const limit = options?.limit ?? 20
  const staleBefore = new Date(now.getTime() - SMS_SENDING_STALE_MS)
  const due = await client.query<{ id: string }>(
    `SELECT id FROM notifications
     WHERE channel = 'SMS'
       AND (
         (status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= $1::timestamptz))
         OR (status = 'SENDING' AND sending_at IS NOT NULL AND sending_at <= $2::timestamptz)
       )
     ORDER BY coalesce(next_attempt_at, created_at), created_at
     LIMIT $3`,
    [now.toISOString(), staleBefore.toISOString(), limit],
  )

  const outcomes: DispatchOutcome[] = []
  for (const row of due.rows) {
    outcomes.push(await dispatchNotification(client, row.id, deps))
  }
  return outcomes
}
