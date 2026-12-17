import type { BillingRunStatus } from '@swums/api-contract'
import type { Locale } from '../i18n'
import { NAIROBI_TIME_ZONE } from '../i18n'
import type { BillingRunStepId } from '../ui'

/** INV-18: posting is blocked unless a verified dump is from the last 2 hours. */
export const DUMP_GATE_MS = 2 * 60 * 60 * 1000

const EXCLUDED_METHODS = new Set(['CASH', 'BANK', 'TILL'])

export function assessDumpGate(verifiedAt: string | null, now: Date): { fresh: boolean; ageMs: number | null } {
  if (!verifiedAt) return { fresh: false, ageMs: null }
  const at = new Date(verifiedAt)
  if (Number.isNaN(at.getTime())) return { fresh: false, ageMs: null }
  const ageMs = now.getTime() - at.getTime()
  if (ageMs < 0 || ageMs > DUMP_GATE_MS) return { fresh: false, ageMs }
  return { fresh: true, ageMs }
}

export function formatDumpAge(ageMs: number | null, locale: Locale): string {
  if (ageMs === null || ageMs < 0) {
    return locale === 'sw-KE' ? 'hakuna nakala iliyothibitishwa' : 'no verified dump'
  }
  const minutes = Math.floor(ageMs / 60_000)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (locale === 'sw-KE') return `saa ${hours}, dakika ${rest}`
  if (hours === 0) return `${rest} min`
  return `${hours} h ${rest} min`
}

export function billingStep(status: BillingRunStatus): {
  current: BillingRunStepId
  problem?: 'error' | 'warning'
} {
  switch (status) {
    case 'DRAFT':
      return { current: 'draft' }
    case 'CALCULATING':
    case 'CALCULATED':
      return { current: 'calculate' }
    case 'APPROVED':
      return { current: 'approve' }
    case 'POSTED':
      return { current: 'post' }
    case 'DISPATCHED':
      return { current: 'dispatch' }
    case 'FAILED':
      return { current: 'calculate', problem: 'error' }
    case 'CANCELLED':
      return { current: 'draft', problem: 'warning' }
  }
}

/** One admin may approve their own run. More than one admin needs a different approver. */
export function approvalDecision(input: {
  adminCount: number
  initiatedBy: string
  currentEmail: string
}): { mode: 'single' | 'multi'; allowed: boolean } {
  if (input.adminCount <= 1) return { mode: 'single', allowed: true }
  const same = input.currentEmail.trim().toLowerCase() === input.initiatedBy.trim().toLowerCase()
  return { mode: 'multi', allowed: !same }
}

/** D5: meter readings are NUMERIC(12,3) and always show 3 decimal places. */
export function formatVolumeM3(value: string | null | undefined): string | null {
  if (!value || !/^(0|[1-9][0-9]*)(\.[0-9]{1,3})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  return `${whole}.${fraction.padEnd(3, '0')}`
}

export function sumShillings(amounts: readonly string[]): string {
  let total = 0n
  for (const amount of amounts) {
    if (!/^(0|[1-9][0-9]*)$/.test(amount)) continue
    total += BigInt(amount)
  }
  return total.toString()
}

export function isBillingPeriod(value: string): boolean {
  return /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(value)
}

export function isIsoDate(value: string): boolean {
  return /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(value)
}

export function formatNairobiDate(isoDate: string, locale: Locale): string {
  const date = new Date(`${isoDate}T12:00:00+03:00`)
  if (Number.isNaN(date.getTime())) return isoDate
  return new Intl.DateTimeFormat(locale, {
    timeZone: NAIROBI_TIME_ZONE,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date)
}

export function formatPeriod(period: string, locale: Locale): string {
  const match = /^([0-9]{4})-([0-9]{2})$/.exec(period)
  if (!match) return period
  const date = new Date(`${match[1]}-${match[2]}-01T12:00:00+03:00`)
  return new Intl.DateTimeFormat(locale, {
    timeZone: NAIROBI_TIME_ZONE,
    month: 'short',
    year: 'numeric',
  }).format(date)
}

export interface StatementPreviewRow {
  transaction_ref: string
  amount_kes: string
  method: 'PAYBILL' | 'STK_PUSH'
  paid_at: string
}

function splitCsvLine(line: string): string[] {
  return line.split(',').map((cell) => cell.trim().replace(/^"|"$/g, ''))
}

/** INV-13: statement preview keeps Paybill and STK only. */
export function parseStatementCsv(csv: string): StatementPreviewRow[] {
  const lines = csv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length < 2) return []
  const headers = splitCsvLine(lines[0] ?? '').map((header) => header.toLowerCase())
  const index = (...names: string[]) => headers.findIndex((header) => names.includes(header))
  const refIndex = index('transid', 'transaction_ref', 'ref', 'receipt')
  const amountIndex = index('amount', 'amount_kes')
  const methodIndex = index('method')
  const timeIndex = index('transtime', 'paid_at', 'time')
  const rows: StatementPreviewRow[] = []
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line)
    const rawMethod = (methodIndex >= 0 ? cells[methodIndex] : 'PAYBILL')?.trim().toUpperCase() || 'PAYBILL'
    if (EXCLUDED_METHODS.has(rawMethod)) continue
    if (rawMethod !== 'PAYBILL' && rawMethod !== 'STK_PUSH') continue
    rows.push({
      transaction_ref: refIndex >= 0 ? (cells[refIndex]?.trim() ?? '') : '',
      amount_kes: amountIndex >= 0 ? (cells[amountIndex]?.trim() ?? '') : '',
      method: rawMethod,
      paid_at: timeIndex >= 0 ? (cells[timeIndex]?.trim() ?? '') : '',
    })
  }
  return rows
}

export function visibleDifferences<T extends { method: string }>(rows: readonly T[]): T[] {
  return rows.filter((row) => row.method === 'PAYBILL' || row.method === 'STK_PUSH')
}

export type MatchBadge = 'RECONCILED' | 'NOT_RECONCILED' | 'AWAITING_STATEMENT'

/** Green (reconciled) only when a Paybill or STK payment is absent from the difference list. */
export function paymentMatchBadge(
  method: string,
  transactionRef: string | null,
  differenceRefs: ReadonlySet<string> | null,
): MatchBadge | null {
  if (method !== 'PAYBILL' && method !== 'STK_PUSH') return null
  if (differenceRefs === null) return 'AWAITING_STATEMENT'
  if (transactionRef && differenceRefs.has(transactionRef)) return 'NOT_RECONCILED'
  return 'RECONCILED'
}

export function showsConflict(reading: { exception_code: string }): boolean {
  return reading.exception_code === 'DUPLICATE'
}

export function noticeBadge(notice: {
  status: 'PENDING' | 'SENDING' | 'SENT' | 'FAILED'
  dlr_status: string | null
}): 'PENDING' | 'SENDING' | 'SENT' | 'DELIVERED' | 'FAILED' {
  if (
    notice.status === 'FAILED' ||
    notice.dlr_status === 'Failed' ||
    notice.dlr_status === 'Rejected' ||
    notice.dlr_status === 'Expired' ||
    notice.dlr_status === 'AbsentSubscriber'
  ) {
    return 'FAILED'
  }
  if (notice.dlr_status === 'Success') return 'DELIVERED'
  if (notice.status === 'PENDING') return 'PENDING'
  if (notice.status === 'SENDING') return 'SENDING'
  return 'SENT'
}
