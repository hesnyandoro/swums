/**
 * Monthly billing run orchestration (B2.06 / INV-18, spec §7.3).
 *
 * State machine: DRAFT → CALCULATING → CALCULATED → APPROVED → POSTED
 * (+ DISPATCHED via B2.08, FAILED, CANCELLED).
 *
 * Calculate and post are per-account short transactions and idempotent:
 * only failed, skipped, or unposted items are (re)processed.
 *
 * PDF generation and Africa's Talking never run inside a DB transaction.
 * Post inserts a BILL SMS outbox row; PDF work is the POSTED invoice with
 * null pdf_r2_key (B2.08 consumer).
 */

import type { BillingRunStatus } from '@swums/api-contract'

export type BillingRunItemStatus = 'OK' | 'SKIPPED_NEEDS_READING' | 'ERROR'
import {
  allocateAccount,
  lockAccount,
  postLedgerEntry,
  wholeShillingsToLedgerMoney,
  type SqlClient,
} from '../ledger'
import { invoicePaymentStatus } from '../ledger/status'
import { formatVolumeM3, parseVolumeM3 } from '../readings/volume'
import { recomputeConsumption } from '../readings/consumption'
import { calculateCatchUpInvoice, type PeriodStart } from './catchup'
import type { TariffInput } from './tariff'
import { periodRoundDate } from './period'
import { checkDumpGate } from './dump-gate'
import { BillingRunError } from './errors'

export type BillingRunCounts = {
  ok: number
  skipped_needs_reading: number
  error: number
}

export type BillingRunDto = {
  id: string
  billing_period: string
  status: BillingRunStatus
  initiated_by: string
  approved_by: string | null
  created_at: string
  posted_at: string | null
  dump_override_reason: string | null
  counts: BillingRunCounts
}

export type BillingRunItemDto = {
  account_id: string
  account_number: string
  status: BillingRunItemStatus
  message: string | null
  invoice_id: string | null
}

export type AdminInvoiceSummaryDto = {
  id: string
  invoice_number: string
  account_id: string
  account_number: string
  billing_period: string
  total_amount_kes: string
  due_date: string
  status: 'DRAFT' | 'POSTED' | 'CANCELLED'
  payment_status: 'UNPAID' | 'PARTIAL' | 'PAID'
  posted_at: string | null
  pdf_available: boolean
}

export type AdminInvoiceDto = AdminInvoiceSummaryDto & {
  period_start: string
  period_end: string
  usage_m3: string
  proof_cutoff_date: string
  tariff_label: string
  no_late_fee: boolean
  amount_allocated: string
  balance_brought_forward: string
  lines: Array<{
    id: string
    line_type: string
    description: string
    period_label: string | null
    quantity: string | null
    unit_rate: string | null
    amount_kes: string
  }>
}

type RunRow = {
  id: string
  billing_period: string
  status: BillingRunStatus
  initiated_by: string | null
  initiated_email: string | null
  approved_by: string | null
  approved_email: string | null
  dump_override_reason: string | null
  created_at: Date | string
  posted_at: Date | string | null
}

const ALLOWED: Record<BillingRunStatus, readonly BillingRunStatus[]> = {
  DRAFT: ['CALCULATING', 'CANCELLED'],
  CALCULATING: ['CALCULATED', 'FAILED', 'CANCELLED', 'CALCULATING'],
  CALCULATED: ['CALCULATING', 'APPROVED', 'CANCELLED'],
  APPROVED: ['POSTED', 'CANCELLED'],
  POSTED: ['DISPATCHED', 'POSTED'],
  DISPATCHED: [],
  FAILED: ['CALCULATING', 'CANCELLED'],
  CANCELLED: [],
}

function formatTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new BillingRunError('VALIDATION_FAILED', `Invalid timestamp: ${String(value)}`)
  }
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function toDateOnly(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10)
  return value.toISOString().slice(0, 10)
}

function assertTransition(from: BillingRunStatus, to: BillingRunStatus): void {
  if (!ALLOWED[from].includes(to)) {
    throw new BillingRunError(
      'INVALID_TRANSITION',
      `INVALID_TRANSITION: cannot move billing run from ${from} to ${to}`,
    )
  }
}

async function insertAudit(
  client: SqlClient,
  input: {
    staffId: string | null
    action: string
    entityType: string
    entityId: string
    reason?: string | null
    oldValues?: Record<string, unknown> | null
    newValues?: Record<string, unknown> | null
    requestId?: string | null
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (
       actor_kind, actor_staff_id, action, entity_type, entity_id, reason, old_values, new_values, request_id
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9
     )`,
    [
      input.staffId ? 'STAFF' : 'SYSTEM',
      input.staffId,
      input.action,
      input.entityType,
      input.entityId,
      input.reason ?? null,
      input.oldValues ? JSON.stringify(input.oldValues) : null,
      input.newValues ? JSON.stringify(input.newValues) : null,
      input.requestId ?? null,
    ],
  )
}

async function resolveStaff(
  client: SqlClient,
  email: string,
): Promise<{ id: string; email: string; role: string }> {
  const result = await client.query<{ id: string; email: string; role: string }>(
    `SELECT id, email, role FROM staff_users WHERE email = lower($1) AND active = true`,
    [email],
  )
  const row = result.rows[0]
  if (!row) {
    throw new BillingRunError('FORBIDDEN', `Active staff user not found for ${email}`)
  }
  return row
}

async function countActiveAdmins(client: SqlClient): Promise<number> {
  const result = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM staff_users WHERE role = 'ADMIN' AND active = true`,
  )
  return Number(result.rows[0]?.count ?? '0')
}

