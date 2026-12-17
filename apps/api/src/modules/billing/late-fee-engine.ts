/**
 * Late-fee posting engine (B2.09 / INV-11).
 *
 * For each eligible POSTED invoice: past-state late + notice proof + not
 * no_late_fee + ACTIVE account + no existing LateFee → insert late_fees,
 * post LATE_FEE ledger entry, allocate, enqueue LATE_FEE_NOTICE SMS.
 * UNIQUE(invoice_id) keeps at most one fee; re-runs are idempotent.
 */

import {
  allocateAccount,
  formatLedgerMoney,
  lockAccount,
  parseLedgerMoney,
  postLedgerEntry,
  wholeShillingsToLedgerMoney,
  type SqlClient,
} from '../ledger'
import { invoiceWasLateAtDueDate } from './late-fee-lateness'
import { invoiceHasNoticeProof } from './late-fee-proof'

export type LateFeeCandidate = {
  invoiceId: string
  accountId: string
  accountNumber: string
  accountStatus: string
  billingPeriod: string
  dueDate: string
  proofCutoffDate: string
  totalAmountKes: string
  noLateFee: boolean
}

export type ApplyLateFeeResult =
  | { status: 'applied'; lateFeeId: string; invoiceId: string; notificationId: string | null }
  | { status: 'skipped'; invoiceId: string; reason: string }

export type ApplyLateFeesSummary = {
  examined: number
  applied: number
  skipped: number
  results: ApplyLateFeeResult[]
  /** Notification ids created this run (for post-commit SMS enqueue). */
  notificationIds: string[]
}

async function loadBillingLateFeeKes(client: SqlClient, asOfDate: string): Promise<string> {
  const settings = await client.query<{ late_fee_kes: string }>(
    `SELECT late_fee_kes::text AS late_fee_kes
       FROM billing_settings
      WHERE effective_from <= $1::date
      ORDER BY effective_from DESC
      LIMIT 1`,
    [asOfDate],
  )
  const raw = settings.rows[0]?.late_fee_kes ?? '150'
  // Launch amount is whole shillings; ledger stores two decimals.
  const whole = raw.includes('.') ? raw.split('.')[0]! : raw
  return wholeShillingsToLedgerMoney(whole)
}

/**
 * Candidates: POSTED invoices whose due_date month is the as-of month, due date
 * has passed (as_of_date > due_date), no LateFee yet. CLOSED / EXCLUDED accounts
 * are skipped at apply time.
 */
export async function listLateFeeCandidates(
  client: SqlClient,
  asOfDate: string,
): Promise<LateFeeCandidate[]> {
  const rows = await client.query<{
    invoice_id: string
    account_id: string
    account_number: string
    account_status: string
    billing_period: string
    due_date: string
    proof_cutoff_date: string
    total_amount_kes: string
    no_late_fee: boolean
  }>(
    `SELECT i.id AS invoice_id,
            i.account_id,
            a.account_number,
            a.status AS account_status,
            i.billing_period,
            i.due_date::text AS due_date,
            i.proof_cutoff_date::text AS proof_cutoff_date,
            i.total_amount_kes::text AS total_amount_kes,
            i.no_late_fee
       FROM invoices i
       JOIN accounts a ON a.id = i.account_id
      WHERE i.status = 'POSTED'
        AND i.due_date < $1::date
        AND date_trunc('month', i.due_date::timestamp) =
            date_trunc('month', $1::date::timestamp)
        AND NOT EXISTS (SELECT 1 FROM late_fees lf WHERE lf.invoice_id = i.id)
      ORDER BY i.due_date ASC, i.id ASC`,
    [asOfDate],
  )

  return rows.rows.map((row) => ({
    invoiceId: row.invoice_id,
    accountId: row.account_id,
    accountNumber: row.account_number,
    accountStatus: row.account_status,
    billingPeriod: row.billing_period,
    dueDate: row.due_date.slice(0, 10),
    proofCutoffDate: row.proof_cutoff_date.slice(0, 10),
    totalAmountKes: row.total_amount_kes,
    noLateFee: row.no_late_fee,
  }))
}

/**
 * Apply a late fee for one invoice when all INV-11 conditions hold.
 * Caller owns the transaction (BEGIN/COMMIT) for a single account.
 */
