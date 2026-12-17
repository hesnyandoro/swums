import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Env } from '../apps/api/src/env'
import { accountBalance, postLedgerEntry, wholeShillingsToLedgerMoney } from '../apps/api/src/modules/ledger'
import { asSqlClient, connectAppRw } from '../apps/api/src/modules/payments/db'
import {
  handleMpesaInbox,
  inboxRetryDelaySeconds,
  INBOX_RETRY_DELAY_SECONDS,
  INBOX_RETRY_HOURLY_SECONDS,
  ingestParsedPayment,
  isMpesaInbox,
  parseC2bPayload,
  parseMpesaTransTime,
  processMpesaInboxMessage,
  type IngestHooks,
  type MpesaInboxMessage,
} from '../apps/api/src/modules/payments'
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

describe('INV-03 inbox retry delay schedule', () => {
  it('uses 1, 2, 5, 10, 30 minutes then hourly', () => {
    expect(INBOX_RETRY_DELAY_SECONDS).toEqual([60, 120, 300, 600, 1800])
    expect(inboxRetryDelaySeconds(1)).toBe(60)
    expect(inboxRetryDelaySeconds(2)).toBe(120)
    expect(inboxRetryDelaySeconds(3)).toBe(300)
    expect(inboxRetryDelaySeconds(4)).toBe(600)
    expect(inboxRetryDelaySeconds(5)).toBe(1800)
    expect(inboxRetryDelaySeconds(6)).toBe(INBOX_RETRY_HOURLY_SECONDS)
    expect(inboxRetryDelaySeconds(100)).toBe(INBOX_RETRY_HOURLY_SECONDS)
  })

  it('recognises env-suffixed inbox names but not the DLQ', () => {
    expect(isMpesaInbox('mpesa-inbox')).toBe(true)
    expect(isMpesaInbox('mpesa-inbox-local')).toBe(true)
    expect(isMpesaInbox('mpesa-inbox-test')).toBe(true)
    expect(isMpesaInbox('mpesa-inbox-dlq')).toBe(false)
    expect(isMpesaInbox('mpesa-inbox-local-dlq')).toBe(false)
  })

  it('parses TransTime with an explicit +03:00 offset', () => {
    const paidAt = parseMpesaTransTime('20270114093000')
    expect(paidAt.toISOString()).toBe('2027-01-14T06:30:00.000Z')
  })
})

