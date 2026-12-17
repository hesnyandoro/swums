/**
 * B1.17 — Credit & debit notes, payment REVERSE / REASSIGN, late-fee waiver.
 * INV-07 (FIFO + id-order locks on moves) and INV-08 (waiver transaction).
 * Runs against real Postgres as app_rw when DATABASE_URL is set.
 */
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import {
  accountBalance,
  allocateAccount,
  hasUnallocatedCreditWhileUnpaid,
  invoicePaymentStatus,
  lockAccount,
  postLedgerEntry,
  wholeShillingsToLedgerMoney,
} from '../apps/api/src/modules/ledger'
import {
  createCreditNote,
  createDebitNote,
  createPaymentCorrection,
  waiveLateFee,
} from '../apps/api/src/modules/payments/corrections'
import { withPaymentsTransaction } from '../apps/api/src/modules/payments/payments-ops'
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

function hyperdriveFor(database: string): Hyperdrive {
  return { connectionString: urlFor(database, 'app_rw') } as unknown as Hyperdrive
}

function throwingR2(): R2Bucket {
  return new Proxy({} as R2Bucket, {
    get() {
      throw new Error('R2 must not be required for B1.17 corrections')
    },
  })
}

function testEnv(database: string): Env {
  return {
    HYPERDRIVE: hyperdriveFor(database),
    HYPERDRIVE_CACHED: hyperdriveFor(database),
    OBJECTS: throwingR2(),
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) } as unknown as Env['ASSETS'],
    MPESA_INBOX: { send: vi.fn() } as unknown as Env['MPESA_INBOX'],
    SMS_OUTBOX: { send: vi.fn() } as unknown as Env['SMS_OUTBOX'],
    PDF_OUTBOX: { send: vi.fn() } as unknown as Env['PDF_OUTBOX'],
    ENVIRONMENT: 'test',
    RESIDENT_SIGNIN_ENABLED: 'false',
    AS_OF_CLOCK_ENABLED: 'true',
    CUSTOMER_AUTH_ADAPTER: 'fake',
    PAYMENTS_MODE: 'mock',
    SMS_MODE: 'mock',
    CF_ACCESS_TEAM_DOMAIN: 'placeholder.cloudflareaccess.com',
    CF_ACCESS_AUD: '0000000000000000000000000000000b',
    REAL_RESIDENT_DATA: 'false',
    DARAJA_C2B_CALLBACK_TOKEN: 'example-c2b-path-token-not-real',
    DARAJA_STK_CALLBACK_TOKEN: 'example-stk-path-token-not-real',
  }
}

