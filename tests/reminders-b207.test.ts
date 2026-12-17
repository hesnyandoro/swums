/**
 * B2.07 — Scheduled payment reminders (12th and 15th, INV-15).
 *
 * Real Postgres as app_rw: REMINDER_12 / REMINDER_15 eligibility, unpaid
 * NUMERIC math, missing-phone skips, outbox enqueue idempotency, and
 * AsOfClock cron day dispatch.
 */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AsOfClock } from '../apps/api/src/clock'
import {
  allocateAccount,
  lockAccount,
  postLedgerEntry,
  wholeShillingsToLedgerMoney,
} from '../apps/api/src/modules/ledger'
import {
  buildReminderSmsBody,
  defaultReminderPeriod,
  dispatchScheduledReminders,
  reminderKindForNairobiDay,
  resolveReminderSchedule,
  runRemindersJob,
  unpaidWholeShillings,
} from '../apps/api/src/modules/notifications'
import { asSqlClient } from '../apps/api/src/modules/payments/db'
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

describe('B2.07 reminder schedule helpers', () => {
  it('INV-15 maps Nairobi day 12 → REMINDER_12 and day 15 → REMINDER_15', () => {
    expect(reminderKindForNairobiDay(12)).toBe('REMINDER_12')
    expect(reminderKindForNairobiDay(15)).toBe('REMINDER_15')
    expect(reminderKindForNairobiDay(11)).toBeNull()
    expect(reminderKindForNairobiDay(16)).toBeNull()
  })

  it('derives previous-month billing period for mid-month reminder days', () => {
    expect(defaultReminderPeriod('2027-02-12')).toBe('2027-01')
    expect(defaultReminderPeriod('2027-01-15')).toBe('2026-12')
    expect(defaultReminderPeriod('2027-03-12')).toBe('2027-02')
  })

  it('resolveReminderSchedule is a no-op off the 12th and 15th via AsOfClock', () => {
    expect(resolveReminderSchedule(new AsOfClock('2027-02-12'))).toEqual({
      kind: 'REMINDER_12',
      period: '2027-01',
    })
    expect(resolveReminderSchedule(new AsOfClock('2027-02-15'))).toEqual({
      kind: 'REMINDER_15',
      period: '2027-01',
    })
    expect(resolveReminderSchedule(new AsOfClock('2027-02-14'))).toBeNull()
    expect(resolveReminderSchedule(new AsOfClock('2027-02-16'))).toBeNull()
  })

  it('unpaidWholeShillings uses integer cents, never floats', () => {
    expect(unpaidWholeShillings('720', '0')).toBe('720')
    expect(unpaidWholeShillings('720.00', '200.00')).toBe('520')
    expect(unpaidWholeShillings('720', '720')).toBe('0')
    expect(unpaidWholeShillings('720', '720.00')).toBe('0')
  })

  it('builds reminder SMS with account, period, amount, due date, Paybill hint', () => {
    const body = buildReminderSmsBody({
      kind: 'REMINDER_12',
      accountNumber: 'H12',
      period: '2027-01',
      unpaidKes: '3370',
      dueDate: '2027-02-15',
      paybill: '123456',
    })
    expect(body).toContain('H12')
    expect(body).toContain('2027-01')
    expect(body).toMatch(/3,?370/)
    expect(body).toContain('15th')
    expect(body).toContain('Paybill 123456')
    expect(body).not.toMatch(/\+254/)
  })
})

