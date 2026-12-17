import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  SETS,
  checksumOf,
  defaultSets,
  loadSqlFiles,
  parseSqlFiles,
  pendingMigrations,
  type SqlFile,
} from '../scripts/migration-runner'

const dbRoot = new URL('../db/', import.meta.url).pathname

function files(...names: string[]): SqlFile[] {
  return parseSqlFiles(names.map((name) => ({ name, text: `-- ${name}\nSELECT 1;\n` })))
}

describe('migration runner: file sets', () => {
  it('loads every committed set with contiguous versions from 0001', () => {
    for (const set of Object.values(SETS)) {
      const loaded = loadSqlFiles(`${dbRoot}${set.directory}`)
      expect(loaded.length).toBeGreaterThan(0)
      expect(loaded.map((file) => file.version)).toEqual(loaded.map((_, index) => index + 1))
    }
  })

  it('orders by version, not by directory listing', () => {
    expect(files('0002_b.sql', '0001_a.sql').map((file) => file.name)).toEqual(['0001_a.sql', '0002_b.sql'])
  })

  it('ignores non-SQL files such as a README', () => {
    expect(parseSqlFiles([{ name: 'README.md', text: '# notes' }])).toEqual([])
  })

  it('rejects names outside NNNN_lower_snake_case.sql', () => {
    expect(() => files('1_customers.sql')).toThrow(/NNNN_lower_snake_case/)
    expect(() => files('0001_Customers.sql')).toThrow(/NNNN_lower_snake_case/)
    expect(() => files('0001-customers.sql')).toThrow(/NNNN_lower_snake_case/)
  })

  it('rejects duplicate versions and gaps', () => {
    expect(() => files('0001_a.sql', '0001_b.sql')).toThrow(/share version 1/)
    expect(() => files('0001_a.sql', '0003_c.sql')).toThrow(/expected version 0002/)
    expect(() => files('0002_b.sql')).toThrow(/expected version 0001/)
  })

  it('rejects files that manage their own transaction', () => {
    for (const statement of ['BEGIN;', 'commit;', 'ROLLBACK ;', 'START TRANSACTION;']) {
      expect(() => parseSqlFiles([{ name: '0001_a.sql', text: `SELECT 1;\n${statement}\n` }])).toThrow(
        /runner owns the transaction/,
      )
    }
    const plpgsql = 'DO $$\nBEGIN\n  BEGIN\n    NULL;\n  EXCEPTION WHEN others THEN NULL;\n  END;\nEND\n$$;\n'
    expect(() => parseSqlFiles([{ name: '0001_a.sql', text: plpgsql }])).not.toThrow()
  })

  it('checksums ignore CRLF so a Windows checkout matches CI', () => {
    expect(checksumOf('SELECT 1;\r\nSELECT 2;\r\n')).toBe(checksumOf('SELECT 1;\nSELECT 2;\n'))
    expect(checksumOf('SELECT 1;')).not.toBe(checksumOf('SELECT 2;'))
  })

  it('applies the Supabase set only for the supabase target', () => {
    expect(defaultSets('local')).toEqual(['bootstrap', 'migrations', 'grants'])
    expect(defaultSets('supabase')).toEqual(['bootstrap', 'migrations', 'grants', 'supabase'])
    expect(SETS.migrations).toMatchObject({ connection: 'migrator', tracked: true })
    expect(SETS.bootstrap).toMatchObject({ connection: 'admin', tracked: false })
  })
})

describe('migration runner: forward-only history', () => {
  const onDisk = files('0001_a.sql', '0002_b.sql', '0003_c.sql')
  const applied = (count: number) =>
    onDisk.slice(0, count).map((file) => ({ version: file.version, name: file.name, checksum: file.checksum }))

  it('returns only the files after the applied prefix', () => {
    expect(pendingMigrations(onDisk, []).map((file) => file.name)).toEqual(['0001_a.sql', '0002_b.sql', '0003_c.sql'])
    expect(pendingMigrations(onDisk, applied(2)).map((file) => file.name)).toEqual(['0003_c.sql'])
    expect(pendingMigrations(onDisk, applied(3))).toEqual([])
  })

  it('fails when an applied migration was edited', () => {
    const history = applied(2)
    history[1] = { ...history[1]!, checksum: checksumOf('something else') }
    expect(() => pendingMigrations(onDisk, history)).toThrow(/0002_b.sql was edited after it was applied/)
  })

  it('fails when an applied migration was renamed or deleted', () => {
    const history = applied(2)
    history[1] = { ...history[1]!, name: '0002_renamed.sql' }
    expect(() => pendingMigrations(onDisk, history)).toThrow(/applied as 0002_renamed.sql/)
    expect(() => pendingMigrations(onDisk.slice(0, 1), applied(2))).toThrow(/missing from db\/migrations/)
  })
})

describe('pinned Postgres', () => {
  it('uses the same postgres image in CI and local compose', () => {
    const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
    const compose = readFileSync(new URL('../compose.yaml', import.meta.url), 'utf8')
    const ciImage = /image:\s*(postgres:\S+)/.exec(ci)?.[1]
    const composeImage = /image:\s*(postgres:\S+)/.exec(compose)?.[1]
    expect(ciImage).toBe('postgres:15.8')
    expect(composeImage).toBe(ciImage)
  })
})
