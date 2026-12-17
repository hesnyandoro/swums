/**
 * Admin notification list (B2.02).
 */

import type { SqlClient } from '../ledger/types'
import { NotificationsError } from './manual'

export type ListNotificationsQuery = {
  limit?: number
  cursor?: string
  kind?: string
  status?: string
  account_id?: string
}

export type NotificationDto = {
  id: string
  account_id: string | null
  period: string | null
  kind: string
  channel: string
  status: string
  provider_message_id: string | null
  provider_status_code: number | null
  dlr_status: string | null
  dlr_failure_reason: string | null
  delivered_at: string | null
  cost: string | null
  recorded_by: string | null
  recorded_at: string | null
  created_at: string
}

export type ListNotificationsResult = {
  items: NotificationDto[]
  next_cursor: string | null
}

type NotificationListRow = {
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
  cost: string | null
  recorded_by_email: string | null
  recorded_at: Date | string | null
  created_at: Date | string
}

function toOffsetIso(value: Date | string | null): string | null {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toISOString().replace(/\.\d{3}Z$/, '+00:00').replace(/Z$/, '+00:00')
}

function parseStatusCode(value: string | null): number | null {
  if (value === null || value === undefined || value.trim() === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? Math.trunc(n) : null
}

function encodeCursor(createdAt: Date | string, id: string): string {
  const iso = toOffsetIso(createdAt)
  return Buffer.from(JSON.stringify({ created_at: iso, id }), 'utf8').toString('base64url')
}

function decodeCursor(cursor: string): { created_at: string; id: string } {
  try {
    const raw = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      created_at?: unknown
      id?: unknown
    }
    if (typeof raw.created_at !== 'string' || typeof raw.id !== 'string') {
      throw new Error('bad cursor shape')
    }
    return { created_at: raw.created_at, id: raw.id }
  } catch (cause) {
    throw new NotificationsError('VALIDATION_FAILED', 'cursor is invalid', { cause })
  }
}

function toDto(row: NotificationListRow): NotificationDto {
  return {
    id: row.id,
    account_id: row.account_id,
    period: row.period,
    kind: row.kind,
    channel: row.channel,
    status: row.status,
    provider_message_id: row.provider_message_id,
    provider_status_code: parseStatusCode(row.provider_status_code),
    dlr_status: row.dlr_status,
    dlr_failure_reason: row.dlr_failure_reason,
    delivered_at: toOffsetIso(row.delivered_at),
    cost: row.cost,
    recorded_by: row.recorded_by_email,
    recorded_at: toOffsetIso(row.recorded_at),
    created_at: toOffsetIso(row.created_at)!,
  }
}

export async function listNotifications(
  client: SqlClient,
  query: ListNotificationsQuery,
): Promise<ListNotificationsResult> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100)
  const params: unknown[] = []
  const where: string[] = []

  if (query.kind) {
    params.push(query.kind)
    where.push(`n.kind = $${params.length}`)
  }
  if (query.status) {
    params.push(query.status)
    where.push(`n.status = $${params.length}`)
  }
  if (query.account_id) {
    params.push(query.account_id)
    where.push(`n.account_id = $${params.length}`)
  }
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor)
    params.push(cursor.created_at, cursor.id)
    where.push(
      `(n.created_at, n.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
    )
  }

  params.push(limit + 1)
  const sql = `
    SELECT n.id, n.account_id, n.period, n.kind, n.channel, n.status,
           n.provider_message_id, n.provider_status_code, n.dlr_status, n.dlr_failure_reason,
           n.delivered_at, n.cost, s.email AS recorded_by_email, n.recorded_at, n.created_at
    FROM notifications n
    LEFT JOIN staff_users s ON s.id = n.recorded_by
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY n.created_at DESC, n.id DESC
    LIMIT $${params.length}
  `

  const result = await client.query<NotificationListRow>(sql, params)
  const rows = result.rows
  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const last = page[page.length - 1]
  return {
    items: page.map(toDto),
    next_cursor: hasMore && last ? encodeCursor(last.created_at, last.id) : null,
  }
}
