/**
 * Aged debtors + disconnection tab (B3.02 / INV-20 / §7.2).
 *
 * Balance = SUM(ledger_entries.amount_kes). Aging buckets from unpaid debit
 * remainders (invoice due_date or debit posted_at) as of AsOfClock.
 *
 * Disconnection eligibility (only unpaid late invoices with notice proof):
 * - late at end of due_date (net allocations of credits with credited_at before
 *   00:00 Africa/Nairobi on due_date+1 < total)
 * - still unpaid now
 * - DELIVERED bill SMS (delivered_at < 00:00 EAT on proof_cutoff+1) OR MANUAL
 *   notice (recorded_at before the same bound)
 * - unpaid late fees / debit notes alone do not list an account
 */

import type { ReportContext, ReportResult } from './types'
import { moneyText, toOffsetIso } from './types'

export type DisconnectionReason =
  | 'ELIGIBLE'
  | 'NO_DELIVERY_PROOF_BY_12TH'
  | 'BALANCE_CLEARED'
  | 'ACCOUNT_CLOSED'
  | 'DISPUTED_OR_WAIVED'
  | 'NOT_YET_ELIGIBLE'
  | 'NOT_LATE_AT_DUE'
  | null

const COLUMNS = [
  { key: 'account_number', label: 'Account' },
  { key: 'customer_name', label: 'Customer' },
  { key: 'account_status', label: 'Status' },
  { key: 'balance_kes', label: 'Balance (KES)' },
  { key: 'current_kes', label: 'Current' },
  { key: 'days_1_30_kes', label: '1–30 days' },
  { key: 'days_31_60_kes', label: '31–60 days' },
  { key: 'days_61_90_kes', label: '61–90 days' },
  { key: 'days_90_plus_kes', label: '90+ days' },
  { key: 'disconnection_eligible', label: 'Disconnection eligible' },
  { key: 'disconnection_reason', label: 'Why not listed / proof' },
  { key: 'oldest_due_date', label: 'Oldest due date' },
] as const

