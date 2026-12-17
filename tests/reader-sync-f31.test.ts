/**
 * F3.1: /read sync client against the real Hono readings API (INV-19, D5).
 * Idempotent retry, 3-decimal dials, NO_ACCESS null, DUPLICATE conflict,
 * PERIOD_LOCKED rejection, and an expired Access session that leaves the outbox.
 * Skips without DATABASE_URL, same as the other Postgres suites.
 */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import { normalizeVolumeM3 } from '../apps/api/src/modules/readings'
import { createHcSyncTransport } from '../apps/web/src/read/live'
import { memoryOutboxStore, newQueuedReading, type OutboxStore, type ReadingDraft } from '../apps/web/src/read/outbox'
import { cacheReaderRoute, syncOutbox } from '../apps/web/src/read/sync'
import { runMigrations, type SetName } from '../scripts/migration-runner'

const baseUrl = process.env.DATABASE_URL
const dbRoot = fileURLToPath(new URL('../db', import.meta.url))
const localSets: SetName[] = ['bootstrap', 'migrations', 'grants']
const suffix = `${process.pid}_${Date.now()}`
const API = 'http://127.0.0.1:8787'
const NOW = '2026-12-25T10:15:00+03:00'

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

function hyperdriveFor(database: string): Hyperdrive {
  return { connectionString: urlFor(database, 'app_rw') } as unknown as Hyperdrive
}

function testEnv(database: string): Env {
  return {
    HYPERDRIVE: hyperdriveFor(database),
    HYPERDRIVE_CACHED: hyperdriveFor(database),
    OBJECTS: new Proxy({} as R2Bucket, {
      get() {
        throw new Error('R2 binding must not be required for the photo stub')
      },
    }),
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) } as unknown as Env['ASSETS'],
    MPESA_INBOX: { send: async () => {} } as unknown as Env['MPESA_INBOX'],
    SMS_OUTBOX: { send: async () => {} } as unknown as Env['SMS_OUTBOX'],
    PDF_OUTBOX: { send: async () => {} } as unknown as Env['PDF_OUTBOX'],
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

