/**
 * Unmatched payments queue report — UNMATCHED (incl. INTENT_MISMATCH) and
 * optionally other pending-review rows, with age in hours (>48h flagged).
 *
 * bill_ref is not persisted on payments yet; join statement_rows when a
 * Paybill statement imported the same TransID. Payer phone comes from the
 * linked STK intent when present, masked for admin display.
 */

import type { ReportContext, ReportResult } from './types'
import { maskPhone, toOffsetIso, wholeShillingsText } from './types'

const COLUMNS = [
  { key: 'receipt_number', label: 'Receipt' },
  { key: 'amount_kes', label: 'Amount (KES)' },
  { key: 'account_ref', label: 'Account reference' },
  { key: 'payer_phone', label: 'Payer phone' },
  { key: 'status', label: 'Status' },
  { key: 'review_reason', label: 'Review reason' },
  { key: 'method', label: 'Method' },
  { key: 'paid_at', label: 'Received at' },
  { key: 'age_hours', label: 'Age (hours)' },
  { key: 'stale_over_48h', label: '>48h' },
] as const

export async function unmatchedPayments(ctx: ReportContext): Promise<ReportResult> {
  const now = ctx.clock.now()
  const params: unknown[] = [now.toISOString()]
  const where: string[] = [`p.status = 'UNMATCHED'`, `p.dismissed_at IS NULL`]

  if (ctx.query.status) {
    if (ctx.query.status !== 'UNMATCHED') {
      // Report is the unmatched / pending-review queue; other statuses yield empty.
      where.push('FALSE')
    }
  }
  if (ctx.query.method) {
    params.push(ctx.query.method)
    where.push(`p.method = $${params.length}`)
  }
  if (ctx.query.from) {
    params.push(ctx.query.from)
    where.push(`(p.paid_at AT TIME ZONE 'Africa/Nairobi')::date >= $${params.length}::date`)
  }
  if (ctx.query.to) {
    params.push(ctx.query.to)
    where.push(`(p.paid_at AT TIME ZONE 'Africa/Nairobi')::date <= $${params.length}::date`)
  }

  const result = await ctx.client.query<{
    transaction_ref: string | null
    amount_kes: string
    bill_ref: string | null
    payer_phone: string | null
    status: string
    review_reason: string | null
    method: string
    paid_at: Date | string
    age_hours: string
  }>(
    `SELECT p.transaction_ref,
            p.amount_kes::text AS amount_kes,
            (
              SELECT sr.bill_ref
                FROM statement_rows sr
               WHERE sr.transaction_ref = p.transaction_ref
               ORDER BY sr.created_at DESC
               LIMIT 1
            ) AS bill_ref,
            (
              SELECT pi.phone
                FROM payment_intents pi
               WHERE pi.payment_id = p.id
               ORDER BY pi.created_at DESC
               LIMIT 1
            ) AS payer_phone,
            p.status,
            p.review_reason,
            p.method,
            p.paid_at,
            floor(extract(epoch FROM ($1::timestamptz - p.paid_at)) / 3600)::text AS age_hours
       FROM payments p
      WHERE ${where.join(' AND ')}
      ORDER BY p.paid_at ASC, p.id ASC`,
    params,
  )

  const rows = result.rows.map((row) => {
    const ageHours = Number(row.age_hours)
    const stale = Number.isFinite(ageHours) && ageHours > 48
    return {
      receipt_number: row.transaction_ref,
      amount_kes: wholeShillingsText(row.amount_kes),
      account_ref: row.bill_ref,
      payer_phone: maskPhone(row.payer_phone),
      status: row.status,
      review_reason: row.review_reason,
      method: row.method,
      paid_at: toOffsetIso(row.paid_at),
      age_hours: row.age_hours,
      stale_over_48h: stale ? 'true' : 'false',
    }
  })

  return {
    report: 'unmatched-payments',
    from: ctx.query.from ?? null,
    to: ctx.query.to ?? null,
    generated_at: toOffsetIso(now),
    columns: [...COLUMNS],
    rows,
  }
}
