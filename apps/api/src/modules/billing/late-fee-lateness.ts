/**
 * INV-11 past-state lateness test (spec §5.1, §7.2).
 *
 * A bill is late if, at the end of its due_date, net allocations to its INVOICE
 * ledger entry from credits with credited_at before the exclusive cut-off are
 * less than total_amount_kes. Only the invoice counts — late fees and debit
 * notes never make a bill late.
 */

import { formatLedgerMoney, parseLedgerMoney, type SqlClient } from '../ledger'
import { dueDateExclusiveEnd } from './late-fee-cutoff'

export type LatenessResult = {
  late: boolean
  totalKes: string
  netAllocatedAtCutoffKes: string
  cutoffExclusiveEnd: Date
}

/**
 * Past-state lateness for one invoice. Uses half-open
 * `credited_at < (due_date + 1 day) at 00:00 Africa/Nairobi`.
 */
export async function invoiceWasLateAtDueDate(
  client: SqlClient,
  invoiceId: string,
): Promise<LatenessResult> {
  const invoice = await client.query<{
    total_amount_kes: string
    due_date: string
  }>(
    `SELECT total_amount_kes::text AS total_amount_kes, due_date::text AS due_date
       FROM invoices
      WHERE id = $1 AND status = 'POSTED'`,
    [invoiceId],
  )
  const row = invoice.rows[0]
  if (!row) {
    throw new Error(`posted invoice not found: ${invoiceId}`)
  }

  const dueDate = row.due_date.slice(0, 10)
  const cutoff = dueDateExclusiveEnd(dueDate)
  const totalCents = parseLedgerMoney(
    normalizeRaw(row.total_amount_kes),
    'total_amount_kes',
    { allowZero: true },
  )

  // Net = sum of allocation amounts (positive rows minus reversing negatives).
  // Filter by credited_at so a credit posted after the cut-off does not count;
  // reversing rows inherit the original credited_at (ledger/reverse.ts).
  const net = await client.query<{ net: string }>(
    `SELECT coalesce(sum(a.amount_kes), 0)::text AS net
       FROM ledger_entries d
       LEFT JOIN allocations a
         ON a.debit_entry_id = d.id
        AND a.credited_at < $2::timestamptz
      WHERE d.entry_type = 'INVOICE'
        AND d.reference_type = 'INVOICE'
        AND d.reference_id = $1`,
    [invoiceId, cutoff.toISOString()],
  )
  const netCents = parseLedgerMoney(normalizeRaw(net.rows[0]?.net ?? '0'), 'net', {
    allowZero: true,
  })

  return {
    late: netCents < totalCents,
    totalKes: formatLedgerMoney(totalCents),
    netAllocatedAtCutoffKes: formatLedgerMoney(netCents),
    cutoffExclusiveEnd: cutoff,
  }
}

function normalizeRaw(value: string): string {
  return value.includes('.') ? value : `${value}.00`
}
