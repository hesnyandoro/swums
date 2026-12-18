import { appendFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadSqlFiles, runMigrations, type SetName } from '../scripts/migration-runner'

// Needs a trust-auth Postgres superuser URL (CI service container, compose.yaml).
const baseUrl = process.env.DATABASE_URL
const dbRoot = fileURLToPath(new URL('../db', import.meta.url))
const localSets: SetName[] = ['bootstrap', 'migrations', 'grants']
const suffix = `${process.pid}_${Date.now()}`

const SCHEMA_A_TABLES = [
  'accounts',
  'audit_log',
  'billing_settings',
  'customers',
  'meter_assignments',
  'meter_readings',
  'meter_swaps',
  'meters',
  'properties',
  'staff_users',
  'tariff_slabs',
  'tariffs',
]

const APP_RW_PRIVILEGES: Record<string, string> = {
  accounts: 'INSERT,SELECT,UPDATE',
  allocations: 'INSERT,SELECT',
  audit_log: 'INSERT,SELECT',
  billing_run_items: 'INSERT,SELECT,UPDATE',
  billing_runs: 'INSERT,SELECT,UPDATE',
  billing_settings: 'INSERT,SELECT',
  customers: 'INSERT,SELECT,UPDATE',
  customer_identities: 'INSERT,SELECT,UPDATE',
  heartbeat: 'INSERT,SELECT,UPDATE',
  invoice_lines: 'INSERT,SELECT,UPDATE',
  invoices: 'INSERT,SELECT,UPDATE',
  late_fee_job_runs: 'INSERT,SELECT,UPDATE',
  late_fees: 'INSERT,SELECT,UPDATE',
  ledger_entries: 'INSERT,SELECT',
  meter_assignments: 'INSERT,SELECT,UPDATE',
  meter_readings: 'INSERT,SELECT,UPDATE',
  meter_swaps: 'INSERT,SELECT,UPDATE',
  meters: 'INSERT,SELECT,UPDATE',
  notes: 'INSERT,SELECT,UPDATE',
  notifications: 'INSERT,SELECT,UPDATE',
  payment_corrections: 'INSERT,SELECT',
  payment_intents: 'INSERT,SELECT,UPDATE',
  payments: 'INSERT,SELECT,UPDATE',
  properties: 'INSERT,SELECT,UPDATE',
  staff_users: 'INSERT,SELECT,UPDATE',
  statement_imports: 'INSERT,SELECT,UPDATE',
  statement_rows: 'INSERT,SELECT',
  tariff_slabs: 'DELETE,INSERT,SELECT,UPDATE',
  tariffs: 'DELETE,INSERT,SELECT,UPDATE',
}

function urlFor(database: string, role?: string): string {
  const url = new URL(baseUrl ?? '')
  url.pathname = `/${database}`
  if (role) {
    url.username = role
    url.password = ''
  }
  return url.toString()
}

async function connect(database: string, role?: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: urlFor(database, role) })
  await client.connect()
  return client
}

async function pgCode(work: Promise<unknown>): Promise<string> {
  try {
    await work
  } catch (error) {
    return String((error as { code?: string }).code)
  }
  throw new Error('expected a Postgres error')
}

async function createDatabase(name: string): Promise<void> {
  const admin = new pg.Client({ connectionString: baseUrl })
  await admin.connect()
  try {
    await admin.query(`CREATE DATABASE ${name}`)
  } finally {
    await admin.end()
  }
}

async function dropDatabase(name: string): Promise<void> {
  const admin = new pg.Client({ connectionString: baseUrl })
  await admin.connect()
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
  } finally {
    await admin.end()
  }
}

function migrate(database: string, root = dbRoot, sets = localSets) {
  return runMigrations({ root, sets, adminUrl: urlFor(database), migratorUrl: urlFor(database, 'migrator') })
}

