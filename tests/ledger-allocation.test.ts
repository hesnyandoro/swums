import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  accountBalance,
  allocateAccount,
  hasUnallocatedCreditWhileUnpaid,
  invoicePaymentStatus,
  lockAccount,
  parseLedgerMoney,
  postLedgerEntry,
  wholeShillingsToLedgerMoney,
} from '../apps/api/src/modules/ledger/index'
import { runMigrations, type SetName } from '../scripts/migration-runner'

// Needs a trust-auth Postgres superuser URL (CI service container / local compose).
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

describe('INV-07 ledger money helpers (exact decimals)', () => {
  it('parses and formats NUMERIC(14,2) without floats', () => {
    expect(wholeShillingsToLedgerMoney('720')).toBe('720.00')
    expect(parseLedgerMoney('-720.00')).toBe(-72000n)
    expect(parseLedgerMoney('150.50')).toBe(15050n)
  })
})

describe.skipIf(!baseUrl)('INV-07 ledger posting, balance, and allocation', () => {
  const database = `swums_b111_inv07_${suffix}`
  let admin: pg.Client
  let app: pg.Client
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

    staffId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('ledger@example.invalid', 'ADMIN') RETURNING id",
      )
    ).rows[0]!.id
    customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic Allocation Resident', '+254700000211') RETURNING id",
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address, owner_customer_id) VALUES ('Synthetic Estate, House A1', $1) RETURNING id",
        [customerId],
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
    await Promise.all([admin?.end(), app?.end()])
    await dropDatabase(database)
  })

  async function newAccount(label: string): Promise<string> {
    accountSeq += 1
    const result = await app.query<{ id: string }>(
      `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
       VALUES ($1, $2, $3, '2026-11-10', '2026-11-10') RETURNING id`,
      [`A${accountSeq}-${label.toUpperCase()}`, customerId, propertyId],
    )
    return result.rows[0]!.id
  }

  async function insertPostedInvoice(params: {
    accountId: string
    total: string
    invoiceNumber: string
    period: string
    postedAt: string
    billingRunId?: string
    periodStart?: string
    periodEnd?: string
    dueDate?: string
    proofCutoff?: string
  }): Promise<string> {
    const invoiceId = (
      await app.query<{ id: string }>(
        `INSERT INTO invoices (
           invoice_number, account_id, billing_run_id, billing_period, period_start, period_end,
           tariff_id, usage_m3, total_amount_kes, due_date, proof_cutoff_date, status
         ) VALUES (
           $1, $2, $3, $4, $5::date, $6::date,
           $7, 6, $8::numeric, $9::date, $10::date, 'DRAFT'
         ) RETURNING id`,
        [
          params.invoiceNumber,
          params.accountId,
          params.billingRunId ?? billingRunId,
          params.period,
          params.periodStart ?? '2026-12-25',
          params.periodEnd ?? '2027-01-25',
          tariffId,
          params.total,
          params.dueDate ?? '2027-02-15',
          params.proofCutoff ?? '2027-02-12',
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

  async function insertPayment(params: {
    accountId: string
    amount: string
    paidAt: string
    ref: string
  }): Promise<string> {
    const result = await app.query<{ id: string }>(
      `INSERT INTO payments (account_id, amount_kes, method, transaction_ref, paid_at, status)
       VALUES ($1, $2::numeric, 'PAYBILL', $3, $4::timestamptz, 'CONFIRMED') RETURNING id`,
      [params.accountId, params.amount, params.ref, params.paidAt],
    )
    return result.rows[0]!.id
  }

  async function postInvoiceLedger(accountId: string, invoiceId: string, total: string, postedAt: string) {
    return postLedgerEntry(app, {
      accountId,
      entryType: 'INVOICE',
      amountKes: wholeShillingsToLedgerMoney(total),
      referenceType: 'INVOICE',
      referenceId: invoiceId,
      postedAt,
      createdBy: staffId,
    })
  }

  function creditAmount(wholeShillings: string): string {
    return `-${wholeShillingsToLedgerMoney(wholeShillings)}`
  }

  function expectedLedgerMoney(wholeShillings: string): string {
    if (wholeShillings.startsWith('-')) {
      return `-${wholeShillingsToLedgerMoney(wholeShillings.slice(1))}`
    }
    return wholeShillingsToLedgerMoney(wholeShillings)
  }

  async function postPaymentLedger(accountId: string, paymentId: string, amount: string, paidAt: string) {
    return postLedgerEntry(app, {
      accountId,
      entryType: 'PAYMENT',
      amountKes: creditAmount(amount),
      referenceType: 'PAYMENT',
      referenceId: paymentId,
      postedAt: paidAt,
    })
  }

  async function runLocked(accountId: string, work: () => Promise<void>): Promise<void> {
    await app.query('BEGIN')
    try {
      await lockAccount(app, accountId)
      await work()
      await app.query('COMMIT')
    } catch (error) {
      await app.query('ROLLBACK')
      throw error
    }
  }

  async function expectBalance(accountId: string, expectedWhole: string): Promise<void> {
    const balance = await accountBalance(app, accountId)
    expect(balance).toBe(expectedLedgerMoney(expectedWhole))
    // Direct SUM(ledger) equality check.
    const sum = await app.query<{ balance: string }>(
      `SELECT coalesce(sum(amount_kes), 0)::text AS balance FROM ledger_entries WHERE account_id = $1`,
      [accountId],
    )
    expect(Number(sum.rows[0]?.balance)).toBe(Number(expectedWhole))
  }

  it('INV-07 posts a single-invoice payment exactly and leaves balance 0', async () => {
    const accountId = await newAccount('exact')
    const invoiceId = await insertPostedInvoice({
      accountId,
      total: '720',
      invoiceNumber: 'INV-SYN-720',
      period: '2027-01',
      postedAt: '2027-02-01T09:00:00+03',
    })
    const paymentId = await insertPayment({
      accountId,
      amount: '720',
      paidAt: '2027-02-14T10:00:00+03',
      ref: 'SYNEXACT720',
    })

    await runLocked(accountId, async () => {
      await postInvoiceLedger(accountId, invoiceId, '720', '2027-02-01T09:00:00+03')
      await allocateAccount(app, accountId)
      await postPaymentLedger(accountId, paymentId, '720', '2027-02-14T10:00:00+03')
      await allocateAccount(app, accountId)
    })

    await expectBalance(accountId, '0')
    expect((await invoicePaymentStatus(app, invoiceId)).status).toBe('PAID')
    expect(await hasUnallocatedCreditWhileUnpaid(app, accountId)).toBe(false)

    const allocations = await app.query<{ amount_kes: string }>(
      `SELECT a.amount_kes::text AS amount_kes
         FROM allocations a
         JOIN ledger_entries c ON c.id = a.credit_entry_id
        WHERE c.account_id = $1 AND a.reverses_allocation_id IS NULL`,
      [accountId],
    )
    expect(allocations.rows).toHaveLength(1)
    expect(Number(allocations.rows[0]?.amount_kes)).toBe(720)
  })

  it('INV-07 records a partial payment and keeps the invoice PARTIAL', async () => {
    // Need a distinct billing period / run for a second posted invoice on a new account — same run OK, unique period per account.
    const accountId = await newAccount('partial')
    const run2 = (
      await app.query<{ id: string }>(
        `INSERT INTO billing_runs (billing_period, status, initiated_by)
         VALUES ('2027-02', 'APPROVED', $1) RETURNING id`,
        [staffId],
      )
    ).rows[0]!.id
    // Temporarily use billingRunId for this insert via local override.
    const invoiceId = await insertPostedInvoice({
      accountId,
      total: '788',
      invoiceNumber: 'INV-SYN-788',
      period: '2027-02',
      postedAt: '2027-03-01T09:00:00+03',
      billingRunId: run2,
      periodStart: '2027-01-25',
      periodEnd: '2027-02-25',
      dueDate: '2027-03-15',
      proofCutoff: '2027-03-12',
    })
    const paymentId = await insertPayment({
      accountId,
      amount: '400',
      paidAt: '2027-03-10T12:00:00+03',
      ref: 'SYNPARTIAL400',
    })

    await runLocked(accountId, async () => {
      await postLedgerEntry(app, {
        accountId,
        entryType: 'INVOICE',
        amountKes: '788.00',
        referenceType: 'INVOICE',
        referenceId: invoiceId,
        postedAt: '2027-03-01T09:00:00+03',
      })
      await postPaymentLedger(accountId, paymentId, '400', '2027-03-10T12:00:00+03')
      await allocateAccount(app, accountId)
    })

    await expectBalance(accountId, '388')
    expect((await invoicePaymentStatus(app, invoiceId)).status).toBe('PARTIAL')
    expect(await hasUnallocatedCreditWhileUnpaid(app, accountId)).toBe(false)
  })

  it('INV-07 carries overpayment as credit and auto-allocates to the next invoice', async () => {
    const accountId = await newAccount('overpay')
    const invoice1 = await insertPostedInvoice({
      accountId,
      total: '720',
      invoiceNumber: 'INV-SYN-OV1',
      period: '2027-01',
      postedAt: '2027-02-01T09:00:00+03',
    })
    const paymentId = await insertPayment({
      accountId,
      amount: '1000',
      paidAt: '2027-02-14T10:00:00+03',
      ref: 'SYNOVER1000',
    })

    await runLocked(accountId, async () => {
      await postInvoiceLedger(accountId, invoice1, '720', '2027-02-01T09:00:00+03')
      await postPaymentLedger(accountId, paymentId, '1000', '2027-02-14T10:00:00+03')
      await allocateAccount(app, accountId)
    })

    await expectBalance(accountId, '-280')
    expect((await invoicePaymentStatus(app, invoice1)).status).toBe('PAID')
    expect(await hasUnallocatedCreditWhileUnpaid(app, accountId)).toBe(false)

    const runNext = (
      await app.query<{ id: string }>(
        `INSERT INTO billing_runs (billing_period, status, initiated_by)
         VALUES ('2027-03', 'APPROVED', $1) RETURNING id`,
        [staffId],
      )
    ).rows[0]!.id
    const invoice2 = await insertPostedInvoice({
      accountId,
      total: '240',
      invoiceNumber: 'INV-SYN-OV2',
      period: '2027-03',
      postedAt: '2027-04-01T09:00:00+03',
      billingRunId: runNext,
      periodStart: '2027-02-25',
      periodEnd: '2027-03-25',
      dueDate: '2027-04-15',
      proofCutoff: '2027-04-12',
    })

    await runLocked(accountId, async () => {
      await postLedgerEntry(app, {
        accountId,
        entryType: 'INVOICE',
        amountKes: '240.00',
        referenceType: 'INVOICE',
        referenceId: invoice2,
        postedAt: '2027-04-01T09:00:00+03',
      })
      await allocateAccount(app, accountId)
    })

    await expectBalance(accountId, '-40')
    expect((await invoicePaymentStatus(app, invoice2)).status).toBe('PAID')
    expect(await hasUnallocatedCreditWhileUnpaid(app, accountId)).toBe(false)
  })

  it('INV-07 allocates multi-invoice FIFO: opening balance before invoices, oldest first', async () => {
    // Spec §11 (3): opening balance 1000 + invoice 720; payment 1000 clears OB, invoice stays UNPAID.
    const accountId = await newAccount('fifo')
    const openingRef = randomUUID()
    const invoiceId = await insertPostedInvoice({
      accountId,
      total: '720',
      invoiceNumber: 'INV-SYN-FIFO',
      period: '2027-01',
      postedAt: '2027-02-01T09:00:00+03',
    })
    const paymentId = await insertPayment({
      accountId,
      amount: '1000',
      paidAt: '2027-02-14T10:00:00+03',
      ref: 'SYNFIFO1000',
    })

    await runLocked(accountId, async () => {
      await postLedgerEntry(app, {
        accountId,
        entryType: 'OPENING_BALANCE',
        amountKes: '1000.00',
        referenceType: 'OPENING_BALANCE',
        referenceId: openingRef,
        postedAt: '2026-11-10T00:00:00+03',
      })
      await postInvoiceLedger(accountId, invoiceId, '720', '2027-02-01T09:00:00+03')
      await postPaymentLedger(accountId, paymentId, '1000', '2027-02-14T10:00:00+03')
      const result = await allocateAccount(app, accountId)
      expect(result.created).toHaveLength(1)
      expect(result.created[0]?.amountKes).toBe('1000.00')
    })

    await expectBalance(accountId, '720')
    expect((await invoicePaymentStatus(app, invoiceId)).status).toBe('UNPAID')
    expect(await hasUnallocatedCreditWhileUnpaid(app, accountId)).toBe(false)

    // Two invoices: older cleared before newer when a large payment arrives.
    const account2 = await newAccount('fifo2')
    const invA = await insertPostedInvoice({
      accountId: account2,
      total: '500',
      invoiceNumber: 'INV-SYN-FA',
      period: '2027-01',
      postedAt: '2027-02-01T09:00:00+03',
    })
    const runB = (
      await app.query<{ id: string }>(
        `INSERT INTO billing_runs (billing_period, status, initiated_by)
         VALUES ('2027-04', 'APPROVED', $1) RETURNING id`,
        [staffId],
      )
    ).rows[0]!.id
    const invB = await insertPostedInvoice({
      accountId: account2,
      total: '400',
      invoiceNumber: 'INV-SYN-FB',
      period: '2027-04',
      postedAt: '2027-05-01T09:00:00+03',
      billingRunId: runB,
      periodStart: '2027-03-25',
      periodEnd: '2027-04-25',
      dueDate: '2027-05-15',
      proofCutoff: '2027-05-12',
    })
    const pay = await insertPayment({
      accountId: account2,
      amount: '600',
      paidAt: '2027-05-10T10:00:00+03',
      ref: 'SYNFIFO600',
    })

    await runLocked(account2, async () => {
      await postInvoiceLedger(account2, invA, '500', '2027-02-01T09:00:00+03')
      await postLedgerEntry(app, {
        accountId: account2,
        entryType: 'INVOICE',
        amountKes: '400.00',
        referenceType: 'INVOICE',
        referenceId: invB,
        postedAt: '2027-05-01T09:00:00+03',
      })
      await postPaymentLedger(account2, pay, '600', '2027-05-10T10:00:00+03')
      await allocateAccount(app, account2)
    })

    expect((await invoicePaymentStatus(app, invA)).status).toBe('PAID')
    expect((await invoicePaymentStatus(app, invB)).status).toBe('PARTIAL')
    expect((await invoicePaymentStatus(app, invB)).netAllocatedKes).toBe('100.00')
    expect(await hasUnallocatedCreditWhileUnpaid(app, account2)).toBe(false)
    await expectBalance(account2, '300')
  })

  it('INV-07 is idempotent on ledger post and allocation replay', async () => {
    const accountId = await newAccount('idem')
    const invoiceId = await insertPostedInvoice({
      accountId,
      total: '720',
      invoiceNumber: 'INV-SYN-IDEM',
      period: '2027-01',
      postedAt: '2027-02-01T09:00:00+03',
    })
    const paymentId = await insertPayment({
      accountId,
      amount: '720',
      paidAt: '2027-02-14T10:00:00+03',
      ref: 'SYNIDEM720',
    })

    let firstEntryId = ''
    await runLocked(accountId, async () => {
      const invoicePost = await postInvoiceLedger(accountId, invoiceId, '720', '2027-02-01T09:00:00+03')
      const paymentPost = await postPaymentLedger(accountId, paymentId, '720', '2027-02-14T10:00:00+03')
      firstEntryId = paymentPost.id
      expect(invoicePost.inserted).toBe(true)
      expect(paymentPost.inserted).toBe(true)
      const first = await allocateAccount(app, accountId)
      expect(first.created).toHaveLength(1)

      const replayInvoice = await postInvoiceLedger(accountId, invoiceId, '720', '2027-02-01T09:00:00+03')
      const replayPayment = await postPaymentLedger(accountId, paymentId, '720', '2027-02-14T10:00:00+03')
      expect(replayInvoice.inserted).toBe(false)
      expect(replayPayment.inserted).toBe(false)
      expect(replayPayment.id).toBe(firstEntryId)

      const second = await allocateAccount(app, accountId)
      expect(second.created).toHaveLength(0)
    })

    const ledgerCount = await app.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM ledger_entries WHERE account_id = $1',
      [accountId],
    )
    expect(ledgerCount.rows[0]?.n).toBe('2')
    const allocCount = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM allocations a
         JOIN ledger_entries c ON c.id = a.credit_entry_id
        WHERE c.account_id = $1`,
      [accountId],
    )
    expect(allocCount.rows[0]?.n).toBe('1')
    await expectBalance(accountId, '0')
  })

  it('INV-07 serializes concurrent posts so credit is never double-allocated', async () => {
    const accountId = await newAccount('concurrent')
    const invoiceId = await insertPostedInvoice({
      accountId,
      total: '1000',
      invoiceNumber: 'INV-SYN-CONC',
      period: '2027-01',
      postedAt: '2027-02-01T09:00:00+03',
    })

    await runLocked(accountId, async () => {
      await postInvoiceLedger(accountId, invoiceId, '1000', '2027-02-01T09:00:00+03')
      await allocateAccount(app, accountId)
    })

    const paymentA = await insertPayment({
      accountId,
      amount: '600',
      paidAt: '2027-02-14T10:00:00+03',
      ref: 'SYNCONC600A',
    })
    const paymentB = await insertPayment({
      accountId,
      amount: '600',
      paidAt: '2027-02-14T10:01:00+03',
      ref: 'SYNCONC600B',
    })

    const clientA = await connect(database, 'app_rw')
    const clientB = await connect(database, 'app_rw')

    try {
      const runPayment = async (client: pg.Client, paymentId: string, amount: string, paidAt: string) => {
        await client.query('BEGIN')
        try {
          await lockAccount(client, accountId)
          await postLedgerEntry(client, {
            accountId,
            entryType: 'PAYMENT',
            amountKes: creditAmount(amount),
            referenceType: 'PAYMENT',
            referenceId: paymentId,
            postedAt: paidAt,
          })
          await allocateAccount(client, accountId)
          await client.query('COMMIT')
        } catch (error) {
          await client.query('ROLLBACK')
          throw error
        }
      }

      // Start both transactions nearly together; account lock serializes them.
      await Promise.all([
        runPayment(clientA, paymentA, '600', '2027-02-14T10:00:00+03'),
        runPayment(clientB, paymentB, '600', '2027-02-14T10:01:00+03'),
      ])
    } finally {
      await Promise.all([clientA.end(), clientB.end()])
    }

    const status = await invoicePaymentStatus(app, invoiceId)
    expect(status.status).toBe('PAID')
    expect(status.netAllocatedKes).toBe('1000.00')

    const netAlloc = await app.query<{ total: string }>(
      `SELECT coalesce(sum(a.amount_kes), 0)::text AS total
         FROM allocations a
         JOIN ledger_entries d ON d.id = a.debit_entry_id
        WHERE d.reference_id = $1 AND d.entry_type = 'INVOICE'`,
      [invoiceId],
    )
    expect(Number(netAlloc.rows[0]?.total)).toBe(1000)

    await expectBalance(accountId, '-200')
    expect(await hasUnallocatedCreditWhileUnpaid(app, accountId)).toBe(false)

    // Idempotent replay of the same TransID payment post does not double-credit.
    await runLocked(accountId, async () => {
      const replay = await postLedgerEntry(app, {
        accountId,
        entryType: 'PAYMENT',
        amountKes: '-600.00',
        referenceType: 'PAYMENT',
        referenceId: paymentA,
        postedAt: '2027-02-14T10:00:00+03',
      })
      expect(replay.inserted).toBe(false)
      const again = await allocateAccount(app, accountId)
      expect(again.created).toHaveLength(0)
    })
    await expectBalance(accountId, '-200')
  })

  it('INV-07 allocates invoices before late fees (spec §7.2 order)', async () => {
    const accountId = await newAccount('latefee')
    const invoiceId = await insertPostedInvoice({
      accountId,
      total: '720',
      invoiceNumber: 'INV-SYN-LF',
      period: '2027-01',
      postedAt: '2027-02-01T09:00:00+03',
    })
    const lateFeeId = (
      await app.query<{ id: string }>(
        `INSERT INTO late_fees (invoice_id, amount_kes, applied_on, status)
         VALUES ($1, 150, '2027-02-16', 'OPEN') RETURNING id`,
        [invoiceId],
      )
    ).rows[0]!.id
    const paymentId = await insertPayment({
      accountId,
      amount: '800',
      paidAt: '2027-02-20T10:00:00+03',
      ref: 'SYNLF800',
    })

    await runLocked(accountId, async () => {
      await postInvoiceLedger(accountId, invoiceId, '720', '2027-02-01T09:00:00+03')
      await postLedgerEntry(app, {
        accountId,
        entryType: 'LATE_FEE',
        amountKes: '150.00',
        referenceType: 'LATE_FEE',
        referenceId: lateFeeId,
        postedAt: '2027-02-16T09:00:00+03',
      })
      await postPaymentLedger(accountId, paymentId, '800', '2027-02-20T10:00:00+03')
      await allocateAccount(app, accountId)
    })

    expect((await invoicePaymentStatus(app, invoiceId)).status).toBe('PAID')
    const lateNet = await app.query<{ net: string }>(
      `SELECT coalesce(sum(a.amount_kes), 0)::text AS net
         FROM ledger_entries d
         LEFT JOIN allocations a ON a.debit_entry_id = d.id
        WHERE d.entry_type = 'LATE_FEE' AND d.reference_id = $1`,
      [lateFeeId],
    )
    expect(Number(lateNet.rows[0]?.net)).toBe(80)
    await expectBalance(accountId, '70')
    expect(await hasUnallocatedCreditWhileUnpaid(app, accountId)).toBe(false)
  })
})
