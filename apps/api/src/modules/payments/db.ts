/// <reference types="@cloudflare/workers-types" />

import pg from 'pg'
import type { SqlClient } from '../ledger/types'

/**
 * Per-message Postgres client through Hyperdrive (spec §5.4).
 * Create and close inside the consumer; do not hold across messages.
 */
export async function connectAppRw(connectionString: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString })
  await client.connect()
  return client
}

/** Adapt node-postgres to the ledger SqlClient surface. */
export function asSqlClient(client: pg.Client): SqlClient {
  return {
    query: async <T extends Record<string, unknown> = Record<string, unknown>>(
      text: string,
      values?: readonly unknown[],
    ) => {
      const result = await client.query<T>(text, values ? [...values] : undefined)
      return { rows: result.rows, rowCount: result.rowCount }
    },
  }
}
