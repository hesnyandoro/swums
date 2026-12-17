/**
 * Collections by day — CONFIRMED payments only (REVERSED excluded),
 * grouped by Africa/Nairobi calendar date and payment method/channel.
 */

import type { ReportContext, ReportResult } from './types'
import { toOffsetIso, wholeShillingsText } from './types'

const COLUMNS = [
  { key: 'day', label: 'Day' },
  { key: 'channel', label: 'Channel' },
  { key: 'payment_count', label: 'Count' },
  { key: 'total_kes', label: 'Collected (KES)' },
] as const

export async function collectionsByDay(ctx: ReportContext): Promise<ReportResult> {
  const params: unknown[] = []
  const where = [`p.status = 'CONFIRMED'`]

  if (ctx.query.from) {
    params.push(ctx.query.from)
    where.push(`(p.paid_at AT TIME ZONE 'Africa/Nairobi')::date >= $${params.length}::date`)
  }
  if (ctx.query.to) {
    params.push(ctx.query.to)
    where.push(`(p.paid_at AT TIME ZONE 'Africa/Nairobi')::date <= $${params.length}::date`)
  }
  if (ctx.query.method) {
    params.push(ctx.query.method)
    where.push(`p.method = $${params.length}`)
  }

  const result = await ctx.client.query<{
    day: string
    channel: string
    payment_count: string
    total_kes: string
  }>(
    `SELECT to_char((p.paid_at AT TIME ZONE 'Africa/Nairobi')::date, 'YYYY-MM-DD') AS day,
            p.method AS channel,
            count(*)::text AS payment_count,
            coalesce(sum(p.amount_kes), 0)::text AS total_kes
       FROM payments p
      WHERE ${where.join(' AND ')}
      GROUP BY 1, 2
      ORDER BY 1 ASC, 2 ASC`,
    params,
  )

  const rows = result.rows.map((row) => ({
    day: row.day,
    channel: row.channel,
    payment_count: row.payment_count,
    total_kes: wholeShillingsText(row.total_kes),
  }))

  const summaryCount = rows.reduce((n, r) => n + Number(r.payment_count), 0)
  const summaryKes = rows.reduce((n, r) => n + Number(r.total_kes), 0)
  if (rows.length > 0) {
    rows.push({
      day: 'TOTAL',
      channel: '',
      payment_count: String(summaryCount),
      total_kes: String(summaryKes),
    })
  }

  return {
    report: 'collections-by-day',
    from: ctx.query.from ?? null,
    to: ctx.query.to ?? null,
    generated_at: toOffsetIso(ctx.clock.now()),
    columns: [...COLUMNS],
    rows,
  }
}
