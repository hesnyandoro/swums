/**
 * Append-only allocation reversals (spec §4). Never UPDATE/DELETE allocation rows;
 * a negative row with reverses_allocation_id cancels an earlier positive allocation.
 */

import { formatLedgerMoney, parseLedgerMoney } from './money'
import type { SqlClient } from './types'

export type ReversedAllocation = {
  id: string
  reversesAllocationId: string
  creditEntryId: string
  debitEntryId: string
  amountKes: string
}

/**
 * Reverse every still-active (net-positive) allocation funded by the given credit
 * ledger entries. Used by payment REVERSE / REASSIGN (INV-07).
 */
export async function reverseAllocationsForCredits(
  client: SqlClient,
  creditEntryIds: readonly string[],
): Promise<ReversedAllocation[]> {
  if (creditEntryIds.length === 0) return []

  const active = await client.query<{
    id: string
    credit_entry_id: string
    debit_entry_id: string
    amount_kes: string
    credited_at: Date | string
  }>(
    `SELECT a.id, a.credit_entry_id, a.debit_entry_id, a.amount_kes::text AS amount_kes, a.credited_at
       FROM allocations a
      WHERE a.credit_entry_id = ANY($1::uuid[])
        AND a.reverses_allocation_id IS NULL
        AND a.amount_kes > 0
        AND NOT EXISTS (
          SELECT 1 FROM allocations r WHERE r.reverses_allocation_id = a.id
        )
      ORDER BY a.created_at ASC, a.id ASC`,
    [creditEntryIds],
  )

  return insertReversals(client, active.rows)
}

/**
 * Reverse every still-active allocation that targets a debit ledger entry.
 * Used by late-fee waiver step (1) (INV-08).
 */
export async function reverseAllocationsForDebit(
  client: SqlClient,
  debitEntryId: string,
): Promise<ReversedAllocation[]> {
  const active = await client.query<{
    id: string
    credit_entry_id: string
    debit_entry_id: string
    amount_kes: string
    credited_at: Date | string
  }>(
    `SELECT a.id, a.credit_entry_id, a.debit_entry_id, a.amount_kes::text AS amount_kes, a.credited_at
       FROM allocations a
      WHERE a.debit_entry_id = $1
        AND a.reverses_allocation_id IS NULL
        AND a.amount_kes > 0
        AND NOT EXISTS (
          SELECT 1 FROM allocations r WHERE r.reverses_allocation_id = a.id
        )
      ORDER BY a.created_at ASC, a.id ASC`,
    [debitEntryId],
  )

  return insertReversals(client, active.rows)
}

async function insertReversals(
  client: SqlClient,
  rows: readonly {
    id: string
    credit_entry_id: string
    debit_entry_id: string
    amount_kes: string
    credited_at: Date | string
  }[],
): Promise<ReversedAllocation[]> {
  const created: ReversedAllocation[] = []
  for (const row of rows) {
    const cents = parseLedgerMoney(normalizeRaw(row.amount_kes))
    const amountKes = formatLedgerMoney(-cents)
    const creditedAt =
      row.credited_at instanceof Date ? row.credited_at.toISOString() : String(row.credited_at)
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO allocations (
         credit_entry_id, debit_entry_id, amount_kes, reverses_allocation_id, credited_at
       ) VALUES ($1, $2, $3::numeric, $4, $5::timestamptz)
       RETURNING id`,
      [row.credit_entry_id, row.debit_entry_id, amountKes, row.id, creditedAt],
    )
    const id = inserted.rows[0]?.id
    if (!id) throw new Error('allocation reversal insert returned no id')
    created.push({
      id,
      reversesAllocationId: row.id,
      creditEntryId: row.credit_entry_id,
      debitEntryId: row.debit_entry_id,
      amountKes,
    })
  }
  return created
}

function normalizeRaw(value: string): string {
  return value.includes('.') ? value : `${value}.00`
}
