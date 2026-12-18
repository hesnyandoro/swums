import type { PaymentMethod, ReportId } from '@swums/api-contract'
import { isBillingPeriod, isIsoDate, sumShillings } from './rules'

/** The five launch reports, in hub order (B3.02 / F3.3). */
export const REPORT_IDS = [
  'collections-by-day',
  'aged-debtors',
  'unmatched-payments',
  'consumption-by-meter',
  'revenue-vs-collection',
] as const satisfies readonly ReportId[]

export const PAYMENT_CHANNELS = ['PAYBILL', 'STK_PUSH', 'CASH', 'BANK', 'TILL'] as const satisfies readonly PaymentMethod[]

export const TARIFF_CATEGORIES = [
  'DOMESTIC',
  'MULTI_DWELLING',
  'COMMERCIAL',
  'INSTITUTION',
] as const

export const DISCONNECTION_REASONS = [
  'ELIGIBLE',
  'NO_DELIVERY_PROOF_BY_12TH',
  'BALANCE_CLEARED',
  'ACCOUNT_CLOSED',
  'DISPUTED_OR_WAIVED',
  'NOT_YET_ELIGIBLE',
  'NOT_LATE_AT_DUE',
] as const

export type DisconnectionReasonCode = (typeof DISCONNECTION_REASONS)[number]

export interface ReportFilters {
  from: string
  to: string
  method: string
  status: string
  tab: 'all' | 'disconnection'
  period: string
  from_period: string
  to_period: string
  account_number: string
  meter_serial: string
  customer_category: string
}

export function emptyFilters(): ReportFilters {
  return {
    from: '',
    to: '',
    method: '',
    status: '',
    tab: 'all',
    period: '',
    from_period: '',
    to_period: '',
    account_number: '',
    meter_serial: '',
    customer_category: '',
  }
}

/**
 * Values for `GET /admin/reports/{report}` and the CSV twin.
 * Only parameters the report reads are included. Empty and invalid values are omitted.
 */
export interface ReportRequestQuery {
  from?: string
  to?: string
  method?: PaymentMethod
  status?: 'UNMATCHED'
  tab?: 'disconnection'
  disconnection_eligible?: 'true'
  period?: string
  from_period?: string
  to_period?: string
  account_number?: string
  meter_serial?: string
  customer_category?: (typeof TARIFF_CATEGORIES)[number]
}

export function isReportId(value: string | undefined): value is ReportId {
  return REPORT_IDS.includes(value as ReportId)
}

export function isDisconnectionReason(value: string | null | undefined): value is DisconnectionReasonCode {
  return DISCONNECTION_REASONS.includes(value as DisconnectionReasonCode)
}

function first(params: URLSearchParams, key: string): string {
  return params.get(key)?.trim() ?? ''
}

export function filtersFromSearch(params: URLSearchParams): ReportFilters {
  const disconnection =
    params.get('tab') === 'disconnection' || params.get('disconnection_eligible') === 'true'
  return {
    ...emptyFilters(),
    from: first(params, 'from'),
    to: first(params, 'to'),
    method: first(params, 'method'),
    status: first(params, 'status'),
    tab: disconnection ? 'disconnection' : 'all',
    period: first(params, 'period'),
    from_period: first(params, 'from_period'),
    to_period: first(params, 'to_period'),
    account_number: first(params, 'account_number'),
    meter_serial: first(params, 'meter_serial'),
    customer_category: first(params, 'customer_category'),
  }
}

export interface FilterProblems {
  from?: 'date' | 'range'
  to?: 'date' | 'range'
  period?: 'period'
  from_period?: 'period' | 'range'
  to_period?: 'period' | 'range'
  account_number?: 'account'
  meter_serial?: 'meter'
}

const DATE_REPORTS = new Set<ReportId>([
  'collections-by-day',
  'unmatched-payments',
  'consumption-by-meter',
  'revenue-vs-collection',
])
const CHANNEL_REPORTS = new Set<ReportId>(['collections-by-day', 'unmatched-payments'])
const PERIOD_REPORTS = new Set<ReportId>(['consumption-by-meter', 'revenue-vs-collection'])

export function filterProblems(report: ReportId, filters: ReportFilters): FilterProblems {
  const problems: FilterProblems = {}
  if (DATE_REPORTS.has(report)) {
    if (filters.from && !isIsoDate(filters.from)) problems.from = 'date'
    if (filters.to && !isIsoDate(filters.to)) problems.to = 'date'
    if (!problems.from && !problems.to && filters.from && filters.to && filters.from > filters.to) {
      problems.from = 'range'
      problems.to = 'range'
    }
  }
  if (PERIOD_REPORTS.has(report)) {
    if (filters.period && !isBillingPeriod(filters.period)) problems.period = 'period'
    if (filters.from_period && !isBillingPeriod(filters.from_period)) problems.from_period = 'period'
    if (filters.to_period && !isBillingPeriod(filters.to_period)) problems.to_period = 'period'
    if (
      !problems.from_period &&
      !problems.to_period &&
      filters.from_period &&
      filters.to_period &&
      filters.from_period > filters.to_period
    ) {
      problems.from_period = 'range'
      problems.to_period = 'range'
    }
  }
  if (report === 'consumption-by-meter') {
    if (filters.account_number.trim().length > 32) problems.account_number = 'account'
    if (filters.meter_serial.trim().length > 64) problems.meter_serial = 'meter'
  }
  return problems
}

