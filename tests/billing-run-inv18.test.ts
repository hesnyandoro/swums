/**
 * B2.06 / INV-18 — Monthly billing run: state machine, one run per period,
 * calculate/post idempotency, SKIPPED_NEEDS_READING, tariff+catch-up invoices,
 * single/multi-admin approve, dump-gate with audited override, per-account
 * POSTED + INVOICE ledger + FIFO allocate + BILL SMS outbox.
 * Runs against real Postgres as app_rw when DATABASE_URL is set.
 */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import {
  checkDumpGate,
  closingBillingPeriod,
  ensureDraftBillingRunForClosingPeriod,
  isBillingRunCronDay,
  putVerifiedDumpMarker,
} from '../apps/api/src/modules/billing'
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

type MemoryR2Object = {
  key: string
  body: string
  customMetadata?: Record<string, string>
}

function memoryR2(seed: MemoryR2Object[] = []): R2Bucket {
  const objects = new Map(seed.map((o) => [o.key, o]))
  return {
    async put(key: string, value: ReadableStream | ArrayBuffer | string | Blob | null, options?: R2PutOptions) {
      const body =
        typeof value === 'string'
          ? value
          : value instanceof ArrayBuffer
            ? new TextDecoder().decode(value)
            : ''
      objects.set(key, {
        key,
        body,
        customMetadata: options?.customMetadata,
      })
      return { key } as R2Object
    },
    async get(key: string) {
      const found = objects.get(key)
      if (!found) return null
      return {
        key,
        customMetadata: found.customMetadata,
        text: async () => found.body,
      } as unknown as R2ObjectBody
    },
    async head(key: string) {
      const found = objects.get(key)
      if (!found) return null
      return { key, customMetadata: found.customMetadata } as R2Object
    },
    async list(options?: R2ListOptions) {
      const prefix = options?.prefix ?? ''
      const matched = [...objects.values()].filter((o) => o.key.startsWith(prefix))
      return {
        objects: matched.map((o) => ({
          key: o.key,
          customMetadata: o.customMetadata,
        })),
        truncated: false,
        delimitedPrefixes: [],
      } as unknown as R2Objects
    },
    async delete() {
      /* no-op */
    },
  } as unknown as R2Bucket
}

