import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadSqlFiles, runMigrations, type SetName } from '../scripts/migration-runner'

// Needs a trust-auth Postgres superuser URL (CI service container, compose.yaml).
const baseUrl = process.env.DATABASE_URL
const dbRoot = fileURLToPath(new URL('../db', import.meta.url))
const localSets: SetName[] = ['bootstrap', 'migrations', 'grants']
const suffix = `${process.pid}_${Date.now()}`

const SCHEMA_B_TABLES = [
  'allocations',
  'billing_run_items',
  'billing_runs',
  'heartbeat',
  'invoice_lines',
  'invoices',
  'late_fees',
  'ledger_entries',
  'notes',
  'notifications',
  'payment_corrections',
  'payment_intents',
  'payments',
  'statement_imports',
  'statement_rows',
]

const APPEND_ONLY_TABLES = ['allocations', 'ledger_entries', 'payment_corrections'] as const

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

function migrate(database: string) {
  return runMigrations({ root: dbRoot, sets: localSets, adminUrl: urlFor(database), migratorUrl: urlFor(database, 'migrator') })
}

describe.skipIf(!baseUrl)('schema B empty-DB migrate and idempotent re-run', () => {
  const database = `swums_b108_migrate_${suffix}`

  beforeAll(async () => {
    await createDatabase(database)
  })

  afterAll(async () => {
    await dropDatabase(database)
  })

  it('applies Schema B on an empty database, then a re-run applies nothing', async () => {
    const expected = loadSqlFiles(`${dbRoot}/migrations`).map((file) => `migrations/${file.name}`)
    const first = await migrate(database)
    expect(first.applied).toEqual(expected)

    const second = await migrate(database)
    expect(second.applied).toEqual([])
    expect(second.alreadyApplied).toEqual(expected)

    const admin = await connect(database)
    try {
      const tables = await admin.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables
          WHERE schemaname = 'public' AND tablename = ANY($1::text[])
          ORDER BY tablename`,
        [SCHEMA_B_TABLES],
      )
      expect(tables.rows.map((row) => row.tablename)).toEqual(SCHEMA_B_TABLES)
    } finally {
      await admin.end()
    }
  })
})

describe.skipIf(!baseUrl)('INV-05 append-only ledger, allocations, posted invoices', () => {
  const database = `swums_b108_inv05_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let backup: pg.Client
  let accountId: string
  let staffId: string
  let tariffId: string
  let billingRunId: string

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    admin = await connect(database)
    app = await connect(database, 'app_rw')
    backup = await connect(database, 'backup_ro')

    staffId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('billing@example.invalid', 'ADMIN') RETURNING id",
      )
    ).rows[0]!.id
    const customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic Ledger Resident', '+254700000101') RETURNING id",
      )
    ).rows[0]!.id
    const propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address, owner_customer_id) VALUES ('Synthetic Estate, House L1', $1) RETURNING id",
        [customerId],
      )
    ).rows[0]!.id
    accountId = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
         VALUES ('L1', $1, $2, '2026-11-10', '2026-11-10') RETURNING id`,
        [customerId, propertyId],
      )
    ).rows[0]!.id

    const tariff = await app.query<{ id: string }>(
      `INSERT INTO tariffs (name, version, customer_category, effective_date, source)
       VALUES ('Domestic', 1, 'DOMESTIC', '2024-03-08', 'GN 2703') RETURNING id`,
    )
    tariffId = tariff.rows[0]!.id
    await app.query(
      `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3) VALUES
         ($1, 1, 6, 120), ($1, 2, NULL, 135)`,
      [tariffId],
    )
    await app.query(
      "UPDATE tariffs SET status = 'PUBLISHED', published_at = now(), published_by = $2 WHERE id = $1",
      [tariffId, staffId],
    )

    billingRunId = (
      await app.query<{ id: string }>(
        `INSERT INTO billing_runs (billing_period, status, initiated_by)
         VALUES ('2027-01', 'APPROVED', $1) RETURNING id`,
        [staffId],
      )
    ).rows[0]!.id
  })

  afterAll(async () => {
    await Promise.all([admin?.end(), app?.end(), backup?.end()])
    await dropDatabase(database)
  })

  async function insertLedger(params: {
    entryType: string
    amount: string
    referenceType: string
    referenceId: string
    postedAt?: string
  }): Promise<string> {
    const result = await app.query<{ id: string }>(
      `INSERT INTO ledger_entries (account_id, entry_type, amount_kes, reference_type, reference_id, posted_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7) RETURNING id`,
      [
        accountId,
        params.entryType,
        params.amount,
        params.referenceType,
        params.referenceId,
        params.postedAt ?? '2027-02-01T09:00:00+03',
        staffId,
      ],
    )
    return result.rows[0]!.id
  }

  it('INV-05 refuses UPDATE and DELETE on append-only tables as app_rw', async () => {
    const paymentId = (
      await app.query<{ id: string }>(
        `INSERT INTO payments (account_id, amount_kes, method, transaction_ref, paid_at, status)
         VALUES ($1, 720, 'PAYBILL', 'SYNREF001', '2027-02-02T10:00:00+03', 'CONFIRMED') RETURNING id`,
        [accountId],
      )
    ).rows[0]!.id

    const debitId = await insertLedger({
      entryType: 'INVOICE',
      amount: '720',
      referenceType: 'INVOICE',
      referenceId: '00000000-0000-4000-8000-0000000000a1',
    })
    const creditId = await insertLedger({
      entryType: 'PAYMENT',
      amount: '-720',
      referenceType: 'PAYMENT',
      referenceId: paymentId,
      postedAt: '2027-02-02T10:00:00+03',
    })
    const allocationId = (
      await app.query<{ id: string }>(
        `INSERT INTO allocations (credit_entry_id, debit_entry_id, amount_kes, credited_at)
         VALUES ($1, $2, 720, '2027-02-02T10:00:00+03') RETURNING id`,
        [creditId, debitId],
      )
    ).rows[0]!.id
    const correctionId = (
      await app.query<{ id: string }>(
        `INSERT INTO payment_corrections (payment_id, kind, from_account_id, reason, approved_by)
         VALUES ($1, 'REVERSE', $2, 'Synthetic reverse probe', $3) RETURNING id`,
        [paymentId, accountId, staffId],
      )
    ).rows[0]!.id

    for (const table of APPEND_ONLY_TABLES) {
      expect(await pgCode(app.query(`UPDATE ${table} SET created_at = created_at`)), `${table} update`).toBe('42501')
      expect(await pgCode(app.query(`DELETE FROM ${table}`)), `${table} delete`).toBe('42501')
    }

    // Triggers also block privileged roles (defense in depth).
    expect(await pgCode(admin.query('UPDATE ledger_entries SET amount_kes = 1 WHERE id = $1', [debitId]))).toBe('23514')
    expect(await pgCode(admin.query('DELETE FROM allocations WHERE id = $1', [allocationId]))).toBe('23514')
    expect(await pgCode(admin.query('UPDATE payment_corrections SET reason = $2 WHERE id = $1', [correctionId, 'x']))).toBe(
      '23514',
    )
  })

  it('INV-05 keeps posted invoices and lines immutable by trigger', async () => {
    const invoiceId = (
      await app.query<{ id: string }>(
        `INSERT INTO invoices (
           invoice_number, account_id, billing_run_id, billing_period, period_start, period_end,
           tariff_id, usage_m3, total_amount_kes, due_date, proof_cutoff_date, status
         ) VALUES (
           'INV-SYN-0001', $1, $2, '2027-01', '2026-12-25', '2027-01-25',
           $3, 5.5, 720, '2027-02-15', '2027-02-12', 'DRAFT'
         ) RETURNING id`,
        [accountId, billingRunId, tariffId],
      )
    ).rows[0]!.id

    await app.query(
      `INSERT INTO invoice_lines (invoice_id, line_type, description, quantity, unit_rate, amount_kes)
       VALUES ($1, 'WATER', 'Water charge', 5.5, 120, 720.135),
              ($1, 'ROUNDING', 'Half-up to whole shilling', NULL, NULL, -0.135)`,
      [invoiceId],
    )

    const amounts = await app.query<{ amount_kes: string }>(
      'SELECT amount_kes::text AS amount_kes FROM invoice_lines WHERE invoice_id = $1 ORDER BY line_type',
      [invoiceId],
    )
    expect(amounts.rows.map((row) => row.amount_kes)).toEqual(['-0.135', '720.135'])

    await app.query(
      "UPDATE invoices SET status = 'POSTED', posted_at = '2027-02-01T09:00:00+03' WHERE id = $1",
      [invoiceId],
    )

    expect(await pgCode(app.query("UPDATE invoices SET total_amount_kes = 1 WHERE id = $1", [invoiceId]))).toBe('23514')
    expect(await pgCode(app.query('DELETE FROM invoices WHERE id = $1', [invoiceId]))).toBe('42501')
    expect(await pgCode(admin.query('DELETE FROM invoices WHERE id = $1', [invoiceId]))).toBe('23514')
    expect(
      await pgCode(app.query('UPDATE invoice_lines SET amount_kes = 1 WHERE invoice_id = $1', [invoiceId])),
    ).toBe('23514')
    expect(
      await pgCode(
        app.query(
          `INSERT INTO invoice_lines (invoice_id, line_type, amount_kes) VALUES ($1, 'VAT', 0)`,
          [invoiceId],
        ),
      ),
    ).toBe('23514')
    expect(await pgCode(app.query('DELETE FROM invoice_lines WHERE invoice_id = $1', [invoiceId]))).toBe('42501')

    // Admin opt-out of late fee remains allowed on a posted invoice.
    await app.query('UPDATE invoices SET no_late_fee = true WHERE id = $1', [invoiceId])

    // B2.08: pdf_r2_key / pdf_sha256 may be filled once after POSTED; money fields stay locked.
    await app.query(
      `UPDATE invoices SET pdf_r2_key = 'invoices/2027-01/INV-SYN-0001.pdf', pdf_sha256 = $2 WHERE id = $1`,
      [invoiceId, 'a'.repeat(64)],
    )
    expect(
      await pgCode(
        app.query(
          `UPDATE invoices SET pdf_r2_key = 'invoices/2027-01/other.pdf', pdf_sha256 = $2 WHERE id = $1`,
          [invoiceId, 'b'.repeat(64)],
        ),
      ),
    ).toBe('23514')
  })

  it('INV-05 enforces allocation reversal shape and unique reverses_allocation_id', async () => {
    const debitId = await insertLedger({
      entryType: 'INVOICE',
      amount: '500',
      referenceType: 'INVOICE',
      referenceId: '00000000-0000-4000-8000-0000000000b1',
    })
    const creditId = await insertLedger({
      entryType: 'PAYMENT',
      amount: '-500',
      referenceType: 'PAYMENT',
      referenceId: '00000000-0000-4000-8000-0000000000b2',
      postedAt: '2027-02-03T10:00:00+03',
    })
    const original = (
      await app.query<{ id: string }>(
        `INSERT INTO allocations (credit_entry_id, debit_entry_id, amount_kes, credited_at)
         VALUES ($1, $2, 200, '2027-02-03T10:00:00+03') RETURNING id`,
        [creditId, debitId],
      )
    ).rows[0]!.id

    expect(
      await pgCode(
        app.query(
          `INSERT INTO allocations (credit_entry_id, debit_entry_id, amount_kes, reverses_allocation_id, credited_at)
           VALUES ($1, $2, 200, $3, '2027-02-03T11:00:00+03')`,
          [creditId, debitId, original],
        ),
      ),
    ).toBe('23514')

    const reversal = (
      await app.query<{ id: string }>(
        `INSERT INTO allocations (credit_entry_id, debit_entry_id, amount_kes, reverses_allocation_id, credited_at)
         VALUES ($1, $2, -200, $3, '2027-02-03T11:00:00+03') RETURNING id`,
        [creditId, debitId, original],
      )
    ).rows[0]!.id
    expect(reversal).toBeTruthy()

    expect(
      await pgCode(
        app.query(
          `INSERT INTO allocations (credit_entry_id, debit_entry_id, amount_kes, reverses_allocation_id, credited_at)
           VALUES ($1, $2, -200, $3, '2027-02-03T12:00:00+03')`,
          [creditId, debitId, original],
        ),
      ),
    ).toBe('23505')
  })

  it('INV-05 property: balance equals SUM(ledger); net allocation per debit never exceeds the debit', async () => {
    const seed = 108
    let next = seed
    const rand = () => {
      next = (next * 1103515245 + 12345) >>> 0
      return next / 0x100000000
    }

    const propertyAccount = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on)
         SELECT 'PROP-' || upper(substr(md5(random()::text), 1, 6)), customer_id, property_id, opened_on
           FROM accounts WHERE id = $1
         RETURNING id`,
        [accountId],
      )
    ).rows[0]!.id

    const debits: { id: string; amount: number }[] = []
    const credits: { id: string; amount: number }[] = []

    for (let i = 0; i < 12; i += 1) {
      const amount = Math.floor(rand() * 900) + 100
      const isCredit = rand() < 0.45
      const entryType = isCredit ? 'PAYMENT' : 'INVOICE'
      const signed = isCredit ? -amount : amount
      const id = (
        await app.query<{ id: string }>(
          `INSERT INTO ledger_entries (account_id, entry_type, amount_kes, reference_type, reference_id, posted_at)
           VALUES ($1, $2, $3, 'PROBE', $4, timestamptz '2027-03-01 09:00:00+03' + ($5 || ' minutes')::interval)
           RETURNING id`,
          [propertyAccount, entryType, signed, `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, String(i)],
        )
      ).rows[0]!.id
      if (isCredit) credits.push({ id, amount })
      else debits.push({ id, amount })
    }

    const debitAllocated = new Map<string, number>(debits.map((d) => [d.id, 0]))
    const creditAllocated = new Map<string, number>(credits.map((c) => [c.id, 0]))

    for (let i = 0; i < 20; i += 1) {
      if (credits.length === 0 || debits.length === 0) break
      const credit = credits[Math.floor(rand() * credits.length)]!
      const debit = debits[Math.floor(rand() * debits.length)]!
      const creditLeft = credit.amount - (creditAllocated.get(credit.id) ?? 0)
      const debitLeft = debit.amount - (debitAllocated.get(debit.id) ?? 0)
      const max = Math.min(creditLeft, debitLeft)
      if (max <= 0) continue
      const take = Math.max(1, Math.floor(rand() * max))
      await app.query(
        `INSERT INTO allocations (credit_entry_id, debit_entry_id, amount_kes, credited_at)
         VALUES ($1, $2, $3, '2027-03-02T10:00:00+03')`,
        [credit.id, debit.id, take],
      )
      creditAllocated.set(credit.id, (creditAllocated.get(credit.id) ?? 0) + take)
      debitAllocated.set(debit.id, (debitAllocated.get(debit.id) ?? 0) + take)
    }

    const balance = await app.query<{ balance: string }>(
      'SELECT coalesce(sum(amount_kes), 0)::text AS balance FROM ledger_entries WHERE account_id = $1',
      [propertyAccount],
    )
    const expected =
      debits.reduce((sum, row) => sum + row.amount, 0) - credits.reduce((sum, row) => sum + row.amount, 0)
    expect(Number(balance.rows[0]?.balance)).toBe(expected)

    const nets = await app.query<{ debit_entry_id: string; debit_amount: string; net_allocated: string }>(
      `SELECT d.id AS debit_entry_id, d.amount_kes::text AS debit_amount,
              coalesce(sum(a.amount_kes), 0)::text AS net_allocated
         FROM ledger_entries d
         LEFT JOIN allocations a ON a.debit_entry_id = d.id
        WHERE d.account_id = $1 AND d.amount_kes > 0
        GROUP BY d.id, d.amount_kes`,
      [propertyAccount],
    )
    for (const row of nets.rows) {
      expect(Number(row.net_allocated)).toBeLessThanOrEqual(Number(row.debit_amount))
    }
  })

  it('INV-05 lets backup_ro read Schema B tables and write nothing', async () => {
    for (const table of SCHEMA_B_TABLES) {
      await expect(backup.query(`SELECT count(*) FROM ${table}`)).resolves.toBeDefined()
    }
    expect(await pgCode(backup.query("UPDATE heartbeat SET beat_at = now() WHERE id = 1"))).toBe('42501')
    expect(
      await pgCode(
        backup.query(
          `INSERT INTO ledger_entries (account_id, entry_type, amount_kes, reference_type, reference_id, posted_at)
           VALUES ($1, 'INVOICE', 1, 'X', '00000000-0000-4000-8000-000000000099', now())`,
          [accountId],
        ),
      ),
    ).toBe('42501')
  })
})

describe.skipIf(!baseUrl)('INV-06 blocked entry types and no deposit', () => {
  const database = `swums_b108_inv06_${suffix}`
  let app: pg.Client
  let accountId: string

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    app = await connect(database, 'app_rw')

    const customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name) VALUES ('Synthetic Blocked Types') RETURNING id",
      )
    ).rows[0]!.id
    const propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address) VALUES ('Synthetic Estate, House B1') RETURNING id",
      )
    ).rows[0]!.id
    accountId = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on)
         VALUES ('B1', $1, $2, '2026-11-10') RETURNING id`,
        [customerId, propertyId],
      )
    ).rows[0]!.id
  })

  afterAll(async () => {
    await app?.end()
    await dropDatabase(database)
  })

  it('INV-06 rejects ADJUSTMENT, DEPOSIT_OFFSET and REFUND ledger inserts', async () => {
    const blocked = ['ADJUSTMENT', 'DEPOSIT_OFFSET', 'REFUND'] as const
    for (const [index, entryType] of blocked.entries()) {
      expect(
        await pgCode(
          app.query(
            `INSERT INTO ledger_entries (account_id, entry_type, amount_kes, reference_type, reference_id, posted_at)
             VALUES ($1, $2, 100, 'PROBE', $3, now())`,
            [accountId, entryType, `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`],
          ),
        ),
        entryType,
      ).toBe('23514')
    }
  })

  it('INV-06 keeps deposit_kes at zero (no deposit at launch)', async () => {
    expect(
      await pgCode(app.query("INSERT INTO billing_settings (effective_from, deposit_kes) VALUES ('2031-01-01', 2500)")),
    ).toBe('23514')
    await app.query("INSERT INTO billing_settings (effective_from, deposit_kes) VALUES ('2031-02-01', 0)")
  })

  it('INV-06 accepts launch ledger entry types', async () => {
    const allowed = [
      'OPENING_BALANCE',
      'INVOICE',
      'LATE_FEE',
      'PAYMENT',
      'PAYMENT_REVERSAL',
      'CREDIT_NOTE',
      'DEBIT_NOTE',
    ] as const
    for (const [index, entryType] of allowed.entries()) {
      const amount = entryType === 'PAYMENT' || entryType === 'PAYMENT_REVERSAL' || entryType === 'CREDIT_NOTE' ? -50 : 50
      await app.query(
        `INSERT INTO ledger_entries (account_id, entry_type, amount_kes, reference_type, reference_id, posted_at)
         VALUES ($1, $2, $3, 'PROBE', $4, now())`,
        [accountId, entryType, amount, `00000000-0000-4000-8000-${String(100 + index).padStart(12, '0')}`],
      )
    }
  })
})