export async function agedDebtors(ctx: ReportContext): Promise<ReportResult> {
  const asOfDate = ctx.clock.todayNairobi()
  const disconnectionOnly =
    ctx.query.tab === 'disconnection' || ctx.query.disconnection_eligible === true

  const result = await ctx.client.query<{
    account_id: string
    account_number: string
    customer_name: string
    account_status: string
    balance_kes: string
    current_kes: string
    days_1_30_kes: string
    days_31_60_kes: string
    days_61_90_kes: string
    days_90_plus_kes: string
    oldest_due_date: string | null
    disconnection_eligible: boolean
    disconnection_reason: string | null
  }>(
    `WITH as_of AS (
       SELECT $1::date AS d
     ),
     balances AS (
       SELECT a.id AS account_id,
              a.account_number,
              c.name AS customer_name,
              a.status AS account_status,
              coalesce(sum(le.amount_kes), 0) AS balance_kes
         FROM accounts a
         JOIN customers c ON c.id = a.customer_id
         LEFT JOIN ledger_entries le ON le.account_id = a.id
        GROUP BY a.id, a.account_number, c.name, a.status
       HAVING coalesce(sum(le.amount_kes), 0) > 0
           OR EXISTS (
                SELECT 1 FROM invoices i
                 WHERE i.account_id = a.id AND i.status = 'POSTED'
              )
     ),
     debit_remainders AS (
       SELECT e.account_id,
              e.id AS debit_id,
              e.entry_type,
              e.amount_kes - coalesce((
                SELECT sum(a.amount_kes) FROM allocations a WHERE a.debit_entry_id = e.id
              ), 0) AS remaining,
              CASE
                WHEN e.entry_type = 'INVOICE' THEN i.due_date
                ELSE (e.posted_at AT TIME ZONE 'Africa/Nairobi')::date
              END AS age_date,
              i.id AS invoice_id,
              i.due_date,
              i.proof_cutoff_date,
              i.total_amount_kes,
              i.no_late_fee,
              i.billing_period
         FROM ledger_entries e
         LEFT JOIN invoices i
           ON e.entry_type = 'INVOICE'
          AND e.reference_type = 'INVOICE'
          AND e.reference_id = i.id
        WHERE e.amount_kes > 0
          AND e.entry_type IN ('OPENING_BALANCE', 'INVOICE', 'DEBIT_NOTE', 'LATE_FEE')
     ),
     aged AS (
       SELECT b.account_id,
              coalesce(sum(CASE
                WHEN dr.remaining > 0 AND dr.age_date >= (SELECT d FROM as_of)
                  THEN dr.remaining ELSE 0 END), 0) AS current_kes,
              coalesce(sum(CASE
                WHEN dr.remaining > 0
                 AND dr.age_date < (SELECT d FROM as_of)
                 AND ((SELECT d FROM as_of) - dr.age_date) BETWEEN 1 AND 30
                  THEN dr.remaining ELSE 0 END), 0) AS days_1_30_kes,
              coalesce(sum(CASE
                WHEN dr.remaining > 0
                 AND ((SELECT d FROM as_of) - dr.age_date) BETWEEN 31 AND 60
                  THEN dr.remaining ELSE 0 END), 0) AS days_31_60_kes,
              coalesce(sum(CASE
                WHEN dr.remaining > 0
                 AND ((SELECT d FROM as_of) - dr.age_date) BETWEEN 61 AND 90
                  THEN dr.remaining ELSE 0 END), 0) AS days_61_90_kes,
              coalesce(sum(CASE
                WHEN dr.remaining > 0
                 AND ((SELECT d FROM as_of) - dr.age_date) > 90
                  THEN dr.remaining ELSE 0 END), 0) AS days_90_plus_kes,
              min(CASE WHEN dr.remaining > 0 AND dr.due_date IS NOT NULL
                       THEN dr.due_date END) AS oldest_due_date
         FROM balances b
         LEFT JOIN debit_remainders dr ON dr.account_id = b.account_id AND dr.remaining > 0
        GROUP BY b.account_id
     ),
     invoice_state AS (
       SELECT i.id AS invoice_id,
              i.account_id,
              i.due_date,
              i.proof_cutoff_date,
              i.total_amount_kes,
              i.no_late_fee,
              i.billing_period,
              coalesce((
                SELECT sum(a.amount_kes)
                  FROM ledger_entries d
                  JOIN allocations a ON a.debit_entry_id = d.id
                 WHERE d.entry_type = 'INVOICE'
                   AND d.reference_type = 'INVOICE'
                   AND d.reference_id = i.id
              ), 0) AS net_now,
              coalesce((
                SELECT sum(a.amount_kes)
                  FROM ledger_entries d
                  JOIN allocations a ON a.debit_entry_id = d.id
                 WHERE d.entry_type = 'INVOICE'
                   AND d.reference_type = 'INVOICE'
                   AND d.reference_id = i.id
                   AND a.credited_at < (
                     ((i.due_date + 1)::timestamp AT TIME ZONE 'Africa/Nairobi')
                   )
              ), 0) AS net_at_due,
              EXISTS (
                SELECT 1 FROM notifications n
                 WHERE n.account_id = i.account_id
                   AND n.kind = 'BILL'
                   AND n.period = i.billing_period
                   AND (
                     (n.channel = 'SMS'
                      AND n.dlr_status = 'Success'
                      AND n.delivered_at IS NOT NULL
                      AND n.delivered_at < (
                        ((i.proof_cutoff_date + 1)::timestamp AT TIME ZONE 'Africa/Nairobi')
                      ))
                     OR
                     (n.channel = 'MANUAL'
                      AND n.recorded_at IS NOT NULL
                      AND n.recorded_at < (
                        ((i.proof_cutoff_date + 1)::timestamp AT TIME ZONE 'Africa/Nairobi')
                      ))
                   )
              ) AS has_proof,
              CASE
                WHEN n_sms.channel = 'SMS' AND n_sms.dlr_status = 'Success'
                  AND n_sms.delivered_at < (
                    ((i.proof_cutoff_date + 1)::timestamp AT TIME ZONE 'Africa/Nairobi')
                  )
                  THEN 'DELIVERED_SMS'
                WHEN n_man.channel = 'MANUAL'
                  AND n_man.recorded_at < (
                    ((i.proof_cutoff_date + 1)::timestamp AT TIME ZONE 'Africa/Nairobi')
                  )
                  THEN 'MANUAL_NOTICE'
                ELSE NULL
              END AS proof_kind
         FROM invoices i
         LEFT JOIN LATERAL (
           SELECT channel, dlr_status, delivered_at
             FROM notifications n
            WHERE n.account_id = i.account_id
              AND n.kind = 'BILL'
              AND n.period = i.billing_period
              AND n.channel = 'SMS'
            ORDER BY n.delivered_at NULLS LAST
            LIMIT 1
         ) n_sms ON true
         LEFT JOIN LATERAL (
           SELECT channel, recorded_at
             FROM notifications n
            WHERE n.account_id = i.account_id
              AND n.kind = 'BILL'
              AND n.period = i.billing_period
              AND n.channel = 'MANUAL'
            ORDER BY n.recorded_at NULLS LAST
            LIMIT 1
         ) n_man ON true
        WHERE i.status = 'POSTED'
     ),
     account_disc AS (
       SELECT b.account_id,
              bool_or(
                ist.net_at_due < ist.total_amount_kes
                AND ist.net_now < ist.total_amount_kes
                AND (SELECT d FROM as_of) > ist.due_date
                AND ist.has_proof
                AND b.account_status = 'ACTIVE'
                AND NOT ist.no_late_fee
              ) AS eligible,
              -- Prefer the strongest blocking reason among unpaid overdue invoices.
              (ARRAY_AGG(
                 CASE
                   WHEN b.account_status = 'CLOSED' THEN 'ACCOUNT_CLOSED'
                   WHEN ist.no_late_fee THEN 'DISPUTED_OR_WAIVED'
                   WHEN ist.net_now >= ist.total_amount_kes THEN 'BALANCE_CLEARED'
                   WHEN (SELECT d FROM as_of) <= ist.due_date THEN 'NOT_YET_ELIGIBLE'
                   WHEN ist.net_at_due >= ist.total_amount_kes THEN 'NOT_LATE_AT_DUE'
                   WHEN NOT ist.has_proof THEN 'NO_DELIVERY_PROOF_BY_12TH'
                   ELSE 'ELIGIBLE'
                 END
                 ORDER BY CASE
                   WHEN b.account_status = 'CLOSED' THEN 1
                   WHEN ist.no_late_fee THEN 2
                   WHEN ist.net_now >= ist.total_amount_kes THEN 3
                   WHEN NOT ist.has_proof THEN 4
                   WHEN ist.net_at_due >= ist.total_amount_kes THEN 5
                   WHEN (SELECT d FROM as_of) <= ist.due_date THEN 6
                   ELSE 7
                 END
              ) FILTER (
                WHERE ist.net_now < ist.total_amount_kes
                   OR ist.due_date < (SELECT d FROM as_of)
              ))[1] AS reason,
              min(ist.due_date) FILTER (
                WHERE ist.net_now < ist.total_amount_kes AND ist.net_at_due < ist.total_amount_kes
              ) AS oldest_eligible_due
         FROM balances b
         LEFT JOIN invoice_state ist ON ist.account_id = b.account_id
        GROUP BY b.account_id, b.account_status
     )
     SELECT b.account_id,
            b.account_number,
            b.customer_name,
            b.account_status,
            b.balance_kes::text AS balance_kes,
            aged.current_kes::text AS current_kes,
            aged.days_1_30_kes::text AS days_1_30_kes,
            aged.days_31_60_kes::text AS days_31_60_kes,
            aged.days_61_90_kes::text AS days_61_90_kes,
            aged.days_90_plus_kes::text AS days_90_plus_kes,
            to_char(coalesce(aged.oldest_due_date, ad.oldest_eligible_due), 'YYYY-MM-DD') AS oldest_due_date,
            coalesce(ad.eligible, false) AS disconnection_eligible,
            CASE
              WHEN coalesce(ad.eligible, false) THEN NULL
              ELSE ad.reason
            END AS disconnection_reason
       FROM balances b
       JOIN aged ON aged.account_id = b.account_id
       LEFT JOIN account_disc ad ON ad.account_id = b.account_id
      WHERE b.balance_kes > 0
        AND ($2::boolean IS NOT TRUE OR coalesce(ad.eligible, false))
      ORDER BY b.account_number ASC`,
    [asOfDate, disconnectionOnly],
  )

  const rows = result.rows.map((row) => ({
    account_number: row.account_number,
    customer_name: row.customer_name,
    account_status: row.account_status,
    balance_kes: moneyText(row.balance_kes),
    current_kes: moneyText(row.current_kes),
    days_1_30_kes: moneyText(row.days_1_30_kes),
    days_31_60_kes: moneyText(row.days_31_60_kes),
    days_61_90_kes: moneyText(row.days_61_90_kes),
    days_90_plus_kes: moneyText(row.days_90_plus_kes),
    disconnection_eligible: row.disconnection_eligible ? 'true' : 'false',
    disconnection_reason: row.disconnection_reason,
    oldest_due_date: row.oldest_due_date,
  }))

  return {
    report: 'aged-debtors',
    from: ctx.query.from ?? null,
    to: ctx.query.to ?? asOfDate,
    generated_at: toOffsetIso(ctx.clock.now()),
    columns: [...COLUMNS],
    rows,
  }
}

/** Exported for unit tests of reason labels. */
export function disconnectionReasonLabel(reason: DisconnectionReason): string | null {
  return reason
}
