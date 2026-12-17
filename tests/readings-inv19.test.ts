/**
 * B2.01 / INV-19 — Readings API: Idempotency-Key upsert, NUMERIC(12,3) dials (D5),
 * PENDING / DUPLICATE / SUPERSEDED / REREAD_REQUESTED, rollover/negative/anomaly flags,
 * R2 photo presign stub, PERIOD_LOCKED, and readings:review RBAC.
 * Runs against real Postgres as app_rw when DATABASE_URL is set.
 */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import {
  recomputeConsumption,
  normalizeVolumeM3,
  parseVolumeM3,
  createStubPhotoPresigner,
} from '../apps/api/src/modules/readings'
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
      throw new Error('R2 binding must not be required for B2.01 photo stub')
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

describe('INV-19 reading dials and rollover (pure)', () => {
  it('preserves 3-decimal NUMERIC(12,3) values (D5)', () => {
    expect(normalizeVolumeM3('1250.125')).toBe('1250.125')
    expect(parseVolumeM3('1.001')).toBe(1001n)
    expect(() => parseVolumeM3('1.0001')).toThrow(/at most 3 places/)
  })

  it('computes rollover as (10^dial_digits − previous) + current', () => {
    // 5-digit dials: previous 99990, current 10 → (100000 − 99990) + 10 = 20
    const result = recomputeConsumption({
      readingValue: '10.000',
      previousValue: '99990.000',
      dialDigits: 5,
      fieldException: 'NONE',
    })
    expect(result.exceptionCode).toBe('ROLLOVER_SUSPECTED')
    expect(result.consumptionM3).toBe('20.000')
  })

  it('flags NEGATIVE when current is below previous without a near-top wrap', () => {
    const result = recomputeConsumption({
      readingValue: '10.000',
      previousValue: '50.000',
      dialDigits: 5,
      fieldException: 'NONE',
    })
    expect(result.exceptionCode).toBe('NEGATIVE')
    expect(result.consumptionM3).toBeNull()
  })

  it('flags HIGH_CONSUMPTION above the 500 m³ threshold', () => {
    const result = recomputeConsumption({
      readingValue: '600.000',
      previousValue: '50.000',
      dialDigits: 5,
      fieldException: 'NONE',
    })
    expect(result.exceptionCode).toBe('HIGH_CONSUMPTION')
    expect(result.consumptionM3).toBe('550.000')
  })

  it('creates a stub photo URL with no secrets', async () => {
    const grant = await createStubPhotoPresigner().createUpload({
      readingId: '50000000-0000-4000-8000-000000000001',
      contentType: 'image/jpeg',
      sizeBytes: 1000,
      roundDate: '2026-12-25',
      now: new Date('2026-12-25T15:00:00Z'),
    })
    expect(grant.uploadUrl).toContain('uploads.example.com')
    expect(grant.photoRef).toContain('photos/2026-12-25/')
    expect(grant.maxBytes).toBe(512_000)
  })
})

