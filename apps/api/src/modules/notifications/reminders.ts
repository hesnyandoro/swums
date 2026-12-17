/**
 * Scheduled payment reminders on the 12th and 15th (B2.07 / INV-15).
 *
 * Mid-morning EAT cron (via AsOfClock) enqueues REMINDER_12 / REMINDER_15 SMS
 * rows into the B2.02 notifications outbox for ACTIVE accounts with an unpaid
 * POSTED invoice for the billing period. Idempotent on
 * UNIQUE(account_id, period, kind, channel). Never sends inline; never uses
 * ctx.waitUntil — insert PENDING then enqueue SMS_OUTBOX.
 */

import type { Clock } from '../../clock'
import { formatLedgerMoney, parseLedgerMoney } from '../ledger/money'
import type { SqlClient } from '../ledger/types'
import { isCanonicalKenyaMsisdn } from '../payments/phone'
import { buildSmsOutboxMessage, type SmsOutboxMessage } from './queue'
import { renderSmsBody } from './templates'

export type ReminderKind = 'REMINDER_12' | 'REMINDER_15'

export const REMINDER_DAY_12 = 12
export const REMINDER_DAY_15 = 15

export type ReminderJobInput = {
  kind: ReminderKind
  /** Invoice billing_period (YYYY-MM). */
  period: string
}

export type ReminderJobSummary = {
  kind: ReminderKind
  period: string
  candidates: number
  enqueued: number
  skippedPaid: number
  skippedInactive: number
  skippedNoPhone: number
  skippedExisting: number
  skippedConflict: number
  failed: number
}

export type ReminderJobDeps = {
  clock: Clock
  /** Minimal queue surface so tests can pass `{ send: vi.fn() }`. */
  queue: { send: (body: SmsOutboxMessage) => Promise<unknown> }
  /** Optional Paybill shortcode for SMS copy (never a secret). */
  paybill?: string | null
  /** Override enqueue for tests. */
  enqueue?: (notificationId: string) => Promise<void>
}

type EligibleRow = {
  invoice_id: string
  account_id: string
  account_number: string
  account_status: string
  customer_status: string
  phone: string | null
  billing_period: string
  due_date: string
  total_amount_kes: string
  net_allocated_kes: string
  unpaid_kes: string
}

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/

/** Map Africa/Nairobi calendar day → reminder kind (launch: 12th / 15th). */
export function reminderKindForNairobiDay(dayOfMonth: number): ReminderKind | null {
  if (dayOfMonth === REMINDER_DAY_12) return 'REMINDER_12'
  if (dayOfMonth === REMINDER_DAY_15) return 'REMINDER_15'
  return null
}

/**
 * Billing period for a reminder run on a calendar day in Africa/Nairobi.
 * Bills posted early in month M (due mid-month) cover reading period M−1.
 */
export function defaultReminderPeriod(todayNairobi: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayNairobi.trim())
  if (!match || match[1] === undefined || match[2] === undefined) {
    throw new Error(`invalid Nairobi date: ${todayNairobi}`)
  }
  let year = Number(match[1])
  let month = Number(match[2]) - 1
  if (month < 1) {
    month = 12
    year -= 1
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
}

/** Cron helper: null on non-reminder days. */
export function resolveReminderSchedule(clock: Clock): ReminderJobInput | null {
  const today = clock.todayNairobi()
  const day = Number(today.slice(8, 10))
  const kind = reminderKindForNairobiDay(day)
  if (!kind) return null
  return { kind, period: defaultReminderPeriod(today) }
}

/** Whole-shilling unpaid amount as digits (never a float). */
export function unpaidWholeShillings(totalKes: string, netAllocatedKes: string): string {
  const total = parseLedgerMoney(normalizeMoney(totalKes), 'total_amount_kes', { allowZero: true })
  const net = parseLedgerMoney(normalizeMoney(netAllocatedKes), 'net_allocated', { allowZero: true })
  const unpaid = total - net
  if (unpaid <= 0n) return '0'
  // Invoice totals are whole shillings; strip fractional zeros for SMS.
  const formatted = formatLedgerMoney(unpaid)
  return formatted.endsWith('.00') ? formatted.slice(0, -3) : formatted
}

