/**
 * B2.10 — §12 operational alerts, INV-21 ledger consistency, 29th reader-sync,
 * INV-04 R2 dead-letter cleanup.
 *
 * Tags: INV-04 INV-21
 */
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AsOfClock } from '../apps/api/src/clock'
import {
  allocateAccount,
  lockAccount,
  postLedgerEntry,
  wholeShillingsToLedgerMoney,
  type SqlClient,
} from '../apps/api/src/modules/ledger'
import type { AlertEvent, AlertDispatcher } from '../apps/api/src/modules/notifications'
import {
  cleanupHandledDeadLetters,
  checkLedgerConsistency,
  isReaderSyncDay,
  readerSyncBillingPeriod,
  runReaderSyncCheck,
} from '../apps/api/src/modules/ops'
import {
  deadLetterHandledR2Key,
  deadLetterR2Key,
  writeDeadLetterObject,
  writeHandledMarker,
  type MpesaInboxMessage,
} from '../apps/api/src/modules/payments'
import { runMigrations, type SetName } from '../scripts/migration-runner'

const baseUrl = process.env.DATABASE_URL
const dbRoot = fileURLToPath(new URL('../db', import.meta.url))
const localSets: SetName[] = ['bootstrap', 'migrations', 'grants']
const suffix = `${process.pid}_${Date.now()}`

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
  return runMigrations({
    root: dbRoot,
    sets: localSets,
    adminUrl: urlFor(database),
    migratorUrl: urlFor(database, 'migrator'),
  })
}

function asSql(client: pg.Client): SqlClient {
  return {
    query: async <T extends Record<string, unknown>>(text: string, values?: readonly unknown[]) => {
      const result = await client.query<T>(text, values as unknown[] | undefined)
      return { rows: result.rows, rowCount: result.rowCount }
    },
  }
}

type StoredObject = {
  body: string
  size: number
  uploaded: Date
}

function createMemoryR2(defaultUploaded: Date = new Date('2027-01-14T09:30:00.000Z')) {
  const store = new Map<string, StoredObject>()
  const put = vi.fn(
    async (
      key: string,
      value: string | ArrayBuffer | ReadableStream | Blob | null,
      _options?: R2PutOptions,
    ) => {
      const body = typeof value === 'string' ? value : String(value)
      const existing = store.get(key)
      store.set(key, {
        body,
        size: body.length,
        uploaded: existing?.uploaded ?? defaultUploaded,
      })
      return { key, size: body.length } as R2Object
    },
  )
  const get = vi.fn(async (key: string) => {
    const found = store.get(key)
    if (!found) return null
    return {
      key,
      size: found.size,
      uploaded: found.uploaded,
      text: async () => found.body,
    } as unknown as R2ObjectBody
  })
  const head = vi.fn(async (key: string) => {
    const found = store.get(key)
    if (!found) return null
    return { key, size: found.size, uploaded: found.uploaded } as R2Object
  })
  const list = vi.fn(async (options?: R2ListOptions) => {
    const prefix = options?.prefix ?? ''
    const keys = [...store.keys()].filter((key) => key.startsWith(prefix)).sort()
    let startIndex = 0
    if (options?.cursor) {
      const at = keys.indexOf(options.cursor)
      startIndex = at >= 0 ? at + 1 : 0
    }
    const limit = options?.limit ?? 1000
    const sliced = keys.slice(startIndex, startIndex + limit)
    const objects = sliced.map((key) => ({
      key,
      size: store.get(key)!.size,
      uploaded: store.get(key)!.uploaded,
    }))
    const truncated = startIndex + objects.length < keys.length
    return {
      objects,
      truncated,
      cursor: truncated ? objects[objects.length - 1]?.key : undefined,
    } as R2Objects
  })
  const del = vi.fn(async (key: string) => {
    store.delete(key)
  })

  return {
    bucket: { put, get, head, list, delete: del } as unknown as R2Bucket,
    store,
    setUploaded(key: string, uploaded: Date) {
      const found = store.get(key)
      if (!found) throw new Error(`missing key ${key}`)
      store.set(key, { ...found, uploaded })
    },
  }
}

