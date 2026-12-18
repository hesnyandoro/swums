import type { BillingRunStatus, BillingSettings } from '@swums/api-contract'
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

/** Receipts still pending after 48 hours (spec §5.3 / B3.03 dashboard). */
export const STALE_RECEIPT_HOURS = 48

export function isOverdueReceipt(ageHours: number): boolean {
  return Number.isFinite(ageHours) && ageHours >= STALE_RECEIPT_HOURS
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: string): boolean {
  return UUID_RE.test(value.trim())
}

export function parseDialDigits(value: string): number | null {
  if (!/^[1-9]$/.test(value.trim())) return null
  return Number(value.trim())
}

/** Whole shillings, digits only, matching the billing-settings contract. */
export function wholeShillings(value: string): string | null {
  const trimmed = value.trim()
  return /^(0|[1-9][0-9]*)$/.test(trimmed) ? trimmed : null
}

/**
 * Ledger money as NUMERIC(14,2). Negative is a credit. Rejects a third decimal
 * so the string never becomes a float on the way to the API.
 */
export function ledgerAmount(value: string): string | null {
  const match = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]{1,2}))?$/.exec(value.trim())
  if (!match) return null
  const sign = match[1] ?? ''
  const whole = match[2] ?? '0'
  const fraction = (match[3] ?? '').padEnd(2, '0')
  if (sign === '-' && whole === '0' && fraction === '00') return '0.00'
  return `${sign}${whole}.${fraction}`
}

export type VolumeIssue = 'empty' | 'decimal' | 'whole' | 'precision'

/**
 * D5: staff-entered dials are NUMERIC(12,3) — at most three decimal places
 * and at most nine digits before the decimal point.
 */
export function parseStaffVolume(value: string): { ok: true; value: string } | { ok: false; issue: VolumeIssue } {
  const trimmed = value.trim()
  if (!trimmed) return { ok: false, issue: 'empty' }
  if (/\.\d{4,}/.test(trimmed)) return { ok: false, issue: 'decimal' }
  if (!/^(0|[1-9][0-9]*)(\.[0-9]{1,3})?$/.test(trimmed)) return { ok: false, issue: 'precision' }
  const whole = trimmed.split('.')[0] ?? ''
  if (whole.length > 9) return { ok: false, issue: 'whole' }
  const formatted = formatVolumeM3(trimmed)
  if (!formatted) return { ok: false, issue: 'precision' }
  return { ok: true, value: formatted }
}

export interface CsvVolumeIssue {
  row: number
  value: string
}

/** Quote-aware CSV split so an address comma does not shift opening_reading_m3. */
function parseCsv(csv: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const text = csv.replace(/^\uFEFF/, '')
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        cell += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
      continue
    }
    if (char === ',') {
      row.push(cell)
      cell = ''
      continue
    }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1
      row.push(cell)
      if (row.some((item) => item.trim() !== '')) rows.push(row)
      row = []
      cell = ''
      continue
    }
    cell += char ?? ''
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    if (row.some((item) => item.trim() !== '')) rows.push(row)
  }
  return rows
}

/** Local D5 check before the dry-run. The server preview remains the authority. */
export function csvOpeningReadingIssues(csv: string): { missingHeader: boolean; issues: CsvVolumeIssue[] } {
  const rows = parseCsv(csv)
  const header = rows[0]?.map((cell) => cell.trim().toLowerCase()) ?? []
  const column = header.indexOf('opening_reading_m3')
  if (column < 0) return { missingHeader: true, issues: [] }
  const issues: CsvVolumeIssue[] = []
  rows.slice(1).forEach((cells, index) => {
    const value = (cells[column] ?? '').trim()
    if (!value) return
    if (!parseStaffVolume(value).ok) issues.push({ row: index + 1, value })
  })
  return { missingHeader: false, issues }
}

export function canConfirmImport(
  preview: { error_count: number; valid_count: number } | null,
  csvMatchesPreview: boolean,
): boolean {
  if (!preview || !csvMatchesPreview) return false
  return preview.error_count === 0 && preview.valid_count > 0
}

/**
 * A new billing-settings row. The id of the current version is never sent
 * back, so the API inserts an effective-dated copy instead of editing history.
 */
export function nextBillingSettings(
  current: BillingSettings,
  edits: { effective_from: string; late_fee_kes: string; due_day: string },
): Omit<BillingSettings, 'id'> | null {
  if (!isIsoDate(edits.effective_from)) return null
  const lateFee = wholeShillings(edits.late_fee_kes)
  if (!lateFee) return null
  const due = Number(edits.due_day.trim())
  if (!Number.isInteger(due) || due < 1 || due > 28) return null
  return {
    effective_from: edits.effective_from,
    late_fee_kes: lateFee,
    deposit_kes: current.deposit_kes,
    reconnection_fee_kes: current.reconnection_fee_kes,
    vat_enabled: current.vat_enabled,
    vat_rate: current.vat_rate,
    due_day: due,
    proof_days_before_due: current.proof_days_before_due,
    reminder_days: [...current.reminder_days],
    late_fee_day: current.late_fee_day,
    late_fee_block_alert_days: current.late_fee_block_alert_days,
  }
}

export function tariffPublishDecision(input: {
  adminCount: number
  draftedBy: string | null
  currentEmail: string
  status: string
}): { visible: boolean; allowed: boolean; mode: 'single' | 'multi' | 'unknown' } {
  if (input.status !== 'DRAFT') return { visible: false, allowed: false, mode: 'single' }
  if (!input.draftedBy) {
    return { visible: true, allowed: true, mode: input.adminCount <= 1 ? 'single' : 'unknown' }
  }
  const decision = approvalDecision({
    adminCount: input.adminCount,
    initiatedBy: input.draftedBy,
    currentEmail: input.currentEmail,
  })
  return { visible: true, allowed: decision.allowed, mode: decision.mode }
}

/** Approve is blocked for the requester when more than one admin exists. Reject stays available. */
export function canApproveRequest(input: { adminCount: number; requestedBy: string; currentEmail: string }): boolean {
  return approvalDecision({
    adminCount: input.adminCount,
    initiatedBy: input.requestedBy,
    currentEmail: input.currentEmail,
  }).allowed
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