function isChannel(value: string): value is PaymentMethod {
  return (PAYMENT_CHANNELS as readonly string[]).includes(value)
}

function isTariff(value: string): value is (typeof TARIFF_CATEGORIES)[number] {
  return (TARIFF_CATEGORIES as readonly string[]).includes(value)
}

export function queryFromFilters(report: ReportId, filters: ReportFilters): ReportRequestQuery {
  const problems = filterProblems(report, filters)
  const query: ReportRequestQuery = {}
  if (DATE_REPORTS.has(report)) {
    if (filters.from && !problems.from) query.from = filters.from
    if (filters.to && !problems.to) query.to = filters.to
  }
  if (CHANNEL_REPORTS.has(report) && isChannel(filters.method)) query.method = filters.method
  if (report === 'unmatched-payments' && filters.status === 'UNMATCHED') query.status = 'UNMATCHED'
  if (report === 'aged-debtors' && filters.tab === 'disconnection') {
    query.tab = 'disconnection'
    query.disconnection_eligible = 'true'
  }
  if (PERIOD_REPORTS.has(report)) {
    if (filters.period && !problems.period) {
      query.period = filters.period
    } else {
      if (filters.from_period && !problems.from_period) query.from_period = filters.from_period
      if (filters.to_period && !problems.to_period) query.to_period = filters.to_period
    }
  }
  if (report === 'consumption-by-meter') {
    const account = filters.account_number.trim()
    if (account && !problems.account_number) query.account_number = account
    const meter = filters.meter_serial.trim()
    if (meter && !problems.meter_serial) query.meter_serial = meter
    if (isTariff(filters.customer_category)) query.customer_category = filters.customer_category
  }
  return query
}

/** Search string including `?`, or `''` when the report has no active filters. */
export function searchFromFilters(report: ReportId, filters: ReportFilters): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(queryFromFilters(report, filters))) {
    if (value) params.set(key, value)
  }
  const text = params.toString()
  return text ? `?${text}` : ''
}

export function usesDateRange(report: ReportId): boolean {
  return DATE_REPORTS.has(report)
}

export function usesChannel(report: ReportId): boolean {
  return CHANNEL_REPORTS.has(report)
}

export function usesPeriod(report: ReportId): boolean {
  return PERIOD_REPORTS.has(report)
}

export type ReportRow = Record<string, string | null>

/** Collections appends a TOTAL row. The table shows the groups; the bar shows the total. */
export function dataRows(report: ReportId, rows: readonly ReportRow[]): ReportRow[] {
  if (report !== 'collections-by-day') return [...rows]
  return rows.filter((row) => row.day !== 'TOTAL')
}

export function totalRow(rows: readonly ReportRow[]): ReportRow | null {
  return rows.find((row) => row.day === 'TOTAL') ?? null
}

function centsOf(value: string | null | undefined): bigint | null {
  if (!value) return null
  const match = /^(-)?(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(value.trim())
  if (!match) return null
  const sign = match[1] ? -1n : 1n
  const whole = BigInt(match[2] ?? '0')
  const frac = (match[3] ?? '').padEnd(2, '0')
  return sign * (whole * 100n + BigInt(frac || '0'))
}

export function sumMoney(values: readonly (string | null | undefined)[]): string {
  let total = 0n
  for (const value of values) {
    const cents = centsOf(value)
    if (cents !== null) total += cents
  }
  return formatCents(total)
}

function formatCents(cents: bigint): string {
  const sign = cents < 0n ? '-' : ''
  const abs = cents < 0n ? -cents : cents
  const whole = abs / 100n
  const frac = (abs % 100n).toString().padStart(2, '0')
  return `${sign}${whole}.${frac}`
}

function milliOf(value: string | null | undefined): bigint | null {
  if (!value) return null
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,3}))?$/.exec(value.trim())
  if (!match) return null
  const whole = BigInt(match[1] ?? '0')
  const frac = (match[2] ?? '').padEnd(3, '0')
  return whole * 1000n + BigInt(frac || '0')
}

export function sumVolume(values: readonly (string | null | undefined)[]): string {
  let total = 0n
  for (const value of values) {
    const milli = milliOf(value)
    if (milli !== null) total += milli
  }
  const whole = total / 1000n
  const frac = (total % 1000n).toString().padStart(3, '0')
  return `${whole}.${frac}`
}