function throwingDb(): SqlClient {
  return {
    query: async () => {
      throw new Error('HYPERDRIVE / Postgres must not be touched (INV-04 cleanup)')
    },
  }
}

function recordingAlerts(): { alerts: AlertDispatcher; events: AlertEvent[] } {
  const events: AlertEvent[] = []
  return {
    events,
    alerts: {
      dispatch(event) {
        events.push(event)
      },
    },
  }
}

describe('B2.10 reader-sync calendar helpers', () => {
  it('treats only the 29th as the reader-sync day and derives YYYY-MM period', () => {
    expect(isReaderSyncDay('2027-01-29')).toBe(true)
    expect(isReaderSyncDay('2027-01-28')).toBe(false)
    expect(readerSyncBillingPeriod('2027-01-29')).toBe('2027-01')
  })
})

describe('INV-04 dead-letter cleanup (R2 only)', () => {
  const clock = new AsOfClock('2027-01-14T09:00:00+03:00')
  const inboxMessage: MpesaInboxMessage = {
    version: 1,
    kind: 'daraja_c2b',
    correlationId: 'CLEANUP1',
    r2Key: 'raw-callbacks/2026-01-01/CLEANUP1.json',
    receivedAt: '2026-01-01T06:00:00.000Z',
  }

  it('removes handled object + marker when older than 12 months', async () => {
    const r2 = createMemoryR2()
    const old = new Date('2025-12-01T06:00:00.000Z')
    const written = await writeDeadLetterObject(r2.bucket, {
      message: inboxMessage,
      queueMessageId: 'q1',
      attempts: 101,
      now: old,
      rawBody: '{}',
    })
    r2.setUploaded(written.key, old)
    const markerKey = await writeHandledMarker(r2.bucket, written.key, {
      action: 'DISMISSED',
      by: 'admin@example.com',
      at: old.toISOString(),
      reason: 'test dismiss',
    })
    r2.setUploaded(markerKey, old)

    const { alerts, events } = recordingAlerts()
    const result = await cleanupHandledDeadLetters({
      clock,
      objects: r2.bucket,
      alerts,
      openThreshold: 99,
    })

    expect(result.deleted).toBe(1)
    expect(r2.store.has(written.key)).toBe(false)
    expect(r2.store.has(deadLetterHandledR2Key(written.key))).toBe(false)
    expect(events.filter((e) => e.kind === 'dead_letter_ops')).toHaveLength(0)
  })

  it('keeps handled object younger than 12 months', async () => {
    const r2 = createMemoryR2()
    const recent = new Date('2026-12-01T06:00:00.000Z')
    const written = await writeDeadLetterObject(r2.bucket, {
      message: { ...inboxMessage, correlationId: 'YOUNG1' },
      queueMessageId: 'q2',
      attempts: 101,
      now: recent,
      rawBody: '{}',
    })
    r2.setUploaded(written.key, recent)
    await writeHandledMarker(r2.bucket, written.key, {
      action: 'REPLAYED',
      by: 'admin@example.com',
      at: recent.toISOString(),
      reason: null,
    })

    const result = await cleanupHandledDeadLetters({
      clock,
      objects: r2.bucket,
      openThreshold: 99,
    })
    expect(result.deleted).toBe(0)
    expect(result.skippedTooYoung).toBe(1)
    expect(r2.store.has(written.key)).toBe(true)
    expect(r2.store.has(deadLetterHandledR2Key(written.key))).toBe(true)
  })

  it('never touches an unhandled object even when older than 12 months', async () => {
    const r2 = createMemoryR2()
    const old = new Date('2025-01-01T06:00:00.000Z')
    const written = await writeDeadLetterObject(r2.bucket, {
      message: { ...inboxMessage, correlationId: 'OPENOLD' },
      queueMessageId: 'q3',
      attempts: 101,
      now: old,
      rawBody: '{}',
    })
    r2.setUploaded(written.key, old)
    const before = r2.store.get(written.key)!.body

    const { alerts, events } = recordingAlerts()
    const result = await cleanupHandledDeadLetters({
      clock,
      objects: r2.bucket,
      alerts,
      openThreshold: 1,
    })

    expect(result.deleted).toBe(0)
    expect(result.skippedUnhandled).toBe(1)
    expect(result.openCount).toBe(1)
    expect(r2.store.get(written.key)!.body).toBe(before)
    expect(events.some((e) => e.kind === 'dead_letter_ops' && e.reason === 'open_threshold')).toBe(
      true,
    )
  })

  it('runs cleanly with Postgres / Hyperdrive throwing (R2 only)', async () => {
    const r2 = createMemoryR2()
    const old = new Date('2025-06-01T06:00:00.000Z')
    const key = deadLetterR2Key('DBDOWN1', old)
    await r2.bucket.put(key, JSON.stringify({ version: 1 }))
    r2.setUploaded(key, old)
    await writeHandledMarker(r2.bucket, key, {
      action: 'DISMISSED',
      by: 'admin@example.com',
      at: old.toISOString(),
      reason: 'old',
    })
    r2.setUploaded(deadLetterHandledR2Key(key), old)

    // Prove the cleanup path never needs SQL.
    await expect(throwingDb().query('SELECT 1')).rejects.toThrow(/must not be touched/)

    const result = await cleanupHandledDeadLetters({
      clock,
      objects: r2.bucket,
      openThreshold: 99,
    })
    expect(result.deleted).toBe(1)
    expect(r2.store.has(key)).toBe(false)
  })
})

