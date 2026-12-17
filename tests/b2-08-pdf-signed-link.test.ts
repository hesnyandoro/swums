/**
 * B2.08 — Invoice PDF (pdf-lib) + R2 SHA-256, Bill ready SMS with signed link,
 * and /s/{token} HTML / balance / PDF (including expired and tampered states).
 * Runs against real Postgres as app_rw when DATABASE_URL is set.
 */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AsOfClock } from '../apps/api/src/clock'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import {
  generateInvoicePdfBytes,
  persistInvoicePdf,
  processInvoicePdfJob,
  sha256Hex,
  signInvoiceLinkToken,
  verifyInvoiceLinkToken,
} from '../apps/api/src/modules/billing'
import { asSqlClient } from '../apps/api/src/modules/payments/db'
import { runMigrations, type SetName } from '../scripts/migration-runner'

const baseUrl = process.env.DATABASE_URL
const dbRoot = fileURLToPath(new URL('../db', import.meta.url))
const localSets: SetName[] = ['bootstrap', 'migrations', 'grants']
const suffix = `${process.pid}_${Date.now()}`
const TEST_LINK_SECRET = 'test-only-invoice-link-secret-not-real-32b'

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
  body: Uint8Array
  customMetadata?: Record<string, string>
}

function memoryR2(seed: MemoryR2Object[] = []): R2Bucket & { _store: Map<string, MemoryR2Object> } {
  const objects = new Map(seed.map((o) => [o.key, o]))
  const bucket = {
    _store: objects,
    async put(key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob | null, options?: R2PutOptions) {
      let body: Uint8Array
      if (typeof value === 'string') {
        body = new TextEncoder().encode(value)
      } else if (value instanceof ArrayBuffer) {
        body = new Uint8Array(value)
      } else if (ArrayBuffer.isView(value)) {
        body = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      } else if (value === null) {
        body = new Uint8Array()
      } else {
        body = new TextEncoder().encode(String(value))
      }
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
        arrayBuffer: async () => found.body.buffer.slice(found.body.byteOffset, found.body.byteOffset + found.body.byteLength),
        text: async () => new TextDecoder().decode(found.body),
      } as unknown as R2ObjectBody
    },
    async head(key: string) {
      const found = objects.get(key)
      if (!found) return null
      return { key, customMetadata: found.customMetadata } as R2Object
    },
    async list() {
      return { objects: [...objects.values()].map((o) => ({ key: o.key })), truncated: false, delimitedPrefixes: [] } as unknown as R2Objects
    },
    async delete() {
      /* no-op */
    },
  }
  return bucket as unknown as R2Bucket & { _store: Map<string, MemoryR2Object> }
}