describe.skipIf(!baseUrl)('migration runner on real Postgres', () => {
  const database = `swums_b103_runner_${suffix}`
  const scratchRoots: string[] = []

  function scratchRoot(): string {
    const root = mkdtempSync(join(tmpdir(), 'swums-db-'))
    cpSync(dbRoot, root, { recursive: true })
    scratchRoots.push(root)
    return root
  }

  beforeAll(async () => {
    await createDatabase(database)
  })

  afterAll(async () => {
    await dropDatabase(database)
    for (const root of scratchRoots) rmSync(root, { recursive: true, force: true })
  })

  it('applies every migration to an empty database, then a re-run applies nothing', async () => {
    const expected = loadSqlFiles(join(dbRoot, 'migrations')).map((file) => `migrations/${file.name}`)
    const first = await migrate(database)
    expect(first.applied).toEqual(expected)
    expect(first.alreadyApplied).toEqual([])

    const admin = await connect(database)
    try {
      const before = await admin.query('SELECT version, name, checksum, applied_at, applied_by FROM swums_meta.schema_migrations ORDER BY version')
      expect(before.rows.map((row) => row.applied_by)).toEqual(expected.map(() => 'migrator'))

      const second = await migrate(database)
      expect(second.applied).toEqual([])
      expect(second.alreadyApplied).toEqual(expected)
      expect(second.reapplied.length).toBeGreaterThan(0)

      const after = await admin.query('SELECT version, name, checksum, applied_at, applied_by FROM swums_meta.schema_migrations ORDER BY version')
      expect(after.rows).toEqual(before.rows)
    } finally {
      await admin.end()
    }
  })

  it('applies a new migration exactly once', async () => {
    const root = scratchRoot()
    // Next free version after the highest committed migration (currently 0018).
    writeFileSync(join(root, 'migrations', '0019_runner_probe.sql'), 'CREATE TABLE runner_probe (id integer PRIMARY KEY);\n')
    expect((await migrate(database, root, ['migrations'])).applied).toEqual(['migrations/0019_runner_probe.sql'])
    expect((await migrate(database, root, ['migrations'])).applied).toEqual([])
  })

  it('refuses to run when an applied migration was edited', async () => {
    const root = scratchRoot()
    appendFileSync(join(root, 'migrations', '0001_common.sql'), '\n-- edited after apply\n')
    await expect(migrate(database, root, ['migrations'])).rejects.toThrow(/0001_common.sql was edited after it was applied/)
  })

  it('rolls back a failing migration and records nothing for it', async () => {
    const root = scratchRoot()
    writeFileSync(join(root, 'migrations', '0019_runner_probe.sql'), 'CREATE TABLE runner_probe (id integer PRIMARY KEY);\n')
    writeFileSync(
      join(root, 'migrations', '0020_broken.sql'),
      'CREATE TABLE half_done (id integer);\nSELECT * FROM table_that_does_not_exist;\n',
    )
    await expect(migrate(database, root, ['migrations'])).rejects.toThrow(/migrations\/0020_broken.sql/)
    const admin = await connect(database)
    try {
      const history = await admin.query("SELECT 1 FROM swums_meta.schema_migrations WHERE name = '0020_broken.sql'")
      expect(history.rowCount).toBe(0)
      const table = await admin.query("SELECT to_regclass('public.half_done') AS name")
      expect(table.rows[0]?.name).toBeNull()
    } finally {
      await admin.end()
    }
  })

  it('refuses to run schema migrations as anyone but migrator', async () => {
    await expect(
      runMigrations({ root: dbRoot, sets: ['migrations'], migratorUrl: urlFor(database) }),
    ).rejects.toThrow(/must run as migrator/)
  })
})