/** Collection rate as a 2-decimal percent string, or null when billed is zero and collected is not. */
export function collectionRate(billed: string, collected: string): string | null {
  const billedCents = centsOf(billed)
  const collectedCents = centsOf(collected)
  if (billedCents === null || collectedCents === null) return null
  if (billedCents === 0n && collectedCents === 0n) return '0.00'
  if (billedCents === 0n) return null
  const hundredths = (collectedCents * 10000n) / billedCents
  const sign = hundredths < 0n ? '-' : ''
  const abs = hundredths < 0n ? -hundredths : hundredths
  return `${sign}${(abs / 100n).toString()}.${(abs % 100n).toString().padStart(2, '0')}`
}

export type SummaryLabel =
  | 'count'
  | 'collected'
  | 'balance'
  | 'current'
  | 'days_1_30'
  | 'days_31_60'
  | 'days_61_90'
  | 'days_90_plus'
  | 'eligible'
  | 'rows'
  | 'stale'
  | 'consumption'
  | 'billedWater'
  | 'billed'
  | 'rate'
  | 'arrears'

export interface SummarySpec {
  id: string
  label: SummaryLabel
  value: string
  kind: 'count' | 'money0' | 'money2' | 'volume' | 'percent'
}

export function isStale(row: ReportRow): boolean {
  if (row.stale_over_48h === 'true') return true
  const hours = Number(row.age_hours)
  return Number.isFinite(hours) && hours > 48
}

/** Mask a full Kenyan MSISDN. Values the API already masked are left as returned. */
export function displayPhone(value: string | null | undefined): string {
  if (!value) return ''
  const trimmed = value.trim()
  if (/^\+254[17]\d{8}$/.test(trimmed)) return `${trimmed.slice(0, 5)}****${trimmed.slice(-4)}`
  return trimmed
}

function moneyKind(value: string): 'money0' | 'money2' {
  return value.includes('.') ? 'money2' : 'money0'
}

export function summaryFor(report: ReportId, rows: readonly ReportRow[]): SummarySpec[] {
  if (rows.length === 0) return []
  if (report === 'collections-by-day') {
    const total = totalRow(rows)
    const body = dataRows(report, rows)
    if (!total && body.length === 0) return []
    const count =
      total?.payment_count ??
      String(body.reduce((sum, row) => sum + (Number(row.payment_count ?? 0) || 0), 0))
    const collected = total?.total_kes ?? sumShillings(body.map((row) => row.total_kes ?? '0'))
    return [
      { id: 'count', label: 'count', value: count, kind: 'count' },
      { id: 'collected', label: 'collected', value: collected, kind: moneyKind(collected) },
    ]
  }
  if (report === 'aged-debtors') {
    const eligible = rows.filter((row) => row.disconnection_eligible === 'true').length
    return [
      { id: 'balance', label: 'balance', value: sumMoney(rows.map((row) => row.balance_kes)), kind: 'money2' },
      { id: 'current', label: 'current', value: sumMoney(rows.map((row) => row.current_kes)), kind: 'money2' },
      { id: 'days_1_30', label: 'days_1_30', value: sumMoney(rows.map((row) => row.days_1_30_kes)), kind: 'money2' },
      { id: 'days_31_60', label: 'days_31_60', value: sumMoney(rows.map((row) => row.days_31_60_kes)), kind: 'money2' },
      { id: 'days_61_90', label: 'days_61_90', value: sumMoney(rows.map((row) => row.days_61_90_kes)), kind: 'money2' },
      { id: 'days_90_plus', label: 'days_90_plus', value: sumMoney(rows.map((row) => row.days_90_plus_kes)), kind: 'money2' },
      { id: 'eligible', label: 'eligible', value: String(eligible), kind: 'count' },
    ]
  }
  if (report === 'unmatched-payments') {
    const stale = rows.filter((row) => isStale(row)).length
    return [
      { id: 'rows', label: 'rows', value: String(rows.length), kind: 'count' },
      { id: 'stale', label: 'stale', value: String(stale), kind: 'count' },
    ]
  }
  if (report === 'consumption-by-meter') {
    return [
      { id: 'rows', label: 'rows', value: String(rows.length), kind: 'count' },
      {
        id: 'consumption',
        label: 'consumption',
        value: sumVolume(rows.map((row) => row.consumption_m3)),
        kind: 'volume',
      },
      {
        id: 'billedWater',
        label: 'billedWater',
        value: sumMoney(rows.map((row) => row.billed_water_kes)),
        kind: 'money2',
      },
    ]
  }
  const billed = sumMoney(rows.map((row) => row.billed_kes))
  const collected = sumMoney(rows.map((row) => row.collected_kes))
  const rate = collectionRate(billed, collected)
  return [
    { id: 'billed', label: 'billed', value: billed, kind: 'money2' },
    { id: 'collected', label: 'collected', value: collected, kind: 'money2' },
    { id: 'rate', label: 'rate', value: rate ?? '', kind: 'percent' },
    { id: 'arrears', label: 'arrears', value: sumMoney(rows.map((row) => row.arrears_delta_kes)), kind: 'money2' },
  ]
}