describe('B2.08 signed-link crypto (pure)', () => {
  it('signs and verifies a token; rejects tampered and expired tokens', async () => {
    const now = new Date('2027-02-01T09:00:00+03:00')
    const invoiceId = randomUUID()
    const { token, claims } = await signInvoiceLinkToken(TEST_LINK_SECRET, invoiceId, now, 3600)
    expect(claims.invoiceId).toBe(invoiceId)

    const ok = await verifyInvoiceLinkToken(TEST_LINK_SECRET, token, now)
    expect(ok).toEqual({ ok: true, claims })

    const expired = await verifyInvoiceLinkToken(
      TEST_LINK_SECRET,
      token,
      new Date(now.getTime() + 3600_000 + 1),
    )
    expect(expired).toEqual({ ok: false, reason: 'expired' })

    const tampered = `${token.slice(0, -4)}xxxx`
    const bad = await verifyInvoiceLinkToken(TEST_LINK_SECRET, tampered, now)
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(['tampered', 'malformed']).toContain(bad.reason)

    const malformed = await verifyInvoiceLinkToken(TEST_LINK_SECRET, 'not-a-token', now)
    expect(malformed).toEqual({ ok: false, reason: 'malformed' })
  })

  it('generates PDF bytes starting with %PDF-', async () => {
    const bytes = await generateInvoicePdfBytes({
      invoiceNumber: 'INV-TEST-0001',
      billingPeriod: '2027-01',
      accountNumber: 'H12',
      customerName: 'Synthetic Resident',
      meterNumber: 'SYN-MTR-1',
      prevReading: '1000.000',
      currReading: '1005.500',
      usageM3: '5.500',
      totalAmountKes: '720',
      dueDate: '2027-02-15',
      periodStart: '2026-12-25',
      periodEnd: '2027-01-25',
      lines: [
        { lineType: 'WATER', description: 'Water charge', quantity: '5.500', unitRate: '120.00', amountKes: '720.135' },
        { lineType: 'ROUNDING', description: 'Rounding', quantity: null, unitRate: null, amountKes: '-0.135' },
      ],
      paybill: '123456',
    })
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-')
    const hash = await sha256Hex(bytes)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe.skipIf(!baseUrl)('B2.08 PDF + signed link (Postgres app_rw)', () => {
  const database = `swums_b208_pdf_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let adminId: string
  let customerId: string
  let propertyId: string
  let accountId: string
  let meterId: string
  let tariffId: string
  let billingRunId: string
  let invoiceId: string
  let objects: ReturnType<typeof memoryR2>
  const smsSends: unknown[] = []
  const pdfSends: unknown[] = []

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
    customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic Pdf Resident', '+254700000208') RETURNING id",
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address, owner_customer_id) VALUES ('House H208', $1) RETURNING id",
        [customerId],
      )
    ).rows[0]!.id
    accountId = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (
           customer_id, property_id, account_number, tariff_category, status, opened_on, opening_balance_date
         ) VALUES ($1, $2, 'H208', 'DOMESTIC', 'ACTIVE', '2026-10-10', '2026-10-10')
         RETURNING id`,
        [customerId, propertyId],
      )
    ).rows[0]!.id
    meterId = (
      await app.query<{ id: string }>(
        `INSERT INTO meters (serial_number, property_id, dial_digits, initial_reading_m3, status)
         VALUES ('SYN-MTR-B208', $1, 5, 1000.000, 'INSTALLED') RETURNING id`,
        [propertyId],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO meter_assignments (account_id, meter_id, from_date) VALUES ($1, $2, '2026-10-10')`,
      [accountId, meterId],
    )
    tariffId = (
      await app.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source, fixed_charge_kes)
         VALUES ('Domestic', 1, 'DOMESTIC', '2024-03-08', 'GN 2703', 0) RETURNING id`,
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3) VALUES
         ($1, 1, 6, 120), ($1, 2, NULL, 120)`,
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

    const prevReadingId = (
      await app.query<{ id: string }>(
        `INSERT INTO meter_readings (
           meter_id, reading_value, reading_date, round_date, consumption_m3,
           status, source, exception_code
         ) VALUES (
           $1, 1000.000, '2026-11-25', '2026-11-25', NULL,
           'APPROVED', 'ADMIN_ENTRY', 'NONE'
         ) RETURNING id`,
        [meterId],
      )
    ).rows[0]!.id
    const currReadingId = (
      await app.query<{ id: string }>(
        `INSERT INTO meter_readings (
           meter_id, reading_value, reading_date, round_date, consumption_m3,
           status, source, exception_code
         ) VALUES (
           $1, 1005.500, '2026-12-25', '2026-12-25', 5.500,
           'APPROVED', 'ADMIN_ENTRY', 'NONE'
         ) RETURNING id`,
        [meterId],
      )
    ).rows[0]!.id

    billingRunId = (
      await app.query<{ id: string }>(
        `INSERT INTO billing_runs (billing_period, status, initiated_by, posted_at)
         VALUES ('2026-12', 'POSTED', $1, '2027-01-01T09:00:00+03') RETURNING id`,
        [adminId],
      )
    ).rows[0]!.id

    invoiceId = (
      await app.query<{ id: string }>(
        `INSERT INTO invoices (
           invoice_number, account_id, billing_run_id, billing_period, period_start, period_end,
           tariff_id, prev_reading_id, curr_reading_id, usage_m3, total_amount_kes,
           due_date, proof_cutoff_date, status
         ) VALUES (
           'INV-B208-0001', $1, $2, '2026-12', '2026-11-25', '2026-12-25',
           $3, $4, $5, 5.500, 720,
           '2027-01-15', '2027-01-12', 'DRAFT'
         ) RETURNING id`,
        [accountId, billingRunId, tariffId, prevReadingId, currReadingId],
      )
    ).rows[0]!.id

    await app.query(
      `INSERT INTO invoice_lines (invoice_id, line_type, description, quantity, unit_rate, amount_kes)
       VALUES ($1, 'WATER', 'Water charge', 5.500, 120, 720.135),
              ($1, 'ROUNDING', 'Half-up', NULL, NULL, -0.135)`,
      [invoiceId],
    )
    await app.query(
      `UPDATE invoices SET status = 'POSTED', posted_at = '2027-01-01T09:00:00+03' WHERE id = $1`,
      [invoiceId],
    )
    await app.query(
      `INSERT INTO notifications (account_id, period, kind, channel, status)
       VALUES ($1, '2026-12', 'BILL', 'SMS', 'PENDING')`,
      [accountId],
    )
  }, 120_000)

  afterAll(async () => {
    await app?.end().catch(() => undefined)
    await admin?.end().catch(() => undefined)
    await dropDatabase(database)
  })

  function testEnv(): Env {
    return {
      HYPERDRIVE: hyperdriveFor(database),
      HYPERDRIVE_CACHED: hyperdriveFor(database),
      OBJECTS: objects,
      ASSETS: { fetch: async () => new Response(null, { status: 404 }) } as unknown as Env['ASSETS'],
      MPESA_INBOX: { send: vi.fn() } as unknown as Env['MPESA_INBOX'],
      SMS_OUTBOX: {
        send: async (msg: unknown) => {
          smsSends.push(msg)
        },
      } as unknown as Env['SMS_OUTBOX'],
      PDF_OUTBOX: {
        send: async (msg: unknown) => {
          pdfSends.push(msg)
        },
      } as unknown as Env['PDF_OUTBOX'],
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
      INVOICE_LINK_SECRET: TEST_LINK_SECRET,
      PUBLIC_BASE_URL: 'https://swums.test',
      MPESA_PAYBILL: '123456',
      ALLOW_AS_OF_CLOCK: 'true',
      AS_OF: '2027-01-01T09:00:00+03:00',
    }
  }

  it('persists PDF to R2 with matching SHA-256 and is idempotent on replay', async () => {
    const sql = asSqlClient(app)
    const first = await persistInvoicePdf(sql, objects, invoiceId, { paybill: '123456' })
    expect(first).not.toBeNull()
    if (!first || first.status !== 'created') throw new Error('expected created PDF')
    expect(first.r2Key).toBe('invoices/2026-12/INV-B208-0001.pdf')
    expect(new TextDecoder().decode(first.bytes.slice(0, 5))).toBe('%PDF-')
    expect(await sha256Hex(first.bytes)).toBe(first.sha256)

    const row = await app.query<{ pdf_r2_key: string; pdf_sha256: string }>(
      `SELECT pdf_r2_key, pdf_sha256 FROM invoices WHERE id = $1`,
      [invoiceId],
    )
    expect(row.rows[0]?.pdf_r2_key).toBe(first.r2Key)
    expect(row.rows[0]?.pdf_sha256).toBe(first.sha256)
    expect(objects._store.has(first.r2Key)).toBe(true)

    const second = await persistInvoicePdf(sql, objects, invoiceId, { paybill: '123456' })
    expect(second).not.toBeNull()
    expect(second!.status).toBe('already_present')
    expect(second!.sha256).toBe(first.sha256)
  })

  it('Bill ready SMS outbox includes the signed-link URL and never duplicates on retry', async () => {
    smsSends.length = 0
    const sql = asSqlClient(app)
    const clock = new AsOfClock('2027-01-01T09:00:00+03:00')
    const env = testEnv()

    const first = await processInvoicePdfJob(sql, {
      invoiceId,
      objects,
      clock,
      linkSecret: TEST_LINK_SECRET,
      publicBaseUrl: 'https://swums.test',
      paybill: '123456',
      smsQueue: env.SMS_OUTBOX,
    })
    expect(first.status).toBe('processed')

    const bill = await app.query<{ id: string; body: string | null; status: string }>(
      `SELECT id, body, status FROM notifications
        WHERE account_id = $1 AND period = '2026-12' AND kind = 'BILL' AND channel = 'SMS'`,
      [accountId],
    )
    expect(bill.rows).toHaveLength(1)
    expect(bill.rows[0]?.body).toContain('https://swums.test/s/')
    expect(bill.rows[0]?.status).toBe('PENDING')
    expect(smsSends).toHaveLength(1)

    await processInvoicePdfJob(sql, {
      invoiceId,
      objects,
      clock,
      linkSecret: TEST_LINK_SECRET,
      publicBaseUrl: 'https://swums.test',
      paybill: '123456',
      smsQueue: env.SMS_OUTBOX,
    })
    const again = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM notifications
        WHERE account_id = $1 AND period = '2026-12' AND kind = 'BILL' AND channel = 'SMS'`,
      [accountId],
    )
    expect(again.rows[0]?.count).toBe('1')
    // Second enqueue is allowed (wake-up); consumer skips SENT. Body still one link.
    expect(bill.rows[0]?.body).toMatch(/View\/pay: https:\/\/swums\.test\/s\//)
  })

  it('valid signed link returns 200 HTML and PDF matching SHA-256; expired/tampered leak nothing', async () => {
    const env = testEnv()
    const bundle = await createTestAuthBundle()
    const hono = createApp({ services: bundle.services, env })
    const clock = new AsOfClock('2027-01-01T09:00:00+03:00')
    const { token } = await signInvoiceLinkToken(TEST_LINK_SECRET, invoiceId, clock.now())

    const page = await hono.request(`https://swums.test/s/${token}`, {}, env)
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('Syokimau Estate')
    expect(html).toContain('H208')
    expect(html).toContain('INV-B208-0001')
    expect(html).toContain('KSh 720')
    expect(html).toContain('123456')
    expect(html).not.toContain('stack')

    const sha = (
      await app.query<{ pdf_sha256: string }>(`SELECT pdf_sha256 FROM invoices WHERE id = $1`, [invoiceId])
    ).rows[0]!.pdf_sha256
    const pdf = await hono.request(`https://swums.test/s/${token}/pdf`, {}, env)
    expect(pdf.status).toBe(200)
    expect(pdf.headers.get('content-type')).toBe('application/pdf')
    expect(pdf.headers.get('etag')).toBe(`"${sha}"`)
    const pdfBytes = new Uint8Array(await pdf.arrayBuffer())
    expect(new TextDecoder().decode(pdfBytes.slice(0, 5))).toBe('%PDF-')
    expect(await sha256Hex(pdfBytes)).toBe(sha)

    const balance = await hono.request(`https://swums.test/s/${token}/balance`, {}, env)
    expect(balance.status).toBe(200)
    const balanceBody = (await balance.json()) as { account_number: string; invoice_number: string }
    expect(balanceBody.account_number).toBe('H208')
    expect(balanceBody.invoice_number).toBe('INV-B208-0001')

    // Expired via AsOfClock past expiry (default 30 days).
    const expiredEnv: Env = {
      ...env,
      AS_OF: '2027-03-15T09:00:00+03:00',
    }
    const expiredApp = createApp({ services: bundle.services, env: expiredEnv })
    const expiredPage = await expiredApp.request(`https://swums.test/s/${token}`, {}, expiredEnv)
    expect(expiredPage.status).toBe(410)
    const expiredHtml = await expiredPage.text()
    expect(expiredHtml).toContain('expired')
    expect(expiredHtml).not.toContain('H208')
    expect(expiredHtml).not.toContain('INV-B208-0001')
    expect(expiredHtml).not.toContain('720')

    const tampered = await hono.request(`https://swums.test/s/${token.slice(0, -6)}abcdef`, {}, env)
    expect([400, 404]).toContain(tampered.status)
    const tamperedHtml = await tampered.text()
    expect(tamperedHtml).not.toContain('H208')
    expect(tamperedHtml).not.toContain('INV-B208-0001')

    const malformed = await hono.request(
      'https://swums.test/s/not-a-valid-signed-link-token',
      {},
      env,
    )
    expect([400, 404]).toContain(malformed.status)
    const malformedBody = await malformed.text()
    expect(malformedBody).not.toContain('H208')
    expect(malformedBody).not.toContain('INV-B208-0001')
  })

  it('POST /admin/billing-runs/{id}/dispatch enqueues PDF jobs and marks DISPATCHED', async () => {
    pdfSends.length = 0
    const env = testEnv()
    const bundle = await createTestAuthBundle()
    bundle.staffUsers.set({
      id: adminId,
      email: 'admin@example.com',
      role: 'ADMIN',
      active: true,
    })
    const accessToken = await bundle.accessAuth.mintToken({ email: 'admin@example.com' })
    const hono = createApp({ services: bundle.services, env })
    const response = await hono.request(
      `https://swums.test/admin/billing-runs/${billingRunId}/dispatch`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-access-jwt-assertion': accessToken,
        },
      },
      env,
    )
    expect(response.status).toBe(202)
    const body = (await response.json()) as { status: string }
    expect(body.status).toBe('DISPATCHED')
    expect(pdfSends.length).toBeGreaterThanOrEqual(1)
    const msg = pdfSends[0] as { kind: string; invoiceId: string }
    expect(msg.kind).toBe('invoice_pdf')
    expect(msg.invoiceId).toBe(invoiceId)
  })
})