describe.skipIf(!baseUrl)('schema A roles and constraints', () => {
  const database = `swums_b103_schema_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let backup: pg.Client

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    admin = await connect(database)
    app = await connect(database, 'app_rw')
    backup = await connect(database, 'backup_ro')
  })

  afterAll(async () => {
    await Promise.all([admin?.end(), app?.end(), backup?.end()])
    await dropDatabase(database)
  })

  it('runs on the pinned Postgres major version', async () => {
    const result = await admin.query<{ server_version_num: string }>('SHOW server_version_num')
    expect(Math.floor(Number(result.rows[0]?.server_version_num) / 10000)).toBe(15)
  })

  it('creates every schema A table, owned by migrator', async () => {
    const result = await admin.query<{ tablename: string; tableowner: string }>(
      `SELECT tablename, tableowner FROM pg_tables
        WHERE schemaname = 'public' AND tablename = ANY($1::text[])
        ORDER BY tablename`,
      [SCHEMA_A_TABLES],
    )
    expect(result.rows.map((row) => row.tablename)).toEqual(SCHEMA_A_TABLES)
    expect(new Set(result.rows.map((row) => row.tableowner))).toEqual(new Set(['migrator']))
  })

  it('gives the three roles no elevated attributes', async () => {
    const result = await admin.query(
      `SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls, rolcanlogin
         FROM pg_roles WHERE rolname IN ('migrator', 'app_rw', 'backup_ro') ORDER BY rolname`,
    )
    expect(result.rows).toEqual(
      ['app_rw', 'backup_ro', 'migrator'].map((rolname) => ({
        rolname,
        rolsuper: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
        rolbypassrls: false,
        rolcanlogin: true,
      })),
    )
    const memberships = await admin.query(
      `SELECT member.rolname AS member, parent.rolname AS parent
         FROM pg_auth_members m
         JOIN pg_roles member ON member.oid = m.member
         JOIN pg_roles parent ON parent.oid = m.roleid
        WHERE member.rolname IN ('migrator', 'app_rw', 'backup_ro')`,
    )
    expect(memberships.rows).toEqual([{ member: 'backup_ro', parent: 'pg_read_all_data' }])
  })

  it('grants app_rw exactly the documented table privileges', async () => {
    const result = await admin.query<{ table_name: string; privileges: string }>(
      `SELECT table_name, string_agg(privilege_type, ',' ORDER BY privilege_type) AS privileges
         FROM information_schema.table_privileges
        WHERE grantee = 'app_rw' AND table_schema IN ('public', 'swums_meta')
        GROUP BY table_name ORDER BY table_name`,
    )
    expect(Object.fromEntries(result.rows.map((row) => [row.table_name, row.privileges]))).toEqual(APP_RW_PRIVILEGES)
  })

  it('stops app_rw from running DDL', async () => {
    const statements = [
      'CREATE TABLE app_rw_probe (id integer)',
      'ALTER TABLE customers ADD COLUMN probe text',
      'ALTER TABLE audit_log DISABLE TRIGGER ALL',
      'CREATE INDEX customers_probe_idx ON customers (name)',
      'DROP TABLE audit_log',
      'CREATE SCHEMA app_rw_probe',
      'CREATE FUNCTION app_rw_probe() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$',
      'TRUNCATE audit_log',
    ]
    for (const statement of statements) {
      expect(await pgCode(app.query(statement)), statement).toBe('42501')
    }
    // A non-owner GRANT only warns, so assert it had no effect.
    await app.query('GRANT SELECT ON customers TO PUBLIC')
    const leaked = await admin.query("SELECT has_table_privilege('public', 'customers', 'SELECT') AS granted")
    expect(leaked.rows[0]?.granted).toBe(false)
  })

  it('keeps audit_log and billing_settings append-only for app_rw', async () => {
    const inserted = await app.query<{ id: string }>(
      `INSERT INTO audit_log (actor_kind, action, entity_type, entity_id, new_values)
       VALUES ('SYSTEM', 'schema.probe', 'probe', 'b103', '{"ok": true}') RETURNING id`,
    )
    const id = inserted.rows[0]?.id
    expect((await app.query('SELECT action FROM audit_log WHERE id = $1', [id])).rows).toEqual([{ action: 'schema.probe' }])
    expect(await pgCode(app.query("UPDATE audit_log SET action = 'schema.changed' WHERE id = $1", [id]))).toBe('42501')
    expect(await pgCode(app.query('DELETE FROM audit_log WHERE id = $1', [id]))).toBe('42501')

    await app.query("INSERT INTO billing_settings (effective_from) VALUES ('2027-01-01')")
    expect(await pgCode(app.query('UPDATE billing_settings SET late_fee_kes = 0'))).toBe('42501')
    expect(await pgCode(app.query('DELETE FROM billing_settings'))).toBe('42501')
  })

  it('hides migration history from app_rw', async () => {
    expect(await pgCode(app.query('SELECT * FROM swums_meta.schema_migrations'))).toBe('42501')
  })

  it('lets backup_ro read every table and write nothing', async () => {
    for (const table of [...SCHEMA_A_TABLES, 'swums_meta.schema_migrations']) {
      await expect(backup.query(`SELECT count(*) FROM ${table}`)).resolves.toBeDefined()
    }
    expect(await pgCode(backup.query("INSERT INTO customers (name) VALUES ('Synthetic Reader')"))).toBe('42501')
    expect(await pgCode(backup.query('UPDATE customers SET name = name'))).toBe('42501')
    expect(await pgCode(backup.query('CREATE TABLE backup_probe (id integer)'))).toBe('42501')
  })

  describe('constraints as app_rw', () => {
    let customerId: string
    let propertyId: string
    let accountId: string
    let staffId: string

    async function newMeter(serial: string): Promise<string> {
      const meter = await app.query<{ id: string }>(
        `INSERT INTO meters (serial_number, property_id, dial_digits, initial_reading_m3)
         VALUES ($1, $2, 5, 12.345) RETURNING id`,
        [serial, propertyId],
      )
      return meter.rows[0]!.id
    }

    async function newAccount(accountNumber: string): Promise<string> {
      const account = await app.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on)
         VALUES ($1, $2, $3, '2026-11-10') RETURNING id`,
        [accountNumber, customerId, propertyId],
      )
      return account.rows[0]!.id
    }

    beforeAll(async () => {
      staffId = (
        await app.query<{ id: string }>(
          "INSERT INTO staff_users (email, role) VALUES ('clerk@example.invalid', 'BILLING_CLERK') RETURNING id",
        )
      ).rows[0]!.id
      customerId = (
        await app.query<{ id: string }>(
          "INSERT INTO customers (name, phone) VALUES ('Synthetic Resident', '+254700000001') RETURNING id",
        )
      ).rows[0]!.id
      propertyId = (
        await app.query<{ id: string }>(
          "INSERT INTO properties (address, owner_customer_id) VALUES ('Synthetic Estate, House 1', $1) RETURNING id",
          [customerId],
        )
      ).rows[0]!.id
      accountId = await newAccount('H1')
    })

    it('stores customers with an English default and a +254 phone', async () => {
      const row = await app.query('SELECT language, status FROM customers WHERE id = $1', [customerId])
      expect(row.rows[0]).toEqual({ language: 'en', status: 'ACTIVE' })
      await app.query("UPDATE customers SET language = 'sw' WHERE id = $1", [customerId])
      expect(await pgCode(app.query("UPDATE customers SET language = 'fr' WHERE id = $1", [customerId]))).toBe('23514')
      expect(await pgCode(app.query("INSERT INTO customers (name, phone) VALUES ('Synthetic', '0700000002')"))).toBe('23514')
      expect(await pgCode(app.query("INSERT INTO customers (name) VALUES ('  ')"))).toBe('23514')
      expect(
        await pgCode(app.query("INSERT INTO customers (name, id_number_hmac) VALUES ('Synthetic', '\\x01')")),
      ).toBe('23514')
      await app.query("INSERT INTO customers (name) VALUES ('Synthetic No Phone')")
    })

    it('keeps account numbers unique and closure consistent', async () => {
      expect(await pgCode(newAccount('H1'))).toBe('23505')
      expect(await pgCode(newAccount('h2'))).toBe('23514')
      expect(await pgCode(app.query("UPDATE accounts SET status = 'CLOSED' WHERE id = $1", [accountId]))).toBe('23514')
      expect(
        await pgCode(app.query("UPDATE accounts SET tariff_category = 'RESORT' WHERE id = $1", [accountId])),
      ).toBe('23514')
      const closed = await newAccount('H1-OLD')
      await app.query("UPDATE accounts SET status = 'CLOSED', closed_on = '2026-12-01' WHERE id = $1", [closed])
    })

    it('rejects meters whose initial reading does not fit the dials', async () => {
      await newMeter('SYN-0001')
      expect(await pgCode(newMeter('SYN-0001'))).toBe('23505')
      expect(
        await pgCode(
          app.query(
            "INSERT INTO meters (serial_number, property_id, dial_digits, initial_reading_m3) VALUES ('SYN-0002', $1, 4, 10000)",
            [propertyId],
          ),
        ),
      ).toBe('23514')
      expect(
        await pgCode(
          app.query("INSERT INTO meters (serial_number, dial_digits, initial_reading_m3) VALUES ('SYN-0003', 5, 0)"),
        ),
      ).toBe('23514')
    })

    it('allows one open assignment per account and per meter, with no overlapping history', async () => {
      const first = await newMeter('SYN-0101')
      const second = await newMeter('SYN-0102')
      await app.query("INSERT INTO meter_assignments (account_id, meter_id, from_date) VALUES ($1, $2, '2026-11-10')", [
        accountId,
        first,
      ])
      expect(
        await pgCode(
          app.query("INSERT INTO meter_assignments (account_id, meter_id, from_date) VALUES ($1, $2, '2026-12-01')", [
            accountId,
            second,
          ]),
        ),
      ).toMatch(/^(23505|23P01)$/)

      // A swap closes the old row on the swap date and opens the new one on the same date.
      await app.query("UPDATE meter_assignments SET to_date = '2026-12-20' WHERE meter_id = $1", [first])
      await app.query("INSERT INTO meter_assignments (account_id, meter_id, from_date) VALUES ($1, $2, '2026-12-20')", [
        accountId,
        second,
      ])
      await app.query(
        `INSERT INTO meter_swaps (account_id, old_meter_id, new_meter_id, old_final_reading_m3, new_initial_reading_m3, swap_date)
         VALUES ($1, $2, $3, 40.5, 0, '2026-12-20')`,
        [accountId, first, second],
      )

      const other = await newAccount('H2')
      expect(
        await pgCode(
          app.query(
            "INSERT INTO meter_assignments (account_id, meter_id, from_date, to_date) VALUES ($1, $2, '2026-12-01', '2027-01-01')",
            [other, first],
          ),
        ),
      ).toBe('23P01')
      expect(
        await pgCode(
          app.query("INSERT INTO meter_assignments (account_id, meter_id, from_date, to_date) VALUES ($1, $2, '2027-01-01', '2027-01-01')", [
            other,
            first,
          ]),
        ),
      ).toBe('23514')
      expect(
        await pgCode(
          app.query(
            `INSERT INTO meter_swaps (account_id, old_meter_id, new_meter_id, old_final_reading_m3, new_initial_reading_m3, swap_date)
             VALUES ($1, $2, $2, 1, 0, '2026-12-20')`,
            [accountId, first],
          ),
        ),
      ).toBe('23514')
    })

    it('enforces reading rounds, values and idempotency keys', async () => {
      const meter = await newMeter('SYN-0201')
      const insert = (values: string, params: unknown[] = []) =>
        app.query(
          `INSERT INTO meter_readings (meter_id, reading_value, reading_date, round_date, source, client_reading_id, exception_code)
           VALUES ($1, ${values})`,
          [meter, ...params],
        )
      const key = '00000000-0000-4000-8000-000000000001'

      await insert("25.5, '2027-01-23', '2027-01-25', 'FIELD_APP', $2, 'NONE'", [key])
      expect(await pgCode(insert("25.5, '2027-01-23', '2027-01-25', 'FIELD_APP', $2, 'NONE'", [key]))).toBe('23505')
      expect(await pgCode(insert("25.5, '2027-01-23', '2027-02-25', 'ADMIN_ENTRY', NULL, 'NONE'"))).toBe('23514')
      expect(await pgCode(insert("25.5, '2027-01-10', '2027-01-24', 'ADMIN_ENTRY', NULL, 'NONE'"))).toBe('23514')
      await insert("25.5, '2027-01-10', '2026-12-25', 'ADMIN_ENTRY', NULL, 'NONE'")
      expect(await pgCode(insert("NULL, '2027-01-23', '2027-01-25', 'ADMIN_ENTRY', NULL, 'NONE'"))).toBe('23514')
      await insert("NULL, '2027-01-23', '2027-01-25', 'ADMIN_ENTRY', NULL, 'NO_ACCESS'")
      expect(await pgCode(insert("-1, '2027-01-23', '2027-01-25', 'ADMIN_ENTRY', NULL, 'NONE'"))).toBe('23514')
      expect(await pgCode(insert("1, '2027-01-23', '2027-01-25', 'FIELD_APP', NULL, 'NONE'"))).toBe('23514')
      expect(await pgCode(insert("1, '2027-01-23', '2027-01-25', 'ADMIN_ENTRY', NULL, 'GUESSED'"))).toBe('23514')
    })

    it('publishes a valid tariff and then keeps it immutable', async () => {
      const draft = await app.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source)
         VALUES ('Domestic', 1, 'DOMESTIC', '2024-03-08', 'GN 2703') RETURNING id`,
      )
      const tariffId = draft.rows[0]!.id
      await app.query(
        `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3) VALUES
           ($1, 1, 6, 120), ($1, 2, 20, 135), ($1, 3, 50, 152), ($1, 4, 100, 157), ($1, 5, 300, 162), ($1, 6, NULL, 170)`,
        [tariffId],
      )
      await app.query(
        "UPDATE tariffs SET status = 'PUBLISHED', published_at = now(), published_by = $2 WHERE id = $1",
        [tariffId, staffId],
      )

      expect(await pgCode(app.query('UPDATE tariff_slabs SET rate_per_m3 = 1 WHERE tariff_id = $1', [tariffId]))).toBe('23514')
      expect(await pgCode(app.query('DELETE FROM tariff_slabs WHERE tariff_id = $1', [tariffId]))).toBe('23514')
      expect(
        await pgCode(app.query('INSERT INTO tariff_slabs (tariff_id, slab_no, rate_per_m3) VALUES ($1, 7, 1)', [tariffId])),
      ).toBe('23514')
      expect(await pgCode(app.query("UPDATE tariffs SET name = 'Edited' WHERE id = $1", [tariffId]))).toBe('23514')
      expect(await pgCode(app.query("UPDATE tariffs SET status = 'DRAFT', published_at = NULL WHERE id = $1", [tariffId]))).toBe(
        '23514',
      )
      expect(await pgCode(app.query('DELETE FROM tariffs WHERE id = $1', [tariffId]))).toBe('23514')

      const next = await app.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source)
         VALUES ('Domestic', 2, 'DOMESTIC', '2027-07-01', 'Approved successor') RETURNING id`,
      )
      const nextId = next.rows[0]!.id
      await app.query('INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3) VALUES ($1, 1, NULL, 150)', [nextId])
      const publish = (id: string) =>
        app.query("UPDATE tariffs SET status = 'PUBLISHED', published_at = now() WHERE id = $1", [id])
      expect(await pgCode(publish(nextId))).toBe('23P01')

      await app.query("UPDATE tariffs SET expiry_date = '2027-06-30' WHERE id = $1", [tariffId])
      expect(await pgCode(app.query("UPDATE tariffs SET expiry_date = '2027-07-31' WHERE id = $1", [tariffId]))).toBe('23514')
      await publish(nextId)
      await app.query("UPDATE tariffs SET status = 'RETIRED' WHERE id = $1", [tariffId])
    })

    it('refuses to publish malformed slab ladders', async () => {
      const cases: [string, string][] = [
        ['no slabs', ''],
        ['gap in slab_no', '($1, 1, 6, 120), ($1, 3, NULL, 135)'],
        ['open slab not last', '($1, 1, NULL, 120), ($1, 2, 20, 135)'],
        ['two open slabs', '($1, 1, NULL, 120), ($1, 2, NULL, 135)'],
        ['limits not increasing', '($1, 1, 20, 120), ($1, 2, 20, 135), ($1, 3, NULL, 152)'],
      ]
      for (const [index, [label, slabs]] of cases.entries()) {
        const draft = await app.query<{ id: string }>(
          `INSERT INTO tariffs (name, version, customer_category, effective_date, source)
           VALUES ($1, $2, 'COMMERCIAL', '2030-01-01', 'Synthetic') RETURNING id`,
          [label, index + 1],
        )
        const id = draft.rows[0]!.id
        if (slabs) {
          await app.query(`INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3) VALUES ${slabs}`, [id])
        }
        expect(
          await pgCode(app.query("UPDATE tariffs SET status = 'PUBLISHED', published_at = now() WHERE id = $1", [id])),
          label,
        ).toBe('23514')
        await app.query('DELETE FROM tariffs WHERE id = $1', [id])
      }
    })

    it('defaults billing settings to the launch values and allows no deposit', async () => {
      const row = await app.query(
        `INSERT INTO billing_settings (effective_from, created_by) VALUES ('2027-02-01', $1)
         RETURNING late_fee_kes, deposit_kes, reconnection_fee_kes, vat_enabled, due_day,
                   proof_days_before_due, reminder_days, late_fee_day, late_fee_block_alert_days`,
        [staffId],
      )
      expect(row.rows[0]).toEqual({
        late_fee_kes: '150.00',
        deposit_kes: '0.00',
        reconnection_fee_kes: '0.00',
        vat_enabled: false,
        due_day: 15,
        proof_days_before_due: 3,
        reminder_days: [12, 15],
        late_fee_day: 16,
        late_fee_block_alert_days: 4,
      })
      const invalid = [
        'deposit_kes = 2500',
        'late_fee_day = 15',
        'due_day = 30',
        'proof_days_before_due = 15',
        "reminder_days = '{12,16}'",
        'vat_enabled = true',
        'late_fee_block_alert_days = 13',
      ]
      for (const [index, assignment] of invalid.entries()) {
        const [column, value] = assignment.split(' = ')
        expect(
          await pgCode(
            app.query(`INSERT INTO billing_settings (effective_from, ${column}) VALUES ($1, ${value})`, [
              `2028-0${index + 1}-01`,
            ]),
          ),
          assignment,
        ).toBe('23514')
      }
    })

    it('requires staff e-mails in lower case and audit actors that match their kind', async () => {
      expect(await pgCode(app.query("INSERT INTO staff_users (email, role) VALUES ('Admin@Example.invalid', 'ADMIN')"))).toBe('23514')
      expect(await pgCode(app.query("INSERT INTO staff_users (email, role) VALUES ('clerk@example.invalid', 'ADMIN')"))).toBe('23505')
      expect(await pgCode(app.query("INSERT INTO staff_users (email, role) VALUES ('root@example.invalid', 'ROOT')"))).toBe('23514')
      expect(
        await pgCode(app.query("INSERT INTO audit_log (actor_kind, action, entity_type, entity_id) VALUES ('STAFF', 'a.b', 'x', '1')")),
      ).toBe('23514')
      await app.query(
        "INSERT INTO audit_log (actor_kind, actor_staff_id, action, entity_type, entity_id, reason) VALUES ('STAFF', $1, 'tariff.publish', 'tariff', 'synthetic', 'probe')",
        [staffId],
      )
    })
  })

  describe('supabase set', () => {
    const createdRoles: string[] = []

    beforeAll(async () => {
      for (const role of ['anon', 'authenticated']) {
        const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])
        if (exists.rowCount === 0) {
          await admin.query(`CREATE ROLE ${role} NOLOGIN`)
          createdRoles.push(role)
        }
        await admin.query(`GRANT SELECT, INSERT ON customers, audit_log TO ${role}`)
      }
    })

    afterAll(async () => {
      for (const role of createdRoles) {
        await admin.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${role}`)
        await admin.query(`DROP ROLE ${role}`).catch(() => undefined)
      }
    })

    it('revokes Supabase Data API roles from every SWUMS table', async () => {
      await runMigrations({ root: dbRoot, sets: ['supabase'], adminUrl: urlFor(database) })
      const result = await admin.query(
        `SELECT grantee, table_name FROM information_schema.table_privileges
          WHERE grantee IN ('anon', 'authenticated') AND table_schema IN ('public', 'swums_meta')`,
      )
      expect(result.rows).toEqual([])
    })
  })
})
