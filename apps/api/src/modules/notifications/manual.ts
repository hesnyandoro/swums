/**
 * Bulk MANUAL notice recording (B2.02 / INV-14 / INV-15).
 *
 * recorded_at is always stamped from AsOfClock (cannot back-date). A client-
 * supplied past timestamp is rejected. One MANUAL row per account; unique
 * bill/reminder index still applies per channel so a second MANUAL for the
 * same account/period/kind is a conflict.
 */

import type { ManualNoticeKind } from '@swums/api-contract'
import type { Clock } from '../../clock'
import type { SqlClient } from '../ledger/types'

export class NotificationsError extends Error {
  readonly code: 'NOT_FOUND' | 'CONFLICT' | 'VALIDATION_FAILED' | 'DATABASE_UNAVAILABLE' | 'FORBIDDEN'

  constructor(
    code: NotificationsError['code'],
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'NotificationsError'
    this.code = code
  }
}

export type ManualNoticeInput = {
  accountIds: string[]
  kind: ManualNoticeKind
  period: string
  note?: string | null
  /**
   * Optional client-supplied stamp. Must not be before clock.now() (INV-14:
   * cannot back-date). The stored recorded_at is always clock.now().
   */
  recordedAt?: string | null
  /** Staff e-mail from the Access principal; resolved to staff_users.id. */
  actorEmail: string
  requestId?: string | null
}

export type ManualNotificationDto = {
  id: string
  account_id: string | null
  period: string | null
  kind: string
  channel: 'MANUAL'
  status: 'SENT'
  provider_message_id: null
  provider_status_code: null
  dlr_status: null
  dlr_failure_reason: null
  delivered_at: null
  cost: null
  recorded_by: string
  recorded_at: string
  created_at: string
}

export type ManualNoticesResult = {
  created: number
  notifications: ManualNotificationDto[]
}

function toOffsetIso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new NotificationsError('VALIDATION_FAILED', 'invalid timestamp')
  }
  return date.toISOString().replace(/\.\d{3}Z$/, '+00:00').replace(/Z$/, '+00:00')
}

/** Reject back-dated stamps; always record with clock.now(). */
export function resolveManualRecordedAt(
  clock: Clock,
  clientRecordedAt: string | null | undefined,
): Date {
  const now = clock.now()
  if (clientRecordedAt === undefined || clientRecordedAt === null || clientRecordedAt.trim() === '') {
    return now
  }
  const parsed = new Date(clientRecordedAt)
  if (Number.isNaN(parsed.getTime())) {
    throw new NotificationsError('VALIDATION_FAILED', 'recorded_at is invalid')
  }
  // Allow a small clock skew (2s) so equal-to-now client stamps pass.
  if (parsed.getTime() < now.getTime() - 2000) {
    throw new NotificationsError(
      'VALIDATION_FAILED',
      'MANUAL notices cannot be back-dated; recorded_at must be now',
    )
  }
  return now
}

export async function createManualNotices(
  client: SqlClient,
  clock: Clock,
  input: ManualNoticeInput,
): Promise<ManualNoticesResult> {
  const accountIds = [...new Set(input.accountIds)]
  if (accountIds.length === 0) {
    throw new NotificationsError('VALIDATION_FAILED', 'account_ids must not be empty')
  }

  const recordedAt = resolveManualRecordedAt(clock, input.recordedAt)
  const recordedAtIso = recordedAt.toISOString()

  const staff = await client.query<{ id: string; email: string }>(
    `SELECT id, email FROM staff_users WHERE email = lower($1) AND active = true`,
    [input.actorEmail],
  )
  const actor = staff.rows[0]
  if (!actor) {
    throw new NotificationsError('FORBIDDEN', 'Unknown or inactive staff identity')
  }

  const existing = await client.query<{ id: string }>(
    `SELECT id FROM accounts WHERE id = ANY($1::uuid[])`,
    [accountIds],
  )
  if (existing.rows.length !== accountIds.length) {
    throw new NotificationsError('NOT_FOUND', 'One or more accounts were not found')
  }

  const created: ManualNotificationDto[] = []

  for (const accountId of accountIds) {
    let inserted: { id: string; created_at: Date | string; recorded_at: Date | string }
    try {
      const result = await client.query<{
        id: string
        created_at: Date | string
        recorded_at: Date | string
      }>(
        `INSERT INTO notifications (
           account_id, period, kind, channel, status,
           recorded_by, recorded_at, body
         ) VALUES (
           $1, $2, $3, 'MANUAL', 'SENT',
           $4, $5::timestamptz, $6
         )
         RETURNING id, created_at, recorded_at`,
        [
          accountId,
          input.period,
          input.kind,
          actor.id,
          recordedAtIso,
          input.note?.trim() || null,
        ],
      )
      inserted = result.rows[0]!
    } catch (error) {
      const code = String((error as { code?: string }).code ?? '')
      if (code === '23505') {
        throw new NotificationsError(
          'CONFLICT',
          `MANUAL ${input.kind} notice already exists for account ${accountId} in ${input.period}`,
          { cause: error },
        )
      }
      throw error
    }

    created.push({
      id: inserted.id,
      account_id: accountId,
      period: input.period,
      kind: input.kind,
      channel: 'MANUAL',
      status: 'SENT',
      provider_message_id: null,
      provider_status_code: null,
      dlr_status: null,
      dlr_failure_reason: null,
      delivered_at: null,
      cost: null,
      recorded_by: actor.email,
      recorded_at: toOffsetIso(inserted.recorded_at),
      created_at: toOffsetIso(inserted.created_at),
    })

    await client.query(
      `INSERT INTO audit_log (
         occurred_at, actor_kind, actor_staff_id, action, entity_type, entity_id,
         reason, new_values, request_id
       ) VALUES (
         $1::timestamptz, 'STAFF', $2, 'notification.manual_create', 'notification', $3,
         $4, $5::jsonb, $6
       )`,
      [
        recordedAtIso,
        actor.id,
        inserted.id,
        input.note?.trim() || null,
        JSON.stringify({
          account_id: accountId,
          kind: input.kind,
          period: input.period,
          channel: 'MANUAL',
          recorded_at: toOffsetIso(inserted.recorded_at),
        }),
        input.requestId ?? null,
      ],
    )
  }

  return { created: created.length, notifications: created }
}

export async function withNotificationsTransaction<T>(
  client: SqlClient,
  work: () => Promise<T>,
): Promise<T> {
  await client.query('BEGIN')
  try {
    const result = await work()
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  }
}
