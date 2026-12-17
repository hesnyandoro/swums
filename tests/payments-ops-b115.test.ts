/**
 * B1.15 — Unmatched assign & dismiss, CASH & BANK entry, INTENT_MISMATCH.
 * Runs against real Postgres as app_rw when DATABASE_URL is set.
 */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import { accountBalance, postLedgerEntry, wholeShillingsToLedgerMoney } from '../apps/api/src/modules/ledger'
import {
  assignUnmatchedPayment,
  createManualPayment,
  dismissUnmatchedPayment,
  listPayments,
  withPaymentsTransaction,
} from '../apps/api/src/modules/payments/payments-ops'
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
      throw new Error('R2 must not be required for B1.15 payment ops')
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

describe.skipIf(!baseUrl)('B1.15 payments ops (Postgres app_rw)', () => {
  const database = `swums_b115_ops_${suffix}`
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
        "INSERT INTO customers (name, phone) VALUES ('Synthetic Ops Resident', '+254700000215') RETURNING id",
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address, owner_customer_id) VALUES ('Synthetic Estate, House B15', $1) RETURNING id",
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
    const number = `H15${accountSeq}`.slice(0, 20)
    const result = await app.query<{ id: string }>(
      `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
       VALUES ($1, $2, $3, '2026-11-10', '2026-11-10') RETURNING id`,
      [number, customerId, propertyId],
    )
    return { id: result.rows[0]!.id, number }
  }

  async function insertPostedInvoice(accountId: string, total: string, label: string): Promise<string> {
    const invoiceId = (
      await app.query<{ id: string }>(
        `INSERT INTO invoices (
           invoice_number, account_id, billing_run_id, billing_period, period_start, period_end,
           tariff_id, usage_m3, total_amount_kes, due_date, proof_cutoff_date, status
         ) VALUES (
           $1, $2, $3, '2027-01', '2026-12-25'::date, '2027-01-25'::date,
           $4, 6, $5::numeric, '2027-02-15'::date, '2027-02-12'::date, 'DRAFT'
         ) RETURNING id`,
        [`INV-B115-${label}`, accountId, billingRunId, tariffId, total],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO invoice_lines (invoice_id, line_type, description, amount_kes)
       VALUES ($1, 'WATER', 'Water charge', $2::numeric)`,
      [invoiceId, total],
    )
    await app.query(
      `UPDATE invoices SET status = 'POSTED', posted_at = '2027-02-01T09:00:00+03'::timestamptz WHERE id = $1`,
      [invoiceId],
    )
    await app.query('BEGIN')
    try {
      await postLedgerEntry(app, {
        accountId,
        entryType: 'INVOICE',
        amountKes: wholeShillingsToLedgerMoney(total),
        referenceType: 'INVOICE',
        referenceId: invoiceId,
        postedAt: '2027-02-01T09:00:00+03:00',
        createdBy: staffId,
      })
      await app.query('COMMIT')
    } catch (error) {
      await app.query('ROLLBACK')
      throw error
    }
    return invoiceId
  }

  async function insertUnmatched(params: {
    amount: string
    ref: string
    reviewReason?: 'INTENT_MISMATCH' | null
    method?: 'PAYBILL' | 'TILL' | 'STK_PUSH'
    paidAt?: string
  }): Promise<string> {
    const result = await app.query<{ id: string }>(
      `INSERT INTO payments (
         account_id, amount_kes, method, transaction_ref, paid_at, status, review_reason
       ) VALUES (
         NULL, $1::numeric, $2, $3, $4::timestamptz, 'UNMATCHED', $5
       ) RETURNING id`,
      [
        wholeShillingsToLedgerMoney(params.amount),
        params.method ?? 'PAYBILL',
        params.ref,
        params.paidAt ?? '2027-01-14T09:30:00+03:00',
        params.reviewReason ?? null,
      ],
    )
    return result.rows[0]!.id
  }

  async function staffHttp(role: 'ADMIN' | 'BILLING_CLERK' | 'SUPPORT' | 'MANAGER' | 'READER') {
    const emailByRole = {
      ADMIN: { email: 'admin@example.com', id: staffId },
      BILLING_CLERK: { email: 'clerk@example.com', id: clerkId },
      SUPPORT: { email: 'support@example.com', id: supportId },
      MANAGER: { email: 'manager@example.com', id: managerId },
      READER: { email: 'reader@example.com', id: randomUUID() },
    } as const
    const identity = emailByRole[role]
    const bundle = await createTestAuthBundle()
    if (role === 'READER') {
      await app.query(
        `INSERT INTO staff_users (id, email, role) VALUES ($1, 'reader@example.com', 'READER')
         ON CONFLICT (email) DO NOTHING`,
        [identity.id],
      )
    }
    bundle.staffUsers.set({
      id: identity.id,
      email: identity.email,
      role,
      active: true,
    })
    const accessToken = await bundle.accessAuth.mintToken({ email: identity.email })
    const hono = createApp({ services: bundle.services })
    return { app: hono, accessToken, bundle, env: testEnv(database) }
  }

  it('lists UNMATCHED including INTENT_MISMATCH and supports the Dismissed filter', async () => {
    const openId = await insertUnmatched({ amount: '500', ref: 'B115LISTOPEN1' })
    const mismatchId = await insertUnmatched({
      amount: '3370',
      ref: 'B115LISTMM01',
      reviewReason: 'INTENT_MISMATCH',
      method: 'STK_PUSH',
      paidAt: '2027-01-14T10:00:00+03:00',
    })
    const dismissedId = await insertUnmatched({
      amount: '100',
      ref: 'B115LISTDIS1',
      paidAt: '2027-01-14T11:00:00+03:00',
    })
    await withPaymentsTransaction(app, () =>
      dismissUnmatchedPayment(app, {
        paymentId: dismissedId,
        reason: 'Cannot identify payer yet',
        actorEmail: 'admin@example.com',
      }),
    )

    const open = await listPayments(app, { status: 'UNMATCHED', dismissed: false, limit: 50 })
    const openIds = open.items.map((p) => p.id)
    expect(openIds).toContain(openId)
    expect(openIds).toContain(mismatchId)
    expect(openIds).not.toContain(dismissedId)

    const mismatch = open.items.find((p) => p.id === mismatchId)
    expect(mismatch?.review_reason).toBe('INTENT_MISMATCH')
    expect(mismatch?.status).toBe('UNMATCHED')
    expect(mismatch?.account_id).toBeNull()

    const dismissed = await listPayments(app, { status: 'UNMATCHED', dismissed: true })
    expect(dismissed.items.map((p) => p.id)).toContain(dismissedId)
    expect(dismissed.items.find((p) => p.id === dismissedId)?.dismiss_reason).toBe(
      'Cannot identify payer yet',
    )
  })

  it('assigns INTENT_MISMATCH atomically: ledger + FIFO + receipt + audit; rejects double-assign', async () => {
    const acct = await newAccount()
    await insertPostedInvoice(acct.id, '720', 'ASSIGN')
    const paymentId = await insertUnmatched({
      amount: '720',
      ref: 'B115ASSIGNMM1',
      reviewReason: 'INTENT_MISMATCH',
      method: 'STK_PUSH',
    })

    const assigned = await withPaymentsTransaction(app, () =>
      assignUnmatchedPayment(app, {
        paymentId,
        accountId: acct.id,
        actorEmail: 'admin@example.com',
      }),
    )
    expect(assigned.status).toBe('CONFIRMED')
    expect(assigned.account_id).toBe(acct.id)
    expect(assigned.review_reason).toBe('INTENT_MISMATCH')

    const ledger = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ledger_entries
        WHERE entry_type = 'PAYMENT' AND reference_id = $1`,
      [paymentId],
    )
    expect(ledger.rows[0]?.count).toBe('1')

    const allocations = await app.query<{ sum: string }>(
      `SELECT coalesce(sum(a.amount_kes), 0)::text AS sum
         FROM allocations a
         JOIN ledger_entries c ON c.id = a.credit_entry_id
        WHERE c.reference_id = $1 AND c.entry_type = 'PAYMENT'`,
      [paymentId],
    )
    expect(Number(allocations.rows[0]?.sum)).toBe(720)

    const receipts = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM notifications
        WHERE kind = 'RECEIPT' AND payment_id = $1`,
      [paymentId],
    )
    expect(receipts.rows[0]?.count).toBe('1')

    const audits = await app.query<{ action: string; actor: string }>(
      `SELECT action, actor_staff_id::text AS actor FROM audit_log
        WHERE entity_type = 'payment' AND entity_id = $1 AND action = 'payment.assign'`,
      [paymentId],
    )
    expect(audits.rows).toHaveLength(1)
    expect(audits.rows[0]?.actor).toBe(staffId)
    expect(await accountBalance(app, acct.id)).toBe('0.00')

    await expect(
      withPaymentsTransaction(app, () =>
        assignUnmatchedPayment(app, {
          paymentId,
          accountId: acct.id,
          actorEmail: 'admin@example.com',
        }),
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('dismiss requires a reason, writes audit, rejects re-dismiss, and still allows later assign', async () => {
    const paymentId = await insertUnmatched({ amount: '250', ref: 'B115DISMISS01' })

    await expect(
      withPaymentsTransaction(app, () =>
        dismissUnmatchedPayment(app, {
          paymentId,
          reason: '  ',
          actorEmail: 'admin@example.com',
        }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })

    const dismissed = await withPaymentsTransaction(app, () =>
      dismissUnmatchedPayment(app, {
        paymentId,
        reason: 'Leave until Paybill statement arrives',
        actorEmail: 'support@example.com',
      }),
    )
    expect(dismissed.status).toBe('UNMATCHED')
    expect(dismissed.dismissed_by).toBe('support@example.com')
    expect(dismissed.dismiss_reason).toBe('Leave until Paybill statement arrives')

    const audits = await app.query<{ action: string; reason: string | null }>(
      `SELECT action, reason FROM audit_log
        WHERE entity_type = 'payment' AND entity_id = $1 AND action = 'payment.dismiss'`,
      [paymentId],
    )
    expect(audits.rows).toEqual([
      { action: 'payment.dismiss', reason: 'Leave until Paybill statement arrives' },
    ])

    await expect(
      withPaymentsTransaction(app, () =>
        dismissUnmatchedPayment(app, {
          paymentId,
          reason: 'Trying again',
          actorEmail: 'admin@example.com',
        }),
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    // Spec §4: dismissed UNMATCHED can still be assigned later.
    const acct = await newAccount()
    const assigned = await withPaymentsTransaction(app, () =>
      assignUnmatchedPayment(app, {
        paymentId,
        accountId: acct.id,
        actorEmail: 'admin@example.com',
      }),
    )
    expect(assigned.status).toBe('CONFIRMED')
    expect(assigned.dismissed_at).toBeNull()
  })

  it('creates manual CASH and BANK with idempotency, ledger, receipt and audit', async () => {
    const acct = await newAccount()
    await insertPostedInvoice(acct.id, '1000', 'CASH')

    const cash = await withPaymentsTransaction(app, () =>
      createManualPayment(app, {
        accountId: acct.id,
        amountKes: '1000',
        method: 'CASH',
        paidAt: '2027-01-14T09:30:00+03:00',
        reference: 'OFFICE-B115-001',
        actorEmail: 'clerk@example.com',
      }),
    )
    expect(cash.created).toBe(true)
    expect(cash.payment.method).toBe('CASH')
    expect(cash.payment.status).toBe('CONFIRMED')
    expect(cash.payment.entered_by).toBe('clerk@example.com')
    expect(cash.payment.transaction_ref).toBe('OFFICE-B115-001')

    const cashAgain = await withPaymentsTransaction(app, () =>
      createManualPayment(app, {
        accountId: acct.id,
        amountKes: '1000',
        method: 'CASH',
        paidAt: '2027-01-14T09:30:00+03:00',
        reference: 'OFFICE-B115-001',
        actorEmail: 'clerk@example.com',
      }),
    )
    expect(cashAgain.created).toBe(false)
    expect(cashAgain.payment.id).toBe(cash.payment.id)

    const payments = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM payments WHERE transaction_ref = 'OFFICE-B115-001'`,
    )
    expect(payments.rows[0]?.count).toBe('1')
    expect(await accountBalance(app, acct.id)).toBe('0.00')

    const bankAcct = await newAccount()
    const bank = await withPaymentsTransaction(app, () =>
      createManualPayment(app, {
        accountId: bankAcct.id,
        amountKes: '500',
        method: 'BANK',
        paidAt: '2027-01-15T10:00:00+03:00',
        reference: 'BANK-B115-001',
        actorEmail: 'admin@example.com',
      }),
    )
    expect(bank.payment.method).toBe('BANK')

    const receipts = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM notifications
        WHERE kind = 'RECEIPT' AND payment_id = $1`,
      [bank.payment.id],
    )
    expect(receipts.rows[0]?.count).toBe('1')

    const audits = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM audit_log
        WHERE action = 'payment.manual_entry' AND entity_id = $1`,
      [bank.payment.id],
    )
    expect(audits.rows[0]?.count).toBe('1')

    await expect(
      withPaymentsTransaction(app, () =>
        createManualPayment(app, {
          accountId: bankAcct.id,
          amountKes: '999',
          method: 'BANK',
          paidAt: '2027-01-15T10:00:00+03:00',
          reference: 'BANK-B115-001',
          actorEmail: 'admin@example.com',
        }),
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    await expect(
      withPaymentsTransaction(app, () =>
        createManualPayment(app, {
          accountId: bankAcct.id,
          amountKes: '0',
          method: 'CASH',
          paidAt: '2027-01-15T10:00:00+03:00',
          actorEmail: 'admin@example.com',
        }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('enforces RBAC: unauthenticated, unauthorized roles, and allowed paths', async () => {
    const paymentId = await insertUnmatched({ amount: '100', ref: 'B115RBAC0001' })
    const acct = await newAccount()
    const { app: hono, accessToken, bundle, env } = await staffHttp('ADMIN')

    const unauth = await hono.request(
      'http://swums.example/admin/payments?status=UNMATCHED',
      { method: 'GET' },
      env,
    )
    expect(unauth.status).toBe(401)

    const customerToken = await bundle.customerAuth.mintToken({
      subject: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      verified_phone: '+254700000215',
    })
    const cross = await hono.request(
      'http://swums.example/admin/payments?status=UNMATCHED',
      {
        method: 'GET',
        headers: { authorization: `Bearer ${customerToken}` },
      },
      env,
    )
    expect(cross.status).toBe(401)

    const adminList = await hono.request(
      'http://swums.example/admin/payments?status=UNMATCHED&dismissed=false',
      {
        method: 'GET',
        headers: { 'cf-access-jwt-assertion': accessToken },
      },
      env,
    )
    expect(adminList.status).toBe(200)
    const listBody = (await adminList.json()) as { items: Array<{ id: string }> }
    expect(listBody.items.some((p) => p.id === paymentId)).toBe(true)

    const blankDismiss = await hono.request(
      `http://swums.example/admin/payments/${paymentId}/dismiss`,
      {
        method: 'POST',
        headers: {
          'cf-access-jwt-assertion': accessToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ reason: '  ' }),
      },
      env,
    )
    expect(blankDismiss.status).toBe(400)

    const manager = await staffHttp('MANAGER')
    const managerAssign = await manager.app.request(
      `http://swums.example/admin/payments/${paymentId}/assign`,
      {
        method: 'POST',
        headers: {
          'cf-access-jwt-assertion': manager.accessToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ account_id: acct.id }),
      },
      manager.env,
    )
    expect(managerAssign.status).toBe(403)

    const support = await staffHttp('SUPPORT')
    const supportManual = await support.app.request('http://swums.example/admin/payments', {
      method: 'POST',
      headers: {
        'cf-access-jwt-assertion': support.accessToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        account_id: acct.id,
        amount_kes: '100',
        method: 'CASH',
        paid_at: '2027-01-14T09:30:00+03:00',
        reference: 'SUPPORT-SHOULD-FAIL',
      }),
    }, support.env)
    expect(supportManual.status).toBe(403)

    const supportAssign = await support.app.request(
      `http://swums.example/admin/payments/${paymentId}/assign`,
      {
        method: 'POST',
        headers: {
          'cf-access-jwt-assertion': support.accessToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ account_id: acct.id }),
      },
      support.env,
    )
    expect(supportAssign.status).toBe(200)

    const clerk = await staffHttp('BILLING_CLERK')
    const clerkCash = await clerk.app.request('http://swums.example/admin/payments', {
      method: 'POST',
      headers: {
        'cf-access-jwt-assertion': clerk.accessToken,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        account_id: acct.id,
        amount_kes: '150',
        method: 'CASH',
        paid_at: '2027-01-14T12:00:00+03:00',
        reference: 'CLERK-CASH-001',
      }),
    }, clerk.env)
    expect(clerkCash.status).toBe(201)
  })
})