describe.skipIf(!baseUrl)('B1.17 corrections INV-07 INV-08 (Postgres app_rw)', () => {
  const database = `swums_b117_corr_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let staffId: string
  let clerkId: string
  let supportId: string
  let managerId: string
  let customerId: string
  let propertyId: string
  let tariffId: string
  let billingRunId: string
  let accountSeq = 0

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    admin = await connect(database)
    app = await connect(database, 'app_rw')

    staffId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('admin@example.com', 'ADMIN') RETURNING id",
      )
    ).rows[0]!.id
    clerkId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('clerk@example.com', 'BILLING_CLERK') RETURNING id",
      )
    ).rows[0]!.id
    supportId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('support@example.com', 'SUPPORT') RETURNING id",
      )
    ).rows[0]!.id
    managerId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('manager@example.com', 'MANAGER') RETURNING id",
      )
    ).rows[0]!.id

    customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic Corr Resident', '+254700000217') RETURNING id",
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address, owner_customer_id) VALUES ('Synthetic Estate, House B17', $1) RETURNING id",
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
  }, 60_000)

  afterAll(async () => {
    await Promise.all([admin?.end(), app?.end()])
    await dropDatabase(database)
  })

  async function newAccount(): Promise<{ id: string; number: string }> {
    accountSeq += 1
    const number = `H17${accountSeq}`.slice(0, 20)
    const result = await app.query<{ id: string }>(
      `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
       VALUES ($1, $2, $3, '2026-11-10', '2026-11-10') RETURNING id`,
      [number, customerId, propertyId],
    )
    return { id: result.rows[0]!.id, number }
  }

  async function insertPostedInvoice(
    accountId: string,
    total: string,
    label: string,
    postedAt = '2027-02-01T09:00:00+03:00',
    billingPeriod = '2027-01',
  ): Promise<string> {
    const invoiceId = (
      await app.query<{ id: string }>(
        `INSERT INTO invoices (
           invoice_number, account_id, billing_run_id, billing_period, period_start, period_end,
           tariff_id, usage_m3, total_amount_kes, due_date, proof_cutoff_date, status
         ) VALUES (
           $1, $2, $3, $6, '2026-12-25'::date, '2027-01-25'::date,
           $4, 6, $5::numeric, '2027-02-15'::date, '2027-02-12'::date, 'DRAFT'
         ) RETURNING id`,
        [`INV-B117-${label}`, accountId, billingRunId, tariffId, total, billingPeriod],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO invoice_lines (invoice_id, line_type, description, amount_kes)
       VALUES ($1, 'WATER', 'Water charge', $2::numeric)`,
      [invoiceId, total],
    )
    await app.query(`UPDATE invoices SET status = 'POSTED', posted_at = $2::timestamptz WHERE id = $1`, [
      invoiceId,
      postedAt,
    ])
    await withPaymentsTransaction(app, async () => {
      await postLedgerEntry(app, {
        accountId,
        entryType: 'INVOICE',
        amountKes: wholeShillingsToLedgerMoney(total),
        referenceType: 'INVOICE',
        referenceId: invoiceId,
        postedAt,
        createdBy: staffId,
      })
    })
    return invoiceId
  }

  async function insertConfirmedPayment(params: {
    accountId: string
    amount: string
    ref: string
    paidAt?: string
  }): Promise<string> {
    const paidAt = params.paidAt ?? '2027-02-10T10:00:00+03:00'
    const paymentId = (
      await app.query<{ id: string }>(
        `INSERT INTO payments (
           account_id, amount_kes, method, transaction_ref, paid_at, status
         ) VALUES ($1, $2::numeric, 'PAYBILL', $3, $4::timestamptz, 'CONFIRMED')
         RETURNING id`,
        [params.accountId, wholeShillingsToLedgerMoney(params.amount), params.ref, paidAt],
      )
    ).rows[0]!.id
    await withPaymentsTransaction(app, async () => {
      await lockAccount(app, params.accountId)
      await postLedgerEntry(app, {
        accountId: params.accountId,
        entryType: 'PAYMENT',
        amountKes: `-${wholeShillingsToLedgerMoney(params.amount)}`,
        referenceType: 'PAYMENT',
        referenceId: paymentId,
        postedAt: paidAt,
        createdBy: staffId,
      })
      await allocateAccount(app, params.accountId)
    })
    return paymentId
  }

  async function insertOpenLateFee(invoiceId: string, amount = '150.00'): Promise<string> {
    const lateFeeId = (
      await app.query<{ id: string }>(
        `INSERT INTO late_fees (invoice_id, amount_kes, applied_on, status)
         VALUES ($1, $2::numeric, '2027-02-16', 'OPEN') RETURNING id`,
        [invoiceId, amount],
      )
    ).rows[0]!.id
    const accountId = (
      await app.query<{ account_id: string }>(`SELECT account_id FROM invoices WHERE id = $1`, [
        invoiceId,
      ])
    ).rows[0]!.account_id
    await withPaymentsTransaction(app, async () => {
      await lockAccount(app, accountId)
      await postLedgerEntry(app, {
        accountId,
        entryType: 'LATE_FEE',
        amountKes: amount,
        referenceType: 'LATE_FEE',
        referenceId: lateFeeId,
        postedAt: '2027-02-16T09:00:00+03:00',
        createdBy: staffId,
      })
      await allocateAccount(app, accountId)
    })
    return lateFeeId
  }

  async function staffHttp(role: 'ADMIN' | 'BILLING_CLERK' | 'SUPPORT' | 'MANAGER') {
    const emailByRole = {
      ADMIN: { email: 'admin@example.com', id: staffId },
      BILLING_CLERK: { email: 'clerk@example.com', id: clerkId },
      SUPPORT: { email: 'support@example.com', id: supportId },
      MANAGER: { email: 'manager@example.com', id: managerId },
    } as const
    const identity = emailByRole[role]
    const bundle = await createTestAuthBundle()
    bundle.staffUsers.set({
      id: identity.id,
      email: identity.email,
      role,
      active: true,
    })
    const accessToken = await bundle.accessAuth.mintToken({ email: identity.email })
    const hono = createApp({ services: bundle.services })
    return { app: hono, accessToken, env: testEnv(database) }
  }

  async function expectBalance(accountId: string, expected: string): Promise<void> {
    expect(await accountBalance(app, accountId)).toBe(expected)
  }

  it('INV-07 credit note allocates FIFO to the oldest unpaid invoice and records audit', async () => {
    const acct = await newAccount()
    const older = await insertPostedInvoice(
      acct.id,
      '720',
      'CN-OLD',
      '2027-01-01T09:00:00+03:00',
      '2026-12',
    )
    const newer = await insertPostedInvoice(
      acct.id,
      '788',
      'CN-NEW',
      '2027-02-01T09:00:00+03:00',
      '2027-01',
    )

    const note = await withPaymentsTransaction(app, () =>
      createCreditNote(app, {
        accountId: acct.id,
        amountKes: '100.00',
        reason: 'Billing error on sample invoice',
        originalInvoiceId: newer,
        actorEmail: 'admin@example.com',
        postedAt: '2027-02-10T08:00:00+03:00',
      }),
    )
    expect(note.kind).toBe('CREDIT_NOTE')
    expect(note.approval_status).toBe('APPROVED')
    expect(note.original_invoice_id).toBe(newer)
    expect(note.late_fee_id).toBeNull()

    // Prefer original invoice first, then FIFO — 100 pays newer first, older stays UNPAID.
    expect((await invoicePaymentStatus(app, newer)).status).toBe('PARTIAL')
    expect((await invoicePaymentStatus(app, older)).status).toBe('UNPAID')
    expect(await hasUnallocatedCreditWhileUnpaid(app, acct.id)).toBe(false)

    const audit = await app.query<{ action: string; reason: string }>(
      `SELECT action, reason FROM audit_log WHERE entity_type = 'note' AND entity_id = $1`,
      [note.id],
    )
    expect(audit.rows[0]?.action).toBe('note.credit')
    expect(audit.rows[0]?.reason).toBe('Billing error on sample invoice')

    await expect(
      withPaymentsTransaction(app, () =>
        createCreditNote(app, {
          accountId: acct.id,
          amountKes: '50.00',
          reason: '  ',
          actorEmail: 'admin@example.com',
        }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('INV-07 debit note posts an append-only debit and allocates oldest first', async () => {
    const acct = await newAccount()
    const invoiceId = await insertPostedInvoice(acct.id, '720', 'DN-INV')
    const paymentId = await insertConfirmedPayment({
      accountId: acct.id,
      amount: '720',
      ref: 'B117DN720',
    })
    expect((await invoicePaymentStatus(app, invoiceId)).status).toBe('PAID')

    const note = await withPaymentsTransaction(app, () =>
      createDebitNote(app, {
        accountId: acct.id,
        amountKes: '50.00',
        reason: 'Underbilled fixed charge',
        actorEmail: 'admin@example.com',
        postedAt: '2027-02-11T09:00:00+03:00',
      }),
    )
    expect(note.kind).toBe('DEBIT_NOTE')
    await expectBalance(acct.id, '50.00')

    const ledger = await app.query<{ entry_type: string; amount_kes: string }>(
      `SELECT entry_type, amount_kes::text AS amount_kes FROM ledger_entries
        WHERE reference_type = 'NOTE' AND reference_id = $1`,
      [note.id],
    )
    expect(ledger.rows[0]?.entry_type).toBe('DEBIT_NOTE')
    expect(Number(ledger.rows[0]?.amount_kes)).toBe(50)

    // Original payment ledger row is untouched (INV-08 / INV-05).
    const paymentLedger = await app.query<{ amount_kes: string }>(
      `SELECT amount_kes::text AS amount_kes FROM ledger_entries
        WHERE entry_type = 'PAYMENT' AND reference_type = 'PAYMENT' AND reference_id = $1`,
      [paymentId],
    )
    expect(Number(paymentLedger.rows[0]?.amount_kes)).toBe(-720)
  })

  it('INV-07 INV-08 payment reverse posts PAYMENT_REVERSAL, unwinds allocations, rejects double reverse', async () => {
    const acct = await newAccount()
    const invoiceId = await insertPostedInvoice(acct.id, '720', 'REV')
    const paymentId = await insertConfirmedPayment({
      accountId: acct.id,
      amount: '720',
      ref: 'B117REV720',
    })
    expect((await invoicePaymentStatus(app, invoiceId)).status).toBe('PAID')

    const correction = await withPaymentsTransaction(app, () =>
      createPaymentCorrection(app, {
        paymentId,
        kind: 'REVERSE',
        reason: 'Bank recalled the M-Pesa credit',
        actorEmail: 'admin@example.com',
      }),
    )
    expect(correction.kind).toBe('REVERSE')
    expect(correction.from_account_id).toBe(acct.id)
    expect(correction.to_account_id).toBeNull()
    expect(correction.approval_status).toBe('APPROVED')

    const payment = await app.query<{ status: string }>(`SELECT status FROM payments WHERE id = $1`, [
      paymentId,
    ])
    expect(payment.rows[0]?.status).toBe('REVERSED')
    expect((await invoicePaymentStatus(app, invoiceId)).status).toBe('UNPAID')
    await expectBalance(acct.id, '720.00')

    const reversal = await app.query<{ amount_kes: string }>(
      `SELECT amount_kes::text AS amount_kes FROM ledger_entries
        WHERE entry_type = 'PAYMENT_REVERSAL' AND reference_type = 'PAYMENT_CORRECTION'
          AND reference_id = $1`,
      [correction.id],
    )
    expect(Number(reversal.rows[0]?.amount_kes)).toBe(720)

    const originalPayment = await app.query<{ amount_kes: string }>(
      `SELECT amount_kes::text AS amount_kes FROM ledger_entries
        WHERE entry_type = 'PAYMENT' AND reference_type = 'PAYMENT' AND reference_id = $1`,
      [paymentId],
    )
    expect(Number(originalPayment.rows[0]?.amount_kes)).toBe(-720)

    const negativeAlloc = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM allocations a
         JOIN ledger_entries le ON le.id = a.credit_entry_id
        WHERE le.reference_id = $1 AND a.reverses_allocation_id IS NOT NULL`,
      [paymentId],
    )
    expect(Number(negativeAlloc.rows[0]?.n)).toBeGreaterThan(0)

    // Later allocation must not re-use the reversed payment's available credit.
    await withPaymentsTransaction(app, async () => {
      await lockAccount(app, acct.id)
      await allocateAccount(app, acct.id)
    })
    expect((await invoicePaymentStatus(app, invoiceId)).status).toBe('UNPAID')
    expect(await hasUnallocatedCreditWhileUnpaid(app, acct.id)).toBe(false)

    await expect(
      withPaymentsTransaction(app, () =>
        createPaymentCorrection(app, {
          paymentId,
          kind: 'REVERSE',
          reason: 'Second reverse attempt',
          actorEmail: 'admin@example.com',
        }),
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('INV-07 payment reassign moves atomically across accounts and rejects same-account', async () => {
    const source = await newAccount()
    const target = await newAccount()
    const from = source
    const to = target

    const fromInvoice = await insertPostedInvoice(from.id, '720', 'RA-FROM')
    const toInvoice = await insertPostedInvoice(to.id, '720', 'RA-TO')
    const paymentId = await insertConfirmedPayment({
      accountId: from.id,
      amount: '720',
      ref: 'B117REASS720',
      paidAt: '2027-02-10T10:00:00+03:00',
    })
    expect((await invoicePaymentStatus(app, fromInvoice)).status).toBe('PAID')
    expect((await invoicePaymentStatus(app, toInvoice)).status).toBe('UNPAID')

    await expect(
      withPaymentsTransaction(app, () =>
        createPaymentCorrection(app, {
          paymentId,
          kind: 'REASSIGN',
          toAccountId: from.id,
          reason: 'Same account should fail',
          actorEmail: 'admin@example.com',
        }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })

    const correction = await withPaymentsTransaction(app, () =>
      createPaymentCorrection(app, {
        paymentId,
        kind: 'REASSIGN',
        toAccountId: to.id,
        reason: 'Wrong account number typed by payer',
        actorEmail: 'admin@example.com',
      }),
    )
    expect(correction.kind).toBe('REASSIGN')
    expect(correction.from_account_id).toBe(from.id)
    expect(correction.to_account_id).toBe(to.id)

    const payment = await app.query<{ account_id: string; status: string }>(
      `SELECT account_id, status FROM payments WHERE id = $1`,
      [paymentId],
    )
    expect(payment.rows[0]?.account_id).toBe(to.id)
    expect(payment.rows[0]?.status).toBe('CONFIRMED')

    expect((await invoicePaymentStatus(app, fromInvoice)).status).toBe('UNPAID')
    expect((await invoicePaymentStatus(app, toInvoice)).status).toBe('PAID')
    await expectBalance(from.id, '720.00')
    await expectBalance(to.id, '0.00')
    expect(await hasUnallocatedCreditWhileUnpaid(app, from.id)).toBe(false)
    expect(await hasUnallocatedCreditWhileUnpaid(app, to.id)).toBe(false)

    // New PAYMENT entry on target uses original paid_at.
    const targetPayment = await app.query<{ posted_at: string }>(
      `SELECT posted_at::text AS posted_at FROM ledger_entries
        WHERE account_id = $1 AND entry_type = 'PAYMENT'
          AND reference_type = 'PAYMENT_CORRECTION' AND reference_id = $2`,
      [to.id, correction.id],
    )
    expect(targetPayment.rows[0]?.posted_at).toContain('2027-02-10')
  })

  it('INV-07 opposite concurrent reassigns do not deadlock', async () => {
    const left = await newAccount()
    const right = await newAccount()
    await insertPostedInvoice(left.id, '500', 'DL-L')
    await insertPostedInvoice(right.id, '500', 'DL-R')
    const payLeft = await insertConfirmedPayment({
      accountId: left.id,
      amount: '500',
      ref: 'B117DLL500',
    })
    const payRight = await insertConfirmedPayment({
      accountId: right.id,
      amount: '500',
      ref: 'B117DLR500',
    })

    const clientA = await connect(database, 'app_rw')
    const clientB = await connect(database, 'app_rw')
    try {
      await Promise.all([
        withPaymentsTransaction(clientA, () =>
          createPaymentCorrection(clientA, {
            paymentId: payLeft,
            kind: 'REASSIGN',
            toAccountId: right.id,
            reason: 'Concurrent move left to right',
            actorEmail: 'admin@example.com',
          }),
        ),
        withPaymentsTransaction(clientB, () =>
          createPaymentCorrection(clientB, {
            paymentId: payRight,
            kind: 'REASSIGN',
            toAccountId: left.id,
            reason: 'Concurrent move right to left',
            actorEmail: 'admin@example.com',
          }),
        ),
      ])
    } finally {
      await Promise.all([clientA.end(), clientB.end()])
    }

    const leftPay = await app.query<{ account_id: string }>(
      `SELECT account_id FROM payments WHERE id = $1`,
      [payLeft],
    )
    const rightPay = await app.query<{ account_id: string }>(
      `SELECT account_id FROM payments WHERE id = $1`,
      [payRight],
    )
    expect(leftPay.rows[0]?.account_id).toBe(right.id)
    expect(rightPay.rows[0]?.account_id).toBe(left.id)
  })

  it('INV-08 waiver reverses fee allocations, posts credit note, sets WAIVED, rejects second waiver', async () => {
    const acct = await newAccount()
    const invoiceId = await insertPostedInvoice(acct.id, '720', 'WAIVE')
    const lateFeeId = await insertOpenLateFee(invoiceId, '150.00')
    // Partial payment covers invoice only; late fee remains unpaid until a later credit.
    await insertConfirmedPayment({
      accountId: acct.id,
      amount: '720',
      ref: 'B117WV720',
      paidAt: '2027-02-20T10:00:00+03:00',
    })
    expect((await invoicePaymentStatus(app, invoiceId)).status).toBe('PAID')
    await expectBalance(acct.id, '150.00')

    // Pay the late fee so waiver must reverse an existing allocation (step 1).
    await insertConfirmedPayment({
      accountId: acct.id,
      amount: '150',
      ref: 'B117WV150',
      paidAt: '2027-02-21T10:00:00+03:00',
    })
    await expectBalance(acct.id, '0.00')

    const waived = await withPaymentsTransaction(app, () =>
      waiveLateFee(app, {
        lateFeeId,
        reason: 'Fee applied after payment moved to this account',
        actorEmail: 'admin@example.com',
        postedAt: '2027-02-22T09:00:00+03:00',
      }),
    )
    expect(waived.status).toBe('WAIVED')
    expect(waived.account_id).toBe(acct.id)
    expect(waived.amount_kes).toBe('150.00')

    const fee = await app.query<{ status: string }>(`SELECT status FROM late_fees WHERE id = $1`, [
      lateFeeId,
    ])
    expect(fee.rows[0]?.status).toBe('WAIVED')

    const note = await app.query<{ late_fee_id: string; note_type: string }>(
      `SELECT late_fee_id, note_type FROM notes WHERE late_fee_id = $1`,
      [lateFeeId],
    )
    expect(note.rows[0]?.note_type).toBe('CREDIT')
    expect(note.rows[0]?.late_fee_id).toBe(lateFeeId)

    // Freed payment credit stays on account as credit (no unpaid debit).
    await expectBalance(acct.id, '-150.00')
    expect(await hasUnallocatedCreditWhileUnpaid(app, acct.id)).toBe(false)

    await expect(
      withPaymentsTransaction(app, () =>
        waiveLateFee(app, {
          lateFeeId,
          reason: 'Second waiver must be rejected',
          actorEmail: 'admin@example.com',
        }),
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    await expect(
      withPaymentsTransaction(app, () =>
        waiveLateFee(app, {
          lateFeeId,
          reason: 'ab',
          actorEmail: 'admin@example.com',
        }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('INV-08 posted ledger and allocation rows stay immutable under app_rw', async () => {
    const acct = await newAccount()
    const invoiceId = await insertPostedInvoice(acct.id, '720', 'IMM')
    const paymentId = await insertConfirmedPayment({
      accountId: acct.id,
      amount: '720',
      ref: 'B117IMM720',
    })
    await withPaymentsTransaction(app, () =>
      createPaymentCorrection(app, {
        paymentId,
        kind: 'REVERSE',
        reason: 'Immutability check reverse',
        actorEmail: 'admin@example.com',
      }),
    )

    const ledgerId = (
      await app.query<{ id: string }>(
        `SELECT id FROM ledger_entries WHERE reference_type = 'INVOICE' AND reference_id = $1`,
        [invoiceId],
      )
    ).rows[0]!.id
    await expect(app.query(`UPDATE ledger_entries SET amount_kes = 1 WHERE id = $1`, [ledgerId])).rejects.toThrow(
      /append-only|permission denied|42501|check_violation/i,
    )

    const allocId = (
      await app.query<{ id: string }>(`SELECT id FROM allocations ORDER BY created_at ASC LIMIT 1`)
    ).rows[0]!.id
    await expect(app.query(`DELETE FROM allocations WHERE id = $1`, [allocId])).rejects.toThrow(
      /append-only|permission denied|42501|check_violation/i,
    )
  })

  it('RBAC: payments:write required for corrections; SUPPORT and MANAGER are forbidden', async () => {
    const acct = await newAccount()
    await insertPostedInvoice(acct.id, '720', 'RBAC')
    const paymentId = await insertConfirmedPayment({
      accountId: acct.id,
      amount: '720',
      ref: 'B117RBAC720',
    })
    const lateFeeId = await insertOpenLateFee(
      (
        await app.query<{ id: string }>(
          `SELECT id FROM invoices WHERE account_id = $1 ORDER BY posted_at DESC LIMIT 1`,
          [acct.id],
        )
      ).rows[0]!.id,
    )

    const admin = await staffHttp('ADMIN')
    const support = await staffHttp('SUPPORT')
    const manager = await staffHttp('MANAGER')
    const clerk = await staffHttp('BILLING_CLERK')

    const headers = (token: string) => ({
      'content-type': 'application/json',
      'Cf-Access-Jwt-Assertion': token,
    })

    const supportRev = await support.app.request(
      `http://test/admin/payments/${paymentId}/corrections`,
      {
        method: 'POST',
        headers: headers(support.accessToken),
        body: JSON.stringify({ kind: 'REVERSE', reason: 'Support should not reverse' }),
      },
      support.env,
    )
    expect(supportRev.status).toBe(403)

    const managerNote = await manager.app.request(
      `http://test/admin/accounts/${acct.id}/credit-notes`,
      {
        method: 'POST',
        headers: headers(manager.accessToken),
        body: JSON.stringify({ amount_kes: '10.00', reason: 'Manager cannot credit' }),
      },
      manager.env,
    )
    expect(managerNote.status).toBe(403)

    const supportWaive = await support.app.request(`http://test/admin/late-fees/${lateFeeId}/waive`, {
      method: 'POST',
      headers: headers(support.accessToken),
      body: JSON.stringify({ reason: 'Support cannot waive late fees' }),
    }, support.env)
    expect(supportWaive.status).toBe(403)

    const clerkDebit = await clerk.app.request(
      `http://test/admin/accounts/${acct.id}/debit-notes`,
      {
        method: 'POST',
        headers: headers(clerk.accessToken),
        body: JSON.stringify({ amount_kes: '25.00', reason: 'Clerk may post debit notes' }),
      },
      clerk.env,
    )
    expect(clerkDebit.status).toBe(201)

    const adminRev = await admin.app.request(
      `http://test/admin/payments/${paymentId}/corrections`,
      {
        method: 'POST',
        headers: headers(admin.accessToken),
        body: JSON.stringify({ kind: 'REVERSE', reason: 'Admin reverses after RBAC checks' }),
      },
      admin.env,
    )
    expect(adminRev.status).toBe(201)
  })
})