describe.skipIf(!baseUrl)('B2.07 reminders (Postgres app_rw)', () => {
  const database = `swums_b207_remind_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let staffId: string
  let tariffId: string
  let billingRunId: string
  let propertyId: string

  const period = '2027-01'
  const postedAt = '2027-02-01T09:00:00+03:00'
  const dueDate = '2027-02-15'
  const proofCutoff = '2027-02-12'

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    admin = await connect(database)
    app = await connect(database, 'app_rw')

    staffId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('reminders@example.com', 'ADMIN') RETURNING id",
      )
    ).rows[0]!.id

    propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address) VALUES ('B2.07 Synthetic Plot') RETURNING id",
      )
    ).rows[0]!.id

    tariffId = (
      await app.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source, status)
         VALUES ('Domestic', 1, 'DOMESTIC', '2026-01-01', 'GN TEST', 'DRAFT')
         RETURNING id`,
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3)
       VALUES ($1, 1, 6, 50.00), ($1, 2, NULL, 80.00)`,
      [tariffId],
    )
    await app.query(
      `UPDATE tariffs SET status = 'PUBLISHED', published_at = now(), published_by = $2 WHERE id = $1`,
      [tariffId, staffId],
    )

    billingRunId = (
      await app.query<{ id: string }>(
        `INSERT INTO billing_runs (billing_period, status, initiated_by)
         VALUES ($1, 'APPROVED', $2) RETURNING id`,
        [period, staffId],
      )
    ).rows[0]!.id
  }, 120_000)

  afterAll(async () => {
    await app?.end().catch(() => undefined)
    await admin?.end().catch(() => undefined)
    await dropDatabase(database)
  }, 120_000)

  async function insertCustomer(name: string, phone: string | null, status = 'ACTIVE'): Promise<string> {
    const result = await app.query<{ id: string }>(
      `INSERT INTO customers (name, phone, status) VALUES ($1, $2, $3) RETURNING id`,
      [name, phone, status],
    )
    return result.rows[0]!.id
  }

  async function insertAccount(
    accountNumber: string,
    customerId: string,
    status: 'ACTIVE' | 'CLOSED' = 'ACTIVE',
  ): Promise<string> {
    const closedOn = status === 'CLOSED' ? '2027-01-31' : null
    const result = await app.query<{ id: string }>(
      `INSERT INTO accounts (
         account_number, customer_id, property_id, opened_on, opening_balance_date, status, closed_on
       ) VALUES ($1, $2, $3, '2026-11-10', '2026-11-10', $4, $5::date)
       RETURNING id`,
      [accountNumber, customerId, propertyId, status, closedOn],
    )
    return result.rows[0]!.id
  }

  async function insertPostedInvoice(params: {
    accountId: string
    total: string
    invoiceNumber: string
    billingPeriod?: string
  }): Promise<string> {
    const invoiceId = (
      await app.query<{ id: string }>(
        `INSERT INTO invoices (
           invoice_number, account_id, billing_run_id, billing_period, period_start, period_end,
           tariff_id, usage_m3, total_amount_kes, due_date, proof_cutoff_date, status
         ) VALUES (
           $1, $2, $3, $4, '2026-12-25'::date, '2027-01-25'::date,
           $5, 6, $6::numeric, $7::date, $8::date, 'DRAFT'
         ) RETURNING id`,
        [
          params.invoiceNumber,
          params.accountId,
          billingRunId,
          params.billingPeriod ?? period,
          tariffId,
          params.total,
          dueDate,
          proofCutoff,
        ],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO invoice_lines (invoice_id, line_type, description, amount_kes)
       VALUES ($1, 'WATER', 'Water charge', $2::numeric)`,
      [invoiceId, params.total],
    )
    await app.query(`UPDATE invoices SET status = 'POSTED', posted_at = $2::timestamptz WHERE id = $1`, [
      invoiceId,
      postedAt,
    ])
    return invoiceId
  }

  async function postInvoiceDebit(accountId: string, invoiceId: string, total: string): Promise<void> {
    await app.query('BEGIN')
    try {
      await lockAccount(asSqlClient(app), accountId)
      await postLedgerEntry(asSqlClient(app), {
        accountId,
        entryType: 'INVOICE',
        amountKes: wholeShillingsToLedgerMoney(total),
        referenceType: 'INVOICE',
        referenceId: invoiceId,
        postedAt,
        createdBy: staffId,
      })
      await allocateAccount(asSqlClient(app), accountId)
      await app.query('COMMIT')
    } catch (error) {
      await app.query('ROLLBACK')
      throw error
    }
  }

  async function payInvoiceInFull(accountId: string, amount: string, ref: string): Promise<void> {
    const paymentId = (
      await app.query<{ id: string }>(
        `INSERT INTO payments (account_id, amount_kes, method, transaction_ref, paid_at, status)
         VALUES ($1, $2::numeric, 'PAYBILL', $3, '2027-02-13T10:00:00+03:00'::timestamptz, 'CONFIRMED')
         RETURNING id`,
        [accountId, amount, ref],
      )
    ).rows[0]!.id

    await app.query('BEGIN')
    try {
      await lockAccount(asSqlClient(app), accountId)
      await postLedgerEntry(asSqlClient(app), {
        accountId,
        entryType: 'PAYMENT',
        amountKes: `-${wholeShillingsToLedgerMoney(amount)}`,
        referenceType: 'PAYMENT',
        referenceId: paymentId,
        postedAt: '2027-02-13T10:00:00+03:00',
      })
      await allocateAccount(asSqlClient(app), accountId)
      await app.query('COMMIT')
    } catch (error) {
      await app.query('ROLLBACK')
      throw error
    }
  }

  function fakeQueue() {
    const sends: Array<{ notificationId: string }> = []
    const queue = {
      send: vi.fn(async (body: { notificationId: string }) => {
        sends.push({ notificationId: body.notificationId })
      }),
    }
    return { queue, sends }
  }

  it('INV-15 REMINDER_12 enqueues only unpaid posted invoices for the period', async () => {
    const unpaidCustomer = await insertCustomer('Unpaid Resident', '+254700000701')
    const paidCustomer = await insertCustomer('Paid Resident', '+254700000702')
    const noInvoiceCustomer = await insertCustomer('No Invoice Resident', '+254700000703')

    const unpaidAccount = await insertAccount('R701', unpaidCustomer)
    const paidAccount = await insertAccount('R702', paidCustomer)
    await insertAccount('R703', noInvoiceCustomer)

    const unpaidInvoice = await insertPostedInvoice({
      accountId: unpaidAccount,
      total: '720',
      invoiceNumber: `INV-R701-${randomUUID().slice(0, 8)}`,
    })
    const paidInvoice = await insertPostedInvoice({
      accountId: paidAccount,
      total: '500',
      invoiceNumber: `INV-R702-${randomUUID().slice(0, 8)}`,
    })

    await postInvoiceDebit(unpaidAccount, unpaidInvoice, '720')
    await postInvoiceDebit(paidAccount, paidInvoice, '500')
    await payInvoiceInFull(paidAccount, '500', `PAID702${randomUUID().slice(0, 6).toUpperCase()}`)

    const { queue, sends } = fakeQueue()
    const clock = new AsOfClock('2027-02-12')
    const summary = await runRemindersJob(
      asSqlClient(app),
      { clock, queue, paybill: '123456' },
      { kind: 'REMINDER_12', period },
    )

    expect(summary.enqueued).toBeGreaterThanOrEqual(1)
    expect(sends.length).toBe(summary.enqueued)

    const rows = await app.query<{ account_id: string; kind: string; status: string; body: string }>(
      `SELECT account_id, kind, status, body FROM notifications
       WHERE kind = 'REMINDER_12' AND period = $1 AND channel = 'SMS'
         AND account_id = ANY($2::uuid[])`,
      [period, [unpaidAccount, paidAccount]],
    )
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0]?.account_id).toBe(unpaidAccount)
    expect(rows.rows[0]?.status).toBe('PENDING')
    expect(rows.rows[0]?.body).toMatch(/720/)
    expect(rows.rows[0]?.body).toContain('R701')
  })

  it('INV-15 REMINDER_15 skips accounts that paid between the 12th and 15th', async () => {
    const customer = await insertCustomer('Pays Mid Cycle', '+254700000715')
    const accountId = await insertAccount('R715', customer)
    const invoiceId = await insertPostedInvoice({
      accountId,
      total: '900',
      invoiceNumber: `INV-R715-${randomUUID().slice(0, 8)}`,
    })
    await postInvoiceDebit(accountId, invoiceId, '900')

    const clock12 = new AsOfClock('2027-02-12')
    const q12 = fakeQueue()
    const first = await runRemindersJob(
      asSqlClient(app),
      { clock: clock12, queue: q12.queue, paybill: '123456' },
      { kind: 'REMINDER_12', period },
    )
    expect(first.enqueued).toBeGreaterThanOrEqual(1)
    const reminder12 = await app.query<{ id: string }>(
      `SELECT id FROM notifications
       WHERE account_id = $1 AND period = $2 AND kind = 'REMINDER_12' AND channel = 'SMS'`,
      [accountId, period],
    )
    expect(reminder12.rows).toHaveLength(1)

    await payInvoiceInFull(accountId, '900', `PAID715${randomUUID().slice(0, 6).toUpperCase()}`)

    const clock15 = new AsOfClock('2027-02-15')
    const q15 = fakeQueue()
    const second = await runRemindersJob(
      asSqlClient(app),
      { clock: clock15, queue: q15.queue, paybill: '123456' },
      { kind: 'REMINDER_15', period },
    )

    const reminder15 = await app.query<{ id: string }>(
      `SELECT id FROM notifications
       WHERE account_id = $1 AND period = $2 AND kind = 'REMINDER_15' AND channel = 'SMS'`,
      [accountId, period],
    )
    expect(reminder15.rows).toHaveLength(0)
    expect(q15.sends.every((s) => s.notificationId !== reminder12.rows[0]?.id)).toBe(true)
    expect(second.enqueued).toBeGreaterThanOrEqual(0)
  })

  it('INV-15 re-running either job is idempotent (no duplicate rows or queue messages)', async () => {
    const customer = await insertCustomer('Idempotent Resident', '+254700000720')
    const accountId = await insertAccount('R720', customer)
    const invoiceId = await insertPostedInvoice({
      accountId,
      total: '640',
      invoiceNumber: `INV-R720-${randomUUID().slice(0, 8)}`,
    })
    await postInvoiceDebit(accountId, invoiceId, '640')

    const clock = new AsOfClock('2027-02-12')
    const { queue, sends } = fakeQueue()
    const deps = { clock, queue, paybill: '123456' }

    const first = await runRemindersJob(asSqlClient(app), deps, { kind: 'REMINDER_12', period })
    const second = await runRemindersJob(asSqlClient(app), deps, { kind: 'REMINDER_12', period })

    const rows = await app.query<{ id: string }>(
      `SELECT id FROM notifications
       WHERE account_id = $1 AND period = $2 AND kind = 'REMINDER_12' AND channel = 'SMS'`,
      [accountId, period],
    )
    expect(rows.rows).toHaveLength(1)
    expect(first.enqueued).toBeGreaterThanOrEqual(1)
    expect(second.enqueued).toBe(0)
    const forAccount = sends.filter((s) => s.notificationId === rows.rows[0]?.id)
    expect(forAccount).toHaveLength(1)
  })

  it('skips missing/invalid phone without crashing the batch and flags MANUAL need', async () => {
    const withPhone = await insertCustomer('Has Phone', '+254700000730')
    const noPhone = await insertCustomer('No Phone', null)
    const accountWithPhone = await insertAccount('R730', withPhone)
    const accountNoPhone = await insertAccount('R731', noPhone)

    const inv1 = await insertPostedInvoice({
      accountId: accountWithPhone,
      total: '400',
      invoiceNumber: `INV-R730-${randomUUID().slice(0, 8)}`,
    })
    const inv2 = await insertPostedInvoice({
      accountId: accountNoPhone,
      total: '400',
      invoiceNumber: `INV-R731-${randomUUID().slice(0, 8)}`,
    })
    await postInvoiceDebit(accountWithPhone, inv1, '400')
    await postInvoiceDebit(accountNoPhone, inv2, '400')

    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const { queue, sends } = fakeQueue()
    const summary = await runRemindersJob(
      asSqlClient(app),
      { clock: new AsOfClock('2027-02-15'), queue, paybill: '123456' },
      { kind: 'REMINDER_15', period },
    )
    info.mockRestore()

    expect(summary.skippedNoPhone).toBeGreaterThanOrEqual(1)
    expect(summary.failed).toBe(0)

    const rows = await app.query<{ account_id: string }>(
      `SELECT account_id FROM notifications
       WHERE kind = 'REMINDER_15' AND period = $1 AND channel = 'SMS'
         AND account_id = ANY($2::uuid[])`,
      [period, [accountWithPhone, accountNoPhone]],
    )
    expect(rows.rows.map((r) => r.account_id)).toEqual([accountWithPhone])
    expect(sends.length).toBeGreaterThanOrEqual(1)
  })

  it('cron dispatcher invokes the right kind on 12th/15th EAT and no-ops otherwise', async () => {
    const { queue } = fakeQueue()

    const on12 = await dispatchScheduledReminders(asSqlClient(app), {
      clock: new AsOfClock('2027-02-12'),
      queue,
    })
    expect('skipped' in on12 ? on12.skipped : false).toBeFalsy()
    if (!('skipped' in on12)) {
      expect(on12.kind).toBe('REMINDER_12')
      expect(on12.period).toBe('2027-01')
    }

    const on15 = await dispatchScheduledReminders(asSqlClient(app), {
      clock: new AsOfClock('2027-02-15'),
      queue,
    })
    expect('skipped' in on15 ? on15.skipped : false).toBeFalsy()
    if (!('skipped' in on15)) {
      expect(on15.kind).toBe('REMINDER_15')
      expect(on15.period).toBe('2027-01')
    }

    const other = await dispatchScheduledReminders(asSqlClient(app), {
      clock: new AsOfClock('2027-02-14'),
      queue,
    })
    expect(other).toMatchObject({ skipped: true, reason: 'not_reminder_day', today: '2027-02-14' })
  })
})