describe.skipIf(!baseUrl)('INV-01 atomic ingestion and INV-03 DB-down retry', () => {
  const database = `swums_b113_inv01_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let staffId: string
  let tariffId: string
  let billingRunId: string
  let customerId: string
  let propertyId: string
  let accountNumber: string
  let accountSeq = 0

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    admin = await connect(database)
    app = await connect(database, 'app_rw')

    staffId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('ingest@example.invalid', 'ADMIN') RETURNING id",
      )
    ).rows[0]!.id
    customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic Ingest Resident', '+254700000213') RETURNING id",
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address, owner_customer_id) VALUES ('Synthetic Estate, House B13', $1) RETURNING id",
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

    accountNumber = 'H13'
    await app.query(
      `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
       VALUES ($1, $2, $3, '2026-11-10', '2026-11-10')`,
      [accountNumber, customerId, propertyId],
    )
  })

  afterAll(async () => {
    await Promise.all([admin?.end(), app?.end()])
    await dropDatabase(database)
  })

  async function newAccount(label: string): Promise<{ id: string; number: string }> {
    accountSeq += 1
    const number = `B${accountSeq}${label.toUpperCase()}`.slice(0, 20)
    const result = await app.query<{ id: string }>(
      `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
       VALUES ($1, $2, $3, '2026-11-10', '2026-11-10') RETURNING id`,
      [number, customerId, propertyId],
    )
    return { id: result.rows[0]!.id, number }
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
    await app.query('BEGIN')
    try {
      await postLedgerEntry(app, {
        accountId: params.accountId,
        entryType: 'INVOICE',
        amountKes: wholeShillingsToLedgerMoney(params.total),
        referenceType: 'INVOICE',
        referenceId: invoiceId,
        postedAt: params.postedAt,
        createdBy: staffId,
      })
      await app.query('COMMIT')
    } catch (error) {
      await app.query('ROLLBACK')
      throw error
    }
    return invoiceId
  }

  function c2bBody(overrides: Record<string, string> = {}): string {
    return JSON.stringify({
      TransactionType: 'Pay Bill',
      TransID: 'TESTTXB11301',
      TransTime: '20270114093000',
      TransAmount: '720',
      BusinessShortCode: '174379',
      BillRefNumber: accountNumber,
      MSISDN: '254700000213',
      FirstName: 'TEST',
      ...overrides,
    })
  }

  function inboxMessage(
    overrides: Partial<MpesaInboxMessage> & { correlationId: string; r2Key: string },
  ): MpesaInboxMessage {
    return {
      version: 1,
      kind: 'daraja_c2b',
      receivedAt: '2027-01-14T06:30:01.000Z',
      ...overrides,
    }
  }

  async function withAppTransaction<T>(work: (client: typeof app) => Promise<T>): Promise<T> {
    await app.query('BEGIN')
    try {
      const result = await work(app)
      await app.query('COMMIT')
      return result
    } catch (error) {
      await app.query('ROLLBACK')
      throw error
    }
  }

  function mockQueueMessage(body: MpesaInboxMessage, attempts = 1) {
    return {
      id: randomUUID(),
      timestamp: new Date('2027-01-14T06:30:02.000Z'),
      attempts,
      body,
      ack: vi.fn(),
      retry: vi.fn(),
    }
  }

  it('INV-01 matches Paybill, posts ledger + FIFO allocation + unique receipt once', async () => {
    const acct = await newAccount('match')
    await insertPostedInvoice({
      accountId: acct.id,
      total: '720',
      invoiceNumber: 'INV-B113-MATCH',
      period: '2027-01',
      postedAt: '2027-02-01T09:00:00+03',
    })

    const raw = c2bBody({
      TransID: 'TESTTXMATCH01',
      BillRefNumber: ` ${acct.number.toLowerCase()} `,
      TransAmount: '720',
    })
    const parsed = parseC2bPayload(JSON.parse(raw))

    const first = await withAppTransaction((client) => ingestParsedPayment(client, parsed))
    expect(first.status).toBe('confirmed')
    if (first.status !== 'confirmed') throw new Error('expected confirmed')

    const second = await withAppTransaction((client) => ingestParsedPayment(client, parsed))
    expect(second.status).toBe('duplicate')
    expect(second.paymentId).toBe(first.paymentId)

    const payments = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM payments WHERE transaction_ref = 'TESTTXMATCH01'`,
    )
    expect(payments.rows[0]?.count).toBe('1')

    const ledger = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ledger_entries
        WHERE entry_type = 'PAYMENT' AND reference_id = $1`,
      [first.paymentId],
    )
    expect(ledger.rows[0]?.count).toBe('1')

    const allocations = await app.query<{ count: string; sum: string }>(
      `SELECT count(*)::text AS count, coalesce(sum(a.amount_kes), 0)::text AS sum
         FROM allocations a
         JOIN ledger_entries c ON c.id = a.credit_entry_id
        WHERE c.reference_id = $1 AND c.entry_type = 'PAYMENT'`,
      [first.paymentId],
    )
    expect(allocations.rows[0]?.count).toBe('1')
    expect(Number(allocations.rows[0]?.sum)).toBe(720)

    const receipts = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM notifications
        WHERE kind = 'RECEIPT' AND payment_id = $1`,
      [first.paymentId],
    )
    expect(receipts.rows[0]?.count).toBe('1')
    expect(await accountBalance(app, acct.id)).toBe('0.00')
  })

  it('INV-01 records UNMATCHED for unknown BillRefNumber with no ledger or receipt', async () => {
    const parsed = parseC2bPayload(
      JSON.parse(
        c2bBody({
          TransID: 'TESTTXUNMATCH1',
          BillRefNumber: 'NOPE99',
          TransAmount: '500',
        }),
      ),
    )
    const outcome = await withAppTransaction((client) => ingestParsedPayment(client, parsed))
    expect(outcome.status).toBe('unmatched')
    if (outcome.status !== 'unmatched') throw new Error('expected unmatched')
    expect(outcome.reviewReason).toBeNull()

    const payment = await app.query<{ status: string; account_id: string | null }>(
      `SELECT status, account_id FROM payments WHERE id = $1`,
      [outcome.paymentId],
    )
    expect(payment.rows[0]).toEqual({ status: 'UNMATCHED', account_id: null })

    const ledger = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ledger_entries WHERE reference_id = $1`,
      [outcome.paymentId],
    )
    expect(ledger.rows[0]?.count).toBe('0')

    const receipts = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM notifications WHERE payment_id = $1`,
      [outcome.paymentId],
    )
    expect(receipts.rows[0]?.count).toBe('0')
  })

  it('INV-01 records Till payments as UNMATCHED (no phone matching)', async () => {
    const parsed = parseC2bPayload(
      JSON.parse(
        c2bBody({
          TransactionType: 'Customer Buy Goods Online',
          TransID: 'TESTTXTILL0001',
          BillRefNumber: accountNumber,
          TransAmount: '200',
        }),
      ),
    )
    expect(parsed.method).toBe('TILL')
    const outcome = await withAppTransaction((client) => ingestParsedPayment(client, parsed))
    expect(outcome.status).toBe('unmatched')
  })

  it('INV-01 records INTENT_MISMATCH when STK amount differs from the intent', async () => {
    const acct = await newAccount('stk')
    const checkout = `ws_CO_B113_${randomUUID().replace(/-/g, '').slice(0, 12)}`
    await app.query(
      `INSERT INTO payment_intents (
         account_id, amount_kes, phone, checkout_request_id, merchant_request_id, status, expires_at
       ) VALUES ($1, 720.00, '+254700000213', $2, 'merchant-b113', 'PENDING', now() + interval '15 minutes')`,
      [acct.id, checkout],
    )

    const raw = JSON.stringify({
      Body: {
        stkCallback: {
          MerchantRequestID: 'merchant-b113',
          CheckoutRequestID: checkout,
          ResultCode: 0,
          ResultDesc: 'The service request is processed successfully.',
          CallbackMetadata: {
            Item: [
              { Name: 'Amount', Value: 500 },
              { Name: 'MpesaReceiptNumber', Value: 'TESTTXSTKMIS01' },
              { Name: 'TransactionDate', Value: 20270114093000 },
              { Name: 'PhoneNumber', Value: 254700000213 },
            ],
          },
        },
      },
    })

    const message = inboxMessage({
      kind: 'daraja_stk',
      correlationId: checkout,
      r2Key: `raw-callbacks/2027-01-14/${checkout}.json`,
    })

    const outcome = await processMpesaInboxMessage(message, {} as Env, {
      readRawBody: async () => raw,
      withSql: async (work) => {
        const client = await connect(database, 'app_rw')
        try {
          return await work(asSqlClient(client))
        } finally {
          await client.end()
        }
      },
    })
    expect(outcome.status).toBe('unmatched')
    if (outcome.status !== 'unmatched') throw new Error('expected unmatched')
    expect(outcome.reviewReason).toBe('INTENT_MISMATCH')

    const payment = await app.query<{ status: string; review_reason: string | null }>(
      `SELECT status, review_reason FROM payments WHERE transaction_ref = 'TESTTXSTKMIS01'`,
    )
    expect(payment.rows[0]).toEqual({ status: 'UNMATCHED', review_reason: 'INTENT_MISMATCH' })
  })

  it('INV-01 rolls back a partial failure and a retry completes without duplicates', async () => {
    const acct = await newAccount('crash')
    await insertPostedInvoice({
      accountId: acct.id,
      total: '720',
      invoiceNumber: 'INV-B113-CRASH',
      period: '2027-02',
      postedAt: '2027-03-01T09:00:00+03',
    })

    const parsed = parseC2bPayload(
      JSON.parse(
        c2bBody({
          TransID: 'TESTTXCRASH01',
          BillRefNumber: acct.number,
          TransAmount: '720',
        }),
      ),
    )

    const boom: IngestHooks = {
      afterLedgerPost: () => {
        throw new Error('simulated crash after ledger post')
      },
    }

    await expect(
      withAppTransaction((client) => ingestParsedPayment(client, parsed, boom)),
    ).rejects.toThrow(/simulated crash/)

    const mid = await app.query<{ p: string; l: string; a: string; n: string }>(
      `SELECT
         (SELECT count(*)::text FROM payments WHERE transaction_ref = 'TESTTXCRASH01') AS p,
         (SELECT count(*)::text FROM ledger_entries WHERE reference_type = 'PAYMENT'
            AND reference_id IN (SELECT id FROM payments WHERE transaction_ref = 'TESTTXCRASH01')) AS l,
         (SELECT count(*)::text FROM allocations) AS a,
         (SELECT count(*)::text FROM notifications WHERE kind = 'RECEIPT'
            AND payment_id IN (SELECT id FROM payments WHERE transaction_ref = 'TESTTXCRASH01')) AS n`,
    )
    // Payment insert rolled back with the rest of the transaction.
    expect(mid.rows[0]?.p).toBe('0')
    expect(mid.rows[0]?.l).toBe('0')
    expect(mid.rows[0]?.n).toBe('0')

    const ok = await withAppTransaction((client) => ingestParsedPayment(client, parsed))
    expect(ok.status).toBe('confirmed')

    const payments = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM payments WHERE transaction_ref = 'TESTTXCRASH01'`,
    )
    expect(payments.rows[0]?.count).toBe('1')
    const ledger = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ledger_entries
        WHERE entry_type = 'PAYMENT' AND reference_id = $1`,
      [ok.status === 'confirmed' ? ok.paymentId : null],
    )
    expect(ledger.rows[0]?.count).toBe('1')
    const receipts = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM notifications
        WHERE kind = 'RECEIPT' AND payment_id = $1`,
      [ok.status === 'confirmed' ? ok.paymentId : null],
    )
    expect(receipts.rows[0]?.count).toBe('1')
  })

  it('INV-01 concurrent identical TransIDs create one payment and one ledger entry', async () => {
    const acct = await newAccount('race')
    await insertPostedInvoice({
      accountId: acct.id,
      total: '720',
      invoiceNumber: 'INV-B113-RACE',
      period: '2027-03',
      postedAt: '2027-04-01T09:00:00+03',
    })

    const parsed = parseC2bPayload(
      JSON.parse(
        c2bBody({
          TransID: 'TESTTXRACE0001',
          BillRefNumber: acct.number,
          TransAmount: '720',
        }),
      ),
    )

    const run = async () => {
      const client = await connect(database, 'app_rw')
      try {
        await client.query('BEGIN')
        try {
          const outcome = await ingestParsedPayment(client, parsed)
          await client.query('COMMIT')
          return outcome
        } catch (error) {
          await client.query('ROLLBACK')
          throw error
        }
      } finally {
        await client.end()
      }
    }

    const results = await Promise.all([run(), run()])
    const inserted = results.filter((r) => r.status === 'confirmed')
    const duplicates = results.filter((r) => r.status === 'duplicate')
    expect(inserted.length).toBe(1)
    expect(duplicates.length).toBe(1)

    const payments = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM payments WHERE transaction_ref = 'TESTTXRACE0001'`,
    )
    expect(payments.rows[0]?.count).toBe('1')
    const ledger = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ledger_entries e
         JOIN payments p ON p.id = e.reference_id
        WHERE e.entry_type = 'PAYMENT' AND p.transaction_ref = 'TESTTXRACE0001'`,
    )
    expect(ledger.rows[0]?.count).toBe('1')
  })

  it('INV-01 receipt notification is unique per payment', async () => {
    const acct = await newAccount('rcpt')
    const parsed = parseC2bPayload(
      JSON.parse(
        c2bBody({
          TransID: 'TESTTXRCPT0001',
          BillRefNumber: acct.number,
          TransAmount: '100',
        }),
      ),
    )
    const first = await withAppTransaction((client) => ingestParsedPayment(client, parsed))
    expect(first.status).toBe('confirmed')
    if (first.status !== 'confirmed') throw new Error('expected confirmed')

    await expect(
      app.query(
        `INSERT INTO notifications (account_id, kind, channel, status, payment_id)
         VALUES ($1, 'RECEIPT', 'SMS', 'PENDING', $2)`,
        [acct.id, first.paymentId],
      ),
    ).rejects.toThrow(/duplicate key|unique/i)
  })

  it('INV-03 DB-down transient failure calls retry({ delaySeconds }) and does not ack', async () => {
    const body = inboxMessage({
      correlationId: 'TESTTXDBDOWN01',
      r2Key: 'raw-callbacks/2027-01-14/TESTTXDBDOWN01.json',
    })
    const message = mockQueueMessage(body, 3)
    const batch = {
      queue: 'mpesa-inbox-local',
      messages: [message],
    } as unknown as MessageBatch<MpesaInboxMessage>

    await handleMpesaInbox(batch, {} as Env, {
      readRawBody: async () => c2bBody({ TransID: 'TESTTXDBDOWN01' }),
      withSql: async () => {
        const err = new Error('connect ECONNREFUSED 127.0.0.1:5432') as Error & { code: string }
        err.code = 'ECONNREFUSED'
        throw err
      },
    })

    expect(message.ack).not.toHaveBeenCalled()
    expect(message.retry).toHaveBeenCalledTimes(1)
    expect(message.retry).toHaveBeenCalledWith({ delaySeconds: 300 })
  })

  it('INV-01 consumer acks after commit and enqueues receipt only then', async () => {
    const acct = await newAccount('ack')
    await insertPostedInvoice({
      accountId: acct.id,
      total: '720',
      invoiceNumber: 'INV-B113-ACK',
      period: '2027-04',
      postedAt: '2027-05-01T09:00:00+03',
    })

    const transId = 'TESTTXACK00001'
    const body = inboxMessage({
      correlationId: transId,
      r2Key: `raw-callbacks/2027-01-14/${transId}.json`,
    })
    const message = mockQueueMessage(body, 1)
    const batch = {
      queue: 'mpesa-inbox',
      messages: [message],
    } as unknown as MessageBatch<MpesaInboxMessage>

    const enqueueOrder: string[] = []
    const enqueueReceiptSms = vi.fn(async () => {
      enqueueOrder.push('enqueue')
    })

    await handleMpesaInbox(batch, {} as Env, {
      readRawBody: async () =>
        c2bBody({
          TransID: transId,
          BillRefNumber: acct.number,
          TransAmount: '720',
        }),
      withSql: async (work) => {
        const client = await connectAppRw(urlFor(database, 'app_rw'))
        try {
          enqueueOrder.push('sql-open')
          return await work(asSqlClient(client))
        } finally {
          await client.end()
        }
      },
      enqueueReceiptSms,
    })

    expect(message.retry).not.toHaveBeenCalled()
    expect(message.ack).toHaveBeenCalledTimes(1)
    expect(enqueueReceiptSms).toHaveBeenCalledTimes(1)
    expect(enqueueOrder.indexOf('sql-open')).toBeLessThan(enqueueOrder.indexOf('enqueue'))
  })
})