function normalizeMoney(value: string): string {
  return value.includes('.') ? value : `${value}.00`
}

function formatDueDayLabel(dueDate: string): string {
  const day = Number(dueDate.slice(8, 10))
  if (!Number.isFinite(day) || day < 1) return 'the due date'
  const suffix =
    day % 10 === 1 && day !== 11
      ? 'st'
      : day % 10 === 2 && day !== 12
        ? 'nd'
        : day % 10 === 3 && day !== 13
          ? 'rd'
          : 'th'
  return `the ${day}${suffix}`
}

function formatKesWhole(whole: string): string {
  const digits = whole.replace(/\D/g, '')
  if (!digits) return whole
  return Number(digits).toLocaleString('en-KE')
}

export function buildReminderSmsBody(input: {
  kind: ReminderKind
  accountNumber: string
  period: string
  unpaidKes: string
  dueDate: string
  paybill?: string | null
}): string {
  const account = input.accountNumber.trim() || 'your account'
  const amount = formatKesWhole(input.unpaidKes)
  const due = formatDueDayLabel(input.dueDate)
  const paybill = input.paybill?.trim()
  const payHint = paybill
    ? `Paybill ${paybill} A/c ${account}`
    : `Paybill A/c ${account}`

  return renderSmsBody(input.kind, {
    accountNumber: account,
    period: input.period,
    amountKes: amount,
    dueDate: due,
    paybillHint: payHint,
  })
}

/**
 * List unpaid POSTED invoices for the period that still need this reminder kind.
 * Unpaid is NUMERIC: total_amount_kes − net allocations to the INVOICE ledger entry.
 * Already-notified accounts are excluded in SQL (INV-15).
 */
export async function listReminderCandidates(
  client: SqlClient,
  input: ReminderJobInput,
): Promise<EligibleRow[]> {
  if (!PERIOD_RE.test(input.period)) {
    throw new Error(`invalid billing period: ${input.period}`)
  }
  if (input.kind !== 'REMINDER_12' && input.kind !== 'REMINDER_15') {
    throw new Error(`invalid reminder kind: ${input.kind}`)
  }

  const result = await client.query<EligibleRow>(
    `SELECT
       i.id AS invoice_id,
       i.account_id,
       a.account_number,
       a.status AS account_status,
       c.status AS customer_status,
       c.phone,
       i.billing_period,
       i.due_date::text AS due_date,
       i.total_amount_kes::text AS total_amount_kes,
       coalesce(net.net_allocated, 0)::text AS net_allocated_kes,
       (i.total_amount_kes - coalesce(net.net_allocated, 0))::text AS unpaid_kes
     FROM invoices i
     JOIN accounts a ON a.id = i.account_id
     JOIN customers c ON c.id = a.customer_id
     LEFT JOIN LATERAL (
       SELECT coalesce(sum(al.amount_kes), 0) AS net_allocated
         FROM ledger_entries d
         LEFT JOIN allocations al ON al.debit_entry_id = d.id
        WHERE d.entry_type = 'INVOICE'
          AND d.reference_type = 'INVOICE'
          AND d.reference_id = i.id
     ) net ON true
     WHERE i.status = 'POSTED'
       AND i.billing_period = $1
       AND (i.total_amount_kes - coalesce(net.net_allocated, 0)) > 0
       AND NOT EXISTS (
         SELECT 1
           FROM notifications n
          WHERE n.account_id = i.account_id
            AND n.period = i.billing_period
            AND n.kind = $2
            AND n.channel = 'SMS'
       )
     ORDER BY a.account_number ASC`,
    [input.period, input.kind],
  )
  return result.rows
}