describe.skipIf(!baseUrl)('schema B uniqueness and related CHECKs', () => {
  const database = `swums_b108_checks_${suffix}`
  let app: pg.Client
  let accountId: string
  let staffId: string
  let tariffId: string
  let billingRunId: string

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    app = await connect(database, 'app_rw')

    staffId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('checks@example.invalid', 'BILLING_CLERK') RETURNING id",
      )
    ).rows[0]!.id
    const customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic Checks', '+254700000201') RETURNING id",
      )
    ).rows[0]!.id
    const propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address) VALUES ('Synthetic Estate, House C1') RETURNING id",
      )
    ).rows[0]!.id
    accountId = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on)
         VALUES ('C1', $1, $2, '2026-11-10') RETURNING id`,
        [customerId, propertyId],
      )
    ).rows[0]!.id

    tariffId = (
      await app.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source)
         VALUES ('Domestic', 1, 'DOMESTIC', '2024-03-08', 'GN 2703') RETURNING id`,
      )
    ).rows[0]!.id
    await app.query('INSERT INTO tariff_slabs (tariff_id, slab_no, rate_per_m3) VALUES ($1, 1, 120)', [tariffId])
    await app.query(
      "UPDATE tariffs SET status = 'PUBLISHED', published_at = now(), published_by = $2 WHERE id = $1",
      [tariffId, staffId],
    )

    billingRunId = (
      await app.query<{ id: string }>(
        "INSERT INTO billing_runs (billing_period, status) VALUES ('2027-02', 'DRAFT') RETURNING id",
      )
    ).rows[0]!.id
  })

  afterAll(async () => {
    await app?.end()
    await dropDatabase(database)
  })

  it('enforces payment transaction_ref idempotency', async () => {
    await app.query(
      `INSERT INTO payments (account_id, amount_kes, method, transaction_ref, paid_at, status)
       VALUES ($1, 100, 'PAYBILL', 'IDEMPOTENT1', now(), 'CONFIRMED')`,
      [accountId],
    )
    expect(
      await pgCode(
        app.query(
          `INSERT INTO payments (account_id, amount_kes, method, transaction_ref, paid_at, status)
           VALUES ($1, 100, 'PAYBILL', 'IDEMPOTENT1', now(), 'CONFIRMED')`,
          [accountId],
        ),
      ),
    ).toBe('23505')
    await app.query(
      `INSERT INTO payments (amount_kes, method, paid_at, status)
       VALUES (50, 'CASH', now(), 'UNMATCHED')`,
    )
    await app.query(
      `INSERT INTO payments (amount_kes, method, paid_at, status)
       VALUES (50, 'BANK', now(), 'UNMATCHED')`,
    )
  })

  it('enforces one non-cancelled billing run per period and one posted invoice per account period', async () => {
    expect(
      await pgCode(app.query("INSERT INTO billing_runs (billing_period, status) VALUES ('2027-02', 'CALCULATING')")),
    ).toBe('23505')
    await app.query("UPDATE billing_runs SET status = 'CANCELLED' WHERE id = $1", [billingRunId])
    const nextRun = (
      await app.query<{ id: string }>(
        "INSERT INTO billing_runs (billing_period, status) VALUES ('2027-02', 'DRAFT') RETURNING id",
      )
    ).rows[0]!.id

    const insertInvoice = (number: string, status: string) =>
      app.query(
        `INSERT INTO invoices (
           invoice_number, account_id, billing_run_id, billing_period, period_start, period_end,
           tariff_id, total_amount_kes, due_date, proof_cutoff_date, status, posted_at
         ) VALUES (
           $1, $2, $3, '2027-02', '2027-01-25', '2027-02-25',
           $4, 100, '2027-03-15', '2027-03-12', $5,
           CASE WHEN $5 = 'POSTED' THEN now() ELSE NULL END
         )`,
        [number, accountId, nextRun, tariffId, status],
      )

    await insertInvoice('INV-C-0001', 'POSTED')
    expect(await pgCode(insertInvoice('INV-C-0002', 'POSTED'))).toBe('23505')
    await insertInvoice('INV-C-0003', 'CANCELLED')
  })

  it('enforces ledger reference uniqueness and payment intent checkout uniqueness', async () => {
    await app.query(
      `INSERT INTO ledger_entries (account_id, entry_type, amount_kes, reference_type, reference_id, posted_at)
       VALUES ($1, 'INVOICE', 10, 'INVOICE', '00000000-0000-4000-8000-0000000000c1', now())`,
      [accountId],
    )
    expect(
      await pgCode(
        app.query(
          `INSERT INTO ledger_entries (account_id, entry_type, amount_kes, reference_type, reference_id, posted_at)
           VALUES ($1, 'INVOICE', 10, 'INVOICE', '00000000-0000-4000-8000-0000000000c1', now())`,
          [accountId],
        ),
      ),
    ).toBe('23505')

    await app.query(
      `INSERT INTO payment_intents (account_id, amount_kes, phone, checkout_request_id, expires_at)
       VALUES ($1, 100, '+254700000201', 'ws_CO_1', now() + interval '1 hour')`,
      [accountId],
    )
    expect(
      await pgCode(
        app.query(
          `INSERT INTO payment_intents (account_id, amount_kes, phone, checkout_request_id, expires_at)
           VALUES ($1, 100, '+254700000201', 'ws_CO_1', now() + interval '1 hour')`,
          [accountId],
        ),
      ),
    ).toBe('23505')
  })

  it('seeds heartbeat id=1 and updates beat_at', async () => {
    const before = await app.query<{ beat_at: Date }>('SELECT beat_at FROM heartbeat WHERE id = 1')
    expect(before.rowCount).toBe(1)
    await app.query('UPDATE heartbeat SET beat_at = now() WHERE id = 1')
    expect(await pgCode(app.query('INSERT INTO heartbeat (id) VALUES (2)'))).toBe('23514')
  })

  it('enforces notification bill/reminder uniqueness and receipt uniqueness', async () => {
    await app.query(
      `INSERT INTO notifications (account_id, period, kind, channel, status)
       VALUES ($1, '2027-02', 'BILL', 'SMS', 'PENDING')`,
      [accountId],
    )
    expect(
      await pgCode(
        app.query(
          `INSERT INTO notifications (account_id, period, kind, channel, status)
           VALUES ($1, '2027-02', 'BILL', 'SMS', 'PENDING')`,
          [accountId],
        ),
      ),
    ).toBe('23505')

    const paymentId = (
      await app.query<{ id: string }>(
        `INSERT INTO payments (account_id, amount_kes, method, transaction_ref, paid_at, status)
         VALUES ($1, 10, 'STK_PUSH', 'RCPT1', now(), 'CONFIRMED') RETURNING id`,
        [accountId],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO notifications (account_id, kind, channel, status, payment_id)
       VALUES ($1, 'RECEIPT', 'SMS', 'PENDING', $2)`,
      [accountId, paymentId],
    )
    expect(
      await pgCode(
        app.query(
          `INSERT INTO notifications (account_id, kind, channel, status, payment_id)
           VALUES ($1, 'RECEIPT', 'SMS', 'PENDING', $2)`,
          [accountId, paymentId],
        ),
      ),
    ).toBe('23505')

    const notice = await app.query<{ id: string }>(
      `INSERT INTO notifications (account_id, kind, channel, status)
       VALUES ($1, 'SIGNED_LINK', 'SMS', 'SENT') RETURNING id`,
      [accountId],
    )
    const id = notice.rows[0]!.id
    await app.query("UPDATE notifications SET delivered_at = now() WHERE id = $1", [id])
    expect(await pgCode(app.query('UPDATE notifications SET delivered_at = now() + interval \'1 hour\' WHERE id = $1', [id]))).toBe(
      '23514',
    )
  })
})
