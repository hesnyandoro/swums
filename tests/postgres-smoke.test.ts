import pg from 'pg'
import { describe, expect, it } from 'vitest'

const databaseUrl = process.env.DATABASE_URL

describe('postgres smoke', () => {
  it.skipIf(!databaseUrl)('connects to the pinned database and selects 1', async () => {
    const client = new pg.Client({ connectionString: databaseUrl })
    await client.connect()
    try {
      const result = await client.query<{ ok: number }>('select 1 as ok')
      expect(Number(result.rows[0]?.ok)).toBe(1)
    } finally {
      await client.end()
    }
  })
})
