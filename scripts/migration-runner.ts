import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'

export const SQL_FILE = /^(\d{4})_([a-z0-9]+(?:_[a-z0-9]+)*)\.sql$/
export const MIN_SERVER_VERSION_NUM = 150000
export const MIGRATOR_ROLE = 'migrator'
const ADVISORY_LOCK_KEY = 41_103_001
const TRANSACTION_CONTROL = /^\s*(BEGIN|START\s+TRANSACTION|COMMIT|ROLLBACK)\s*;/im

export type SetName = 'bootstrap' | 'migrations' | 'grants' | 'supabase'
export type Target = 'local' | 'supabase'

type SetDefinition = {
  directory: string
  connection: 'admin' | 'migrator'
  tracked: boolean
}

// `migrations` is the only forward-only, tracked set. The others are idempotent and
// re-applied on every run, because restores use --no-owner --no-privileges and dumps
// carry no roles (spec §5.6, §10 R3).
export const SETS: Record<SetName, SetDefinition> = {
  bootstrap: { directory: 'bootstrap', connection: 'admin', tracked: false },
  migrations: { directory: 'migrations', connection: 'migrator', tracked: true },
  grants: { directory: 'grants', connection: 'migrator', tracked: false },
  supabase: { directory: 'supabase', connection: 'admin', tracked: false },
}

export const SET_ORDER: SetName[] = ['bootstrap', 'migrations', 'grants', 'supabase']

export function defaultSets(target: Target): SetName[] {
  return target === 'supabase' ? [...SET_ORDER] : ['bootstrap', 'migrations', 'grants']
}

export type SqlFile = {
  name: string
  version: number
  sql: string
  checksum: string
}

export type AppliedMigration = {
  version: number
  name: string
  checksum: string
}

export function normalizeSql(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

export function checksumOf(text: string): string {
  return createHash('sha256').update(normalizeSql(text), 'utf8').digest('hex')
}

export function parseSqlFiles(entries: { name: string; text: string }[]): SqlFile[] {
  const files = entries
    .filter((entry) => entry.name.endsWith('.sql'))
    .map((entry) => {
      const match = SQL_FILE.exec(entry.name)
      if (!match?.[1]) {
        throw new Error(`${entry.name}: SQL files must be named NNNN_lower_snake_case.sql`)
      }
      if (TRANSACTION_CONTROL.test(entry.text)) {
        throw new Error(`${entry.name}: the runner owns the transaction; remove BEGIN/COMMIT/ROLLBACK`)
      }
      return {
        name: entry.name,
        version: Number(match[1]),
        sql: normalizeSql(entry.text),
        checksum: checksumOf(entry.text),
      }
    })
    .sort((a, b) => a.version - b.version || a.name.localeCompare(b.name))

  files.forEach((file, index) => {
    if (file.version !== index + 1) {
      const previous = files[index - 1]
      if (previous && previous.version === file.version) {
        throw new Error(`${previous.name} and ${file.name} share version ${file.version}`)
      }
      throw new Error(`${file.name}: expected version ${String(index + 1).padStart(4, '0')}; versions run 0001..n with no gaps`)
    }
  })
  return files
}

export function loadSqlFiles(directory: string): SqlFile[] {
  return parseSqlFiles(
    readdirSync(directory).map((name) => ({ name, text: readFileSync(join(directory, name), 'utf8') })),
  )
}

// Applied history must be an exact prefix of the files on disk: forward-only, no edits,
// no deletions, no out-of-order inserts.
export function pendingMigrations(files: SqlFile[], applied: AppliedMigration[]): SqlFile[] {
  const sorted = [...applied].sort((a, b) => a.version - b.version)
  sorted.forEach((row, index) => {
    const file = files[index]
    if (row.version !== index + 1) {
      throw new Error(`applied history has a gap or duplicate at version ${row.version}`)
    }
    if (!file) {
      throw new Error(`migration ${row.name} is applied but missing from db/migrations`)
    }
    if (file.name !== row.name) {
      throw new Error(`version ${row.version} was applied as ${row.name} but the file is now ${file.name}`)
    }
    if (file.checksum !== row.checksum) {
      throw new Error(`${row.name} was edited after it was applied (checksum differs); add a new migration instead`)
    }
  })
  return files.slice(sorted.length)
}

export type RunOptions = {
  root: string
  sets: SetName[]
  adminUrl?: string
  // When omitted, the admin connection runs `SET ROLE migrator` (local development only).
  migratorUrl?: string
  log?: (line: string) => void
}

export type RunReport = {
  applied: string[]
  alreadyApplied: string[]
  reapplied: string[]
}

export async function runMigrations(options: RunOptions): Promise<RunReport> {
  const log = options.log ?? (() => {})
  const report: RunReport = { applied: [], alreadyApplied: [], reapplied: [] }
  const sets = SET_ORDER.filter((name) => options.sets.includes(name))
  const loaded = new Map(sets.map((name) => [name, loadSqlFiles(join(options.root, SETS[name].directory))]))

  for (const name of sets) {
    const definition = SETS[name]
    const files = loaded.get(name) ?? []
    const client = await connect(definition.connection, options)
    try {
      await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY])
      try {
        if (definition.tracked) {
          await ensureHistoryTable(client)
          const applied = await client.query<AppliedMigration>(
            'SELECT version, name, checksum FROM swums_meta.schema_migrations ORDER BY version',
          )
          const pending = pendingMigrations(files, applied.rows)
          report.alreadyApplied.push(...applied.rows.map((row) => `${name}/${row.name}`))
          for (const file of pending) {
            await applyFile(client, name, file, true)
            report.applied.push(`${name}/${file.name}`)
            log(`applied ${name}/${file.name}`)
          }
        } else {
          for (const file of files) {
            await applyFile(client, name, file, false)
            report.reapplied.push(`${name}/${file.name}`)
            log(`ran ${name}/${file.name}`)
          }
        }
      } finally {
        await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY])
      }
    } finally {
      await client.end()
    }
  }
  return report
}