describe.skipIf(!baseUrl)('INV-19 readings API (Postgres app_rw)', () => {
  const database = `swums_b201_readings_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let staffId: string
  let clerkId: string
  let supportId: string
  let readerId: string
  let customerId: string
  let propertyId: string
  let meterId: string
  let accountId: string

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
    readerId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('reader@example.com', 'READER') RETURNING id",
      )
    ).rows[0]!.id

    customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic Reader Resident', '+254700000219') RETURNING id",
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        `INSERT INTO properties (address, latitude, longitude, owner_customer_id)
         VALUES ('House H19', -1.360000, 36.930000, $1) RETURNING id`,
        [customerId],
      )
    ).rows[0]!.id
    accountId = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (
           customer_id, property_id, account_number, tariff_category, status, opened_on, opening_balance_date
         ) VALUES (
           $1, $2, 'H19', 'DOMESTIC', 'ACTIVE', '2026-01-01', '2026-01-01'
         ) RETURNING id`,
        [customerId, propertyId],
      )
    ).rows[0]!.id
    meterId = (
      await app.query<{ id: string }>(
        `INSERT INTO meters (
           serial_number, property_id, dial_digits, initial_reading_m3, status
         ) VALUES (
           'SYN-MTR-B201', $1, 5, 1000.000, 'INSTALLED'
         ) RETURNING id`,
        [propertyId],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO meter_assignments (account_id, meter_id, from_date)
       VALUES ($1, $2, '2026-01-01')`,
      [accountId, meterId],
    )
    // Approved previous reading for consumption math.
    await app.query(
      `INSERT INTO meter_readings (
         meter_id, reading_value, reading_date, round_date, status, source, exception_code, consumption_m3
       ) VALUES (
         $1, 1200.000, '2026-11-25', '2026-11-25', 'APPROVED', 'ADMIN_ENTRY', 'NONE', NULL
       )`,
      [meterId],
    )
  }, 120_000)

  afterAll(async () => {
    await app?.end().catch(() => undefined)
    await admin?.end().catch(() => undefined)
    await dropDatabase(database)
  })

  async function staffHttp(role: 'ADMIN' | 'BILLING_CLERK' | 'SUPPORT' | 'READER') {
    const emailByRole = {
      ADMIN: { email: 'admin@example.com', id: staffId },
      BILLING_CLERK: { email: 'clerk@example.com', id: clerkId },
      SUPPORT: { email: 'support@example.com', id: supportId },
      READER: { email: 'reader@example.com', id: readerId },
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

  it('INV-19: Idempotency-Key / client_reading_id returns the original reading without duplicates', async () => {
    const { app: hono, accessToken, env } = await staffHttp('READER')
    const clientReadingId = randomUUID()
    const body = {
      client_reading_id: clientReadingId,
      meter_id: meterId,
      reading_value: '1225.125',
      reading_date: '2026-12-25',
      captured_at_device: '2026-12-25T10:15:00+03:00',
      exception_code: 'NONE',
      gps: { lat: -1.36, lng: 36.93, accuracy_m: 8 },
      device_previous_value: '1200.000',
      has_photo: true,
    }

    const first = await hono.request('http://localhost/read/api/readings', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': clientReadingId,
        'cf-access-jwt-assertion': accessToken,
      },
      body: JSON.stringify(body),
    }, env)
    expect(first.status).toBe(201)
    const firstJson = (await first.json()) as { id: string; reading_value: string; flags: string[] }
    expect(firstJson.reading_value).toBe('1225.125')
    expect(firstJson.flags).toContain('PHOTO_PENDING')

    const second = await hono.request('http://localhost/read/api/readings', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': clientReadingId,
        'cf-access-jwt-assertion': accessToken,
      },
      body: JSON.stringify({ ...body, reading_value: '9999.000' }),
    }, env)
    expect(second.status).toBe(200)
    const secondJson = (await second.json()) as { id: string; reading_value: string }
    expect(secondJson.id).toBe(firstJson.id)
    expect(secondJson.reading_value).toBe('1225.125')

    const count = await app.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM meter_readings WHERE client_reading_id = $1`,
      [clientReadingId],
    )
    expect(count.rows[0]?.count).toBe('1')
  })

  it('INV-19: a second distinct key for the same meter/period is PENDING with DUPLICATE', async () => {
    const { app: hono, accessToken, env } = await staffHttp('READER')
    const key = randomUUID()
    const res = await hono.request('http://localhost/read/api/readings', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': key,
        'cf-access-jwt-assertion': accessToken,
      },
      body: JSON.stringify({
        client_reading_id: key,
        meter_id: meterId,
        reading_value: '1230.000',
        reading_date: '2026-12-26',
        captured_at_device: '2026-12-26T10:15:00+03:00',
        exception_code: 'NONE',
        gps: null,
        device_previous_value: '1200.000',
        has_photo: false,
      }),
    }, env)
    expect(res.status).toBe(201)
    const json = (await res.json()) as { status: string; exception_code: string }
    expect(json.status).toBe('PENDING')
    expect(json.exception_code).toBe('DUPLICATE')
  })

  it('INV-19: approving a newer reading supersedes the earlier peer; reread transitions cleanly', async () => {
    const { app: hono, accessToken, env } = await staffHttp('BILLING_CLERK')
    const listed = await hono.request(
      'http://localhost/admin/readings?round_date=2026-12-25&status=PENDING',
      { headers: { 'cf-access-jwt-assertion': accessToken } },
      env,
    )
    expect(listed.status).toBe(200)
    const page = (await listed.json()) as { items: { id: string; exception_code: string }[] }
    const duplicate = page.items.find((r) => r.exception_code === 'DUPLICATE')
    expect(duplicate).toBeTruthy()

    const approve = await hono.request(`http://localhost/admin/readings/${duplicate!.id}/review`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-access-jwt-assertion': accessToken,
      },
      body: JSON.stringify({ action: 'APPROVE', reason: 'Photo confirms dials' }),
    }, env)
    expect(approve.status).toBe(200)
    const approved = (await approve.json()) as { status: string }
    expect(approved.status).toBe('APPROVED')

    const peers = await app.query<{ status: string }>(
      `SELECT status FROM meter_readings
        WHERE meter_id = $1 AND round_date = '2026-12-25'::date
        ORDER BY received_at_server ASC`,
      [meterId],
    )
    const statuses = peers.rows.map((r) => r.status)
    expect(statuses).toContain('APPROVED')
    expect(statuses).toContain('SUPERSEDED')

    // Seed a fresh pending for reread on a different round.
    const reader = await staffHttp('READER')
    const rereadKey = randomUUID()
    const submit = await reader.app.request('http://localhost/read/api/readings', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': rereadKey,
        'cf-access-jwt-assertion': reader.accessToken,
      },
      body: JSON.stringify({
        client_reading_id: rereadKey,
        meter_id: meterId,
        reading_value: '1300.000',
        reading_date: '2027-01-25',
        captured_at_device: '2027-01-25T10:00:00+03:00',
        exception_code: 'NONE',
        gps: null,
        device_previous_value: null,
        has_photo: false,
      }),
    }, reader.env)
    expect(submit.status).toBe(201)
    const submitted = (await submit.json()) as { id: string }

    const reread = await hono.request(`http://localhost/admin/readings/${submitted.id}/review`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-access-jwt-assertion': accessToken,
      },
      body: JSON.stringify({ action: 'REQUEST_REREAD', reason: 'Blurry photo' }),
    }, env)
    expect(reread.status).toBe(200)
    expect(((await reread.json()) as { status: string }).status).toBe('REREAD_REQUESTED')
  })

  it('INV-19: PERIOD_LOCKED rejects uploads when a billing run is past DRAFT', async () => {
    await app.query(
      `INSERT INTO billing_runs (billing_period, status, initiated_by)
       SELECT '2027-02', 'CALCULATING', $1
       WHERE NOT EXISTS (
         SELECT 1 FROM billing_runs WHERE billing_period = '2027-02' AND status <> 'CANCELLED'
       )`,
      [staffId],
    )
    await app.query(
      `UPDATE billing_runs SET status = 'CALCULATING'
        WHERE billing_period = '2027-02' AND status = 'DRAFT'`,
    )

    const { app: hono, accessToken, env } = await staffHttp('READER')
    const key = randomUUID()
    const res = await hono.request('http://localhost/read/api/readings', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': key,
        'cf-access-jwt-assertion': accessToken,
      },
      body: JSON.stringify({
        client_reading_id: key,
        meter_id: meterId,
        reading_value: '1400.000',
        reading_date: '2027-02-25',
        captured_at_device: '2027-02-25T10:00:00+03:00',
        exception_code: 'NONE',
        gps: null,
        device_previous_value: null,
        has_photo: false,
      }),
    }, env)
    expect(res.status).toBe(409)
    const json = (await res.json()) as { error: { code: string } }
    expect(json.error.code).toBe('PERIOD_LOCKED')
  })

  it('returns an R2 photo presign URL from the injectable stub', async () => {
    const reading = await app.query<{ id: string }>(
      `SELECT id FROM meter_readings WHERE meter_id = $1 AND status = 'REREAD_REQUESTED' LIMIT 1`,
      [meterId],
    )
    const readingId = reading.rows[0]?.id
    expect(readingId).toBeTruthy()

    const { app: hono, accessToken, env } = await staffHttp('READER')
    const res = await hono.request(`http://localhost/read/api/readings/${readingId}/photo-upload`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-access-jwt-assertion': accessToken,
      },
      body: JSON.stringify({ content_type: 'image/jpeg', size_bytes: 200_000 }),
    }, env)
    expect(res.status).toBe(201)
    const json = (await res.json()) as { upload_url: string; photo_ref: string; max_bytes: number }
    expect(json.upload_url).toContain('https://uploads.example.com/')
    expect(json.photo_ref).toContain(readingId!)
    expect(json.max_bytes).toBe(512_000)
  })

  it('enforces readings:review RBAC on admin reading routes', async () => {
    const support = await staffHttp('SUPPORT')
    const denied = await support.app.request('http://localhost/admin/readings', {
      headers: { 'cf-access-jwt-assertion': support.accessToken },
    }, support.env)
    expect(denied.status).toBe(403)

    const clerk = await staffHttp('BILLING_CLERK')
    const ok = await clerk.app.request('http://localhost/admin/readings', {
      headers: { 'cf-access-jwt-assertion': clerk.accessToken },
    }, clerk.env)
    expect(ok.status).toBe(200)

    const reader = await staffHttp('READER')
    const readerDenied = await reader.app.request('http://localhost/admin/readings', {
      headers: { 'cf-access-jwt-assertion': reader.accessToken },
    }, reader.env)
    expect(readerDenied.status).toBe(403)
  })

  it('serves the reader route of INSTALLED meters on ACTIVE accounts', async () => {
    const { app: hono, accessToken, env } = await staffHttp('READER')
    const res = await hono.request('http://localhost/read/api/route', {
      headers: { 'cf-access-jwt-assertion': accessToken },
    }, env)
    expect(res.status).toBe(200)
    const json = (await res.json()) as {
      round_date: string
      stops: { meter_id: string; dial_digits: number; previous_reading: { value: string } | null }[]
    }
    expect(json.round_date.endsWith('-25')).toBe(true)
    expect(json.stops.some((s) => s.meter_id === meterId)).toBe(true)
    const stop = json.stops.find((s) => s.meter_id === meterId)!
    expect(stop.dial_digits).toBe(5)
  })
})
