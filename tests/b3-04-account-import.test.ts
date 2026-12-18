/**
 * B3.04 — Account import API: preview / dry-run, confirm, OPENING_BALANCE,
 * 3-decimal readings (D5), atomic rollback, duplicates, idempotency, audit, RBAC.
 * Runs against real Postgres as app_rw when DATABASE_URL is set.
 */
import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AsOfClock } from '../apps/api/src/clock'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import {
  ACCOUNT_IMPORT_TEMPLATE,
  confirmAccountImport,
  openingBalanceReferenceId,
  openingPostedAt,
  openingReadingRoundDate,
  parseAccountImportCsv,
  previewAccountImport,
  rawRowsFromJson,
  uuidFromDigest,
  validateAccountImportRow,
  withAccountImportTransaction,
} from '../apps/api/src/modules/account-import'
import { asSqlClient } from '../apps/api/src/modules/payments/db'
import { runMigrations, type SetName } from '../scripts/migration-runner'

const baseUrl = process.env.DATABASE_URL
const dbRoot = fileURLToPath(new URL('../db', import.meta.url))
const localSets: SetName[] = ['bootstrap', 'migrations', 'grants']
const suffix = `${process.pid}_${Date.now()}`
const T = '2026-11-10'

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
      throw new Error('R2 must not be required for B3.04 account import')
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
    AS_OF: '2026-11-10T09:00:00+03:00',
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

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function csvRow(parts: {
  account: string
  name: string
  phone: string
  email?: string
  address: string
  tariff?: string
  date?: string
  reading: string
  balance: string
  meter: string
  dials?: string
  make?: string
  model?: string
  installed?: string
}): string {
  return [
    parts.account,
    parts.name,
    parts.phone,
    parts.email ?? '',
    parts.address,
    parts.tariff ?? 'DOMESTIC',
    parts.date ?? T,
    parts.reading,
    parts.balance,
    parts.meter,
    parts.dials ?? '5',
    parts.make ?? '',
    parts.model ?? '',
    parts.installed ?? '',
  ].join(',')
}

function buildFiftyAccountCsv(): string {
  const lines = [ACCOUNT_IMPORT_TEMPLATE.trimEnd()]
  for (let i = 1; i <= 50; i += 1) {
    const n = String(i).padStart(2, '0')
    const phone = `+2547${String(100_000_000 + i).slice(1)}`
    // Mix of debit / credit / zero opening balances.
    let balance = '0'
    if (i % 5 === 1) balance = `${(i * 10).toFixed(2)}`
    else if (i % 5 === 2) balance = `-${(i * 5).toFixed(2)}`
    const reading = `${1000 + i}.${String(i * 7).padStart(3, '0').slice(0, 3)}`
    lines.push(
      csvRow({
        account: `IMP-${n}`,
        name: `Synthetic Resident ${n}`,
        phone,
        email: i % 7 === 0 ? `resident${n}@example.invalid` : '',
        address: `House IMP-${n}`,
        tariff: i % 11 === 0 ? 'COMMERCIAL' : 'DOMESTIC',
        reading,
        balance,
        meter: `IMP-MTR-${n}`,
        make: 'SyntheticMeter',
        model: 'SM-100',
        installed: T,
      }),
    )
  }
  return lines.join('\n') + '\n'
}