async function connect(kind: 'admin' | 'migrator', options: RunOptions): Promise<pg.Client> {
  const url = kind === 'migrator' && options.migratorUrl ? options.migratorUrl : options.adminUrl
  if (!url) {
    throw new Error(
      kind === 'admin'
        ? 'an admin connection (DATABASE_ADMIN_URL or DATABASE_URL) is required for the bootstrap and supabase sets'
        : 'set DATABASE_MIGRATOR_URL, or an admin URL that may SET ROLE migrator',
    )
  }
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    const version = await client.query<{ server_version_num: string }>('SHOW server_version_num')
    const versionNum = Number(version.rows[0]?.server_version_num)
    if (!(versionNum >= MIN_SERVER_VERSION_NUM)) {
      throw new Error(`Postgres ${versionNum} is older than the pinned major version 15`)
    }
    if (kind === 'migrator') {
      if (!options.migratorUrl) {
        await client.query(`SET ROLE ${MIGRATOR_ROLE}`)
      }
      const who = await client.query<{ current_user: string }>('SELECT current_user')
      const user = who.rows[0]?.current_user
      if (user !== MIGRATOR_ROLE) {
        throw new Error(`schema changes must run as ${MIGRATOR_ROLE}, not ${user}, so it owns every table`)
      }
    }
    return client
  } catch (error) {
    await client.end()
    throw error
  }
}

async function ensureHistoryTable(client: pg.Client): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS swums_meta.schema_migrations (
      version integer PRIMARY KEY CHECK (version > 0),
      name text NOT NULL UNIQUE,
      checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
      applied_at timestamptz NOT NULL DEFAULT now(),
      applied_by text NOT NULL DEFAULT current_user
    )`)
}

async function applyFile(client: pg.Client, set: SetName, file: SqlFile, tracked: boolean): Promise<void> {
  await client.query('BEGIN')
  try {
    await client.query("SET LOCAL lock_timeout = '10s'")
    await client.query('SET LOCAL search_path = public')
    await client.query(file.sql)
    if (tracked) {
      await client.query('INSERT INTO swums_meta.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [
        file.version,
        file.name,
        file.checksum,
      ])
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`${set}/${file.name}: ${message}`, { cause: error })
  }
}
