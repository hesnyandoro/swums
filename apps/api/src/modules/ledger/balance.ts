import { formatLedgerMoney, parseLedgerMoney } from './money'
import type { SqlClient } from './types'

/**
 * Account balance is strictly SUM(ledger_entries.amount_kes) — never a mutable
 * cached column (spec §4, INV-07 / INV-21).
 */
export async function accountBalance(client: SqlClient, accountId: string): Promise<string> {
  const result = await client.query<{ balance: string }>(
    `SELECT coalesce(sum(amount_kes), 0)::text AS balance
       FROM ledger_entries
      WHERE account_id = $1`,
    [accountId],
  )
  const raw = result.rows[0]?.balance ?? '0'
  return formatLedgerMoney(parseLedgerMoney(raw.includes('.') ? raw : `${raw}.00`, 'balance', { allowZero: true }))
}
