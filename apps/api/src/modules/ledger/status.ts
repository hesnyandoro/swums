import { formatLedgerMoney, parseLedgerMoney } from './money'
import type { SqlClient } from './types'

export type DerivedPaymentStatus = 'UNPAID' | 'PARTIAL' | 'PAID'

/**
 * Invoice payment status is derived from net allocations to the INVOICE ledger
 * entry (spec §4) — never stored on the invoice row.
 */
export async function invoicePaymentStatus(
  client: SqlClient,
  invoiceId: string,
): Promise<{ status: DerivedPaymentStatus; netAllocatedKes: string; totalKes: string }> {
  const invoice = await client.query<{ total_amount_kes: string }>(
    `SELECT total_amount_kes::text AS total_amount_kes FROM invoices WHERE id = $1`,
    [invoiceId],
  )
  const totalRaw = invoice.rows[0]?.total_amount_kes
  if (totalRaw === undefined) {
    throw new Error(`invoice not found: ${invoiceId}`)
  }
  const totalCents = parseLedgerMoney(normalizeRaw(totalRaw), 'total_amount_kes', { allowZero: true })

  const net = await client.query<{ net: string }>(
    `SELECT coalesce(sum(a.amount_kes), 0)::text AS net
       FROM ledger_entries d
       LEFT JOIN allocations a ON a.debit_entry_id = d.id
      WHERE d.entry_type = 'INVOICE' AND d.reference_type = 'INVOICE' AND d.reference_id = $1`,
    [invoiceId],
  )
  const netCents = parseLedgerMoney(normalizeRaw(net.rows[0]?.net ?? '0'), 'net', { allowZero: true })

  let status: DerivedPaymentStatus = 'UNPAID'
  if (netCents === totalCents && totalCents > 0n) status = 'PAID'
  else if (netCents > 0n && netCents < totalCents) status = 'PARTIAL'
  else if (netCents >= totalCents && totalCents === 0n) status = 'PAID'

  return {
    status,
    netAllocatedKes: formatLedgerMoney(netCents),
    totalKes: formatLedgerMoney(totalCents),
  }
}

/**
 * True when the account has available (unallocated) credit while any primary
 * debit remains unpaid — the nightly check / INV-07 invariant.
 *
 * Available credit matches allocate.ts / spec §4: a PAYMENT credit is forced to
 * 0 when a PaymentCorrection for the same payment, with from_account_id equal
 * to this account, was created on or after the entry's posted_at (INV-21).
 */
export async function hasUnallocatedCreditWhileUnpaid(
  client: SqlClient,
  accountId: string,
): Promise<boolean> {
  const result = await client.query<{ bad: boolean }>(
    `WITH entry_net AS (
       SELECT e.id, e.entry_type, e.amount_kes, e.reference_type, e.reference_id, e.posted_at,
              coalesce((
                SELECT sum(a.amount_kes) FROM allocations a WHERE a.credit_entry_id = e.id
              ), 0) AS credit_net,
              coalesce((
                SELECT sum(a.amount_kes) FROM allocations a WHERE a.debit_entry_id = e.id
              ), 0) AS debit_net
         FROM ledger_entries e
        WHERE e.account_id = $1
     ),
     zeroed_payment AS (
       -- PAYMENT / PAYMENT_CORRECTION credits whose available credit is forced to 0.
       SELECT e.id
         FROM entry_net e
         JOIN payment_corrections pc
           ON pc.from_account_id = $1
          AND pc.created_at >= e.posted_at
          AND (
            (e.reference_type = 'PAYMENT' AND pc.payment_id = e.reference_id)
            OR (
              e.reference_type = 'PAYMENT_CORRECTION'
              AND pc.payment_id = (
                SELECT pc2.payment_id FROM payment_corrections pc2 WHERE pc2.id = e.reference_id
              )
            )
          )
        WHERE e.entry_type = 'PAYMENT'
     ),
     available AS (
       SELECT sum(CASE
         WHEN amount_kes < 0
          AND entry_type IN ('PAYMENT', 'CREDIT_NOTE', 'OPENING_BALANCE')
          AND id NOT IN (SELECT id FROM zeroed_payment)
           THEN greatest((-amount_kes) - credit_net, 0)
         ELSE 0
       END) AS credit_left
         FROM entry_net
     ),
     unpaid AS (
       SELECT sum(CASE
         WHEN amount_kes > 0 AND entry_type IN ('OPENING_BALANCE', 'INVOICE', 'DEBIT_NOTE', 'LATE_FEE')
           THEN greatest(amount_kes - debit_net, 0)
         ELSE 0
       END) AS debit_left
         FROM entry_net
     )
     SELECT (available.credit_left > 0 AND unpaid.debit_left > 0) AS bad
       FROM available, unpaid`,
    [accountId],
  )
  return Boolean(result.rows[0]?.bad)
}

function normalizeRaw(value: string): string {
  return value.includes('.') ? value : `${value}.00`
}