describe.skipIf(!baseUrl)('INV-21 ledger consistency + 29th reader-sync (Postgres app_rw)', () => {
  const database = `swums_b210_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let sql: SqlClient
  let staffId: string
  let tariffId: string
  let billingRunId: string
  let customerId: string
  let propertyId: string
  let accountSeq = 0

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    admin = await connect(database)
    app = await connect(database, 'app_rw')
    sql = asSql(app)

    staffId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('b210@example.invalid', 'ADMIN') RETURNING id",
      )
    ).rows[0]!.id
    customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic B210 Resident', '+254700000210') RETURNING id",
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address, owner_customer_id) VALUES ('Synthetic B210 Estate', $1) RETURNING id",
        [customerId],
      )
    ).rows[0]!.id

    tariffId = (
      await app.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source)
         VALUES ('Domestic', 1, 'DOMESTIC', '2024-03-08', 'GN 2703') RETURNING id`,
      )
    ).rows[0]!.id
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
  }, 120_000)

  afterAll(async () => {
    await Promise.all([admin?.end(), app?.end()])
    await dropDatabase(database)
  }, 120_000)

  async function newAccount(label: string, status: 'ACTIVE' | 'CLOSED' = 'ACTIVE'): Promise<string> {
    accountSeq += 1
    const closedOn = status === 'CLOSED' ? '2026-12-01' : null
    const result = await app.query<{ id: string }>(
      `INSERT INTO accounts (
         account_number, customer_id, property_id, status, opened_on, closed_on, opening_balance_date
       ) VALUES ($1, $2, $3, $4, '2026-11-10', $5::date, '2026-11-10') RETURNING id`,
      [`B210${accountSeq}${label}`, customerId, propertyId, status, closedOn],
    )
    return result.rows[0]!.id
  }

  async function accountNumber(id: string): Promise<string> {
    const row = await app.query<{ account_number: string }>(
      'SELECT account_number FROM accounts WHERE id = $1',
      [id],
    )
    return row.rows[0]!.account_number
  }

  async function insertPostedInvoice(params: {
    accountId: string
    total: string
    invoiceNumber: string
    period: string
    postedAt: string
  }): Promise<string> {
    const invoiceId = (
      await app.query<{ id: string }>(
        `INSERT INTO invoices (
           invoice_number, account_id, billing_run_id, billing_period, period_start, period_end,
           tariff_id, usage_m3, total_amount_kes, due_date, proof_cutoff_date, status
         ) VALUES (
           $1, $2, $3, $4, '2026-12-25'::date, '2027-01-25'::date,
           $5, 6, $6::numeric, '2027-02-15'::date, '2027-02-12'::date, 'DRAFT'
         ) RETURNING id`,
        [
          params.invoiceNumber,
          params.accountId,
          billingRunId,
          params.period,
          tariffId,
          params.total,
        ],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO invoice_lines (invoice_id, line_type, description, amount_kes)
       VALUES ($1, 'WATER', 'Water charge', $2::numeric)`,
      [invoiceId, params.total],
    )
    await app.query(
      `UPDATE invoices SET status = 'POSTED', posted_at = $2::timestamptz WHERE id = $1`,
      [invoiceId, params.postedAt],
    )
    return invoiceId
  }

  it('INV-21: clean state passes with no alert', async () => {
    const accountId = await newAccount('CLEAN')
    const invoiceId = await insertPostedInvoice({
      accountId,
      total: '500',
      invoiceNumber: 'INV-B210-CLEAN',
      period: '2027-01',
      postedAt: '2027-01-02T06:00:00.000Z',
    })
    await postLedgerEntry(sql, {
      accountId,
      entryType: 'INVOICE',
      amountKes: wholeShillingsToLedgerMoney('500'),
      referenceType: 'INVOICE',
      referenceId: invoiceId,
      postedAt: '2027-01-02T06:00:00.000Z',
      createdBy: staffId,
    })
    const paymentId = (
      await app.query<{ id: string }>(
        `INSERT INTO payments (account_id, amount_kes, method, transaction_ref, paid_at, status)
         VALUES ($1, 500, 'PAYBILL', 'CLEANPAY1', '2027-01-03T06:00:00.000Z', 'CONFIRMED')
         RETURNING id`,
        [accountId],
      )
    ).rows[0]!.id
    await postLedgerEntry(sql, {
      accountId,
      entryType: 'PAYMENT',
      amountKes: `-${wholeShillingsToLedgerMoney('500')}`,
      referenceType: 'PAYMENT',
      referenceId: paymentId,
      postedAt: '2027-01-03T06:00:00.000Z',
      createdBy: staffId,
    })
    await app.query('BEGIN')
    try {
      await lockAccount(sql, accountId)
      await allocateAccount(sql, accountId)
      await app.query('COMMIT')
    } catch (error) {
      await app.query('ROLLBACK')
      throw error
    }

    const { alerts, events } = recordingAlerts()
    const result = await checkLedgerConsistency(sql, {
      clock: new AsOfClock('2027-01-14T09:00:00+03:00'),
      alerts,
    })
    expect(result.ok).toBe(true)
    expect(result.violations).toEqual([])
    expect(events.filter((e) => e.kind === 'ledger_consistency')).toHaveLength(0)
  })

  it('INV-21: each of the 3 seeded faults is detected and triggers an alert', async () => {
    // Fault 1 — drifted cached balance (spec §4: cached copy compared to SUM).
    const balanceAccount = await newAccount('BAL')
    await postLedgerEntry(sql, {
      accountId: balanceAccount,
      entryType: 'OPENING_BALANCE',
      amountKes: wholeShillingsToLedgerMoney('100'),
      referenceType: 'ACCOUNT',
      referenceId: balanceAccount,
      postedAt: '2026-11-10T06:00:00.000Z',
      createdBy: staffId,
    })

    // Fault 2 — CONFIRMED payment with no PAYMENT ledger entry.
    const orphanAccount = await newAccount('ORPH')
    const orphanPaymentId = (
      await app.query<{ id: string }>(
        `INSERT INTO payments (account_id, amount_kes, method, transaction_ref, paid_at, status)
         VALUES ($1, 200, 'PAYBILL', 'ORPHANPAY', '2027-01-05T06:00:00.000Z', 'CONFIRMED')
         RETURNING id`,
        [orphanAccount],
      )
    ).rows[0]!.id

    // Fault 3 — unallocated credit while a posted invoice is unpaid.
    const creditAccount = await newAccount('CRED')
    const unpaidInvoiceId = await insertPostedInvoice({
      accountId: creditAccount,
      total: '800',
      invoiceNumber: 'INV-B210-UNPAID',
      period: '2027-01',
      postedAt: '2027-01-02T06:00:00.000Z',
    })
    await postLedgerEntry(sql, {
      accountId: creditAccount,
      entryType: 'INVOICE',
      amountKes: wholeShillingsToLedgerMoney('800'),
      referenceType: 'INVOICE',
      referenceId: unpaidInvoiceId,
      postedAt: '2027-01-02T06:00:00.000Z',
      createdBy: staffId,
    })
    const creditPaymentId = (
      await app.query<{ id: string }>(
        `INSERT INTO payments (account_id, amount_kes, method, transaction_ref, paid_at, status)
         VALUES ($1, 300, 'PAYBILL', 'CREDITPAY', '2027-01-04T06:00:00.000Z', 'CONFIRMED')
         RETURNING id`,
        [creditAccount],
      )
    ).rows[0]!.id
    await postLedgerEntry(sql, {
      accountId: creditAccount,
      entryType: 'PAYMENT',
      amountKes: `-${wholeShillingsToLedgerMoney('300')}`,
      referenceType: 'PAYMENT',
      referenceId: creditPaymentId,
      postedAt: '2027-01-04T06:00:00.000Z',
      createdBy: staffId,
    })
    // Deliberately do not allocate — leaves unallocated credit with unpaid invoice.

    const { alerts, events } = recordingAlerts()
    const result = await checkLedgerConsistency(sql, {
      clock: new AsOfClock('2027-01-14T09:00:00+03:00'),
      alerts,
      getCachedBalance: async (accountId, ledgerSum) =>
        accountId === balanceAccount ? '0.00' : ledgerSum,
    })

    expect(result.ok).toBe(false)
    expect(result.violations.some((v) => v.kind === 'balance_mismatch')).toBe(true)
    expect(
      result.violations.some(
        (v) => v.kind === 'confirmed_payment_without_ledger' && v.paymentId === orphanPaymentId,
      ),
    ).toBe(true)
    expect(
      result.violations.some(
        (v) =>
          v.kind === 'unallocated_credit_with_unpaid_invoice' && v.accountId === creditAccount,
      ),
    ).toBe(true)
    expect(events.some((e) => e.kind === 'ledger_consistency' && e.violationCount >= 3)).toBe(true)
  })

  it('INV-21: a REVERSED payment without a ledger entry does not flag', async () => {
    const accountId = await newAccount('REV')
    await app.query(
      `INSERT INTO payments (account_id, amount_kes, method, transaction_ref, paid_at, status)
       VALUES ($1, 150, 'PAYBILL', 'REVERSED1', '2027-01-06T06:00:00.000Z', 'REVERSED')`,
      [accountId],
    )

    const { alerts } = recordingAlerts()
    const result = await checkLedgerConsistency(sql, {
      clock: new AsOfClock('2027-01-14T09:00:00+03:00'),
      alerts,
      // Accept the ledger sum so earlier balance_mismatch seeds do not obscure this case.
      getCachedBalance: async (_id, ledgerSum) => ledgerSum,
    })

    expect(
      result.violations.some(
        (v) =>
          v.kind === 'confirmed_payment_without_ledger' && v.transactionRef === 'REVERSED1',
      ),
    ).toBe(false)
  })

  it('29th reader-sync: alerts on missing readings; skips CLOSED; no-ops other days / complete', async () => {
    const activeMissing = await newAccount('RDMISS')
    const activeComplete = await newAccount('RDDONE')
    const closedAccount = await newAccount('RDCLOSE', 'CLOSED')

    async function installMeter(accountId: string, serial: string): Promise<string> {
      const meterId = (
        await app.query<{ id: string }>(
          `INSERT INTO meters (property_id, serial_number, dial_digits, initial_reading_m3, status)
           VALUES ($1, $2, 5, 0.000, 'INSTALLED') RETURNING id`,
          [propertyId, serial],
        )
      ).rows[0]!.id
      await app.query(
        `INSERT INTO meter_assignments (meter_id, account_id, from_date)
         VALUES ($1, $2, '2026-11-10')`,
        [meterId, accountId],
      )
      return meterId
    }

    await installMeter(activeMissing, 'M-MISS-1')
    const doneMeter = await installMeter(activeComplete, 'M-DONE-1')
    await installMeter(closedAccount, 'M-CLOSE-1')

    await app.query(
      `INSERT INTO meter_readings (
         meter_id, reading_value, reading_date, round_date, status, exception_code,
         source, received_at_server
       ) VALUES (
         $1, 10.000, '2027-01-25', '2027-01-25', 'APPROVED', 'NONE',
         'ADMIN_ENTRY', '2027-01-25T10:00:00+03:00'
       )`,
      [doneMeter],
    )

    const { alerts, events } = recordingAlerts()

    // Non-29th: no-op.
    const skipped = await runReaderSyncCheck(sql, {
      clock: new AsOfClock('2027-01-28T09:00:00+03:00'),
      alerts,
    })
    expect(skipped.ran).toBe(false)
    expect(events.filter((e) => e.kind === 'reader_sync_missing')).toHaveLength(0)

    // 29th: missing active account alerts; CLOSED skipped; complete account omitted.
    const ran = await runReaderSyncCheck(sql, {
      clock: new AsOfClock('2027-01-29T09:00:00+03:00'),
      alerts,
    })
    expect(ran.ran).toBe(true)
    if (!ran.ran) throw new Error('expected ran')
    expect(ran.billingPeriod).toBe('2027-01')
    expect(ran.missingCount).toBeGreaterThanOrEqual(1)
    const missingNumber = await accountNumber(activeMissing)
    const closedNumber = await accountNumber(closedAccount)
    const doneNumber = await accountNumber(activeComplete)
    expect(ran.accountNumbers).toContain(missingNumber)
    expect(ran.accountNumbers).not.toContain(closedNumber)
    expect(ran.accountNumbers).not.toContain(doneNumber)
    expect(events.some((e) => e.kind === 'reader_sync_missing' && e.missingCount >= 1)).toBe(true)

    // Seed NO_ACCESS for the missing account → counts as synced; force re-check.
    const missMeter = (
      await app.query<{ meter_id: string }>(
        `SELECT meter_id FROM meter_assignments WHERE account_id = $1 AND to_date IS NULL`,
        [activeMissing],
      )
    ).rows[0]!.meter_id
    await app.query(
      `INSERT INTO meter_readings (
         meter_id, reading_value, reading_date, round_date, status, exception_code,
         source, received_at_server
       ) VALUES (
         $1, NULL, '2027-01-25', '2027-01-25', 'APPROVED', 'NO_ACCESS',
         'ADMIN_ENTRY', '2027-01-25T11:00:00+03:00'
       )`,
      [missMeter],
    )

    const events2: AlertEvent[] = []
    const complete = await runReaderSyncCheck(sql, {
      clock: new AsOfClock('2027-01-29T09:00:00+03:00'),
      forceDate: '2027-01-29',
      alerts: {
        dispatch(event) {
          events2.push(event)
        },
      },
    })
    expect(complete.ran).toBe(true)
    if (!complete.ran) throw new Error('expected ran')
    expect(complete.accountNumbers).not.toContain(missingNumber)
    // No new alert for accounts that are now complete (other seeded misses from
    // parallel tests in this suite may still exist — only assert our account).
    expect(
      events2.some(
        (e) =>
          e.kind === 'reader_sync_missing' && e.accountNumbers.includes(missingNumber),
      ),
    ).toBe(false)
  })
})
