import type { ReportId } from '@swums/api-contract'
import type { Clock } from '../../clock'
import type { SqlClient } from '../ledger/types'

export type ReportColumn = { key: string; label: string }

export type ReportResult = {
  report: ReportId
  from: string | null
  to: string | null
  generated_at: string
  columns: ReportColumn[]
  rows: Record<string, string | null>[]
}

export type ReportQuery = {
  from?: string
  to?: string
  method?: string
  status?: string
  tab?: 'all' | 'disconnection'
  disconnection_eligible?: boolean
  period?: string
  from_period?: string
  to_period?: string
  account_number?: string
  meter_serial?: string
  customer_category?: string
}

export type ReportContext = {
  client: SqlClient
  clock: Clock
  query: ReportQuery
}

export class ReportsError extends Error {
  readonly code: 'NOT_FOUND' | 'VALIDATION_FAILED' | 'DATABASE_UNAVAILABLE'

  constructor(code: ReportsError['code'], message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'ReportsError'
    this.code = code
  }
}

/** ISO-8601 with explicit offset (TimestampSchema). */
export function toOffsetIso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new ReportsError('VALIDATION_FAILED', `Invalid timestamp: ${String(value)}`)
  }
  return date.toISOString().replace(/\.\d{3}Z$/, '+00:00').replace(/Z$/, '+00:00')
}

/** Mask Kenyan MSISDN for admin reports: +2547****0001. */
export function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null
  const trimmed = phone.trim()
  if (!/^\+254[17]\d{8}$/.test(trimmed)) return '****'
  return `${trimmed.slice(0, 5)}****${trimmed.slice(-4)}`
}

export function wholeShillingsText(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '0'
  const raw = String(value)
  const match = /^(-)?(0|[1-9]\d*)(?:\.\d+)?$/.exec(raw)
  if (!match) return raw
  const sign = match[1] ?? ''
  return `${sign}${match[2]}`
}

export function moneyText(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '0.00'
  const raw = String(value)
  if (/^-?(0|[1-9]\d*)\.\d{2}$/.test(raw)) return raw
  if (/^-?(0|[1-9]\d*)$/.test(raw)) return `${raw}.00`
  const n = Number(raw)
  if (!Number.isFinite(n)) return raw
  return n.toFixed(2)
}
