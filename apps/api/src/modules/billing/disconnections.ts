/**
 * Disconnection list query (B2.09 / INV-20, spec §7.2).
 *
 * Derived dynamically each day — never a stored flag. An account is listed only
 * when it has at least one invoice that:
 *   (a) was late at the end of its due date (same past-state test as INV-11),
 *   (b) is still UNPAID or PARTIAL now (current net allocations < total),
 *   (c) has notice proof by the proof cut-off.
 * Unpaid late fees or debit notes alone do NOT list an account.
 */

import { formatLedgerMoney, parseLedgerMoney, type SqlClient } from '../ledger'
import { dueDateExclusiveEnd } from './late-fee-cutoff'
import { invoiceHasNoticeProof, type NoticeProofKind } from './late-fee-proof'
import { invoiceWasLateAtDueDate } from './late-fee-lateness'

export type DisconnectionEntryDto = {
  account_id: string
  account_number: string
  customer_name: string
  invoice_ids: string[]
  oldest_due_date: string
  outstanding_kes: string
  proof: NoticeProofKind
}

export type ListDisconnectionsResult = {
  items: DisconnectionEntryDto[]
  next_cursor: string | null
}

type CandidateRow = {
  invoice_id: string
  account_id: string
  account_number: string
  customer_name: string
  billing_period: string
  due_date: string
  proof_cutoff_date: string
  total_amount_kes: string
}

/**
 * List accounts on the disconnection list as of `asOfDate` (defaults to today).
 * Only invoices with due_date < asOfDate are considered (day after due onwards).
 */
export async function listDisconnections(
  client: SqlClient,
  input: {
    asOfDate: string
    limit?: number
    cursor?: string | null
  },
): Promise<ListDisconnectionsResult> {
  const limit = input.limit ?? 50
  const asOfDate = input.asOfDate.slice(0, 10)

  const candidates = await client.query<CandidateRow>(
    `SELECT i.id AS invoice_id,
            i.account_id,
            a.account_number,
            c.name AS customer_name,
            i.billing_period,
            i.due_date::text AS due_date,
            i.proof_cutoff_date::text AS proof_cutoff_date,
            i.total_amount_kes::text AS total_amount_kes
       FROM invoices i
       JOIN accounts a ON a.id = i.account_id
       JOIN customers c ON c.id = a.customer_id
      WHERE i.status = 'POSTED'
        AND a.status = 'ACTIVE'
        AND i.due_date < $1::date
      ORDER BY a.account_number ASC, i.due_date ASC, i.id ASC`,
    [asOfDate],
  )

  type Acc = {
    account_id: string
    account_number: string
    customer_name: string
    invoice_ids: string[]
    oldest_due_date: string
    outstandingCents: bigint
    proof: NoticeProofKind
  }
  const byAccount = new Map<string, Acc>()

  for (const row of candidates.rows) {
    const dueDate = row.due_date.slice(0, 10)
    const proofCutoff = row.proof_cutoff_date.slice(0, 10)
    const totalCents = parseLedgerMoney(normalizeRaw(row.total_amount_kes), 'total', {
      allowZero: true,
    })

    // (a) past-state late at end of due date
    const lateness = await invoiceWasLateAtDueDate(client, row.invoice_id)
    if (!lateness.late) continue

    // (b) still unpaid / partial now (current net, not cut-off net)
    const current = await client.query<{ net: string }>(
      `SELECT coalesce(sum(a.amount_kes), 0)::text AS net
         FROM ledger_entries d
         LEFT JOIN allocations a ON a.debit_entry_id = d.id
        WHERE d.entry_type = 'INVOICE'
          AND d.reference_type = 'INVOICE'
          AND d.reference_id = $1`,
      [row.invoice_id],
    )
    const netCents = parseLedgerMoney(normalizeRaw(current.rows[0]?.net ?? '0'), 'net', {
      allowZero: true,
    })
    if (netCents >= totalCents) continue

    // (c) notice proof
    const proof = await invoiceHasNoticeProof(client, {
      invoiceId: row.invoice_id,
      accountId: row.account_id,
      period: row.billing_period,
      proofCutoffDate: proofCutoff,
    })
    if (!proof.ok || !proof.proof) continue

    const outstanding = totalCents - netCents
    const existing = byAccount.get(row.account_id)
    if (!existing) {
      byAccount.set(row.account_id, {
        account_id: row.account_id,
        account_number: row.account_number,
        customer_name: row.customer_name,
        invoice_ids: [row.invoice_id],
        oldest_due_date: dueDate,
        outstandingCents: outstanding,
        proof: proof.proof,
      })
    } else {
      existing.invoice_ids.push(row.invoice_id)
      if (dueDate < existing.oldest_due_date) existing.oldest_due_date = dueDate
      existing.outstandingCents += outstanding
      // Prefer DELIVERED_SMS when any invoice has it.
      if (proof.proof === 'DELIVERED_SMS') existing.proof = 'DELIVERED_SMS'
    }
  }

  let items = [...byAccount.values()]
    .sort((a, b) => a.account_number.localeCompare(b.account_number))
    .map((acc) => ({
      account_id: acc.account_id,
      account_number: acc.account_number,
      customer_name: acc.customer_name,
      invoice_ids: acc.invoice_ids,
      oldest_due_date: acc.oldest_due_date,
      outstanding_kes: formatLedgerMoney(acc.outstandingCents),
      proof: acc.proof,
    }))

  if (input.cursor) {
    const idx = items.findIndex((item) => item.account_id === input.cursor)
    if (idx >= 0) items = items.slice(idx + 1)
  }

  const page = items.slice(0, limit)
  const next_cursor =
    items.length > limit && page.length > 0 ? page[page.length - 1]!.account_id : null

  return { items: page, next_cursor }
}

/** Exported for tests that assert the exclusive cut-off used by the query. */
export { dueDateExclusiveEnd }

function normalizeRaw(value: string): string {
  return value.includes('.') ? value : `${value}.00`
}