describe.skipIf(!baseUrl)('F3.1 reader sync against the readings API', () => {
  const database = `swums_f31_reader_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let meterId = ''
  let env: Env
  let accessToken = ''
  let hono: ReturnType<typeof createApp>
  const puts: string[] = []

  beforeAll(async () => {
    const owner = new pg.Client({ connectionString: baseUrl })
    await owner.connect()
    try {
      await owner.query(`CREATE DATABASE ${database}`)
    } finally {
      await owner.end()
    }
    await runMigrations({
      root: dbRoot,
      sets: localSets,
      adminUrl: urlFor(database),
      migratorUrl: urlFor(database, 'migrator'),
    })
    admin = await connect(database)
    app = await connect(database, 'app_rw')

    const staffId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('admin.f31@example.com', 'ADMIN') RETURNING id",
      )
    ).rows[0]!.id
    const readerId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('reader.f31@example.com', 'READER') RETURNING id",
      )
    ).rows[0]!.id
    const customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic F31 Resident', '+254700000231') RETURNING id",
      )
    ).rows[0]!.id
    const propertyId = (
      await app.query<{ id: string }>(
        `INSERT INTO properties (address, latitude, longitude, owner_customer_id)
         VALUES ('House H31', -1.360000, 36.930000, $1) RETURNING id`,
        [customerId],
      )
    ).rows[0]!.id
    const accountId = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (
           customer_id, property_id, account_number, tariff_category, status, opened_on, opening_balance_date
         ) VALUES (
           $1, $2, 'H31', 'DOMESTIC', 'ACTIVE', '2026-01-01', '2026-01-01'
         ) RETURNING id`,
        [customerId, propertyId],
      )
    ).rows[0]!.id
    meterId = (
      await app.query<{ id: string }>(
        `INSERT INTO meters (
           serial_number, property_id, dial_digits, initial_reading_m3, status
         ) VALUES (
           'SYN-MTR-F31', $1, 5, 1000.000, 'INSTALLED'
         ) RETURNING id`,
        [propertyId],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO meter_assignments (account_id, meter_id, from_date) VALUES ($1, $2, '2026-01-01')`,
      [accountId, meterId],
    )
    await app.query(
      `INSERT INTO meter_readings (
         meter_id, reading_value, reading_date, round_date, status, source, exception_code
       ) VALUES (
         $1, 1200.000, '2026-11-25', '2026-11-25', 'APPROVED', 'ADMIN_ENTRY', 'NONE'
       )`,
      [meterId],
    )

    const bundle = await createTestAuthBundle()
    bundle.staffUsers.set({ id: readerId, email: 'reader.f31@example.com', role: 'READER', active: true })
    bundle.staffUsers.set({ id: staffId, email: 'admin.f31@example.com', role: 'ADMIN', active: true })
    accessToken = await bundle.accessAuth.mintToken({ email: 'reader.f31@example.com' })
    hono = createApp({ services: bundle.services })
    env = testEnv(database)
  }, 120_000)

  afterAll(async () => {
    await app?.end().catch(() => undefined)
    await admin?.end().catch(() => undefined)
    const owner = new pg.Client({ connectionString: baseUrl })
    await owner.connect()
    try {
      await owner.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
    } finally {
      await owner.end()
    }
  })

  function transport(token?: string) {
    return createHcSyncTransport({
      baseUrl: API,
      headers: token ? { 'cf-access-jwt-assertion': token } : undefined,
      fetch: async (input, init) => {
        const request = new Request(input, init)
        if (request.method === 'PUT') {
          puts.push(request.url)
          return new Response(null, { status: 200 })
        }
        const body =
          request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer()
        return hono.request(
          request.url,
          { method: request.method, headers: request.headers, body },
          env,
        )
      },
    })
  }

  function capture(id: string, overrides: Partial<ReadingDraft> = {}) {
    const draft: ReadingDraft = {
      meterId,
      accountNumber: 'H31',
      serialNumber: 'SYN-MTR-F31',
      propertyAddress: 'House H31',
      dialDigits: 5,
      readingValue: '1234.567',
      exceptionCode: 'NONE',
      readingDate: '2026-12-25',
      capturedAtDevice: NOW,
      gps: { lat: -1.36, lng: 36.93, accuracy_m: 8 },
      devicePreviousValue: '1200.000',
      photo: null,
      ...overrides,
    }
    return newQueuedReading(draft, id, NOW)
  }

  async function row(clientReadingId: string) {
    const result = await app.query<{
      reading_value: string | null
      exception_code: string
      photo_r2_key: string | null
      count: string
    }>(
      `SELECT reading_value::text, exception_code, photo_r2_key,
              (SELECT count(*)::text FROM meter_readings WHERE client_reading_id = $1) AS count
         FROM meter_readings
        WHERE client_reading_id = $1`,
      [clientReadingId],
    )
    return result.rows[0]
  }

  async function syncOne(store: OutboxStore, id: string, token: string | null = accessToken) {
    return syncOutbox(store, transport(token ?? undefined), API).then(async (report) => ({
      report,
      saved: await store.getReading(id),
    }))
  }

  it('caches the live route for offline capture', async () => {
    const store = memoryOutboxStore()
    const cached = await cacheReaderRoute(store, transport(accessToken), API)
    expect(cached.kind).toBe('cached')
    if (cached.kind !== 'cached') return
    expect(cached.route.round_date.endsWith('-25')).toBe(true)
    const stop = cached.route.stops.find((item) => item.meter_id === meterId)
    expect(stop?.account_number).toBe('H31')
    expect(stop?.dial_digits).toBe(5)
    expect(stop?.serial_number).toBe('SYN-MTR-F31')
    expect((await store.getRoute())?.stops.some((item) => item.meter_id === meterId)).toBe(true)
  })

  it('retries the same Idempotency-Key and keeps the 3-decimal value (D5)', async () => {
    const id = randomUUID()
    const photo = new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' })
    const store = memoryOutboxStore({ readings: [capture(id, { photo })] })
    puts.length = 0

    const first = await syncOne(store, id)
    expect(first.report.synced).toBe(1)
    expect(first.saved?.state).toBe('SYNCED')
    expect(puts).toEqual([])

    const stored = await row(id)
    expect(stored?.count).toBe('1')
    expect(normalizeVolumeM3(stored!.reading_value!)).toBe('1234.567')
    expect(stored?.photo_r2_key).toMatch(/^photos\/2026-12-25\//)

    await store.putReading({ ...capture(id, { readingValue: '9999.000', photo }), state: 'QUEUED' })
    const second = await syncOne(store, id)
    expect(second.report.synced).toBe(1)
    expect(second.saved?.state).toBe('SYNCED')
    const again = await row(id)
    expect(again?.count).toBe('1')
    expect(normalizeVolumeM3(again!.reading_value!)).toBe('1234.567')
  })

  it('accepts NO_ACCESS with a null reading value', async () => {
    const id = randomUUID()
    const store = memoryOutboxStore({
      readings: [capture(id, { readingValue: null, exceptionCode: 'NO_ACCESS', photo: null })],
    })
    const result = await syncOne(store, id)
    expect(result.report.synced).toBe(1)
    expect(result.saved?.readingValue).toBeNull()
    const stored = await row(id)
    expect(stored?.reading_value).toBeNull()
    expect(stored?.exception_code).toBe('NO_ACCESS')
  })

  it('marks a stored DUPLICATE as CONFLICT (sent to office)', async () => {
    const id = randomUUID()
    const store = memoryOutboxStore({
      readings: [capture(id, { readingValue: '1300.500' })],
    })
    const result = await syncOne(store, id)
    expect(result.report.conflict).toBe(1)
    expect(result.saved?.state).toBe('CONFLICT')
    expect(result.saved?.errorCode).toBe('DUPLICATE')
    const stored = await row(id)
    expect(stored?.exception_code).toBe('DUPLICATE')
    expect(normalizeVolumeM3(stored!.reading_value!)).toBe('1300.500')
  })

  it('keeps PERIOD_LOCKED on the phone as REJECTED so it can be fixed', async () => {
    const staff = await app.query<{ id: string }>(
      "SELECT id FROM staff_users WHERE email = 'admin.f31@example.com'",
    )
    await app.query(
      `INSERT INTO billing_runs (billing_period, status, initiated_by)
       VALUES ('2027-02', 'CALCULATING', $1)`,
      [staff.rows[0]!.id],
    )
    const id = randomUUID()
    const store = memoryOutboxStore({
      readings: [capture(id, { readingValue: '1400.250', readingDate: '2027-02-25', capturedAtDevice: '2027-02-25T10:00:00+03:00' })],
    })
    const result = await syncOne(store, id)
    expect(result.report.rejected).toBe(1)
    expect(result.saved?.state).toBe('REJECTED')
    expect(result.saved?.errorCode).toBe('PERIOD_LOCKED')
    expect(result.saved?.readingValue).toBe('1400.250')
    expect(await row(id)).toBeUndefined()
  })

  it('leaves the outbox untouched on an expired session', async () => {
    const id = randomUUID()
    const original = capture(id, { readingValue: '1410.125' })
    const store = memoryOutboxStore({ readings: [original] })
    const before = await store.listReadings()
    const result = await syncOne(store, id, null)
    expect(result.report.sessionExpired).toBe(true)
    expect(result.report.synced).toBe(0)
    expect(result.report.rejected).toBe(0)
    expect(await store.listReadings()).toEqual(before)
    expect(result.saved?.state).toBe('QUEUED')
    expect(await row(id)).toBeUndefined()
  })
})
