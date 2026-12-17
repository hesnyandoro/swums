import type { SqlClient } from './types'

/**
 * Lock one account row for the allocation / posting transaction (spec §7.2).
 * Caller must already be inside a transaction.
 */
export async function lockAccount(client: SqlClient, accountId: string): Promise<void> {
  await lockAccounts(client, [accountId])
}

/**
 * Lock accounts in id order so opposite payment moves cannot deadlock (INV-07).
 * `SELECT … WHERE id IN (…) ORDER BY id FOR UPDATE`.
 */
export async function lockAccounts(client: SqlClient, accountIds: readonly string[]): Promise<void> {
  const unique = [...new Set(accountIds)]
  if (unique.length === 0) {
    throw new Error('lockAccounts requires at least one account id')
  }
  const result = await client.query<{ id: string }>(
    `SELECT id FROM accounts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
    [unique],
  )
  if (result.rows.length !== unique.length) {
    const found = new Set(result.rows.map((row) => row.id))
    const missing = unique.filter((id) => !found.has(id))
    throw new Error(`accounts not found for lock: ${missing.join(', ')}`)
  }
}
