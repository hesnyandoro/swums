import { formatLedgerMoney, parseLedgerMoney } from './money'
import type { PostLedgerEntryInput, PostLedgerEntryResult, SqlClient } from './types'

/**
 * Append-only ledger post. Idempotent on UNIQUE(entry_type, reference_type, reference_id):
 * a retry returns the existing row and inserted=false (spec §4, INV-07).
 */
export async function postLedgerEntry(
  client: SqlClient,
  input: PostLedgerEntryInput,
): Promise<PostLedgerEntryResult> {
  const cents = parseLedgerMoney(input.amountKes)
  const amountKes = formatLedgerMoney(cents)

  const inserted = await client.query<{ id: string; amount_kes: string; entry_type: string }>(
    `INSERT INTO ledger_entries (
       account_id, entry_type, amount_kes, reference_type, reference_id, posted_at, created_by
     ) VALUES ($1, $2, $3::numeric, $4, $5, $6::timestamptz, $7)
     ON CONFLICT (entry_type, reference_type, reference_id) DO NOTHING
     RETURNING id, amount_kes::text AS amount_kes, entry_type`,
    [
      input.accountId,
      input.entryType,
      amountKes,
      input.referenceType,
      input.referenceId,
      input.postedAt instanceof Date ? input.postedAt.toISOString() : input.postedAt,
      input.createdBy ?? null,
    ],
  )

  if (inserted.rows[0]) {
    return {
      id: inserted.rows[0].id,
      inserted: true,
      amountKes: normalizeNumericText(inserted.rows[0].amount_kes),
      entryType: input.entryType,
    }
  }

  const existing = await client.query<{ id: string; amount_kes: string; entry_type: string }>(
    `SELECT id, amount_kes::text AS amount_kes, entry_type
       FROM ledger_entries
      WHERE entry_type = $1 AND reference_type = $2 AND reference_id = $3`,
    [input.entryType, input.referenceType, input.referenceId],
  )
  const row = existing.rows[0]
  if (!row) {
    throw new Error('ledger post conflict without existing row')
  }
  return {
    id: row.id,
    inserted: false,
    amountKes: normalizeNumericText(row.amount_kes),
    entryType: input.entryType,
  }
}

/** Postgres may return "720.00" or "720"; normalize to two decimals for callers. */
function normalizeNumericText(value: string): string {
  return formatLedgerMoney(parseLedgerMoney(value.includes('.') ? value : `${value}.00`))
}
