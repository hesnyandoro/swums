/**
 * B3.03 — Admin APIs: Customer 360, meters/swaps, tariff publish, billing settings,
 * approvals inbox, dashboard lists (receipts >48h, late-fee block), Kenya DPA data-rights.
 *
 * Runs against real Postgres as app_rw when DATABASE_URL is set.
 */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import { postLedgerEntry, wholeShillingsToLedgerMoney } from '../apps/api/src/modules/ledger'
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

function memoryR2(): R2Bucket {
  const objects = new Map<string, { key: string; body: string }>()
  return {
    async put(key: string, value: ReadableStream | ArrayBuffer | string | Blob | null) {
      const body = typeof value === 'string' ? value : ''
      objects.set(key, { key, body })
      return { key } as R2Object
    },
    async get() {
      return null
    },
    async head() {
      return null
    },
    async list() {
      return { objects: [], truncated: false, delimitedPrefixes: [] } as unknown as R2Objects
    },
    async delete() {
      /* no-op */
    },
  } as unknown as R2Bucket
}

function testEnv(database: string, asOf = '2027-01-20T12:00:00+03:00'): Env {
  return {
    HYPERDRIVE: hyperdriveFor(database),
    HYPERDRIVE_CACHED: hyperdriveFor(database),
    OBJECTS: memoryR2(),
    ASSETS: { fetch: vi.fn() } as unknown as Fetcher,
    MPESA_INBOX: { send: vi.fn() } as unknown as Env['MPESA_INBOX'],
    SMS_OUTBOX: { send: vi.fn(async () => undefined) } as unknown as Env['SMS_OUTBOX'],
    PDF_OUTBOX: { send: vi.fn() } as unknown as Env['PDF_OUTBOX'],
    ENVIRONMENT: 'test',
    RESIDENT_SIGNIN_ENABLED: 'false',
    AS_OF_CLOCK_ENABLED: 'true',
    ALLOW_AS_OF_CLOCK: 'true',
    AS_OF: asOf,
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

describe.skipIf(!baseUrl)('B3.03 admin APIs', () => {
  const database = `swums_b303_${suffix}`
  let db: pg.Client
  let adminId: string
  let admin2Id: string
  let clerkId: string
  let managerId: string
  let supportId: string
  let customerId: string
  let propertyId: string
  let accountId: string
  let tariffPublishedId: string
  let billingRunId: string
  let accountSeq = 0

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    db = await connect(database, 'app_rw')

    adminId = (
      await db.query<{ id: string }>(
        `INSERT INTO staff_users (email, role) VALUES ('admin@example.com', 'ADMIN') RETURNING id`,
      )
    ).rows[0]!.id
    admin2Id = (
      await db.query<{ id: string }>(
        `INSERT INTO staff_users (email, role) VALUES ('admin2@example.com', 'ADMIN') RETURNING id`,
      )
    ).rows[0]!.id
    clerkId = (
      await db.query<{ id: string }>(
        `INSERT INTO staff_users (email, role) VALUES ('clerk@example.com', 'BILLING_CLERK') RETURNING id`,
      )
    ).rows[0]!.id
    managerId = (
      await db.query<{ id: string }>(
        `INSERT INTO staff_users (email, role) VALUES ('manager@example.com', 'MANAGER') RETURNING id`,
      )
    ).rows[0]!.id
    supportId = (
      await db.query<{ id: string }>(
        `INSERT INTO staff_users (email, role) VALUES ('support@example.com', 'SUPPORT') RETURNING id`,
      )
    ).rows[0]!.id
    await db.query(`INSERT INTO staff_users (email, role) VALUES ('reader@example.com', 'READER')`)

    await db.query(
      `INSERT INTO billing_settings (
         effective_from, late_fee_kes, due_day, proof_days_before_due,
         late_fee_day, late_fee_block_alert_days, created_by
       ) VALUES (
         '2026-01-01'::date, 150, 15, 3, 16, 4, $1
       )`,
      [adminId],
    )

    customerId = (
      await db.query<{ id: string }>(
        `INSERT INTO customers (name, phone, email)
         VALUES ('B303 Resident', '+254700003303', 'b303@example.com') RETURNING id`,
      )
    ).rows[0]!.id
    propertyId = (
      await db.query<{ id: string }>(
        `INSERT INTO properties (address, owner_customer_id)
         VALUES ('House H303', $1) RETURNING id`,
        [customerId],
      )
    ).rows[0]!.id
    accountId = (
      await db.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
         VALUES ('H303', $1, $2, '2026-11-01', '2026-11-01') RETURNING id`,
        [customerId, propertyId],
      )
    ).rows[0]!.id

    tariffPublishedId = (
      await db.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source)
         VALUES ('Domestic', 1, 'DOMESTIC', '2024-03-08', 'GN 2703') RETURNING id`,
      )
    ).rows[0]!.id
    await db.query(
      `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3) VALUES
         ($1, 1, 6, 120), ($1, 2, NULL, 135)`,
      [tariffPublishedId],
    )
    await db.query(
      `UPDATE tariffs SET status = 'PUBLISHED', published_at = now(), published_by = $2 WHERE id = $1`,
      [tariffPublishedId, adminId],
    )

    billingRunId = (
      await db.query<{ id: string }>(
        `INSERT INTO billing_runs (billing_period, status, initiated_by)
         VALUES ('2027-01', 'APPROVED', $1) RETURNING id`,
        [adminId],
      )
    ).rows[0]!.id
  }, 90_000)

  afterAll(async () => {
    await db?.end().catch(() => undefined)
    await dropDatabase(database)
  })

  async function staffHttp(role: 'ADMIN' | 'ADMIN2' | 'BILLING_CLERK' | 'SUPPORT' | 'MANAGER' | 'READER') {
    const emailByRole = {
      ADMIN: { email: 'admin@example.com', id: adminId, role: 'ADMIN' as const },
      ADMIN2: { email: 'admin2@example.com', id: admin2Id, role: 'ADMIN' as const },
      BILLING_CLERK: { email: 'clerk@example.com', id: clerkId, role: 'BILLING_CLERK' as const },
      SUPPORT: { email: 'support@example.com', id: supportId, role: 'SUPPORT' as const },
      MANAGER: { email: 'manager@example.com', id: managerId, role: 'MANAGER' as const },
      READER: { email: 'reader@example.com', id: randomUUID(), role: 'READER' as const },
    } as const
    const identity = emailByRole[role]
    const bundle = await createTestAuthBundle()
    if (role === 'READER') {
      const existing = await db.query<{ id: string }>(
        `SELECT id FROM staff_users WHERE email = 'reader@example.com'`,
      )
      bundle.staffUsers.set({
        id: existing.rows[0]!.id,
        email: identity.email,
        role: 'READER',
        active: true,
      })
    } else {
      bundle.staffUsers.set({
        id: identity.id,
        email: identity.email,
        role: identity.role,
        active: true,
      })
    }
    const accessToken = await bundle.accessAuth.mintToken({ email: identity.email })
    const hono = createApp({ services: bundle.services })
    return { app: hono, accessToken, env: testEnv(database) }
  }

  async function authGet(path: string, role: Parameters<typeof staffHttp>[0] = 'ADMIN') {
    const { app, accessToken, env } = await staffHttp(role)
    return app.request(
      `http://127.0.0.1${path}`,
      {
        method: 'GET',
        headers: { 'cf-access-jwt-assertion': accessToken },
      },
      env,
    )
  }

  async function authJson(
    method: string,
    path: string,
    body: unknown,
    role: Parameters<typeof staffHttp>[0] = 'ADMIN',
  ) {
    const { app, accessToken, env } = await staffHttp(role)
    return app.request(
      `http://127.0.0.1${path}`,
      {
        method,
        headers: {
          'cf-access-jwt-assertion': accessToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      env,
    )
  }

  it('lists and searches customers and returns Customer 360 aggregates', async () => {
    const list = await authGet('/admin/customers?q=B303')
    expect(list.status).toBe(200)
    const listBody = (await list.json()) as { items: Array<{ id: string; name: string }> }
    expect(listBody.items.some((c) => c.id === customerId)).toBe(true)

    await db.query('BEGIN')
    try {
      await postLedgerEntry(db, {
        accountId,
        entryType: 'INVOICE',
        amountKes: wholeShillingsToLedgerMoney('1000'),
        referenceType: 'INVOICE',
        referenceId: randomUUID(),
        postedAt: '2027-01-10T09:00:00+03:00',
        createdBy: adminId,
      })
      await db.query('COMMIT')
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    }

    const detail = await authGet(`/admin/customers/${customerId}`)
    expect(detail.status).toBe(200)
    const body = (await detail.json()) as {
      id: string
      accounts: Array<{ id: string }>
      account_balances: Array<{ balance: string }>
      audit_entries: unknown[]
    }
    expect(body.id).toBe(customerId)
    expect(body.accounts.some((a) => a.id === accountId)).toBe(true)
    expect(body.account_balances[0]?.balance).toBe('1000.00')
  })

  it('creates and updates customers and accounts with audit log entries', async () => {
    const create = await authJson('POST', '/admin/customers', {
      name: 'B303 New Resident',
      phone: '+254711003303',
      email: null,
    })
    expect(create.status).toBe(201)
    const created = (await create.json()) as { id: string; name: string }
    expect(created.name).toBe('B303 New Resident')

    const patch = await authJson('PATCH', `/admin/customers/${created.id}`, {
      name: 'B303 New Resident Updated',
    })
    expect(patch.status).toBe(200)
    expect(((await patch.json()) as { name: string }).name).toBe('B303 New Resident Updated')

    const audit = await db.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE entity_id = $1 ORDER BY occurred_at`,
      [created.id],
    )
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['customer.create', 'customer.update']))

    accountSeq += 1
    const acct = await authJson('POST', '/admin/accounts', {
      account_number: `H303N${accountSeq}`,
      customer_id: created.id,
      property: { address: `House H303N${accountSeq}`, lr_number: null, geo: null },
      tariff_category: 'DOMESTIC',
      opened_on: '2026-12-01',
      opening_balance_date: '2026-12-01',
    })
    expect(acct.status).toBe(201)
    const account = (await acct.json()) as { id: string; account_number: string; balance: string }
    expect(account.account_number).toMatch(/^H303N/)
    expect(account.balance).toBe('0.00')
  })

  it('creates meters, assigns, and atomically swaps with NUMERIC(12,3)', async () => {
    const oldMeterRes = await authJson('POST', '/admin/meters', {
      serial_number: `SYN-B303-OLD-${suffix}`,
      make: 'Example',
      model: 'M100',
      installation_date: '2026-11-01',
      property_id: propertyId,
      dial_digits: 5,
      initial_reading_m3: '10.125',
    })
    expect(oldMeterRes.status).toBe(201)
    const oldMeter = (await oldMeterRes.json()) as { id: string; initial_reading_m3: string }
    expect(oldMeter.initial_reading_m3).toBe('10.125')

    const assign = await authJson('POST', `/admin/accounts/${accountId}/meters/assign`, {
      meter_id: oldMeter.id,
      from_date: '2026-11-01',
    })
    expect(assign.status).toBe(201)

    const newMeterRes = await authJson('POST', '/admin/meters', {
      serial_number: `SYN-B303-NEW-${suffix}`,
      make: 'Example',
      model: 'M200',
      installation_date: '2027-01-05',
      property_id: propertyId,
      dial_digits: 5,
      initial_reading_m3: '0.000',
    })
    expect(newMeterRes.status).toBe(201)
    const newMeter = (await newMeterRes.json()) as { id: string }

    const swap = await authJson('POST', `/admin/accounts/${accountId}/meter-swaps`, {
      old_meter_id: oldMeter.id,
      new_meter_id: newMeter.id,
      old_final_reading_m3: '25.500',
      new_initial_reading_m3: '1.250',
      swap_date: '2027-01-05',
    })
    expect(swap.status).toBe(201)
    const swapBody = (await swap.json()) as {
      old_final_reading_m3: string
      new_initial_reading_m3: string
    }
    expect(swapBody.old_final_reading_m3).toBe('25.500')
    expect(swapBody.new_initial_reading_m3).toBe('1.250')

    const oldStatus = await db.query<{ status: string }>(`SELECT status FROM meters WHERE id = $1`, [
      oldMeter.id,
    ])
    expect(oldStatus.rows[0]!.status).toBe('REMOVED')
    const open = await db.query<{ meter_id: string }>(
      `SELECT meter_id FROM meter_assignments WHERE account_id = $1 AND to_date IS NULL`,
      [accountId],
    )
    expect(open.rows[0]!.meter_id).toBe(newMeter.id)

    const bad = await authJson('POST', `/admin/accounts/${accountId}/meter-swaps`, {
      old_meter_id: newMeter.id,
      new_meter_id: oldMeter.id,
      old_final_reading_m3: '1.1111',
      new_initial_reading_m3: '0.000',
      swap_date: '2027-01-06',
    })
    expect(bad.status).toBe(400)

    const audit = await db.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE action = 'meter.swap' AND entity_type = 'meter_swap'`,
    )
    expect(audit.rows.length).toBeGreaterThanOrEqual(1)
  })

  it('publishes tariffs with slab validation and SAME_APPROVER when multi-admin', async () => {
    const draftId = (
      await db.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source, fixed_charge_kes, sewerage_percent)
         VALUES ('Domestic', 2, 'DOMESTIC', '2027-03-01', 'GN 2703', 0, 0) RETURNING id`,
      )
    ).rows[0]!.id
    await db.query(
      `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3) VALUES
         ($1, 1, 6, 130), ($1, 2, NULL, 145)`,
      [draftId],
    )
    await db.query(
      `INSERT INTO audit_log (actor_kind, actor_staff_id, action, entity_type, entity_id, new_values)
       VALUES ('STAFF', $1, 'tariff.create', 'tariff', $2, '{"status":"DRAFT"}'::jsonb)`,
      [adminId, draftId],
    )

    const same = await authJson('POST', `/admin/tariffs/${draftId}/publish`, {}, 'ADMIN')
    expect(same.status).toBe(409)
    const sameBody = (await same.json()) as { error: { code: string } }
    expect(sameBody.error.code).toBe('SAME_APPROVER')

    const ok = await authJson('POST', `/admin/tariffs/${draftId}/publish`, {}, 'ADMIN2')
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as { status: string }).status).toBe('PUBLISHED')

    const badDraft = (
      await db.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source)
         VALUES ('Domestic', 3, 'DOMESTIC', '2027-06-01', 'GN 2703') RETURNING id`,
      )
    ).rows[0]!.id
    await db.query(
      `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3) VALUES ($1, 1, 6, 100)`,
      [badDraft],
    )
    const invalid = await authJson('POST', `/admin/tariffs/${badDraft}/publish`, {}, 'ADMIN2')
    expect(invalid.status).toBe(400)
  })

  it('reads and version-updates billing settings with audit', async () => {
    const get = await authGet('/admin/billing-settings')
    expect(get.status).toBe(200)
    const current = (await get.json()) as { due_day: number; late_fee_kes: string }
    expect(current.due_day).toBe(15)

    const put = await authJson('PUT', '/admin/billing-settings', {
      effective_from: '2027-02-01',
      late_fee_kes: '200',
      deposit_kes: '0',
      reconnection_fee_kes: '0',
      vat_enabled: false,
      vat_rate: null,
      due_day: 15,
      proof_days_before_due: 3,
      reminder_days: [12, 15],
      late_fee_day: 16,
      late_fee_block_alert_days: 4,
    })
    expect(put.status).toBe(201)
    expect(((await put.json()) as { late_fee_kes: string }).late_fee_kes).toBe('200')

    const clerkDenied = await authJson(
      'PUT',
      '/admin/billing-settings',
      {
        effective_from: '2027-03-01',
        late_fee_kes: '150',
        deposit_kes: '0',
        reconnection_fee_kes: '0',
        vat_enabled: false,
        vat_rate: null,
        due_day: 15,
        proof_days_before_due: 3,
        reminder_days: [12, 15],
        late_fee_day: 16,
        late_fee_block_alert_days: 4,
      },
      'BILLING_CLERK',
    )
    expect(clerkDenied.status).toBe(403)
  })

  it('lists approvals and supports approve/reject with second-approver rules', async () => {
    const pendingRunId = (
      await db.query<{ id: string }>(
        `INSERT INTO billing_runs (billing_period, status, initiated_by)
         VALUES ('2027-02', 'CALCULATED', $1) RETURNING id`,
        [adminId],
      )
    ).rows[0]!.id

    const inbox = await authGet('/admin/approvals?status=PENDING', 'MANAGER')
    expect(inbox.status).toBe(200)
    const items = ((await inbox.json()) as { items: Array<{ id: string; kind: string }> }).items
    expect(items.some((i) => i.id === pendingRunId && i.kind === 'BILLING_RUN')).toBe(true)

    const sameApprover = await authJson(
      'POST',
      `/admin/approvals/${pendingRunId}/decide`,
      { decision: 'APPROVE' },
      'ADMIN',
    )
    expect(sameApprover.status).toBe(409)

    const approved = await authJson(
      'POST',
      `/admin/approvals/${pendingRunId}/decide`,
      { decision: 'APPROVE' },
      'ADMIN2',
    )
    expect(approved.status).toBe(200)
    expect(((await approved.json()) as { status: string }).status).toBe('APPROVED')

    const draftTariffId = (
      await db.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source)
         VALUES ('Commercial', 1, 'COMMERCIAL', '2027-04-01', 'test') RETURNING id`,
      )
    ).rows[0]!.id
    await db.query(
      `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3) VALUES
         ($1, 1, 10, 200), ($1, 2, NULL, 250)`,
      [draftTariffId],
    )

    const rejected = await authJson(
      'POST',
      `/admin/approvals/${draftTariffId}/decide`,
      { decision: 'REJECT', reason: 'Not needed this quarter' },
      'MANAGER',
    )
    expect(rejected.status).toBe(200)
    expect(((await rejected.json()) as { status: string }).status).toBe('REJECTED')

    const gone = await db.query(`SELECT id FROM tariffs WHERE id = $1`, [draftTariffId])
    expect(gone.rows.length).toBe(0)

    const rejectedList = await authGet('/admin/approvals?status=REJECTED', 'MANAGER')
    const rejectedItems = ((await rejectedList.json()) as { items: Array<{ id: string }> }).items
    expect(rejectedItems.some((i) => i.id === draftTariffId)).toBe(true)
  })

  it('dashboard lists stale receipts >48h and late-fee block state', async () => {
    const paymentId = (
      await db.query<{ id: string }>(
        `INSERT INTO payments (
           account_id, amount_kes, method, transaction_ref, paid_at, status
         ) VALUES (
           $1, 500.00, 'PAYBILL', $2, '2027-01-10T09:00:00+03'::timestamptz, 'CONFIRMED'
         ) RETURNING id`,
        [accountId, `B303RCP-${suffix}`],
      )
    ).rows[0]!.id
    await db.query(
      `INSERT INTO notifications (account_id, kind, channel, status, payment_id, created_at)
       VALUES ($1, 'RECEIPT', 'SMS', 'PENDING', $2, '2027-01-17T10:00:00+03'::timestamptz)`,
      [accountId, paymentId],
    )
    await db.query(
      `INSERT INTO payments (account_id, amount_kes, method, transaction_ref, paid_at, status)
       VALUES (NULL, 100.00, 'PAYBILL', $1, '2027-01-18T09:00:00+03'::timestamptz, 'UNMATCHED')`,
      [`B303UM-${suffix}`],
    )
    await db.query(
      `INSERT INTO late_fee_job_runs (as_of_date, outcome, blocking_gates, fees_applied, run_at)
       VALUES ('2027-01-19'::date, 'SKIPPED', ARRAY['UNDISMISSED_UNMATCHED']::text[], 0,
               '2027-01-19T09:00:00+03'::timestamptz)`,
    )

    const dash = await authGet('/admin/dashboard')
    expect(dash.status).toBe(200)
    const body = (await dash.json()) as {
      stale_receipts: Array<{ payment_id: string; age_hours: number }>
      late_fee_block: {
        blocked: boolean
        gates: string[]
        last_outcome: string | null
        force_run_available: boolean
      }
      undismissed_unmatched: number
    }
    expect(body.stale_receipts.some((r) => r.payment_id === paymentId && r.age_hours >= 48)).toBe(true)
    expect(body.late_fee_block.last_outcome).toBe('SKIPPED')
    expect(body.late_fee_block.force_run_available).toBe(true)
    expect(body.undismissed_unmatched).toBeGreaterThanOrEqual(1)
    expect(body.late_fee_block.blocked).toBe(true)
    expect(body.late_fee_block.gates.length).toBeGreaterThan(0)
  })

  it('data-rights ACCESS export and DELETION anonymise PII without changing ledger sums', async () => {
    const victimId = (
      await db.query<{ id: string }>(
        `INSERT INTO customers (name, phone, email)
         VALUES ('Erase Me', '+254722003303', 'erase@example.com') RETURNING id`,
      )
    ).rows[0]!.id
    const propId = (
      await db.query<{ id: string }>(
        `INSERT INTO properties (address, owner_customer_id)
         VALUES ('Secret Lane 9', $1) RETURNING id`,
        [victimId],
      )
    ).rows[0]!.id
    const acctId = (
      await db.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on)
         VALUES ('H303E', $1, $2, '2026-11-01') RETURNING id`,
        [victimId, propId],
      )
    ).rows[0]!.id

    await db.query('BEGIN')
    try {
      await postLedgerEntry(db, {
        accountId: acctId,
        entryType: 'INVOICE',
        amountKes: wholeShillingsToLedgerMoney('2500'),
        referenceType: 'INVOICE',
        referenceId: randomUUID(),
        postedAt: '2027-01-11T09:00:00+03:00',
        createdBy: adminId,
      })
      await db.query('COMMIT')
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    }

    const sumBefore = await db.query<{ sum: string }>(
      `SELECT coalesce(sum(amount_kes), 0)::text AS sum FROM ledger_entries WHERE account_id = $1`,
      [acctId],
    )

    const access = await authJson('POST', `/admin/customers/${victimId}/data-rights`, {
      kind: 'ACCESS',
      reason: 'Resident requested a copy of their data',
    })
    expect(access.status).toBe(202)
    const accessBody = (await access.json()) as {
      kind: string
      export?: { customer: { name: string }; account_balances: Array<{ balance: string }> }
    }
    expect(accessBody.kind).toBe('ACCESS')
    expect(accessBody.export?.customer.name).toBe('Erase Me')
    expect(accessBody.export?.account_balances[0]?.balance).toBe('2500.00')

    const del = await authJson('POST', `/admin/customers/${victimId}/data-rights`, {
      kind: 'DELETION',
      reason: 'Resident requested erasure under Kenya DPA',
    })
    expect(del.status).toBe(202)

    const customer = await db.query<{ name: string; phone: string; email: string | null; status: string }>(
      `SELECT name, phone, email, status FROM customers WHERE id = $1`,
      [victimId],
    )
    expect(customer.rows[0]!.name).toBe('Anonymised Customer')
    expect(customer.rows[0]!.email).toBeNull()
    expect(customer.rows[0]!.status).toBe('INACTIVE')
    expect(customer.rows[0]!.phone).toMatch(/^\+2541[0-9]{8}$/)

    const prop = await db.query<{ address: string }>(`SELECT address FROM properties WHERE id = $1`, [
      propId,
    ])
    expect(prop.rows[0]!.address).toBe('REDACTED')

    const sumAfter = await db.query<{ sum: string }>(
      `SELECT coalesce(sum(amount_kes), 0)::text AS sum FROM ledger_entries WHERE account_id = $1`,
      [acctId],
    )
    expect(sumAfter.rows[0]!.sum).toBe(sumBefore.rows[0]!.sum)

    const clerkDenied = await authJson(
      'POST',
      `/admin/customers/${customerId}/data-rights`,
      { kind: 'ACCESS', reason: 'Clerk should not run data-rights' },
      'BILLING_CLERK',
    )
    expect(clerkDenied.status).toBe(403)
  })

  it('denies READER and cross-role tokens on admin B3.03 routes', async () => {
    const reader = await authGet('/admin/customers', 'READER')
    expect(reader.status).toBe(403)

    const supportWrite = await authJson(
      'POST',
      '/admin/customers',
      { name: 'Nope', phone: '+254733003303' },
      'SUPPORT',
    )
    expect(supportWrite.status).toBe(403)

    const clerkDecide = await authJson(
      'POST',
      `/admin/approvals/${billingRunId}/decide`,
      { decision: 'APPROVE' },
      'BILLING_CLERK',
    )
    expect(clerkDecide.status).toBe(403)

    const { app, env } = await staffHttp('ADMIN')
    const cross = await app.request(
      'http://127.0.0.1/admin/customers',
      { method: 'GET', headers: { 'cf-access-jwt-assertion': 'not-a-real-token' } },
      env,
    )
    expect(cross.status).toBe(401)
  })
})