async function insertReminderNotification(
  client: SqlClient,
  row: {
    accountId: string
    period: string
    kind: ReminderKind
    phone: string
    body: string
  },
): Promise<string | null> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO notifications (
       account_id, period, kind, channel, status, to_phone, body
     ) VALUES (
       $1, $2, $3, 'SMS', 'PENDING', $4, $5
     )
     ON CONFLICT (account_id, period, kind, channel)
       WHERE kind IN ('BILL', 'REMINDER_12', 'REMINDER_15')
     DO NOTHING
     RETURNING id`,
    [row.accountId, row.period, row.kind, row.phone, row.body],
  )
  return inserted.rows[0]?.id ?? null
}

/**
 * Enqueue REMINDER_12 / REMINDER_15 SMS outbox rows for one billing period.
 * Re-runs are idempotent: unique index + only enqueue on successful INSERT.
 */
export async function runRemindersJob(
  client: SqlClient,
  deps: ReminderJobDeps,
  input: ReminderJobInput,
): Promise<ReminderJobSummary> {
  if (!PERIOD_RE.test(input.period)) {
    throw new Error(`invalid billing period: ${input.period}`)
  }

  const summary: ReminderJobSummary = {
    kind: input.kind,
    period: input.period,
    candidates: 0,
    enqueued: 0,
    skippedPaid: 0,
    skippedInactive: 0,
    skippedNoPhone: 0,
    skippedExisting: 0,
    skippedConflict: 0,
    failed: 0,
  }

  const candidates = await listReminderCandidates(client, input)
  summary.candidates = candidates.length

  const now = deps.clock.now()

  for (const row of candidates) {
    const unpaid = unpaidWholeShillings(row.total_amount_kes, row.net_allocated_kes)
    if (unpaid === '0') {
      summary.skippedPaid += 1
      continue
    }

    if (row.account_status !== 'ACTIVE' || row.customer_status !== 'ACTIVE') {
      summary.skippedInactive += 1
      console.info(
        JSON.stringify({
          event: 'reminder.skipped',
          reason: 'inactive',
          kind: input.kind,
          period: input.period,
          accountNumber: row.account_number,
          needsManualNotice: true,
        }),
      )
      continue
    }

    const phone = row.phone?.trim() ?? ''
    if (!phone || !isCanonicalKenyaMsisdn(phone)) {
      summary.skippedNoPhone += 1
      console.info(
        JSON.stringify({
          event: 'reminder.skipped',
          reason: 'no_valid_phone',
          kind: input.kind,
          period: input.period,
          accountNumber: row.account_number,
          needsManualNotice: true,
        }),
      )
      continue
    }

    const body = buildReminderSmsBody({
      kind: input.kind,
      accountNumber: row.account_number,
      period: row.billing_period,
      unpaidKes: unpaid,
      dueDate: row.due_date,
      paybill: deps.paybill,
    })

    try {
      const notificationId = await insertReminderNotification(client, {
        accountId: row.account_id,
        period: row.billing_period,
        kind: input.kind,
        phone,
        body,
      })

      if (!notificationId) {
        // Unique conflict: another concurrent run (or a prior row) won.
        summary.skippedConflict += 1
        continue
      }

      if (deps.enqueue) {
        await deps.enqueue(notificationId)
      } else {
        await deps.queue.send(buildSmsOutboxMessage(notificationId, now))
      }
      summary.enqueued += 1
    } catch (error) {
      summary.failed += 1
      console.error(
        JSON.stringify({
          event: 'reminder.failed',
          kind: input.kind,
          period: input.period,
          accountNumber: row.account_number,
          error: error instanceof Error ? error.message : String(error),
        }),
      )
    }
  }

  // Accounts already holding a reminder row for this kind/period are filtered in
  // SQL; surface that as skippedExisting for admin visibility on dry re-runs.
  const existing = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count
       FROM notifications
      WHERE period = $1 AND kind = $2 AND channel = 'SMS'`,
    [input.period, input.kind],
  )
  const existingCount = Number(existing.rows[0]?.count ?? '0')
  summary.skippedExisting = Math.max(0, existingCount - summary.enqueued)

  return summary
}

/** Cron entry: no-op off the 12th / 15th; otherwise runs the matching reminder job. */
export async function dispatchScheduledReminders(
  client: SqlClient,
  deps: ReminderJobDeps,
): Promise<ReminderJobSummary | { skipped: true; reason: 'not_reminder_day'; today: string }> {
  const schedule = resolveReminderSchedule(deps.clock)
  if (!schedule) {
    return { skipped: true, reason: 'not_reminder_day', today: deps.clock.todayNairobi() }
  }
  return runRemindersJob(client, deps, schedule)
}
