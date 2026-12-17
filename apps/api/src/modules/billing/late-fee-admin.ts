/**
 * Admin helpers for late fees: list, set no_late_fee (B2.09).
 */

import type { SqlClient } from '../ledger'
import { getAdminInvoice, type AdminInvoiceDto } from './run'
import { LateFeeJobError } from './late-fee-job'

export type LateFeeListItem = {
  id: string
  invoice_id: string
  account_id: string
  amount_kes: string
  applied_on: string
  status: 'OPEN' | 'WAIVED'
}

export type ListLateFeesResult = {
  items: LateFeeListItem[]
  next_cursor: string | null
}

export async function listLateFees(
  client: SqlClient,
  input: { status?: 'OPEN' | 'WAIVED'; limit?: number; cursor?: string | null },
): Promise<ListLateFeesResult> {
  const limit = input.limit ?? 50
  const params: unknown[] = []
  const where: string[] = []

  if (input.status) {
    params.push(input.status)
    where.push(`lf.status = $${params.length}`)
  }
  if (input.cursor) {
    params.push(input.cursor)
    where.push(`lf.id > $${params.length}`)
  }

  params.push(limit + 1)
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''

  const rows = await client.query<{
    id: string
    invoice_id: string
    account_id: string
    amount_kes: string
    applied_on: string
    status: 'OPEN' | 'WAIVED'
  }>(
    `SELECT lf.id, lf.invoice_id, i.account_id,
            lf.amount_kes::text AS amount_kes,
            lf.applied_on::text AS applied_on,
            lf.status
       FROM late_fees lf
       JOIN invoices i ON i.id = lf.invoice_id
       ${whereSql}
      ORDER BY lf.id ASC
      LIMIT $${params.length}`,
    params,
  )

  const sliced = rows.rows.slice(0, limit)
  const next_cursor =
    rows.rows.length > limit && sliced.length > 0 ? sliced[sliced.length - 1]!.id : null

  return {
    items: sliced.map((row) => ({
      id: row.id,
      invoice_id: row.invoice_id,
      account_id: row.account_id,
      amount_kes: normalizeMoney(row.amount_kes),
      applied_on: row.applied_on.slice(0, 10),
      status: row.status,
    })),
    next_cursor,
  }
}

/**
 * Audited "no late fee" before a fee exists. Rejects when a LateFee row already
 * exists (use waive instead).
 */
export async function setInvoiceNoLateFee(
  client: SqlClient,
  input: {
    invoiceId: string
    reason: string
    actorEmail: string
    requestId?: string | null
  },
): Promise<AdminInvoiceDto> {
  const reason = input.reason.trim()
  if (reason.length < 3) {
    throw new LateFeeJobError('VALIDATION_FAILED', 'Reason is required')
  }

  const staff = await client.query<{ id: string }>(
    `SELECT id FROM staff_users WHERE email = lower($1) AND active = true`,
    [input.actorEmail],
  )
  const staffId = staff.rows[0]?.id
  if (!staffId) {
    throw new LateFeeJobError('VALIDATION_FAILED', `Active staff user not found for ${input.actorEmail}`)
  }

  const invoice = await client.query<{ id: string; no_late_fee: boolean; status: string }>(
    `SELECT id, no_late_fee, status FROM invoices WHERE id = $1 FOR UPDATE`,
    [input.invoiceId],
  )
  const row = invoice.rows[0]
  if (!row) {
    throw new LateFeeJobError('NOT_FOUND', 'Invoice not found')
  }

  const fee = await client.query<{ id: string }>(
    `SELECT id FROM late_fees WHERE invoice_id = $1`,
    [input.invoiceId],
  )
  if (fee.rows[0]) {
    throw new LateFeeJobError(
      'CONFLICT',
      'Late fee already exists; waive the fee instead of setting no_late_fee',
    )
  }

  await client.query(
    `UPDATE invoices SET no_late_fee = true, updated_at = now() WHERE id = $1`,
    [input.invoiceId],
  )

  await client.query(
    `INSERT INTO audit_log (
       actor_kind, actor_staff_id, action, entity_type, entity_id, reason, old_values, new_values, request_id
     ) VALUES (
       'STAFF', $1, 'invoice.no_late_fee', 'invoice', $2, $3,
       $4::jsonb, $5::jsonb, $6
     )`,
    [
      staffId,
      input.invoiceId,
      reason,
      JSON.stringify({ no_late_fee: row.no_late_fee }),
      JSON.stringify({ no_late_fee: true }),
      input.requestId ?? null,
    ],
  )

  return getAdminInvoice(client, input.invoiceId)
}

function normalizeMoney(value: string): string {
  return value.includes('.') ? value : `${value}.00`
}
