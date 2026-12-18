/**
 * Revenue vs collection — monthly net billed revenue vs confirmed collections.
 *
 * Billed = INVOICE + DEBIT_NOTE + LATE_FEE − |CREDIT_NOTE|
 * Collected = |PAYMENT| − PAYMENT_REVERSAL  (CONFIRMED path; reversals post
 * PAYMENT_REVERSAL ledger entries)
 */

import type { ReportContext, ReportResult } from './types'
import { moneyText, toOffsetIso } from './types'

const COLUMNS = [
  { key: 'period', label: 'Period' },
  { key: 'billed_kes', label: 'Billed (KES)' },
  { key: 'collected_kes', label: 'Collected (KES)' },
  { key: 'collection_rate_pct', label: 'Collection rate %' },
  { key: 'arrears_delta_kes', label: 'Arrears delta (KES)' },
] as const

function periodBounds(query: ReportContext['query']): { from: string | null; to: string | null } {
  if (query.period) return { from: query.period, to: query.period }
  return { from: query.from_period ?? null, to: query.to_period ?? null }
}

export async function revenueVsCollection(ctx: ReportContext): Promise<ReportResult> {
  const bounds = periodBounds(ctx.query)
  const params: unknown[] = []
  const where: string[] = []

  // Filter by calendar month of posted_at in Africa/Nairobi.
  if (bounds.from) {
    params.push(bounds.from)
    where.push(`to_char((le.posted_at AT TIME ZONE 'Africa/Nairobi')::date, 'YYYY-MM') >= $${params.length}`)
  }
  if (bounds.to) {
    params.push(bounds.to)
    where.push(`to_char((le.posted_at AT TIME ZONE 'Africa/Nairobi')::date, 'YYYY-MM') <= $${params.length}`)
  }
  if (ctx.query.from) {
    params.push(ctx.query.from)
    where.push(`(le.posted_at AT TIME ZONE 'Africa/Nairobi')::date >= $${params.length}::date`)
  }
  if (ctx.query.to) {
    params.push(ctx.query.to)
    where.push(`(le.posted_at AT TIME ZONE 'Africa/Nairobi')::date <= $${params.length}::date`)
  }

  const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''

  const result = await ctx.client.query<{
    period: string
    billed_kes: string
    collected_kes: string
  }>(
    `SELECT to_char((le.posted_at AT TIME ZONE 'Africa/Nairobi')::date, 'YYYY-MM') AS period,
            (
              coalesce(sum(CASE WHEN le.entry_type IN ('INVOICE', 'DEBIT_NOTE', 'LATE_FEE')
                                THEN le.amount_kes ELSE 0 END), 0)
              + coalesce(sum(CASE WHEN le.entry_type = 'CREDIT_NOTE'
                                  THEN le.amount_kes ELSE 0 END), 0)
            )::text AS billed_kes,
            (
              - coalesce(sum(CASE WHEN le.entry_type = 'PAYMENT'
                                  THEN le.amount_kes ELSE 0 END), 0)
              - coalesce(sum(CASE WHEN le.entry_type = 'PAYMENT_REVERSAL'
                                  THEN le.amount_kes ELSE 0 END), 0)
            )::text AS collected_kes
       FROM ledger_entries le
      ${whereClause}
      GROUP BY 1
      ORDER BY 1 ASC`,
    params,
  )

  const rows = result.rows.map((row) => {
    const billed = Number(row.billed_kes)
    const collected = Number(row.collected_kes)
    const rate =
      billed > 0 && Number.isFinite(billed) && Number.isFinite(collected)
        ? ((collected / billed) * 100).toFixed(2)
        : billed === 0 && collected === 0
          ? '0.00'
          : null
    const arrears = Number.isFinite(billed) && Number.isFinite(collected) ? billed - collected : null
    return {
      period: row.period,
      billed_kes: moneyText(row.billed_kes),
      collected_kes: moneyText(row.collected_kes),
      collection_rate_pct: rate,
      arrears_delta_kes: arrears === null ? null : moneyText(String(arrears)),
    }
  })

  return {
    report: 'revenue-vs-collection',
    from: bounds.from ?? ctx.query.from ?? null,
    to: bounds.to ?? ctx.query.to ?? null,
    generated_at: toOffsetIso(ctx.clock.now()),
    columns: [...COLUMNS],
    rows,
  }
}