async function loadCounts(client: SqlClient, runId: string): Promise<BillingRunCounts> {
  const result = await client.query<{ status: string; count: string }>(
    `SELECT status, count(*)::text AS count
       FROM billing_run_items
      WHERE billing_run_id = $1
      GROUP BY status`,
    [runId],
  )
  const counts: BillingRunCounts = { ok: 0, skipped_needs_reading: 0, error: 0 }
  for (const row of result.rows) {
    const n = Number(row.count)
    if (row.status === 'OK') counts.ok = n
    else if (row.status === 'SKIPPED_NEEDS_READING') counts.skipped_needs_reading = n
    else if (row.status === 'ERROR') counts.error = n
  }
  return counts
}

async function loadRunRow(client: SqlClient, id: string): Promise<RunRow> {
  const result = await client.query<RunRow>(
    `SELECT br.id,
            br.billing_period,
            br.status,
            br.initiated_by,
            init.email AS initiated_email,
            br.approved_by,
            appr.email AS approved_email,
            br.dump_override_reason,
            br.created_at,
            br.posted_at
       FROM billing_runs br
       LEFT JOIN staff_users init ON init.id = br.initiated_by
       LEFT JOIN staff_users appr ON appr.id = br.approved_by
      WHERE br.id = $1`,
    [id],
  )
  const row = result.rows[0]
  if (!row) {
    throw new BillingRunError('NOT_FOUND', `Billing run ${id} not found`)
  }
  return row
}

function rowToDto(row: RunRow, counts: BillingRunCounts): BillingRunDto {
  return {
    id: row.id,
    billing_period: row.billing_period,
    status: row.status,
    initiated_by: row.initiated_email ?? (row.initiated_by ? row.initiated_by : 'cron'),
    approved_by: row.approved_email,
    created_at: formatTimestamp(row.created_at),
    posted_at: row.posted_at ? formatTimestamp(row.posted_at) : null,
    dump_override_reason: row.dump_override_reason,
    counts,
  }
}

export async function getBillingRun(client: SqlClient, id: string): Promise<BillingRunDto> {
  const row = await loadRunRow(client, id)
  const counts = await loadCounts(client, id)
  return rowToDto(row, counts)
}

export async function listBillingRuns(
  client: SqlClient,
  query: { limit?: number; cursor?: string } = {},
): Promise<{ items: BillingRunDto[]; next_cursor: string | null }> {
  const limit = query.limit ?? 50
  const cursor = query.cursor ? decodeCursor(query.cursor) : null
  const result = await client.query<RunRow>(
    `SELECT br.id,
            br.billing_period,
            br.status,
            br.initiated_by,
            init.email AS initiated_email,
            br.approved_by,
            appr.email AS approved_email,
            br.dump_override_reason,
            br.created_at,
            br.posted_at
       FROM billing_runs br
       LEFT JOIN staff_users init ON init.id = br.initiated_by
       LEFT JOIN staff_users appr ON appr.id = br.approved_by
      WHERE ($1::timestamptz IS NULL OR (br.created_at, br.id) < ($1::timestamptz, $2::uuid))
      ORDER BY br.created_at DESC, br.id DESC
      LIMIT $3`,
    [cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1],
  )
  const page = result.rows.slice(0, limit)
  const items: BillingRunDto[] = []
  for (const row of page) {
    items.push(rowToDto(row, await loadCounts(client, row.id)))
  }
  const last = page[page.length - 1]
  return {
    items,
    next_cursor:
      result.rows.length > limit && last
        ? encodeCursor(formatTimestamp(last.created_at), last.id)
        : null,
  }
}

export async function listBillingRunItems(
  client: SqlClient,
  runId: string,
  query: { limit?: number; cursor?: string; status?: BillingRunItemStatus } = {},
): Promise<{ items: BillingRunItemDto[]; next_cursor: string | null }> {
  await loadRunRow(client, runId)
  const limit = query.limit ?? 50
  const cursor = query.cursor ? decodeIdCursor(query.cursor) : null
  const result = await client.query<{
    account_id: string
    account_number: string
    status: BillingRunItemStatus
    message: string | null
    invoice_id: string | null
    id: string
  }>(
    `SELECT bri.id,
            bri.account_id,
            a.account_number,
            bri.status,
            bri.message,
            inv.id AS invoice_id
       FROM billing_run_items bri
       JOIN accounts a ON a.id = bri.account_id
       LEFT JOIN LATERAL (
         SELECT i.id
           FROM invoices i
          WHERE i.billing_run_id = bri.billing_run_id
            AND i.account_id = bri.account_id
            AND i.status <> 'CANCELLED'
          ORDER BY i.created_at DESC
          LIMIT 1
       ) inv ON true
      WHERE bri.billing_run_id = $1
        AND ($2::text IS NULL OR bri.status = $2)
        AND ($3::uuid IS NULL OR bri.id > $3::uuid)
      ORDER BY bri.id ASC
      LIMIT $4`,
    [runId, query.status ?? null, cursor, limit + 1],
  )
  const page = result.rows.slice(0, limit)
  const last = page[page.length - 1]
  return {
    items: page.map((row) => ({
      account_id: row.account_id,
      account_number: row.account_number,
      status: row.status,
      message: row.message,
      invoice_id: row.invoice_id,
    })),
    next_cursor: result.rows.length > limit && last ? last.id : null,
  }
}

