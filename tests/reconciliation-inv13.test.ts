/**
 * B2.04 / INV-13 — Paybill statement import and reconciliation.
 * Runs against real Postgres as app_rw when DATABASE_URL is set.
 *
 * Covers: CSV import + idempotency, PAYBILL/STK_PUSH matching
 * (reconciled_at & statement_id), covered_through, differences list
 * (STATEMENT_ONLY, PAYMENT_ONLY, AMOUNT_MISMATCH), strict exclusion of
 * CASH / BANK / TILL, and RBAC.
 */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AsOfClock } from '../apps/api/src/clock'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import {
  getReconciliation,
  importPaybillStatement,
  listStatements,
  parseKenyanTimestamp,
  parseKesAmount,
  parsePaybillStatementCsv,
  withReconciliationTransaction,
} from '../apps/api/src/modules/reconciliation'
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

function hyperdriveFor(database: string): Hyperdrive {
  return { connectionString: urlFor(database, 'app_rw') } as unknown as Hyperdrive
}

function throwingR2(): R2Bucket {
  return new Proxy({} as R2Bucket, {
    get() {
      throw new Error('R2 must not be required for B2.04 reconciliation')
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
    ALLOW_AS_OF_CLOCK: 'true',
    AS_OF: '2027-01-16T09:00:00+03:00',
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

function csvOf(rows: string[]): string {
  return ['TransID,Amount,TransTime,BillRefNumber', ...rows].join('\n') + '\n'
}

describe.skipIf(!baseUrl)('B2.04 Paybill statement reconciliation (INV-13)', () => {
  const database = `swums_inv13_${suffix}`
  let app: pg.Client
  let staffId: string
  let clerkId: string
  let supportId: string
  let managerId: string
  let accountId: string
  const clock = new AsOfClock('2027-01-16T09:00:00+03:00')

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    app = await connect(database, 'app_rw')

    staffId = (
      await app.query<{ id: string }>(
        `INSERT INTO staff_users (email, role) VALUES ('admin@example.com', 'ADMIN') RETURNING id`,
      )
    ).rows[0]!.id
    clerkId = (
      await app.query<{ id: string }>(
        `INSERT INTO staff_users (email, role) VALUES ('clerk@example.com', 'BILLING_CLERK') RETURNING id`,
      )
    ).rows[0]!.id
    supportId = (
      await app.query<{ id: string }>(
        `INSERT INTO staff_users (email, role) VALUES ('support@example.com', 'SUPPORT') RETURNING id`,
      )
    ).rows[0]!.id
    managerId = (
      await app.query<{ id: string }>(
        `INSERT INTO staff_users (email, role) VALUES ('manager@example.com', 'MANAGER') RETURNING id`,
      )
    ).rows[0]!.id

    const customerId = (
      await app.query<{ id: string }>(
        `INSERT INTO customers (name, phone)
         VALUES ('INV13 Resident', '+254700001313') RETURNING id`,
      )
    ).rows[0]!.id
    const propertyId = (
      await app.query<{ id: string }>(
        `INSERT INTO properties (address, owner_customer_id)
         VALUES ('House H13, Syokimau', $1) RETURNING id`,
        [customerId],
      )
    ).rows[0]!.id
    accountId = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on)
         VALUES ('H13', $1, $2, '2026-12-01'::date)
         RETURNING id`,
        [customerId, propertyId],
      )
    ).rows[0]!.id
  }, 60_000)

  afterAll(async () => {
    await app?.end().catch(() => undefined)
    await dropDatabase(database)
  })

  async function insertPayment(params: {
    amount: string
    ref: string
    method: 'PAYBILL' | 'STK_PUSH' | 'CASH' | 'BANK' | 'TILL'
    paidAt?: string
    status?: 'CONFIRMED' | 'UNMATCHED' | 'REVERSED'
    accountId?: string | null
  }): Promise<string> {
    const result = await app.query<{ id: string }>(
      `INSERT INTO payments (
         account_id, amount_kes, method, transaction_ref, paid_at, status
       ) VALUES (
         $1, $2::numeric, $3, $4, $5::timestamptz, $6
       ) RETURNING id`,
      [
        params.accountId === undefined ? accountId : params.accountId,
        `${params.amount}.00`,
        params.method,
        params.ref,
        params.paidAt ?? '2027-01-14T09:30:00+03:00',
        params.status ?? 'CONFIRMED',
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
    return { app: hono, accessToken, env: testEnv(database) }
  }

  it('parses Kenyan Paybill CSV amounts and timestamps', () => {
    expect(parseKesAmount('3,370')).toBe('3370')
    expect(parseKesAmount('3370.00')).toBe('3370')
    expect(parseKenyanTimestamp('20270114093000').toISOString()).toBe(
      new Date('2027-01-14T09:30:00+03:00').toISOString(),
    )
    expect(parseKenyanTimestamp('14/01/2027 09:30:00').toISOString()).toBe(
      new Date('2027-01-14T09:30:00+03:00').toISOString(),
    )
    const rows = parsePaybillStatementCsv(
      csvOf(['TESTTX0001,3370,20270114093000,H13', 'TESTTX0001,3370,20270114093000,H13']),
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]?.transactionRef).toBe('TESTTX0001')
  })

  it('INV-13 imports CSV, stores covered_through, matches PAYBILL and is idempotent', async () => {
    const sql = asSqlClient(app)
    const paybillId = await insertPayment({
      amount: '3370',
      ref: 'INV13MATCH001',
      method: 'PAYBILL',
      paidAt: '2027-01-14T09:30:00+03:00',
    })
    const stkId = await insertPayment({
      amount: '720',
      ref: 'INV13MATCH002',
      method: 'STK_PUSH',
      paidAt: '2027-01-15T10:00:00+03:00',
    })

    const csv = csvOf([
      'INV13MATCH001,3370,20270114093000,H13',
      'INV13MATCH002,720,20270115100000,H13',
    ])

    const first = await withReconciliationTransaction(sql, () =>
      importPaybillStatement(sql, {
        csv,
        coveredThrough: '2027-01-15',
        actorEmail: 'admin@example.com',
        clock,
      }),
    )
    expect(first.created).toBe(true)
    expect(first.statement.covered_through).toBe('2027-01-15')
    expect(first.statement.row_count).toBe(2)
    expect(first.statement.difference_count).toBe(0)
    expect(first.matched).toBe(2)

    const stamped = await app.query<{
      id: string
      reconciled_at: Date | null
      statement_id: string | null
    }>(
      `SELECT id, reconciled_at, statement_id FROM payments WHERE id = ANY($1::uuid[])`,
      [[paybillId, stkId]],
    )
    expect(stamped.rows).toHaveLength(2)
    for (const row of stamped.rows) {
      expect(row.reconciled_at).not.toBeNull()
      expect(row.statement_id).toBe(first.statement.id)
      expect(new Date(row.reconciled_at!).toISOString()).toBe(clock.now().toISOString())
    }

    const second = await withReconciliationTransaction(sql, () =>
      importPaybillStatement(sql, {
        csv,
        coveredThrough: '2027-01-15',
        actorEmail: 'clerk@example.com',
        clock,
      }),
    )
    expect(second.created).toBe(false)
    expect(second.statement.id).toBe(first.statement.id)

    const count = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM statement_imports WHERE content_hash IS NOT NULL`,
    )
    // Only this import so far in this describe's unique CSV hashes — at least one row
    // for this statement; re-import must not create another with the same hash.
    const sameHash = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM statement_imports WHERE id = $1`,
      [first.statement.id],
    )
    expect(sameHash.rows[0]?.n).toBe('1')
    expect(Number(count.rows[0]?.n)).toBeGreaterThanOrEqual(1)

    const listed = await listStatements(sql, { limit: 10 })
    expect(listed.items.some((s) => s.id === first.statement.id)).toBe(true)
    expect(listed.items.find((s) => s.id === first.statement.id)?.covered_through).toBe(
      '2027-01-15',
    )
  })

  it('INV-13 differences: STATEMENT_ONLY, PAYMENT_ONLY, AMOUNT_MISMATCH', async () => {
    const sql = asSqlClient(app)
    await insertPayment({
      amount: '1000',
      ref: 'INV13ONLYSWUMS',
      method: 'PAYBILL',
      paidAt: '2027-01-10T08:00:00+03:00',
    })
    await insertPayment({
      amount: '500',
      ref: 'INV13AMTMM001',
      method: 'PAYBILL',
      paidAt: '2027-01-11T08:00:00+03:00',
    })

    const csv = csvOf([
      'INV13ONLYSTMT,800,20270112090000,H13',
      'INV13AMTMM001,600,20270111080000,H13',
    ])

    const imported = await withReconciliationTransaction(sql, () =>
      importPaybillStatement(sql, {
        csv,
        coveredThrough: '2027-01-15',
        actorEmail: 'admin@example.com',
        clock,
      }),
    )
    expect(imported.created).toBe(true)

    const recon = await withReconciliationTransaction(sql, () =>
      getReconciliation(sql, imported.statement.id, clock),
    )
    expect(recon.clean_through).toBeNull()
    expect(recon.statement.covered_through).toBe('2027-01-15')

    const sides = recon.differences.map((d) => d.side).sort()
    expect(sides).toContain('STATEMENT_ONLY')
    expect(sides).toContain('PAYMENT_ONLY')
    expect(sides).toContain('AMOUNT_MISMATCH')

    const statementOnly = recon.differences.find((d) => d.transaction_ref === 'INV13ONLYSTMT')
    expect(statementOnly?.side).toBe('STATEMENT_ONLY')
    expect(statementOnly?.payment_id).toBeNull()
    expect(statementOnly?.method).toBe('PAYBILL')

    const paymentOnly = recon.differences.find((d) => d.transaction_ref === 'INV13ONLYSWUMS')
    expect(paymentOnly?.side).toBe('PAYMENT_ONLY')
    expect(paymentOnly?.method).toBe('PAYBILL')
    expect(paymentOnly?.payment_id).not.toBeNull()

    const mismatch = recon.differences.find((d) => d.transaction_ref === 'INV13AMTMM001')
    expect(mismatch?.side).toBe('AMOUNT_MISMATCH')
    expect(mismatch?.amount_kes).toBe('600')
    expect(mismatch?.payment_id).not.toBeNull()
  })

  it('INV-13 never flags or reconciles CASH, BANK, or TILL', async () => {
    const sql = asSqlClient(app)
    const cashId = await insertPayment({
      amount: '200',
      ref: 'INV13CASH0001',
      method: 'CASH',
      paidAt: '2027-01-13T09:00:00+03:00',
    })
    const bankId = await insertPayment({
      amount: '300',
      ref: 'INV13BANK0001',
      method: 'BANK',
      paidAt: '2027-01-13T09:05:00+03:00',
    })
    const tillId = await insertPayment({
      amount: '400',
      ref: 'INV13TILL0001',
      method: 'TILL',
      paidAt: '2027-01-13T09:10:00+03:00',
      status: 'UNMATCHED',
      accountId: null,
    })
    // Colliding TransID on CASH must not reconcile against the Paybill statement.
    const collidingCash = await insertPayment({
      amount: '150',
      ref: 'INV13COLLIDE1',
      method: 'CASH',
      paidAt: '2027-01-13T09:15:00+03:00',
    })

    const csv = csvOf([
      'INV13PAYOK001,900,20270113093000,H13',
      'INV13COLLIDE1,150,20270113091500,H13',
    ])
    await insertPayment({
      amount: '900',
      ref: 'INV13PAYOK001',
      method: 'PAYBILL',
      paidAt: '2027-01-13T09:30:00+03:00',
    })

    const imported = await withReconciliationTransaction(sql, () =>
      importPaybillStatement(sql, {
        csv,
        coveredThrough: '2027-01-15',
        actorEmail: 'admin@example.com',
        clock,
      }),
    )
    const recon = await withReconciliationTransaction(sql, () =>
      getReconciliation(sql, imported.statement.id, clock),
    )

    for (const diff of recon.differences) {
      expect(['PAYBILL', 'STK_PUSH']).toContain(diff.method)
      expect(diff.transaction_ref).not.toBe('INV13CASH0001')
      expect(diff.transaction_ref).not.toBe('INV13BANK0001')
      expect(diff.transaction_ref).not.toBe('INV13TILL0001')
    }

    // Colliding CASH TransID → STATEMENT_ONLY (never reconciled).
    const collide = recon.differences.find((d) => d.transaction_ref === 'INV13COLLIDE1')
    expect(collide?.side).toBe('STATEMENT_ONLY')
    expect(collide?.payment_id).toBeNull()

    const excluded = await app.query<{
      id: string
      reconciled_at: Date | null
      statement_id: string | null
    }>(
      `SELECT id, reconciled_at, statement_id FROM payments WHERE id = ANY($1::uuid[])`,
      [[cashId, bankId, tillId, collidingCash]],
    )
    for (const row of excluded.rows) {
      expect(row.reconciled_at).toBeNull()
      expect(row.statement_id).toBeNull()
    }
  })

  it('RBAC: import needs payments:write; list/reconciliation need payments:read', async () => {
    const csv = csvOf(['INV13RBAC0001,100,20270114080000,H13'])
    await insertPayment({
      amount: '100',
      ref: 'INV13RBAC0001',
      method: 'PAYBILL',
      paidAt: '2027-01-14T08:00:00+03:00',
    })

    const clerk = await staffHttp('BILLING_CLERK')
    const importRes = await clerk.app.request(
      'http://swums.test/admin/statements/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'Cf-Access-Jwt-Assertion': clerk.accessToken,
        },
        body: JSON.stringify({ csv, covered_through: '2027-01-15' }),
      },
      clerk.env,
    )
    expect(importRes.status).toBe(201)
    const imported = (await importRes.json()) as { id: string; covered_through: string }
    expect(imported.covered_through).toBe('2027-01-15')

    const support = await staffHttp('SUPPORT')
    const supportImport = await support.app.request(
      'http://swums.test/admin/statements/import',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'Cf-Access-Jwt-Assertion': support.accessToken,
        },
        body: JSON.stringify({ csv: csvOf(['INV13RBACNOPE,50,20270114080100,H13']), covered_through: '2027-01-15' }),
      },
      support.env,
    )
    expect(supportImport.status).toBe(403)

    const supportList = await support.app.request(
      'http://swums.test/admin/statements',
      { headers: { 'Cf-Access-Jwt-Assertion': support.accessToken } },
      support.env,
    )
    expect(supportList.status).toBe(200)

    const manager = await staffHttp('MANAGER')
    const managerRecon = await manager.app.request(
      `http://swums.test/admin/statements/${imported.id}/reconciliation`,
      { headers: { 'Cf-Access-Jwt-Assertion': manager.accessToken } },
      manager.env,
    )
    expect(managerRecon.status).toBe(200)
    const body = (await managerRecon.json()) as {
      statement: { covered_through: string }
      differences: unknown[]
    }
    expect(body.statement.covered_through).toBe('2027-01-15')

    const reader = await staffHttp('READER')
    const readerList = await reader.app.request(
      'http://swums.test/admin/statements',
      { headers: { 'Cf-Access-Jwt-Assertion': reader.accessToken } },
      reader.env,
    )
    expect(readerList.status).toBe(403)
  })
})