describe('B3.04 account import helpers (no database)', () => {
  it('parses CSV with aliases and validates Kenyan phones / 3-decimal readings', () => {
    const csv = [
      'account_number,customer_name,phone,address,opening_balance_date,opening_reading_m3,opening_balance_kes,meter_serial,dial_digits',
      'h12,Test Resident A,0700123456,House H12,2026-11-10,1200.5,150.5,test-mtr-0001,5',
    ].join('\n')
    const raw = parseAccountImportCsv(csv)
    expect(raw).toHaveLength(1)
    const row = validateAccountImportRow(raw[0]!)
    expect(row.errors).toEqual([])
    expect(row.accountNumber).toBe('H12')
    expect(row.phone).toBe('+254700123456')
    expect(row.openingReadingM3).toBe('1200.500')
    expect(row.openingBalanceKes).toBe('150.50')
    expect(row.meterSerial).toBe('TEST-MTR-0001')
  })

  it('maps JSON rows and rejects invalid opening balances / readings', () => {
    const raw = rawRowsFromJson([
      {
        account_number: 'J1',
        customer_name: 'JSON Resident',
        phone: '+254711000001',
        address: 'Unit J1',
        opening_balance_date: T,
        opening_reading_m3: '10.123',
        opening_balance_kes: '-25.00',
        meter_serial: 'JSON-MTR-1',
        dial_digits: 5,
      },
    ])
    const ok = validateAccountImportRow(raw[0]!)
    expect(ok.errors).toEqual([])
    expect(ok.openingBalanceKes).toBe('-25.00')

    const bad = validateAccountImportRow({
      ...raw[0]!,
      openingReadingM3: '-1',
      openingBalanceKes: '1.234',
      phone: '123',
    })
    expect(bad.errors.some((e) => e.includes('opening_reading_m3'))).toBe(true)
    expect(bad.errors.some((e) => e.includes('opening_balance_kes'))).toBe(true)
    expect(bad.errors.some((e) => e.includes('phone'))).toBe(true)
  })

  it('assigns opening reading round_date for T outside 22–28', () => {
    expect(openingReadingRoundDate('2026-11-10')).toBe('2026-10-25')
    expect(openingReadingRoundDate('2026-11-25')).toBe('2026-11-25')
    expect(openingPostedAt(T)).toBe('2026-11-10T00:00:00+03:00')
    expect(uuidFromDigest(sha256('x'))).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
  })
})

