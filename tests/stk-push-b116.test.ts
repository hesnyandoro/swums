/**
 * B1.16 — STK Push: phone normalisation, initiate + rate-limit, callback
 * reconciliation (incl. INTENT_MISMATCH), Query job, EXPIRED via AsOfClock,
 * and late-callback safety after EXPIRED. Decision D6: custom/partial amounts
 * and any valid Kenyan phone on initiate.
 *
 * Runs against real Postgres as app_rw when DATABASE_URL is set.
 */

import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AsOfClock } from '../apps/api/src/clock'
import type { Env } from '../apps/api/src/env'
import { accountBalance, postLedgerEntry, wholeShillingsToLedgerMoney } from '../apps/api/src/modules/ledger'
import { asSqlClient } from '../apps/api/src/modules/payments/db'
import {
  FakeDarajaStkClient,
  initiateStkPush,
  InvalidKenyaMsisdnError,
  normalizeKenyaMsisdn,
  paymentIntentDisplay,
  processMpesaInboxMessage,
  runStkQueryJob,
  StkPushError,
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

describe('B1.16 phone normalisation (D6)', () => {
  it('accepts 07…, 01…, 254…, and +254… into +254[17]…', () => {
    expect(normalizeKenyaMsisdn('0700000213')).toBe('+254700000213')
    expect(normalizeKenyaMsisdn('0112345678')).toBe('+254112345678')
    expect(normalizeKenyaMsisdn('254700000213')).toBe('+254700000213')
    expect(normalizeKenyaMsisdn('+254700000213')).toBe('+254700000213')
    expect(normalizeKenyaMsisdn('+254 700 000 213')).toBe('+254700000213')
  })

  it('rejects invalid numbers cleanly', () => {
    expect(() => normalizeKenyaMsisdn('12345')).toThrow(InvalidKenyaMsisdnError)
    expect(() => normalizeKenyaMsisdn('+255700000213')).toThrow(InvalidKenyaMsisdnError)
    expect(() => normalizeKenyaMsisdn('+254200000213')).toThrow(InvalidKenyaMsisdnError)
    expect(() => normalizeKenyaMsisdn('')).toThrow(InvalidKenyaMsisdnError)
  })

  it('maps intent status to portal display', () => {
    expect(paymentIntentDisplay('PENDING', null)).toBe('PENDING')
    expect(paymentIntentDisplay('SUCCESS', null)).toBe('CONFIRMING')
    expect(paymentIntentDisplay('SUCCESS', randomUUID())).toBe('CONFIRMED')
    expect(paymentIntentDisplay('CANCELLED', null)).toBe('CANCELLED')
    expect(paymentIntentDisplay('EXPIRED', null)).toBe('EXPIRED')
  })
})

describe.skipIf(!baseUrl)('B1.16 STK Push against Postgres (app_rw)', () => {
  const database = `swums_b116_stk_${suffix}`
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
        "INSERT INTO staff_users (email, role) VALUES ('stk@example.invalid', 'ADMIN') RETURNING id",
      )
    ).rows[0]!.id
    customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic STK Resident', '+254700000216') RETURNING id",
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address, owner_customer_id) VALUES ('Synthetic Estate, House B16', $1) RETURNING id",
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

  async function newAccount(label: string): Promise<{ id: string; number: string }> {
    accountSeq += 1
    const number = `S${accountSeq}${label.toUpperCase()}`.slice(0, 20)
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
      await postLedgerEntry(asSqlClient(app), {
        accountId: params.accountId,
        entryType: 'INVOICE',
        amountKes: wholeShillingsToLedgerMoney(params.total),
        referenceType: 'INVOICE',
        referenceId: invoiceId,
        postedAt: new Date(params.postedAt),
        createdBy: staffId,
      })
      await app.query('COMMIT')
    } catch (error) {
      await app.query('ROLLBACK')
      throw error
    }
    return invoiceId
  }

  function inboxMessage(partial: Partial<MpesaInboxMessage> & Pick<MpesaInboxMessage, 'correlationId' | 'r2Key'>): MpesaInboxMessage {
    return {
      version: 1,
      kind: 'daraja_stk',
      receivedAt: new Date().toISOString(),
      ...partial,
    }
  }

  function stkSuccessBody(input: {
    checkout: string
    merchant?: string
    amount: number
    receipt: string
    phone: number | string
    resultCode?: number
  }) {
    return JSON.stringify({
      Body: {
        stkCallback: {
          MerchantRequestID: input.merchant ?? 'merchant-b116',
          CheckoutRequestID: input.checkout,
          ResultCode: input.resultCode ?? 0,
          ResultDesc: 'The service request is processed successfully.',
          CallbackMetadata: {
            Item: [
              { Name: 'Amount', Value: input.amount },
              { Name: 'MpesaReceiptNumber', Value: input.receipt },
              { Name: 'TransactionDate', Value: 20270114093000 },
              { Name: 'PhoneNumber', Value: input.phone },
            ],
          },
        },
      },
    })
  }

  function stkTerminalBody(input: {
    checkout: string
    resultCode: number
    resultDesc: string
  }) {
    return JSON.stringify({
      Body: {
        stkCallback: {
          MerchantRequestID: 'merchant-b116',
          CheckoutRequestID: input.checkout,
          ResultCode: input.resultCode,
          ResultDesc: input.resultDesc,
        },
      },
    })
  }

  async function processStkRaw(checkout: string, raw: string) {
    const message = inboxMessage({
      correlationId: checkout,
      r2Key: `raw-callbacks/2027-01-14/${checkout}.json`,
    })
    return processMpesaInboxMessage(message, {} as Env, {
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
  }

  it('initiates STK with a custom/partial amount and a third-party Kenyan phone (D6)', async () => {
    const acct = await newAccount('d6')
    await insertPostedInvoice({
      accountId: acct.id,
      total: '3370',
      invoiceNumber: 'INV-B116-D6',
      period: '2027-01',
      postedAt: '2027-01-26T09:00:00+03:00',
    })

    const clock = new AsOfClock('2027-01-14T09:30:00+03:00')
    const daraja = new FakeDarajaStkClient()
    const sql = asSqlClient(app)

    // Partial amount (500 of 3370) and a different valid Kenyan phone (01…).
    const result = await initiateStkPush(sql, {
      accountId: acct.id,
      customerId,
      amountKes: '500',
      phone: '0112345678',
      defaultPhone: '+254700000216',
      accountNumber: acct.number,
      clock,
      daraja,
      callbackUrl: 'https://swums.example/cb/daraja/stk/test-token',
    })

    expect(result.intent.status).toBe('PENDING')
    expect(result.api.display).toBe('PENDING')
    expect(result.api.amount_kes).toBe('500')
    expect(result.intent.phone).toBe('+254112345678')
    expect(result.intent.checkout_request_id).toMatch(/^ws_CO_fake_/)
    expect(daraja.pushes).toHaveLength(1)
    expect(daraja.pushes[0]?.amountKes).toBe('500')
    expect(daraja.pushes[0]?.phone).toBe('+254112345678')
  })

  it('rate-limits a duplicate tap while a prompt is open', async () => {
    const acct = await newAccount('rate')
    const clock = new AsOfClock('2027-01-14T10:00:00+03:00')
    const daraja = new FakeDarajaStkClient()
    const sql = asSqlClient(app)

    await initiateStkPush(sql, {
      accountId: acct.id,
      customerId,
      amountKes: '100',
      defaultPhone: '+254700000216',
      accountNumber: acct.number,
      clock,
      daraja,
      callbackUrl: 'https://swums.example/cb/daraja/stk/test-token',
    })

    await expect(
      initiateStkPush(sql, {
        accountId: acct.id,
        customerId,
        amountKes: '100',
        defaultPhone: '+254700000216',
        accountNumber: acct.number,
        clock,
        daraja,
        callbackUrl: 'https://swums.example/cb/daraja/stk/test-token',
      }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' } satisfies Partial<StkPushError>)
  })

  it('success callback with matching amount/phone → COMPLETED (SUCCESS) + ledger + FIFO + receipt', async () => {
    const acct = await newAccount('ok')
    await insertPostedInvoice({
      accountId: acct.id,
      total: '720',
      invoiceNumber: 'INV-B116-OK',
      period: '2027-02',
      postedAt: '2027-03-01T09:00:00+03:00',
    })

    const clock = new AsOfClock('2027-01-14T11:00:00+03:00')
    const daraja = new FakeDarajaStkClient()
    const sql = asSqlClient(app)
    const initiated = await initiateStkPush(sql, {
      accountId: acct.id,
      customerId,
      amountKes: '720',
      phone: '0700000216',
      defaultPhone: '+254700000216',
      accountNumber: acct.number,
      clock,
      daraja,
      callbackUrl: 'https://swums.example/cb/daraja/stk/test-token',
    })

    const checkout = initiated.intent.checkout_request_id
    const outcome = await processStkRaw(
      checkout,
      stkSuccessBody({
        checkout,
        amount: 720,
        receipt: 'TESTTXSTKOK001',
        phone: 254700000216,
      }),
    )
    expect(outcome.status).toBe('confirmed')

    const intent = await app.query<{ status: string; payment_id: string | null }>(
      `SELECT status, payment_id FROM payment_intents WHERE id = $1`,
      [initiated.intent.id],
    )
    expect(intent.rows[0]?.status).toBe('SUCCESS')
    expect(intent.rows[0]?.payment_id).toBeTruthy()

    const payment = await app.query<{ status: string; method: string; amount_kes: string }>(
      `SELECT status, method, amount_kes::text AS amount_kes FROM payments WHERE transaction_ref = 'TESTTXSTKOK001'`,
    )
    expect(payment.rows[0]).toMatchObject({
      status: 'CONFIRMED',
      method: 'STK_PUSH',
      amount_kes: '720.00',
    })

    const balance = await accountBalance(sql, acct.id)
    expect(balance).toBe('0.00')

    const receipt = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM notifications
        WHERE kind = 'RECEIPT' AND payment_id = $1`,
      [intent.rows[0]!.payment_id],
    )
    expect(receipt.rows[0]?.count).toBe('1')
  })

  it('cancel callback → CANCELLED with result_code, no payment', async () => {
    const acct = await newAccount('cancel')
    const clock = new AsOfClock('2027-01-14T12:00:00+03:00')
    const daraja = new FakeDarajaStkClient()
    const sql = asSqlClient(app)
    const initiated = await initiateStkPush(sql, {
      accountId: acct.id,
      customerId,
      amountKes: '200',
      defaultPhone: '+254700000216',
      accountNumber: acct.number,
      clock,
      daraja,
      callbackUrl: 'https://swums.example/cb/daraja/stk/test-token',
    })
    const checkout = initiated.intent.checkout_request_id
    const outcome = await processStkRaw(
      checkout,
      stkTerminalBody({
        checkout,
        resultCode: 1032,
        resultDesc: 'Request cancelled by user',
      }),
    )
    expect(outcome.status).toBe('stk_no_payment')

    const intent = await app.query<{ status: string; result_code: string | null; payment_id: string | null }>(
      `SELECT status, result_code, payment_id FROM payment_intents WHERE id = $1`,
      [initiated.intent.id],
    )
    expect(intent.rows[0]).toEqual({
      status: 'CANCELLED',
      result_code: '1032',
      payment_id: null,
    })

    const payments = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM payments WHERE account_id = $1`,
      [acct.id],
    )
    expect(payments.rows[0]?.count).toBe('0')
  })

  it('fail callback → FAILED with result_code, no payment', async () => {
    const acct = await newAccount('fail')
    const clock = new AsOfClock('2027-01-14T12:30:00+03:00')
    const daraja = new FakeDarajaStkClient()
    const sql = asSqlClient(app)
    const initiated = await initiateStkPush(sql, {
      accountId: acct.id,
      customerId,
      amountKes: '150',
      defaultPhone: '+254700000216',
      accountNumber: acct.number,
      clock,
      daraja,
      callbackUrl: 'https://swums.example/cb/daraja/stk/test-token',
    })
    const checkout = initiated.intent.checkout_request_id
    await processStkRaw(
      checkout,
      stkTerminalBody({
        checkout,
        resultCode: 1,
        resultDesc: 'The balance is insufficient for the transaction.',
      }),
    )
    const intent = await app.query<{ status: string; result_code: string | null }>(
      `SELECT status, result_code FROM payment_intents WHERE id = $1`,
      [initiated.intent.id],
    )
    expect(intent.rows[0]).toEqual({ status: 'FAILED', result_code: '1' })
  })

  it('amount mismatch → INTENT_MISMATCH UNMATCHED payment (D6 callback rule)', async () => {
    const acct = await newAccount('mis')
    const clock = new AsOfClock('2027-01-14T13:00:00+03:00')
    const daraja = new FakeDarajaStkClient()
    const sql = asSqlClient(app)
    const initiated = await initiateStkPush(sql, {
      accountId: acct.id,
      customerId,
      amountKes: '500',
      phone: '0700000216',
      defaultPhone: '+254700000216',
      accountNumber: acct.number,
      clock,
      daraja,
      callbackUrl: 'https://swums.example/cb/daraja/stk/test-token',
    })
    const checkout = initiated.intent.checkout_request_id
    const outcome = await processStkRaw(
      checkout,
      stkSuccessBody({
        checkout,
        amount: 999,
        receipt: 'TESTTXSTKMIS16',
        phone: 254700000216,
      }),
    )
    expect(outcome.status).toBe('unmatched')
    if (outcome.status !== 'unmatched') throw new Error('expected unmatched')
    expect(outcome.reviewReason).toBe('INTENT_MISMATCH')

    const payment = await app.query<{ status: string; review_reason: string | null }>(
      `SELECT status, review_reason FROM payments WHERE transaction_ref = 'TESTTXSTKMIS16'`,
    )
    expect(payment.rows[0]).toEqual({ status: 'UNMATCHED', review_reason: 'INTENT_MISMATCH' })
  })

  it('Query job recovers pending → SUCCESS (no payment) and FAILED', async () => {
    const acct = await newAccount('qry')
    const t0 = new AsOfClock('2027-01-14T14:00:00+03:00')
    const daraja = new FakeDarajaStkClient()
    const sql = asSqlClient(app)

    const okIntent = await initiateStkPush(sql, {
      accountId: acct.id,
      customerId,
      amountKes: '300',
      defaultPhone: '+254700000216',
      accountNumber: acct.number,
      clock: t0,
      daraja,
      callbackUrl: 'https://swums.example/cb/daraja/stk/test-token',
    })

    // Close the open prompt so a second initiate is allowed.
    await app.query(
      `UPDATE payment_intents SET status = 'FAILED', result_code = 'seed' WHERE id = $1`,
      [okIntent.intent.id],
    )

    const failSeed = await initiateStkPush(sql, {
      accountId: acct.id,
      customerId,
      amountKes: '301',
      defaultPhone: '+254700000216',
      accountNumber: acct.number,
      clock: t0,
      daraja,
      callbackUrl: 'https://swums.example/cb/daraja/stk/test-token',
    })

    // Restore the first intent to PENDING for Query recovery.
    await app.query(
      `UPDATE payment_intents SET status = 'PENDING', result_code = NULL WHERE id = $1`,
      [okIntent.intent.id],
    )

    daraja.setQueryResult(okIntent.intent.checkout_request_id, {
      merchantRequestId: okIntent.intent.merchant_request_id,
      resultCode: 0,
      resultDesc: 'The service request is processed successfully.',
      stillPending: false,
    })
    daraja.setQueryResult(failSeed.intent.checkout_request_id, {
      merchantRequestId: failSeed.intent.merchant_request_id,
      resultCode: 1,
      resultDesc: 'The balance is insufficient for the transaction.',
      stillPending: false,
    })

    const later = new AsOfClock('2027-01-14T14:02:00+03:00') // past 60s + into 2 min window
    const summary = await runStkQueryJob(sql, { clock: later, daraja })
    expect(summary.updated).toBeGreaterThanOrEqual(2)

    const rows = await app.query<{ id: string; status: string; payment_id: string | null }>(
      `SELECT id, status, payment_id FROM payment_intents WHERE id = ANY($1::uuid[])`,
      [[okIntent.intent.id, failSeed.intent.id]],
    )
    const byId = new Map(rows.rows.map((r) => [r.id, r]))
    expect(byId.get(okIntent.intent.id)).toMatchObject({ status: 'SUCCESS', payment_id: null })
    expect(byId.get(failSeed.intent.id)).toMatchObject({ status: 'FAILED', payment_id: null })
  })

  it('EXPIRED transition via AsOfClock after 15 minutes', async () => {
    const acct = await newAccount('exp')
    const t0 = new AsOfClock('2027-01-14T15:00:00+03:00')
    const daraja = new FakeDarajaStkClient()
    const sql = asSqlClient(app)
    const initiated = await initiateStkPush(sql, {
      accountId: acct.id,
      customerId,
      amountKes: '250',
      defaultPhone: '+254700000216',
      accountNumber: acct.number,
      clock: t0,
      daraja,
      callbackUrl: 'https://swums.example/cb/daraja/stk/test-token',
    })

    const afterTtl = new AsOfClock('2027-01-14T15:15:00+03:00')
    const summary = await runStkQueryJob(sql, { clock: afterTtl, daraja })
    expect(summary.expired).toBeGreaterThanOrEqual(1)

    const intent = await app.query<{ status: string }>(
      `SELECT status FROM payment_intents WHERE id = $1`,
      [initiated.intent.id],
    )
    expect(intent.rows[0]?.status).toBe('EXPIRED')
  })

  it('late callback after EXPIRED still posts payment with zero money loss', async () => {
    const acct = await newAccount('late')
    await insertPostedInvoice({
      accountId: acct.id,
      total: '400',
      invoiceNumber: 'INV-B116-LATE',
      period: '2027-03',
      postedAt: '2027-04-01T09:00:00+03:00',
    })

    const t0 = new AsOfClock('2027-01-14T16:00:00+03:00')
    const daraja = new FakeDarajaStkClient()
    const sql = asSqlClient(app)
    const initiated = await initiateStkPush(sql, {
      accountId: acct.id,
      customerId,
      amountKes: '400',
      phone: '0700000216',
      defaultPhone: '+254700000216',
      accountNumber: acct.number,
      clock: t0,
      daraja,
      callbackUrl: 'https://swums.example/cb/daraja/stk/test-token',
    })

    const afterTtl = new AsOfClock('2027-01-14T16:20:00+03:00')
    await runStkQueryJob(sql, { clock: afterTtl, daraja })
    const expired = await app.query<{ status: string }>(
      `SELECT status FROM payment_intents WHERE id = $1`,
      [initiated.intent.id],
    )
    expect(expired.rows[0]?.status).toBe('EXPIRED')

    const checkout = initiated.intent.checkout_request_id
    const outcome = await processStkRaw(
      checkout,
      stkSuccessBody({
        checkout,
        amount: 400,
        receipt: 'TESTTXSTKLATE1',
        phone: 254700000216,
      }),
    )
    expect(outcome.status).toBe('confirmed')

    const intent = await app.query<{ status: string; payment_id: string | null }>(
      `SELECT status, payment_id FROM payment_intents WHERE id = $1`,
      [initiated.intent.id],
    )
    expect(intent.rows[0]?.status).toBe('SUCCESS')
    expect(intent.rows[0]?.payment_id).toBeTruthy()

    const payment = await app.query<{ status: string }>(
      `SELECT status FROM payments WHERE transaction_ref = 'TESTTXSTKLATE1'`,
    )
    expect(payment.rows[0]?.status).toBe('CONFIRMED')

    const balance = await accountBalance(sql, acct.id)
    expect(balance).toBe('0.00')
  })
})