export async function applyLateFeeForInvoice(
  client: SqlClient,
  input: {
    candidate: LateFeeCandidate
    amountKes: string
    appliedOn: string
    postedAt: Date
    actorStaffId?: string | null
  },
): Promise<ApplyLateFeeResult> {
  const { candidate } = input

  if (candidate.accountStatus !== 'ACTIVE') {
    return { status: 'skipped', invoiceId: candidate.invoiceId, reason: 'account_excluded' }
  }
  if (candidate.noLateFee) {
    return { status: 'skipped', invoiceId: candidate.invoiceId, reason: 'no_late_fee' }
  }

  const existing = await client.query<{ id: string }>(
    `SELECT id FROM late_fees WHERE invoice_id = $1`,
    [candidate.invoiceId],
  )
  if (existing.rows[0]) {
    return { status: 'skipped', invoiceId: candidate.invoiceId, reason: 'already_has_fee' }
  }

  const lateness = await invoiceWasLateAtDueDate(client, candidate.invoiceId)
  if (!lateness.late) {
    return { status: 'skipped', invoiceId: candidate.invoiceId, reason: 'paid_in_time' }
  }

  const proof = await invoiceHasNoticeProof(client, {
    invoiceId: candidate.invoiceId,
    accountId: candidate.accountId,
    period: candidate.billingPeriod,
    proofCutoffDate: candidate.proofCutoffDate,
  })
  if (!proof.ok) {
    return { status: 'skipped', invoiceId: candidate.invoiceId, reason: 'missing_notice_proof' }
  }

  await lockAccount(client, candidate.accountId)

  const amountKes = formatLedgerMoney(parseLedgerMoney(input.amountKes))
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO late_fees (invoice_id, amount_kes, applied_on, status)
     VALUES ($1, $2::numeric, $3::date, 'OPEN')
     ON CONFLICT (invoice_id) DO NOTHING
     RETURNING id`,
    [candidate.invoiceId, amountKes, input.appliedOn],
  )
  const lateFeeId = inserted.rows[0]?.id
  if (!lateFeeId) {
    // Concurrent insert won; treat as idempotent skip.
    return { status: 'skipped', invoiceId: candidate.invoiceId, reason: 'already_has_fee' }
  }

  await postLedgerEntry(client, {
    accountId: candidate.accountId,
    entryType: 'LATE_FEE',
    amountKes,
    referenceType: 'LATE_FEE',
    referenceId: lateFeeId,
    postedAt: input.postedAt,
    createdBy: input.actorStaffId ?? null,
  })

  await allocateAccount(client, candidate.accountId)

  const notice = await client.query<{ id: string }>(
    `INSERT INTO notifications (account_id, period, kind, channel, status)
     VALUES ($1, $2, 'LATE_FEE_NOTICE', 'SMS', 'PENDING')
     ON CONFLICT (account_id, period, kind, channel)
       WHERE kind = 'LATE_FEE_NOTICE'
     DO NOTHING
     RETURNING id`,
    [candidate.accountId, candidate.billingPeriod],
  )
  const notificationId = notice.rows[0]?.id ?? null

  return {
    status: 'applied',
    lateFeeId,
    invoiceId: candidate.invoiceId,
    notificationId,
  }
}

/**
 * Evaluate and apply late fees for every candidate on `asOfDate`.
 * Each account is processed in its own short transaction via `withTransaction`.
 */
export async function applyLateFeesForDate(
  client: SqlClient,
  input: {
    asOfDate: string
    postedAt: Date
    actorStaffId?: string | null
    withTransaction: <T>(work: () => Promise<T>) => Promise<T>
  },
): Promise<ApplyLateFeesSummary> {
  const amountKes = await loadBillingLateFeeKes(client, input.asOfDate)
  const candidates = await listLateFeeCandidates(client, input.asOfDate)
  const results: ApplyLateFeeResult[] = []
  const notificationIds: string[] = []
  let applied = 0
  let skipped = 0

  for (const candidate of candidates) {
    const result = await input.withTransaction(() =>
      applyLateFeeForInvoice(client, {
        candidate,
        amountKes,
        appliedOn: input.asOfDate,
        postedAt: input.postedAt,
        actorStaffId: input.actorStaffId,
      }),
    )
    results.push(result)
    if (result.status === 'applied') {
      applied += 1
      if (result.notificationId) notificationIds.push(result.notificationId)
    } else {
      skipped += 1
    }
  }

  return {
    examined: candidates.length,
    applied,
    skipped,
    results,
    notificationIds,
  }
}