describe.skipIf(!baseUrl)('B3.04 account import API', () => {
  const database = `swums_b304_${suffix}`
  let app: pg.Client
  let staffId: string
  let clerkId: string
  let supportId: string
  const clock = new AsOfClock('2026-11-10T09:00:00+03:00')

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
  }, 120_000)

  afterAll(async () => {
    await app?.end().catch(() => undefined)
    await dropDatabase(database)
  })

  async function staffHttp(role: 'ADMIN' | 'BILLING_CLERK' | 'SUPPORT') {
    const identity =
      role === 'ADMIN'
        ? { email: 'admin@example.com', id: staffId }
        : role === 'BILLING_CLERK'
          ? { email: 'clerk@example.com', id: clerkId }
          : { email: 'support@example.com', id: supportId }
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

  it('dry-run preview makes zero database writes', async () => {
    const sql = asSqlClient(app)
    const before = await app.query<{ n: string }>(`SELECT count(*)::text AS n FROM accounts`)
    const csv = `${ACCOUNT_IMPORT_TEMPLATE}${csvRow({
      account: 'DRY-01',
      name: 'Dry Run Resident',
      phone: '+254700000101',
      address: 'House DRY-01',
      reading: '111.111',
      balance: '50.00',
      meter: 'DRY-MTR-01',
    })}\n`
    const preview = await previewAccountImport(sql, {
      csv,
      actorEmail: 'admin@example.com',
      now: clock.now(),
    })
    expect(preview.error_count).toBe(0)
    expect(preview.valid_count).toBe(1)
    expect(preview.content_sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(preview.import_id).toBe(uuidFromDigest(preview.content_sha256))
    expect(preview.totals.net_opening_balance_kes).toBe('50.00')
    const after = await app.query<{ n: string }>(`SELECT count(*)::text AS n FROM accounts`)
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n)
    const ledger = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM ledger_entries WHERE entry_type = 'OPENING_BALANCE'`,
    )
    expect(ledger.rows[0]!.n).toBe('0')
  })

  it('imports a 50-account synthetic batch with mixed opening balances and 3-decimal readings', async () => {
    const sql = asSqlClient(app)
    const csv = buildFiftyAccountCsv()
    const preview = await previewAccountImport(sql, {
      csv,
      actorEmail: 'admin@example.com',
      now: clock.now(),
    })
    expect(preview.error_count).toBe(0)
    expect(preview.valid_count).toBe(50)

    const result = await withAccountImportTransaction(sql, () =>
      confirmAccountImport(sql, {
        importId: preview.import_id,
        csv,
        contentSha256: preview.content_sha256,
        actorEmail: 'admin@example.com',
        now: clock.now(),
      }),
    )
    expect(result.imported).toBe(50)
    expect(result.content_sha256).toBe(preview.content_sha256)

    const accounts = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM accounts WHERE account_number LIKE 'IMP-%'`,
    )
    expect(accounts.rows[0]!.n).toBe('50')

    const meters = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM meters WHERE serial_number LIKE 'IMP-MTR-%'`,
    )
    expect(meters.rows[0]!.n).toBe('50')

    const readings = await app.query<{ n: string; sample: string }>(
      `SELECT count(*)::text AS n,
              (SELECT reading_value::text FROM meter_readings
                WHERE source = 'IMPORT' AND status = 'APPROVED'
                ORDER BY reading_value LIMIT 1) AS sample
         FROM meter_readings WHERE source = 'IMPORT' AND status = 'APPROVED'`,
    )
    expect(readings.rows[0]!.n).toBe('50')
    expect(readings.rows[0]!.sample).toMatch(/^\d+\.\d{3}$/)

    const ledger = await app.query<{ entry_type: string; amount_kes: string; reference_type: string }>(
      `SELECT entry_type, amount_kes::text AS amount_kes, reference_type
         FROM ledger_entries
        WHERE entry_type = 'OPENING_BALANCE'
        ORDER BY amount_kes::numeric`,
    )
    // Non-zero balances only: i%5===1 debit, i%5===2 credit → 10 + 10 = 20
    expect(ledger.rows.length).toBe(20)
    expect(ledger.rows.every((r) => r.reference_type === 'ACCOUNT_IMPORT')).toBe(true)
    expect(ledger.rows.some((r) => Number(r.amount_kes) > 0)).toBe(true)
    expect(ledger.rows.some((r) => Number(r.amount_kes) < 0)).toBe(true)

    const zeroAccount = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n
         FROM accounts a
         LEFT JOIN ledger_entries le
           ON le.account_id = a.id AND le.entry_type = 'OPENING_BALANCE'
        WHERE a.account_number = 'IMP-03' AND le.id IS NULL`,
    )
    expect(zeroAccount.rows[0]!.n).toBe('1')

    const audit = await app.query<{ action: string; new_values: Record<string, unknown> }>(
      `SELECT action, new_values FROM audit_log
        WHERE action = 'account_import.commit' AND entity_id = $1`,
      [preview.import_id],
    )
    expect(audit.rows).toHaveLength(1)
    expect(audit.rows[0]!.new_values.account_count).toBe(50)
    expect(audit.rows[0]!.new_values.content_sha256).toBe(preview.content_sha256)
  })

  it('rolls back the whole batch when any row is invalid', async () => {
    const sql = asSqlClient(app)
    const good = csvRow({
      account: 'RB-01',
      name: 'Rollback Good',
      phone: '+254700000201',
      address: 'House RB-01',
      reading: '200.000',
      balance: '10.00',
      meter: 'RB-MTR-01',
    })
    const bad = csvRow({
      account: 'RB-02',
      name: 'Rollback Bad',
      phone: 'not-a-phone',
      address: 'House RB-02',
      reading: '200.000',
      balance: '10.00',
      meter: 'RB-MTR-02',
    })
    const csv = `${ACCOUNT_IMPORT_TEMPLATE}${good}\n${bad}\n`
    const preview = await previewAccountImport(sql, {
      csv,
      actorEmail: 'admin@example.com',
      now: clock.now(),
    })
    expect(preview.error_count).toBeGreaterThan(0)

    await expect(
      withAccountImportTransaction(sql, () =>
        confirmAccountImport(sql, {
          importId: preview.import_id,
          csv,
          actorEmail: 'admin@example.com',
          now: clock.now(),
        }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })

    const leftover = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM accounts WHERE account_number IN ('RB-01', 'RB-02')`,
    )
    expect(leftover.rows[0]!.n).toBe('0')
  })

  it('detects in-batch and existing-DB duplicates on preview', async () => {
    const sql = asSqlClient(app)
    const dupBatch = `${ACCOUNT_IMPORT_TEMPLATE}${csvRow({
      account: 'DUP-01',
      name: 'Dup A',
      phone: '+254700000301',
      address: 'A',
      reading: '1.000',
      balance: '0',
      meter: 'DUP-MTR-A',
    })}\n${csvRow({
      account: 'DUP-01',
      name: 'Dup B',
      phone: '+254700000302',
      address: 'B',
      reading: '2.000',
      balance: '0',
      meter: 'DUP-MTR-B',
    })}\n`
    const previewDup = await previewAccountImport(sql, {
      csv: dupBatch,
      actorEmail: 'admin@example.com',
      now: clock.now(),
    })
    expect(previewDup.error_count).toBeGreaterThan(0)
    expect(previewDup.rows.some((r) => r.errors.some((e) => e.includes('duplicate account_number')))).toBe(
      true,
    )

    const existingPreview = await previewAccountImport(sql, {
      csv: `${ACCOUNT_IMPORT_TEMPLATE}${csvRow({
        account: 'IMP-01',
        name: 'Already There',
        phone: '+254700000303',
        address: 'X',
        reading: '1.000',
        balance: '0',
        meter: 'NEW-MTR-X',
      })}\n`,
      actorEmail: 'admin@example.com',
      now: clock.now(),
    })
    expect(existingPreview.error_count).toBeGreaterThan(0)
    expect(
      existingPreview.rows.some((r) => r.errors.some((e) => e.includes('account_number already exists'))),
    ).toBe(true)
  })

  it('is idempotent on Idempotency-Key and never double-posts OPENING_BALANCE', async () => {
    const sql = asSqlClient(app)
    const csv = `${ACCOUNT_IMPORT_TEMPLATE}${csvRow({
      account: 'IDEM-01',
      name: 'Idempotent Resident',
      phone: '+254700000401',
      address: 'House IDEM-01',
      reading: '333.333',
      balance: '77.00',
      meter: 'IDEM-MTR-01',
    })}\n`
    const preview = await previewAccountImport(sql, {
      csv,
      actorEmail: 'admin@example.com',
      now: clock.now(),
    })
    const key = randomUUID()
    const first = await withAccountImportTransaction(sql, () =>
      confirmAccountImport(sql, {
        importId: preview.import_id,
        csv,
        contentSha256: preview.content_sha256,
        idempotencyKey: key,
        actorEmail: 'admin@example.com',
        now: clock.now(),
      }),
    )
    const second = await withAccountImportTransaction(sql, () =>
      confirmAccountImport(sql, {
        importId: preview.import_id,
        csv,
        contentSha256: preview.content_sha256,
        idempotencyKey: key,
        actorEmail: 'admin@example.com',
        now: clock.now(),
      }),
    )
    expect(second).toEqual(first)

    const ledger = await app.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM ledger_entries
        WHERE entry_type = 'OPENING_BALANCE'
          AND reference_id = $1`,
      [openingBalanceReferenceId('IDEM-01')],
    )
    expect(ledger.rows[0]!.n).toBe('1')
  })

  it('HTTP: template, preview, confirm, and RBAC', async () => {
    const { app: hono, accessToken, env } = await staffHttp('ADMIN')
    const template = await hono.request(
      'http://127.0.0.1/admin/imports/accounts/template',
      {
        method: 'GET',
        headers: { 'cf-access-jwt-assertion': accessToken },
      },
      env,
    )
    expect(template.status).toBe(200)
    const templateText = await template.text()
    expect(templateText).toContain('account_number')
    expect(templateText).toContain('opening_reading_m3')

    const one = `${ACCOUNT_IMPORT_TEMPLATE}${csvRow({
      account: 'HTTP-01',
      name: 'Http Resident',
      phone: '+254700000501',
      address: 'House HTTP-01',
      reading: '12.345',
      balance: '-15.50',
      meter: 'HTTP-MTR-01',
    })}\n`
    const previewRes = await hono.request(
      'http://127.0.0.1/admin/imports/accounts/preview',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-access-jwt-assertion': accessToken,
        },
        body: JSON.stringify({ csv: one }),
      },
      env,
    )
    expect(previewRes.status).toBe(200)
    const previewBody = (await previewRes.json()) as {
      import_id: string
      content_sha256: string
      error_count: number
      totals: { net_opening_balance_kes: string }
    }
    expect(previewBody.error_count).toBe(0)
    expect(previewBody.totals.net_opening_balance_kes).toBe('-15.50')

    const confirmRes = await hono.request(
      'http://127.0.0.1/admin/imports/accounts/confirm',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-access-jwt-assertion': accessToken,
          'idempotency-key': randomUUID(),
        },
        body: JSON.stringify({
          import_id: previewBody.import_id,
          csv: one,
          content_sha256: previewBody.content_sha256,
        }),
      },
      env,
    )
    expect(confirmRes.status).toBe(201)
    const confirmBody = (await confirmRes.json()) as { imported: number }
    expect(confirmBody.imported).toBe(1)

    const credit = await app.query<{ amount_kes: string; posted_at: string }>(
      `SELECT amount_kes::text AS amount_kes, posted_at::text AS posted_at
         FROM ledger_entries
        WHERE reference_id = $1 AND entry_type = 'OPENING_BALANCE'`,
      [openingBalanceReferenceId('HTTP-01')],
    )
    expect(credit.rows[0]!.amount_kes).toBe('-15.50')

    const { app: clerkApp, accessToken: clerkToken, env: clerkEnv } = await staffHttp('BILLING_CLERK')
    const forbidden = await clerkApp.request(
      'http://127.0.0.1/admin/imports/accounts/preview',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-access-jwt-assertion': clerkToken,
        },
        body: JSON.stringify({ csv: one }),
      },
      clerkEnv,
    )
    expect(forbidden.status).toBe(403)

    const { app: supportApp, accessToken: supportToken, env: supportEnv } = await staffHttp('SUPPORT')
    const supportForbidden = await supportApp.request(
      'http://127.0.0.1/admin/imports/accounts/template',
      {
        method: 'GET',
        headers: { 'cf-access-jwt-assertion': supportToken },
      },
      supportEnv,
    )
    expect(supportForbidden.status).toBe(403)
  })

  it('accepts structured JSON rows on preview and confirm', async () => {
    const { app: hono, accessToken, env } = await staffHttp('ADMIN')
    const rows = [
      {
        account_number: 'JSON-01',
        customer_name: 'Json Batch Resident',
        phone: '0711000502',
        address: 'House JSON-01',
        tariff_category: 'DOMESTIC' as const,
        opening_balance_date: T,
        opening_reading_m3: '99.999',
        opening_balance_kes: '0',
        meter_serial: 'JSON-MTR-01',
        dial_digits: 5,
      },
    ]
    const previewRes = await hono.request(
      'http://127.0.0.1/admin/imports/accounts/preview',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-access-jwt-assertion': accessToken,
        },
        body: JSON.stringify({ rows }),
      },
      env,
    )
    expect(previewRes.status).toBe(200)
    const previewBody = (await previewRes.json()) as {
      import_id: string
      content_sha256: string
      rows: Array<{ normalized?: Record<string, string | null> }>
    }
    expect(previewBody.rows[0]?.normalized?.phone).toBe('+254711000502')
    expect(previewBody.rows[0]?.normalized?.opening_reading_m3).toBe('99.999')

    const confirmRes = await hono.request(
      'http://127.0.0.1/admin/imports/accounts/confirm',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-access-jwt-assertion': accessToken,
        },
        body: JSON.stringify({
          import_id: previewBody.import_id,
          rows,
          content_sha256: previewBody.content_sha256,
        }),
      },
      env,
    )
    expect(confirmRes.status).toBe(201)
  })
})