export async function createBillingRun(
  client: SqlClient,
  input: {
    billingPeriod: string
    actorStaffId: string | null
    actorEmail: string
    requestId?: string | null
  },
): Promise<BillingRunDto> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.billingPeriod)) {
    throw new BillingRunError(
      'VALIDATION_FAILED',
      `billing_period must be YYYY-MM, got '${input.billingPeriod}'`,
    )
  }

  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO billing_runs (billing_period, status, initiated_by)
       VALUES ($1, 'DRAFT', $2)
       RETURNING id`,
      [input.billingPeriod, input.actorStaffId],
    )
    const id = inserted.rows[0]!.id
    await insertAudit(client, {
      staffId: input.actorStaffId,
      action: 'billing_run.create',
      entityType: 'billing_run',
      entityId: id,
      newValues: { billing_period: input.billingPeriod, status: 'DRAFT', by: input.actorEmail },
      requestId: input.requestId,
    })
    return getBillingRun(client, id)
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new BillingRunError(
        'RUN_EXISTS',
        `RUN_EXISTS: a non-cancelled billing run already exists for ${input.billingPeriod}`,
        { cause: error },
      )
    }
    throw error
  }
}

export async function cancelBillingRun(
  client: SqlClient,
  input: { runId: string; reason: string; actorEmail: string; requestId?: string | null },
): Promise<BillingRunDto> {
  const staff = await resolveStaff(client, input.actorEmail)
  const row = await loadRunRow(client, input.runId)
  assertTransition(row.status, 'CANCELLED')

  await client.query(
    `UPDATE billing_runs SET status = 'CANCELLED', updated_at = now() WHERE id = $1`,
    [input.runId],
  )
  await insertAudit(client, {
    staffId: staff.id,
    action: 'billing_run.cancel',
    entityType: 'billing_run',
    entityId: input.runId,
    reason: input.reason,
    oldValues: { status: row.status },
    newValues: { status: 'CANCELLED' },
    requestId: input.requestId,
  })
  return getBillingRun(client, input.runId)
}

export async function approveBillingRun(
  client: SqlClient,
  input: { runId: string; actorEmail: string; requestId?: string | null },
): Promise<BillingRunDto> {
  const staff = await resolveStaff(client, input.actorEmail)
  const row = await loadRunRow(client, input.runId)
  assertTransition(row.status, 'APPROVED')

  const adminCount = await countActiveAdmins(client)
  if (adminCount > 1 && row.initiated_by && row.initiated_by === staff.id) {
    throw new BillingRunError(
      'SAME_APPROVER',
      'SAME_APPROVER: when more than one admin exists, a different admin must approve',
    )
  }

  await client.query(
    `UPDATE billing_runs
        SET status = 'APPROVED', approved_by = $2, updated_at = now()
      WHERE id = $1`,
    [input.runId, staff.id],
  )
  await insertAudit(client, {
    staffId: staff.id,
    action: 'billing_run.approve',
    entityType: 'billing_run',
    entityId: input.runId,
    oldValues: { status: row.status },
    newValues: { status: 'APPROVED', approved_by: staff.email },
    requestId: input.requestId,
  })
  return getBillingRun(client, input.runId)
}

type AccountBillContext = {
  accountId: string
  accountNumber: string
  tariffCategory: string
  openingBalanceDate: string | null
  meterId: string | null
  dialDigits: number | null
}

async function listActiveAccounts(client: SqlClient): Promise<AccountBillContext[]> {
  const result = await client.query<{
    account_id: string
    account_number: string
    tariff_category: string
    opening_balance_date: Date | string | null
    meter_id: string | null
    dial_digits: number | null
  }>(
    `SELECT a.id AS account_id,
            a.account_number,
            a.tariff_category,
            a.opening_balance_date,
            m.id AS meter_id,
            m.dial_digits
       FROM accounts a
       LEFT JOIN meter_assignments ma ON ma.account_id = a.id AND ma.to_date IS NULL
       LEFT JOIN meters m ON m.id = ma.meter_id
      WHERE a.status = 'ACTIVE'
      ORDER BY a.id`,
  )
  return result.rows.map((row) => ({
    accountId: row.account_id,
    accountNumber: row.account_number,
    tariffCategory: row.tariff_category,
    openingBalanceDate: row.opening_balance_date ? toDateOnly(row.opening_balance_date) : null,
    meterId: row.meter_id,
    dialDigits: row.dial_digits === null ? null : Number(row.dial_digits),
  }))
}

async function loadPublishedTariff(
  client: SqlClient,
  category: string,
  onDate: string,
): Promise<{ id: string; name: string; source: string; input: TariffInput }> {
  const tariff = await client.query<{
    id: string
    name: string
    source: string
    fixed_charge_kes: string
  }>(
    `SELECT id, name, source, fixed_charge_kes::text AS fixed_charge_kes
       FROM tariffs
      WHERE customer_category = $1
        AND status = 'PUBLISHED'
        AND effective_date <= $2::date
        AND (expiry_date IS NULL OR expiry_date >= $2::date)
      ORDER BY effective_date DESC, version DESC
      LIMIT 1`,
    [category, onDate],
  )
  const row = tariff.rows[0]
  if (!row) {
    throw new BillingRunError(
      'VALIDATION_FAILED',
      `No published tariff for ${category} on ${onDate}`,
    )
  }
  const slabs = await client.query<{
    slab_no: number
    upper_m3: string | null
    rate_per_m3: string
  }>(
    `SELECT slab_no, upper_m3::text AS upper_m3, rate_per_m3::text AS rate_per_m3
       FROM tariff_slabs
      WHERE tariff_id = $1
      ORDER BY slab_no`,
    [row.id],
  )
  return {
    id: row.id,
    name: row.name,
    source: row.source,
    input: {
      fixedChargeKes: normalizeMoney(row.fixed_charge_kes),
      slabs: slabs.rows.map((slab) => ({
        slabNo: Number(slab.slab_no),
        upperM3: slab.upper_m3,
        ratePerM3: normalizeMoney(slab.rate_per_m3),
      })),
    },
  }
}

async function loadBillingSettings(
  client: SqlClient,
  onDate: string,
): Promise<{ dueDay: number; proofDaysBeforeDue: number; vatEnabled: boolean; vatRate: string | null }> {
  const result = await client.query<{
    due_day: number
    proof_days_before_due: number
    vat_enabled: boolean
    vat_rate: string | null
  }>(
    `SELECT due_day, proof_days_before_due, vat_enabled, vat_rate::text AS vat_rate
       FROM billing_settings
      WHERE effective_from <= $1::date
      ORDER BY effective_from DESC
      LIMIT 1`,
    [onDate],
  )
  const row = result.rows[0]
  if (!row) {
    return { dueDay: 15, proofDaysBeforeDue: 3, vatEnabled: false, vatRate: null }
  }
  return {
    dueDay: Number(row.due_day),
    proofDaysBeforeDue: Number(row.proof_days_before_due),
    vatEnabled: row.vat_enabled,
    vatRate: row.vat_rate,
  }
}

type ReadingLite = {
  id: string
  meterId: string
  readingValue: string | null
  roundDate: string
  readingDate: string
  consumptionM3: string | null
  exceptionCode: string
}

async function loadApprovedReadingForPeriod(
  client: SqlClient,
  meterId: string,
  roundDate: string,
): Promise<ReadingLite | null> {
  const result = await client.query<{
    id: string
    meter_id: string
    reading_value: string | null
    round_date: Date | string
    reading_date: Date | string
    consumption_m3: string | null
    exception_code: string
  }>(
    `SELECT id, meter_id, reading_value::text AS reading_value,
            round_date, reading_date, consumption_m3::text AS consumption_m3, exception_code
       FROM meter_readings
      WHERE meter_id = $1
        AND round_date = $2::date
        AND status = 'APPROVED'
        AND exception_code NOT IN ('NO_ACCESS', 'METER_FAULTY')
      ORDER BY received_at_server DESC
      LIMIT 1`,
    [meterId, roundDate],
  )
  const row = result.rows[0]
  if (!row) return null
  return {
    id: row.id,
    meterId: row.meter_id,
    readingValue: row.reading_value,
    roundDate: toDateOnly(row.round_date),
    readingDate: toDateOnly(row.reading_date),
    consumptionM3: row.consumption_m3,
    exceptionCode: row.exception_code,
  }
}

async function loadPreviousApprovedReading(
  client: SqlClient,
  meterId: string,
  beforeRoundDate: string,
): Promise<ReadingLite | null> {
  const result = await client.query<{
    id: string
    meter_id: string
    reading_value: string | null
    round_date: Date | string
    reading_date: Date | string
    consumption_m3: string | null
    exception_code: string
  }>(
    `SELECT id, meter_id, reading_value::text AS reading_value,
            round_date, reading_date, consumption_m3::text AS consumption_m3, exception_code
       FROM meter_readings
      WHERE meter_id = $1
        AND round_date < $2::date
        AND status = 'APPROVED'
        AND reading_value IS NOT NULL
      ORDER BY round_date DESC, received_at_server DESC
      LIMIT 1`,
    [meterId, beforeRoundDate],
  )
  const row = result.rows[0]
  if (!row) return null
  return {
    id: row.id,
    meterId: row.meter_id,
    readingValue: row.reading_value,
    roundDate: toDateOnly(row.round_date),
    readingDate: toDateOnly(row.reading_date),
    consumptionM3: row.consumption_m3,
    exceptionCode: row.exception_code,
  }
}

async function loadSwapInInterval(
  client: SqlClient,
  accountId: string,
  fromExclusive: string,
  toInclusive: string,
): Promise<{
  id: string
  oldMeterId: string
  newMeterId: string
  oldFinal: string
  newInitial: string
  swapDate: string
} | null> {
  const result = await client.query<{
    id: string
    old_meter_id: string
    new_meter_id: string
    old_final_reading_m3: string
    new_initial_reading_m3: string
    swap_date: Date | string
  }>(
    `SELECT id, old_meter_id, new_meter_id,
            old_final_reading_m3::text AS old_final_reading_m3,
            new_initial_reading_m3::text AS new_initial_reading_m3,
            swap_date
       FROM meter_swaps
      WHERE account_id = $1
        AND swap_date > $2::date
        AND swap_date <= $3::date
      ORDER BY swap_date DESC
      LIMIT 1`,
    [accountId, fromExclusive, toInclusive],
  )
  const row = result.rows[0]
  if (!row) return null
  return {
    id: row.id,
    oldMeterId: row.old_meter_id,
    newMeterId: row.new_meter_id,
    oldFinal: row.old_final_reading_m3,
    newInitial: row.new_initial_reading_m3,
    swapDate: toDateOnly(row.swap_date),
  }
}

function computeUsageM3(input: {
  current: ReadingLite
  previous: ReadingLite | null
  dialDigits: number
  swap: { oldFinal: string; newInitial: string } | null
  meterInitialReading: string | null
}): string {
  if (input.current.readingValue === null) {
    throw new BillingRunError('VALIDATION_FAILED', 'Current reading has no value')
  }

  if (input.swap) {
    // Spec §8.1: (old final − previous on old) + (current − new initial)
    const previousOnOld = input.previous?.readingValue
    if (previousOnOld === null || previousOnOld === undefined) {
      throw new BillingRunError('VALIDATION_FAILED', 'Swap period needs a previous reading on the old meter')
    }
    const oldPart = parseVolumeM3(input.swap.oldFinal) - parseVolumeM3(previousOnOld)
    const newPart = parseVolumeM3(input.current.readingValue) - parseVolumeM3(input.swap.newInitial)
    if (oldPart < 0n || newPart < 0n) {
      throw new BillingRunError('VALIDATION_FAILED', 'Negative consumption across meter swap')
    }
    return formatVolumeM3(oldPart + newPart)
  }

  const previousValue =
    input.previous?.readingValue ??
    input.meterInitialReading ??
    null
  const recomputed = recomputeConsumption({
    readingValue: input.current.readingValue,
    previousValue,
    dialDigits: input.dialDigits,
    fieldException: 'NONE',
  })
  if (recomputed.consumptionM3 === null) {
    throw new BillingRunError(
      'VALIDATION_FAILED',
      `Cannot bill reading with exception ${recomputed.exceptionCode}`,
    )
  }
  return recomputed.consumptionM3
}

function dueAndProofDates(
  billingPeriod: string,
  dueDay: number,
  proofDaysBeforeDue: number,
): { dueDate: string; proofCutoff: string; billMonth: string } {
  const [y, m] = billingPeriod.split('-').map(Number) as [number, number]
  const billYear = m === 12 ? y + 1 : y
  const billMonthNum = m === 12 ? 1 : m + 1
  const billMonth = `${String(billYear).padStart(4, '0')}-${String(billMonthNum).padStart(2, '0')}`
  const dueDate = `${billMonth}-${String(dueDay).padStart(2, '0')}`
  const due = new Date(`${dueDate}T00:00:00Z`)
  due.setUTCDate(due.getUTCDate() - proofDaysBeforeDue)
  const proofCutoff = due.toISOString().slice(0, 10)
  return { dueDate, proofCutoff, billMonth }
}

function invoiceNumberFor(period: string, accountNumber: string, runId: string): string {
  // Include a run fragment so a CANCELLED prior run does not block UNIQUE(invoice_number).
  return `INV-${period}-${accountNumber}-${runId.replace(/-/g, '').slice(0, 8).toUpperCase()}`
}

function toLedgerMoneyDisplay(amount: string): string {
  if (/^-?(0|[1-9][0-9]*)\.[0-9]{2}$/.test(amount)) return amount
  if (/^-?(0|[1-9][0-9]*)$/.test(amount)) return `${amount}.00`
  // Preserve 3+ decimal water/rounding lines for admin detail (DB NUMERIC(14,3)).
  const match = /^(-?)(0|[1-9][0-9]*)\.(\d+)$/.exec(amount)
  if (!match) return amount
  const frac = match[3]!.padEnd(2, '0')
  if (frac.length === 2) return `${match[1]}${match[2]}.${frac}`
  return amount
}

function normalizeMoney(value: string): string {
  if (!value.includes('.')) return `${value}.00`
  return value
}

async function upsertRunItem(
  client: SqlClient,
  runId: string,
  accountId: string,
  status: BillingRunItemStatus,
  message: string | null,
): Promise<void> {
  await client.query(
    `INSERT INTO billing_run_items (billing_run_id, account_id, status, message)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (billing_run_id, account_id) DO UPDATE
       SET status = EXCLUDED.status,
           message = EXCLUDED.message,
           updated_at = now()`,
    [runId, accountId, status, message],
  )
}

async function calculateOneAccount(
  client: SqlClient,
  input: {
    runId: string
    billingPeriod: string
    roundDate: string
    account: AccountBillContext
    actorStaffId: string
  },
): Promise<BillingRunItemStatus> {
  // Idempotent: a non-cancelled invoice for this run/account means calculate already landed.
  const existingInvoice = await client.query<{ id: string; status: string }>(
    `SELECT id, status FROM invoices
      WHERE billing_run_id = $1
        AND account_id = $2
        AND status IN ('DRAFT', 'POSTED')
      LIMIT 1`,
    [input.runId, input.account.accountId],
  )
  if (existingInvoice.rows[0]) {
    await upsertRunItem(client, input.runId, input.account.accountId, 'OK', null)
    return 'OK'
  }

  if (!input.account.meterId || input.account.dialDigits === null) {
    await upsertRunItem(
      client,
      input.runId,
      input.account.accountId,
      'ERROR',
      'No open meter assignment on active account',
    )
    return 'ERROR'
  }

  const current = await loadApprovedReadingForPeriod(
    client,
    input.account.meterId,
    input.roundDate,
  )
  if (!current) {
    await upsertRunItem(
      client,
      input.runId,
      input.account.accountId,
      'SKIPPED_NEEDS_READING',
      `No approved reading for round ${input.roundDate}`,
    )
    return 'SKIPPED_NEEDS_READING'
  }

  try {
    const previous = await loadPreviousApprovedReading(
      client,
      input.account.meterId,
      input.roundDate,
    )
    const periodStartBound = previous?.roundDate ?? input.account.openingBalanceDate ?? current.roundDate
    const swap = await loadSwapInInterval(
      client,
      input.account.accountId,
      periodStartBound,
      current.roundDate,
    )

    let meterInitial: string | null = null
    if (!previous) {
      const meter = await client.query<{ initial_reading_m3: string }>(
        `SELECT initial_reading_m3::text AS initial_reading_m3 FROM meters WHERE id = $1`,
        [input.account.meterId],
      )
      meterInitial = meter.rows[0]?.initial_reading_m3 ?? null
    }

    const usageM3 = computeUsageM3({
      current,
      previous,
      dialDigits: input.account.dialDigits,
      swap: swap ? { oldFinal: swap.oldFinal, newInitial: swap.newInitial } : null,
      meterInitialReading: meterInitial,
    })

    const periodStart: PeriodStart = previous
      ? { kind: 'PREVIOUS_READING', roundDate: previous.roundDate }
      : {
          kind: 'OPENING',
          openingBalanceDate: input.account.openingBalanceDate ?? current.roundDate,
        }

    const tariff = await loadPublishedTariff(
      client,
      input.account.tariffCategory,
      current.roundDate,
    )
    const settings = await loadBillingSettings(client, current.roundDate)
    const priced = calculateCatchUpInvoice(tariff.input, {
      consumptionM3: usageM3,
      periodStart,
      currentRoundDate: current.roundDate,
    })

    // VAT off at launch; sewerage stays 0 via tariff.sewerage_percent (not applied here).
    if (settings.vatEnabled) {
      // Configurable hook: Phase 1 keeps vat_enabled false; no VAT line yet.
    }

    const dates = dueAndProofDates(
      input.billingPeriod,
      settings.dueDay,
      settings.proofDaysBeforeDue,
    )
    const periodStartDate =
      periodStart.kind === 'OPENING' ? periodStart.openingBalanceDate : periodStart.roundDate
    const number = invoiceNumberFor(input.billingPeriod, input.account.accountNumber, input.runId)

    const invoice = await client.query<{ id: string }>(
      `INSERT INTO invoices (
         invoice_number, account_id, billing_run_id, billing_period,
         period_start, period_end, tariff_id, prev_reading_id, curr_reading_id,
         meter_swap_id, usage_m3, total_amount_kes, due_date, proof_cutoff_date, status
       ) VALUES (
         $1, $2, $3, $4,
         $5::date, $6::date, $7, $8, $9,
         $10, $11::numeric, $12::numeric, $13::date, $14::date, 'DRAFT'
       )
       RETURNING id`,
      [
        number,
        input.account.accountId,
        input.runId,
        input.billingPeriod,
        periodStartDate,
        current.roundDate,
        tariff.id,
        previous?.id ?? null,
        current.id,
        swap?.id ?? null,
        usageM3,
        priced.totalKes,
        dates.dueDate,
        dates.proofCutoff,
      ],
    )
    const invoiceId = invoice.rows[0]!.id

    for (const line of priced.lines) {
      await client.query(
        `INSERT INTO invoice_lines (
           invoice_id, line_type, description, quantity, unit_rate, amount_kes
         ) VALUES ($1, $2, $3, $4::numeric, $5::numeric, $6::numeric)`,
        [
          invoiceId,
          line.lineType,
          line.description,
          line.quantityM3,
          line.unitRateKes,
          line.amountKes,
        ],
      )
    }

    await upsertRunItem(client, input.runId, input.account.accountId, 'OK', null)
    return 'OK'
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await upsertRunItem(client, input.runId, input.account.accountId, 'ERROR', message.slice(0, 500))
    return 'ERROR'
  }
}

/**
 * Calculate (or re-calculate) a run. Each account runs in its own short transaction.
 * Idempotent: existing OK+DRAFT invoices are left alone; skipped/error/missing are retried.
 */
export async function calculateBillingRun(
  client: SqlClient,
  input: { runId: string; actorEmail: string; requestId?: string | null },
): Promise<BillingRunDto> {
  const staff = await resolveStaff(client, input.actorEmail)
  const row = await loadRunRow(client, input.runId)

  if (row.status === 'DRAFT' || row.status === 'CALCULATED' || row.status === 'FAILED') {
    assertTransition(row.status, 'CALCULATING')
  } else if (row.status === 'CALCULATING') {
    // Idempotent re-entry.
  } else {
    throw new BillingRunError(
      'INVALID_TRANSITION',
      `INVALID_TRANSITION: cannot calculate from ${row.status}`,
    )
  }

  await client.query(
    `UPDATE billing_runs
        SET status = 'CALCULATING',
            initiated_by = COALESCE(initiated_by, $2),
            updated_at = now()
      WHERE id = $1`,
    [input.runId, staff.id],
  )
  // Always record the calculator as initiator for the multi-admin approve rule.
  await client.query(
    `UPDATE billing_runs SET initiated_by = $2, updated_at = now() WHERE id = $1`,
    [input.runId, staff.id],
  )

  const roundDate = periodRoundDate(row.billing_period)
  const accounts = await listActiveAccounts(client)

  for (const account of accounts) {
    await client.query('BEGIN')
    try {
      await calculateOneAccount(client, {
        runId: input.runId,
        billingPeriod: row.billing_period,
        roundDate,
        account,
        actorStaffId: staff.id,
      })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      await client.query('BEGIN')
      try {
        await upsertRunItem(
          client,
          input.runId,
          account.accountId,
          'ERROR',
          error instanceof Error ? error.message.slice(0, 500) : 'calculate failed',
        )
        await client.query('COMMIT')
      } catch {
        await client.query('ROLLBACK')
      }
    }
  }

  // SKIPPED_NEEDS_READING is not a failure; only ERROR items mark the run FAILED.
  const counts = await loadCounts(client, input.runId)
  const finalStatus: BillingRunStatus = counts.error > 0 ? 'FAILED' : 'CALCULATED'

  await client.query(
    `UPDATE billing_runs SET status = $2, updated_at = now() WHERE id = $1`,
    [input.runId, finalStatus],
  )
  await insertAudit(client, {
    staffId: staff.id,
    action: 'billing_run.calculate',
    entityType: 'billing_run',
    entityId: input.runId,
    newValues: { status: finalStatus, counts },
    requestId: input.requestId,
  })
  return getBillingRun(client, input.runId)
}

async function postOneAccount(
  client: SqlClient,
  input: {
    runId: string
    billingPeriod: string
    accountId: string
    actorStaffId: string
    postedAt: Date
  },
): Promise<'posted' | 'skipped'> {
  const invoice = await client.query<{ id: string; total_amount_kes: string; status: string }>(
    `SELECT id, total_amount_kes::text AS total_amount_kes, status
       FROM invoices
      WHERE billing_run_id = $1
        AND account_id = $2
        AND status IN ('DRAFT', 'POSTED')
      ORDER BY CASE WHEN status = 'DRAFT' THEN 0 ELSE 1 END
      LIMIT 1
      FOR UPDATE`,
    [input.runId, input.accountId],
  )
  const row = invoice.rows[0]
  if (!row) return 'skipped'
  if (row.status === 'POSTED') return 'skipped'

  await lockAccount(client, input.accountId)

  await client.query(
    `UPDATE invoices
        SET status = 'POSTED', posted_at = $2::timestamptz, updated_at = now()
      WHERE id = $1 AND status = 'DRAFT'`,
    [row.id, input.postedAt.toISOString()],
  )

  await postLedgerEntry(client, {
    accountId: input.accountId,
    entryType: 'INVOICE',
    amountKes: wholeShillingsToLedgerMoney(row.total_amount_kes.includes('.')
      ? row.total_amount_kes.split('.')[0]!
      : row.total_amount_kes),
    referenceType: 'INVOICE',
    referenceId: row.id,
    postedAt: input.postedAt,
    createdBy: input.actorStaffId,
  })

  await allocateAccount(client, input.accountId)

  // Bill-ready SMS outbox (INV-15 uniqueness). R2/SMS never called here.
  await client.query(
    `INSERT INTO notifications (account_id, period, kind, channel, status)
     VALUES ($1, $2, 'BILL', 'SMS', 'PENDING')
     ON CONFLICT (account_id, period, kind, channel)
       WHERE kind IN ('BILL', 'REMINDER_12', 'REMINDER_15')
     DO NOTHING`,
    [input.accountId, input.billingPeriod],
  )

  return 'posted'
}

/**
 * Post an APPROVED run. Dump-gate unless override_reason is provided and audited.
 * Each OK account is posted in its own transaction (ledger + FIFO allocate + BILL outbox).
 * Idempotent: already-POSTED invoices are skipped.
 */
export async function postBillingRun(
  client: SqlClient,
  input: {
    runId: string
    actorEmail: string
    dumpOverrideReason?: string | null
    objects: R2Bucket
    now?: Date
    requestId?: string | null
  },
): Promise<BillingRunDto> {
  const staff = await resolveStaff(client, input.actorEmail)
  const row = await loadRunRow(client, input.runId)
  const now = input.now ?? new Date()

  if (row.status !== 'APPROVED' && row.status !== 'POSTED') {
    throw new BillingRunError(
      'INVALID_TRANSITION',
      `INVALID_TRANSITION: cannot post from ${row.status}`,
    )
  }

  const override = input.dumpOverrideReason?.trim() ?? ''
  if (row.status === 'APPROVED') {
    const gate = await checkDumpGate(input.objects, now)
    if (!gate.ok) {
      if (!override) {
        throw new BillingRunError('DUMP_GATE_BLOCKED', `DUMP_GATE_BLOCKED: ${gate.reason}`)
      }
      await client.query(
        `UPDATE billing_runs
            SET dump_override_reason = $2,
                dump_override_by = $3,
                updated_at = now()
          WHERE id = $1`,
        [input.runId, override, staff.id],
      )
      await insertAudit(client, {
        staffId: staff.id,
        action: 'billing_run.dump_override',
        entityType: 'billing_run',
        entityId: input.runId,
        reason: override,
        newValues: { dump_override_reason: override },
        requestId: input.requestId,
      })
    }
  }

  const items = await client.query<{ account_id: string }>(
    `SELECT account_id FROM billing_run_items
      WHERE billing_run_id = $1 AND status = 'OK'
      ORDER BY account_id`,
    [input.runId],
  )

  for (const item of items.rows) {
    await client.query('BEGIN')
    try {
      await postOneAccount(client, {
        runId: input.runId,
        billingPeriod: row.billing_period,
        accountId: item.account_id,
        actorStaffId: staff.id,
        postedAt: now,
      })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    }
  }

  if (row.status === 'APPROVED') {
    assertTransition('APPROVED', 'POSTED')
    await client.query(
      `UPDATE billing_runs
          SET status = 'POSTED', posted_at = $2::timestamptz, updated_at = now()
        WHERE id = $1`,
      [input.runId, now.toISOString()],
    )
    await insertAudit(client, {
      staffId: staff.id,
      action: 'billing_run.post',
      entityType: 'billing_run',
      entityId: input.runId,
      oldValues: { status: 'APPROVED' },
      newValues: { status: 'POSTED' },
      requestId: input.requestId,
    })
  }

  return getBillingRun(client, input.runId)
}

export async function listAdminInvoices(
  client: SqlClient,
  query: {
    limit?: number
    cursor?: string
    billingPeriod?: string
    accountId?: string
  } = {},
): Promise<{ items: AdminInvoiceSummaryDto[]; next_cursor: string | null }> {
  const limit = query.limit ?? 50
  const cursor = query.cursor ? decodeIdCursor(query.cursor) : null
  const result = await client.query<{
    id: string
    invoice_number: string
    account_id: string
    account_number: string
    billing_period: string
    total_amount_kes: string
    due_date: Date | string
    status: 'DRAFT' | 'POSTED' | 'CANCELLED'
    posted_at: Date | string | null
    pdf_r2_key: string | null
  }>(
    `SELECT i.id, i.invoice_number, i.account_id, a.account_number, i.billing_period,
            i.total_amount_kes::text AS total_amount_kes, i.due_date, i.status,
            i.posted_at, i.pdf_r2_key
       FROM invoices i
       JOIN accounts a ON a.id = i.account_id
      WHERE ($1::text IS NULL OR i.billing_period = $1)
        AND ($2::uuid IS NULL OR i.account_id = $2)
        AND ($3::uuid IS NULL OR i.id > $3::uuid)
      ORDER BY i.id ASC
      LIMIT $4`,
    [query.billingPeriod ?? null, query.accountId ?? null, cursor, limit + 1],
  )
  const page = result.rows.slice(0, limit)
  const items: AdminInvoiceSummaryDto[] = []
  for (const row of page) {
    let paymentStatus: 'UNPAID' | 'PARTIAL' | 'PAID' = 'UNPAID'
    if (row.status === 'POSTED') {
      paymentStatus = (await invoicePaymentStatus(client, row.id)).status
    }
    items.push({
      id: row.id,
      invoice_number: row.invoice_number,
      account_id: row.account_id,
      account_number: row.account_number,
      billing_period: row.billing_period,
      total_amount_kes: row.total_amount_kes.split('.')[0] ?? row.total_amount_kes,
      due_date: toDateOnly(row.due_date),
      status: row.status,
      payment_status: paymentStatus,
      posted_at: row.posted_at ? formatTimestamp(row.posted_at) : null,
      pdf_available: row.pdf_r2_key !== null,
    })
  }
  const last = page[page.length - 1]
  return {
    items,
    next_cursor: result.rows.length > limit && last ? last.id : null,
  }
}

export async function getAdminInvoice(client: SqlClient, id: string): Promise<AdminInvoiceDto> {
  const result = await client.query<{
    id: string
    invoice_number: string
    account_id: string
    account_number: string
    billing_period: string
    total_amount_kes: string
    due_date: Date | string
    status: 'DRAFT' | 'POSTED' | 'CANCELLED'
    posted_at: Date | string | null
    pdf_r2_key: string | null
    period_start: Date | string
    period_end: Date | string
    usage_m3: string | null
    proof_cutoff_date: Date | string
    no_late_fee: boolean
    tariff_name: string
    tariff_source: string
  }>(
    `SELECT i.id, i.invoice_number, i.account_id, a.account_number, i.billing_period,
            i.total_amount_kes::text AS total_amount_kes, i.due_date, i.status, i.posted_at,
            i.pdf_r2_key, i.period_start, i.period_end, i.usage_m3::text AS usage_m3,
            i.proof_cutoff_date, i.no_late_fee, t.name AS tariff_name, t.source AS tariff_source
       FROM invoices i
       JOIN accounts a ON a.id = i.account_id
       JOIN tariffs t ON t.id = i.tariff_id
      WHERE i.id = $1`,
    [id],
  )
  const row = result.rows[0]
  if (!row) {
    throw new BillingRunError('NOT_FOUND', `Invoice ${id} not found`)
  }

  const lines = await client.query<{
    id: string
    line_type: string
    description: string | null
    quantity: string | null
    unit_rate: string | null
    amount_kes: string
  }>(
    `SELECT id, line_type, description, quantity::text AS quantity,
            unit_rate::text AS unit_rate, amount_kes::text AS amount_kes
       FROM invoice_lines
      WHERE invoice_id = $1
      ORDER BY created_at, id`,
    [id],
  )

  let paymentStatus: 'UNPAID' | 'PARTIAL' | 'PAID' = 'UNPAID'
  let amountAllocated = '0.00'
  if (row.status === 'POSTED') {
    const pay = await invoicePaymentStatus(client, id)
    paymentStatus = pay.status
    amountAllocated = pay.netAllocatedKes
  }

  const balance = await client.query<{ balance: string }>(
    `SELECT coalesce(sum(amount_kes), 0)::text AS balance
       FROM ledger_entries WHERE account_id = $1`,
    [row.account_id],
  )

  return {
    id: row.id,
    invoice_number: row.invoice_number,
    account_id: row.account_id,
    account_number: row.account_number,
    billing_period: row.billing_period,
    total_amount_kes: row.total_amount_kes.split('.')[0] ?? row.total_amount_kes,
    due_date: toDateOnly(row.due_date),
    status: row.status,
    payment_status: paymentStatus,
    posted_at: row.posted_at ? formatTimestamp(row.posted_at) : null,
    pdf_available: row.pdf_r2_key !== null,
    period_start: toDateOnly(row.period_start),
    period_end: toDateOnly(row.period_end),
    usage_m3: row.usage_m3 ?? '0.000',
    proof_cutoff_date: toDateOnly(row.proof_cutoff_date),
    tariff_label: `Tariff: ${row.tariff_source} (${row.tariff_name})`,
    no_late_fee: row.no_late_fee,
    amount_allocated: amountAllocated,
    balance_brought_forward: toLedgerMoneyDisplay(balance.rows[0]?.balance ?? '0'),
    lines: lines.rows.map((line) => ({
      id: line.id,
      line_type: line.line_type,
      description: line.description ?? line.line_type,
      period_label:
        line.line_type === 'WATER' && line.description
          ? line.description.replace(/^Water\s+/i, '') || null
          : null,
      quantity: line.quantity,
      unit_rate: line.unit_rate ? toLedgerMoneyDisplay(normalizeMoney(line.unit_rate)) : null,
      amount_kes: toLedgerMoneyDisplay(line.amount_kes),
    })),
  }
}

function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt, id }), 'utf8').toString('base64url')
}

function decodeCursor(cursor: string): { createdAt: string; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      createdAt?: string
      id?: string
    }
    if (!parsed.createdAt || !parsed.id) {
      throw new Error('bad cursor')
    }
    return { createdAt: parsed.createdAt, id: parsed.id }
  } catch {
    throw new BillingRunError('VALIDATION_FAILED', 'Invalid pagination cursor')
  }
}

function decodeIdCursor(cursor: string): string {
  if (!/^[0-9a-f-]{36}$/i.test(cursor)) {
    throw new BillingRunError('VALIDATION_FAILED', 'Invalid pagination cursor')
  }
  return cursor
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === '23505',
  )
}

/** Run work inside BEGIN/COMMIT with ROLLBACK on error. */
export async function withBillingTransaction<T>(
  client: SqlClient,
  work: () => Promise<T>,
): Promise<T> {
  await client.query('BEGIN')
  try {
    const result = await work()
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}