function testEnv(database: string, objects: R2Bucket = memoryR2()): Env {
  return {
    HYPERDRIVE: hyperdriveFor(database),
    HYPERDRIVE_CACHED: hyperdriveFor(database),
    OBJECTS: objects,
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

describe('INV-18 billing period helpers (pure)', () => {
  it('INV-18: closing period on the 1st is the previous month', () => {
    expect(isBillingRunCronDay('2027-02-01')).toBe(true)
    expect(isBillingRunCronDay('2027-02-02')).toBe(false)
    expect(closingBillingPeriod('2027-02-01')).toBe('2027-01')
    expect(closingBillingPeriod('2027-01-01')).toBe('2026-12')
  })

  it('INV-18: dump-gate accepts a verified marker within 2 hours', async () => {
    const now = new Date('2027-01-01T10:00:00Z')
    const r2 = memoryR2()
    expect((await checkDumpGate(r2, now)).ok).toBe(false)
    await putVerifiedDumpMarker(r2, new Date('2027-01-01T09:00:00Z'))
    const gate = await checkDumpGate(r2, now)
    expect(gate.ok).toBe(true)
  })
})

describe.skipIf(!baseUrl)('INV-18 billing run API (Postgres app_rw)', () => {
  const database = `swums_b206_billing_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let adminId: string
  let admin2Id: string
  let clerkId: string
  let customerId: string
  let propertyId: string
  let accountId: string
  let account2Id: string
  let meterId: string
  let meter2Id: string
  let tariffId: string
  let objects: R2Bucket

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    admin = await connect(database)
    app = await connect(database, 'app_rw')
    objects = memoryR2()

    adminId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('admin@example.com', 'ADMIN') RETURNING id",
      )
    ).rows[0]!.id
    admin2Id = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('admin2@example.com', 'ADMIN') RETURNING id",
      )
    ).rows[0]!.id
    clerkId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('clerk@example.com', 'BILLING_CLERK') RETURNING id",
      )
    ).rows[0]!.id

    customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic Billing Resident', '+254700000206') RETURNING id",
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address, owner_customer_id) VALUES ('House H206', $1) RETURNING id",
        [customerId],
      )
    ).rows[0]!.id

    accountId = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (
           customer_id, property_id, account_number, tariff_category, status, opened_on, opening_balance_date
         ) VALUES ($1, $2, 'H206', 'DOMESTIC', 'ACTIVE', '2026-10-10', '2026-10-10')
         RETURNING id`,
        [customerId, propertyId],
      )
    ).rows[0]!.id
    account2Id = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (
           customer_id, property_id, account_number, tariff_category, status, opened_on, opening_balance_date
         ) VALUES ($1, $2, 'H207', 'DOMESTIC', 'ACTIVE', '2026-10-10', '2026-10-10')
         RETURNING id`,
        [customerId, propertyId],
      )
    ).rows[0]!.id

    meterId = (
      await app.query<{ id: string }>(
        `INSERT INTO meters (serial_number, property_id, dial_digits, initial_reading_m3, status)
         VALUES ('SYN-MTR-B206', $1, 5, 1000.000, 'INSTALLED') RETURNING id`,
        [propertyId],
      )
    ).rows[0]!.id
    meter2Id = (
      await app.query<{ id: string }>(
        `INSERT INTO meters (serial_number, property_id, dial_digits, initial_reading_m3, status)
         VALUES ('SYN-MTR-B207', $1, 5, 2000.000, 'INSTALLED') RETURNING id`,
        [propertyId],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO meter_assignments (account_id, meter_id, from_date) VALUES ($1, $2, '2026-10-10')`,
      [accountId, meterId],
    )
    await app.query(
      `INSERT INTO meter_assignments (account_id, meter_id, from_date) VALUES ($1, $2, '2026-10-10')`,
      [account2Id, meter2Id],
    )

    tariffId = (
      await app.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source, fixed_charge_kes)
         VALUES ('Domestic', 1, 'DOMESTIC', '2024-03-08', 'GN 2703', 0) RETURNING id`,
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3) VALUES
         ($1, 1, 6, 120), ($1, 2, 20, 135), ($1, 3, 50, 152),
         ($1, 4, 100, 157), ($1, 5, 300, 162), ($1, 6, NULL, 170)`,
      [tariffId],
    )
    await app.query(
      `UPDATE tariffs SET status = 'PUBLISHED', published_at = now(), published_by = $2 WHERE id = $1`,
      [tariffId, adminId],
    )

    await app.query(
      `INSERT INTO billing_settings (effective_from, due_day, proof_days_before_due, vat_enabled, created_by)
       VALUES ('2024-01-01', 15, 3, false, $1)`,
      [adminId],
    )

    // Account H206: previous Nov + current Dec reading → 25 m³ (golden INV-09).
    await app.query(
      `INSERT INTO meter_readings (
         meter_id, reading_value, reading_date, round_date, status, source, exception_code, consumption_m3
       ) VALUES
         ($1, 1000.000, '2026-11-25', '2026-11-25', 'APPROVED', 'ADMIN_ENTRY', 'NONE', NULL),
         ($1, 1025.000, '2026-12-25', '2026-12-25', 'APPROVED', 'ADMIN_ENTRY', 'NONE', 25.000)`,
      [meterId],
    )
    // Account H207: no December reading → SKIPPED_NEEDS_READING.
  }, 120_000)

  afterAll(async () => {
    await app?.end().catch(() => undefined)
    await admin?.end().catch(() => undefined)
    await dropDatabase(database)
  })

  async function staffHttp(
    role: 'ADMIN' | 'ADMIN2' | 'BILLING_CLERK',
    r2: R2Bucket = objects,
  ) {
    const identity =
      role === 'ADMIN'
        ? { email: 'admin@example.com', id: adminId, staffRole: 'ADMIN' as const }
        : role === 'ADMIN2'
          ? { email: 'admin2@example.com', id: admin2Id, staffRole: 'ADMIN' as const }
          : { email: 'clerk@example.com', id: clerkId, staffRole: 'BILLING_CLERK' as const }
    const bundle = await createTestAuthBundle()
    bundle.staffUsers.set({
      id: identity.id,
      email: identity.email,
      role: identity.staffRole,
      active: true,
    })
    const accessToken = await bundle.accessAuth.mintToken({ email: identity.email })
    const hono = createApp({ services: bundle.services })
    return { app: hono, accessToken, env: testEnv(database, r2), email: identity.email }
  }

  async function jsonRequest(
    hono: ReturnType<typeof createApp>,
    env: Env,
    accessToken: string,
    path: string,
    init: RequestInit = {},
  ) {
    return hono.request(
      `http://localhost${path}`,
      {
        ...init,
        headers: {
          'content-type': 'application/json',
          'cf-access-jwt-assertion': accessToken,
          ...(init.headers ?? {}),
        },
      },
      env,
    )
  }

  it('INV-18: cron creates DRAFT on the 1st and never posts; one non-cancelled run per period', async () => {
    const sql = asSqlClient(app)
    const created = await ensureDraftBillingRunForClosingPeriod(sql, {
      todayNairobi: '2027-01-01',
    })
    expect(created.created).toBe(true)
    expect(created.run?.billing_period).toBe('2026-12')
    expect(created.run?.status).toBe('DRAFT')

    const again = await ensureDraftBillingRunForClosingPeriod(sql, {
      todayNairobi: '2027-01-01',
    })
    expect(again.created).toBe(false)
    if (again.created) throw new Error('expected already_exists')
    expect(again.reason).toBe('already_exists')

    const { app: hono, accessToken, env } = await staffHttp('ADMIN')
    const conflict = await jsonRequest(hono, env, accessToken, '/admin/billing-runs', {
      method: 'POST',
      body: JSON.stringify({ billing_period: '2026-12' }),
    })
    expect(conflict.status).toBe(409)
    const body = (await conflict.json()) as { error: { code: string } }
    expect(body.error.code).toBe('RUN_EXISTS')
  })

  it('INV-18: calculate produces DRAFT invoices with tariff+catch-up totals; skip without reading', async () => {
    const { app: hono, accessToken, env } = await staffHttp('ADMIN')
    const list = await jsonRequest(hono, env, accessToken, '/admin/billing-runs')
    expect(list.status).toBe(200)
    const runs = (await list.json()) as { items: Array<{ id: string; billing_period: string }> }
    const run = runs.items.find((r) => r.billing_period === '2026-12')
    expect(run).toBeTruthy()

    const calc = await jsonRequest(hono, env, accessToken, `/admin/billing-runs/${run!.id}/calculate`, {
      method: 'POST',
      body: '{}',
    })
    expect(calc.status).toBe(202)
    const calculated = (await calc.json()) as {
      status: string
      counts: { ok: number; skipped_needs_reading: number; error: number }
    }
    expect(calculated.status).toBe('CALCULATED')
    expect(calculated.counts.ok).toBe(1)
    expect(calculated.counts.skipped_needs_reading).toBe(1)

    const items = await jsonRequest(hono, env, accessToken, `/admin/billing-runs/${run!.id}/items`)
    const itemPage = (await items.json()) as {
      items: Array<{ account_number: string; status: string; invoice_id: string | null }>
    }
    const ok = itemPage.items.find((i) => i.account_number === 'H206')
    const skipped = itemPage.items.find((i) => i.account_number === 'H207')
    expect(ok?.status).toBe('OK')
    expect(ok?.invoice_id).toBeTruthy()
    expect(skipped?.status).toBe('SKIPPED_NEEDS_READING')
    expect(skipped?.invoice_id).toBeNull()

    const invoice = await app.query<{ total: string; usage: string }>(
      `SELECT total_amount_kes::text AS total, usage_m3::text AS usage FROM invoices WHERE id = $1`,
      [ok!.invoice_id],
    )
    // 25 m³ domestic golden (INV-09): KSh 3,370
    expect(invoice.rows[0]?.total.split('.')[0]).toBe('3370')
    expect(invoice.rows[0]?.usage).toBe('25.000')

    // Re-trigger calculate is idempotent.
    const calc2 = await jsonRequest(hono, env, accessToken, `/admin/billing-runs/${run!.id}/calculate`, {
      method: 'POST',
      body: '{}',
    })
    expect(calc2.status).toBe(202)
    const invoiceCount = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM invoices
        WHERE billing_run_id = $1 AND account_id = $2 AND status = 'DRAFT'`,
      [run!.id, accountId],
    )
    expect(invoiceCount.rows[0]?.count).toBe('1')
  })

  it('INV-18: skipped account bills after reading is approved and calculate re-runs', async () => {
    const { app: hono, accessToken, env } = await staffHttp('ADMIN')
    const list = await jsonRequest(hono, env, accessToken, '/admin/billing-runs')
    const runs = (await list.json()) as { items: Array<{ id: string; billing_period: string }> }
    const run = runs.items.find((r) => r.billing_period === '2026-12')!

    await app.query(
      `INSERT INTO meter_readings (
         meter_id, reading_value, reading_date, round_date, status, source, exception_code, consumption_m3
       ) VALUES
         ($1, 2000.000, '2026-11-25', '2026-11-25', 'APPROVED', 'ADMIN_ENTRY', 'NONE', NULL),
         ($1, 2006.000, '2026-12-25', '2026-12-25', 'APPROVED', 'ADMIN_ENTRY', 'NONE', 6.000)`,
      [meter2Id],
    )

    const calc = await jsonRequest(hono, env, accessToken, `/admin/billing-runs/${run.id}/calculate`, {
      method: 'POST',
      body: '{}',
    })
    expect(calc.status).toBe(202)
    const calculated = (await calc.json()) as {
      counts: { ok: number; skipped_needs_reading: number }
    }
    expect(calculated.counts.ok).toBe(2)
    expect(calculated.counts.skipped_needs_reading).toBe(0)

    const total = await app.query<{ total: string }>(
      `SELECT total_amount_kes::text AS total FROM invoices
        WHERE billing_run_id = $1 AND account_id = $2 AND status = 'DRAFT'`,
      [run.id, account2Id],
    )
    // 6 m³ → 720
    expect(total.rows[0]?.total.split('.')[0]).toBe('720')
  })

  it('INV-18: multi-admin same-admin approve rejected; second admin succeeds', async () => {
    const { app: hono, accessToken, env } = await staffHttp('ADMIN')
    const list = await jsonRequest(hono, env, accessToken, '/admin/billing-runs')
    const runs = (await list.json()) as { items: Array<{ id: string; billing_period: string }> }
    const run = runs.items.find((r) => r.billing_period === '2026-12')!

    // Ensure CALCULATED and initiated_by = admin
    await jsonRequest(hono, env, accessToken, `/admin/billing-runs/${run.id}/calculate`, {
      method: 'POST',
      body: '{}',
    })

    const same = await jsonRequest(hono, env, accessToken, `/admin/billing-runs/${run.id}/approve`, {
      method: 'POST',
      body: '{}',
    })
    expect(same.status).toBe(409)
    expect(((await same.json()) as { error: { code: string } }).error.code).toBe('SAME_APPROVER')

    const other = await staffHttp('ADMIN2')
    const ok = await jsonRequest(
      other.app,
      other.env,
      other.accessToken,
      `/admin/billing-runs/${run.id}/approve`,
      { method: 'POST', body: '{}' },
    )
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as { status: string }).status).toBe('APPROVED')
  })

  it('INV-18: single-admin approve succeeds when only one ADMIN is active', async () => {
    // Deactivate second admin temporarily.
    await app.query(`UPDATE staff_users SET active = false WHERE id = $1`, [admin2Id])
    try {
      const period = '2026-11'
      const { app: hono, accessToken, env } = await staffHttp('ADMIN')
      // Nov reading already seeded as the previous reading for December.
      const existingNov = await app.query<{ id: string }>(
        `SELECT id FROM meter_readings WHERE meter_id = $1 AND round_date = '2026-11-25' AND status = 'APPROVED'`,
        [meterId],
      )
      expect(existingNov.rows[0]).toBeTruthy()

      const create = await jsonRequest(hono, env, accessToken, '/admin/billing-runs', {
        method: 'POST',
        body: JSON.stringify({ billing_period: period }),
      })
      expect(create.status).toBe(201)
      const run = (await create.json()) as { id: string }

      const calc = await jsonRequest(hono, env, accessToken, `/admin/billing-runs/${run.id}/calculate`, {
        method: 'POST',
        body: '{}',
      })
      expect(calc.status).toBe(202)

      const approve = await jsonRequest(hono, env, accessToken, `/admin/billing-runs/${run.id}/approve`, {
        method: 'POST',
        body: '{}',
      })
      expect(approve.status).toBe(200)
      expect(((await approve.json()) as { status: string }).status).toBe('APPROVED')
    } finally {
      await app.query(`UPDATE staff_users SET active = true WHERE id = $1`, [admin2Id])
    }
  })

  it('INV-18: post blocked without dump; override without reason rejected; override with reason posts atomically', async () => {
    const r2 = memoryR2()
    const { app: hono, accessToken, env } = await staffHttp('ADMIN2', r2)
    const list = await jsonRequest(hono, env, accessToken, '/admin/billing-runs')
    const runs = (await list.json()) as {
      items: Array<{ id: string; billing_period: string; status: string }>
    }
    const run = runs.items.find((r) => r.billing_period === '2026-12')!
    expect(run.status).toBe('APPROVED')

    // Seed unallocated credit on H206 so FIFO allocate runs on post.
    const creditPayment = await app.query<{ id: string }>(
      `INSERT INTO payments (
         account_id, amount_kes, method, transaction_ref, paid_at, status
       ) VALUES ($1, 1000, 'CASH', $2, '2026-12-20T10:00:00Z', 'CONFIRMED')
       RETURNING id`,
      [accountId, `CASH-${randomUUID().slice(0, 8)}`],
    )
    await app.query('BEGIN')
    try {
      const { lockAccount, postLedgerEntry, allocateAccount, wholeShillingsToLedgerMoney } =
        await import('../apps/api/src/modules/ledger')
      const sql = asSqlClient(app)
      await lockAccount(sql, accountId)
      await postLedgerEntry(sql, {
        accountId,
        entryType: 'PAYMENT',
        amountKes: `-${wholeShillingsToLedgerMoney('1000')}`,
        referenceType: 'PAYMENT',
        referenceId: creditPayment.rows[0]!.id,
        postedAt: new Date('2026-12-20T10:00:00Z'),
        createdBy: adminId,
      })
      await allocateAccount(sql, accountId)
      await app.query('COMMIT')
    } catch (error) {
      await app.query('ROLLBACK')
      throw error
    }

    const blocked = await jsonRequest(hono, env, accessToken, `/admin/billing-runs/${run.id}/post`, {
      method: 'POST',
      body: JSON.stringify({}),
    })
    expect(blocked.status).toBe(409)
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe('DUMP_GATE_BLOCKED')

    const emptyOverride = await jsonRequest(
      hono,
      env,
      accessToken,
      `/admin/billing-runs/${run.id}/post`,
      { method: 'POST', body: JSON.stringify({ dump_override_reason: '  ' }) },
    )
    // ReasonSchema min 3 after trim — empty/whitespace fails validation (400) or dump gate.
    expect([400, 409]).toContain(emptyOverride.status)

    const posted = await jsonRequest(hono, env, accessToken, `/admin/billing-runs/${run.id}/post`, {
      method: 'POST',
      body: JSON.stringify({ dump_override_reason: 'Verified dump delayed; operator override for dry run' }),
    })
    expect(posted.status).toBe(202)
    const postedBody = (await posted.json()) as { status: string; dump_override_reason: string | null }
    expect(postedBody.status).toBe('POSTED')
    expect(postedBody.dump_override_reason).toContain('Verified dump delayed')

    const audit = await app.query<{ action: string; reason: string | null }>(
      `SELECT action, reason FROM audit_log
        WHERE entity_type = 'billing_run' AND entity_id = $1 AND action = 'billing_run.dump_override'`,
      [run.id],
    )
    expect(audit.rows.length).toBeGreaterThanOrEqual(1)
    expect(audit.rows[0]?.reason).toContain('Verified dump delayed')

    const ledger = await app.query<{ entry_type: string; amount: string }>(
      `SELECT entry_type, amount_kes::text AS amount FROM ledger_entries
        WHERE account_id = $1 AND entry_type = 'INVOICE' AND reference_type = 'INVOICE'`,
      [accountId],
    )
    expect(ledger.rows.length).toBe(1)
    expect(ledger.rows[0]?.amount.split('.')[0]).toBe('3370')

    const allocations = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM allocations a
         JOIN ledger_entries d ON d.id = a.debit_entry_id
        WHERE d.account_id = $1 AND d.entry_type = 'INVOICE'`,
      [accountId],
    )
    expect(Number(allocations.rows[0]?.count)).toBeGreaterThanOrEqual(1)

    const sms = await app.query<{ kind: string; status: string }>(
      `SELECT kind, status FROM notifications
        WHERE account_id = $1 AND period = '2026-12' AND kind = 'BILL' AND channel = 'SMS'`,
      [accountId],
    )
    expect(sms.rows[0]?.status).toBe('PENDING')

    // PDF outbox: POSTED invoice with null pdf keys (B2.08 generates later).
    const pdfPending = await app.query<{ pdf: string | null }>(
      `SELECT pdf_r2_key AS pdf FROM invoices
        WHERE account_id = $1 AND billing_period = '2026-12' AND status = 'POSTED'`,
      [accountId],
    )
    expect(pdfPending.rows[0]?.pdf).toBeNull()

    // Re-trigger post is idempotent.
    await putVerifiedDumpMarker(r2, new Date())
    const again = await jsonRequest(hono, env, accessToken, `/admin/billing-runs/${run.id}/post`, {
      method: 'POST',
      body: JSON.stringify({}),
    })
    expect(again.status).toBe(202)
    const ledgerCount = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ledger_entries
        WHERE account_id = $1 AND entry_type = 'INVOICE'`,
      [accountId],
    )
    expect(ledgerCount.rows[0]?.count).toBe('1')
    const smsCount = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM notifications
        WHERE account_id = $1 AND period = '2026-12' AND kind = 'BILL'`,
      [accountId],
    )
    expect(smsCount.rows[0]?.count).toBe('1')
  })

  it('INV-18: illegal transitions return INVALID_TRANSITION', async () => {
    const { app: hono, accessToken, env } = await staffHttp('ADMIN')
    const create = await jsonRequest(hono, env, accessToken, '/admin/billing-runs', {
      method: 'POST',
      body: JSON.stringify({ billing_period: '2026-10' }),
    })
    const run = (await create.json()) as { id: string }
    const approve = await jsonRequest(hono, env, accessToken, `/admin/billing-runs/${run.id}/approve`, {
      method: 'POST',
      body: '{}',
    })
    expect(approve.status).toBe(409)
    expect(((await approve.json()) as { error: { code: string } }).error.code).toBe(
      'INVALID_TRANSITION',
    )
  })
})
