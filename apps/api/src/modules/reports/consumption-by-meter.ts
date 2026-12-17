/**
 * Consumption by meter and month — posted invoices with reading dials (D5),
 * water charge, and exception / estimate flags.
 */

import type { ReportContext, ReportResult } from './types'
import { moneyText, toOffsetIso } from './types'

const COLUMNS = [
  { key: 'meter_serial', label: 'Meter serial' },
  { key: 'account_number', label: 'Account' },
  { key: 'billing_period', label: 'Period' },
  { key: 'customer_category', label: 'Tariff category' },
  { key: 'previous_reading', label: 'Previous reading' },
  { key: 'current_reading', label: 'Current reading' },
  { key: 'consumption_m3', label: 'Consumption (m³)' },
  { key: 'billed_water_kes', label: 'Billed water (KES)' },
  { key: 'exception_flags', label: 'Exception flags' },
] as const

function periodBounds(query: ReportContext['query']): { from: string | null; to: string | null } {
  if (query.period) return { from: query.period, to: query.period }
  return { from: query.from_period ?? null, to: query.to_period ?? null }
}

export async function consumptionByMeter(ctx: ReportContext): Promise<ReportResult> {
  const bounds = periodBounds(ctx.query)
  const params: unknown[] = []
  const where = [`i.status = 'POSTED'`]

  if (bounds.from) {
    params.push(bounds.from)
    where.push(`i.billing_period >= $${params.length}`)
  }
  if (bounds.to) {
    params.push(bounds.to)
    where.push(`i.billing_period <= $${params.length}`)
  }
  if (ctx.query.account_number) {
    params.push(ctx.query.account_number.toUpperCase())
    where.push(`upper(a.account_number) = $${params.length}`)
  }
  if (ctx.query.meter_serial) {
    params.push(ctx.query.meter_serial)
    where.push(`m.serial_number = $${params.length}`)
  }
  if (ctx.query.customer_category) {
    params.push(ctx.query.customer_category)
    where.push(`t.customer_category = $${params.length}::tariff_category`)
  }
  // Optional Africa/Nairobi date range on posted_at when from/to date filters set.
  if (ctx.query.from) {
    params.push(ctx.query.from)
    where.push(`(i.posted_at AT TIME ZONE 'Africa/Nairobi')::date >= $${params.length}::date`)
  }
  if (ctx.query.to) {
    params.push(ctx.query.to)
    where.push(`(i.posted_at AT TIME ZONE 'Africa/Nairobi')::date <= $${params.length}::date`)
  }

  const result = await ctx.client.query<{
    meter_serial: string | null
    account_number: string
    billing_period: string
    customer_category: string
    previous_reading: string | null
    current_reading: string | null
    consumption_m3: string | null
    billed_water_kes: string | null
    exception_code: string | null
    reading_source: string | null
  }>(
    `SELECT m.serial_number AS meter_serial,
            a.account_number,
            i.billing_period,
            t.customer_category::text AS customer_category,
            prev.reading_value::text AS previous_reading,
            curr.reading_value::text AS current_reading,
            coalesce(i.usage_m3, curr.consumption_m3)::text AS consumption_m3,
            (
              SELECT coalesce(sum(il.amount_kes), 0)::text
                FROM invoice_lines il
               WHERE il.invoice_id = i.id AND il.line_type = 'WATER'
            ) AS billed_water_kes,
            curr.exception_code,
            curr.source AS reading_source
       FROM invoices i
       JOIN accounts a ON a.id = i.account_id
       JOIN tariffs t ON t.id = i.tariff_id
       LEFT JOIN meter_readings curr ON curr.id = i.curr_reading_id
       LEFT JOIN meter_readings prev ON prev.id = i.prev_reading_id
       LEFT JOIN meters m ON m.id = coalesce(curr.meter_id, prev.meter_id)
      WHERE ${where.join(' AND ')}
      ORDER BY i.billing_period ASC, a.account_number ASC`,
    params,
  )

  const rows = result.rows.map((row) => {
    const flags: string[] = []
    if (row.reading_source === 'ESTIMATED') flags.push('ESTIMATED')
    if (row.exception_code && row.exception_code !== 'NONE') flags.push(row.exception_code)
    return {
      meter_serial: row.meter_serial,
      account_number: row.account_number,
      billing_period: row.billing_period,
      customer_category: row.customer_category,
      previous_reading: row.previous_reading,
      current_reading: row.current_reading,
      consumption_m3: row.consumption_m3,
      billed_water_kes: moneyText(row.billed_water_kes),
      exception_flags: flags.length > 0 ? flags.join('|') : null,
    }
  })

  return {
    report: 'consumption-by-meter',
    from: bounds.from ?? ctx.query.from ?? null,
    to: bounds.to ?? ctx.query.to ?? null,
    generated_at: toOffsetIso(ctx.clock.now()),
    columns: [...COLUMNS],
    rows,
  }
}
