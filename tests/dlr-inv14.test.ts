/**
 * B2.03 — Africa's Talking DLR webhook (INV-14).
 *
 * Real Postgres as app_rw: path-token auth, first Success stamps delivered_at
 * via AsOfClock (never overwritten), HTTP handler writes Postgres directly
 * (no queue enqueue), Rejected/Failed keep delivered_at NULL, proof cut-off
 * boundaries, non-100/101/102 send status alerts, MANUAL cannot back-date.
 */
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AsOfClock } from '../apps/api/src/clock'
import { createApp } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import {
  AfricasTalkingError,
  FakeAfricasTalkingSmsClient,
  countsAsDeliveryProof,
  createManualNotices,
  dispatchNotification,
  isOkAtSendStatusCode,
  isSuccessAtStatusCode,
  proofCutoffExclusiveEnd,
  redactPhone,
  resolveManualRecordedAt,
  type AlertDispatcher,
  type AlertEvent,
} from '../apps/api/src/modules/notifications'
import { asSqlClient } from '../apps/api/src/modules/payments/db'
import { runMigrations, type SetName } from '../scripts/migration-runner'

const baseUrl = process.env.DATABASE_URL
const dbRoot = fileURLToPath(new URL('../db', import.meta.url))
const localSets: SetName[] = ['bootstrap', 'migrations', 'grants']
const suffix = `${process.pid}_${Date.now()}`

const DLR_TOKEN = 'example-dlr-path-token-not-real'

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

function testEnv(database: string, options?: { asOf?: string; queueSend?: ReturnType<typeof vi.fn> }): Env {
  const queueSend = options?.queueSend ?? vi.fn(async () => undefined)
  return {
    HYPERDRIVE: hyperdriveFor(database),
    HYPERDRIVE_CACHED: hyperdriveFor(database),
    OBJECTS: new Proxy({} as R2Bucket, {
      get() {
        throw new Error('R2 must not be required for B2.03 DLR handler')
      },
    }),
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) } as unknown as Env['ASSETS'],
    MPESA_INBOX: { send: vi.fn() } as unknown as Env['MPESA_INBOX'],
    SMS_OUTBOX: { send: queueSend } as unknown as Env['SMS_OUTBOX'],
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
    AT_DLR_CALLBACK_TOKEN: DLR_TOKEN,
    ALLOW_AS_OF_CLOCK: 'true',
    AS_OF: options?.asOf ?? '2027-01-12T11:00:00+03:00',
  }
}

describe('B2.03 proof cut-off + AT status helpers', () => {
  it('INV-14 exclusive end is 00:00 Africa/Nairobi on the day after proof_cutoff_date', () => {
    const end = proofCutoffExclusiveEnd('2027-01-12')
    expect(end.toISOString()).toBe(new Date('2027-01-13T00:00:00+03:00').toISOString())
  })

  it('INV-14 23:59:59.999 EAT on cut-off day counts; 00:00:00 EAT next day does not', () => {
    const cutoff = '2027-01-12'
    const justBefore = new Date('2027-01-12T23:59:59.999+03:00')
    const boundary = new Date('2027-01-13T00:00:00+03:00')
    expect(
      countsAsDeliveryProof({
        proofCutoffDate: cutoff,
        dlrStatus: 'Success',
        deliveredAt: justBefore,
      }),
    ).toBe(true)
    expect(
      countsAsDeliveryProof({
        proofCutoffDate: cutoff,
        dlrStatus: 'Success',
        deliveredAt: boundary,
      }),
    ).toBe(false)
    expect(
      countsAsDeliveryProof({
        proofCutoffDate: cutoff,
        channel: 'MANUAL',
        recordedAt: justBefore,
      }),
    ).toBe(true)
    expect(
      countsAsDeliveryProof({
        proofCutoffDate: cutoff,
        channel: 'MANUAL',
        recordedAt: boundary,
      }),
    ).toBe(false)
  })

  it('INV-14 treats 100/101/102 as OK send codes; others alert-worthy', () => {
    expect(isSuccessAtStatusCode(100)).toBe(true)
    expect(isSuccessAtStatusCode(101)).toBe(true)
    expect(isSuccessAtStatusCode(102)).toBe(true)
    expect(isOkAtSendStatusCode(102)).toBe(true)
    expect(isOkAtSendStatusCode(402)).toBe(false)
    expect(isSuccessAtStatusCode(402)).toBe(false)
  })

  it('INV-14 redacts phones for structured logs', () => {
    expect(redactPhone('+254700000001')).toBe('+254****0001')
  })
})

describe.skipIf(!baseUrl)('B2.03 DLR webhook (Postgres app_rw)', () => {
  const database = `swums_b203_dlr_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let accountId: string

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    admin = await connect(database)
    app = await connect(database, 'app_rw')

    await app.query(
      "INSERT INTO staff_users (email, role) VALUES ('admin@example.com', 'ADMIN') RETURNING id",
    )
    const customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic DLR Resident', '+254700000203') RETURNING id",
      )
    ).rows[0]!.id
    const propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address) VALUES ('B2.03 Synthetic Plot') RETURNING id",
      )
    ).rows[0]!.id
    accountId = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on)
         VALUES ('D203', $1, $2, '2026-12-01'::date) RETURNING id`,
        [customerId, propertyId],
      )
    ).rows[0]!.id
  }, 120_000)

  afterAll(async () => {
    await app?.end().catch(() => undefined)
    await admin?.end().catch(() => undefined)
    await dropDatabase(database)
  }, 120_000)

  async function insertSentSms(providerMessageId: string): Promise<string> {
    // Use SIGNIN_OTP so the bill/reminder partial unique index does not collide.
    const result = await app.query<{ id: string }>(
      `INSERT INTO notifications (
         account_id, period, kind, channel, status, provider_message_id,
         provider_status_code, body, to_phone
       ) VALUES (
         $1, NULL, 'SIGNIN_OTP', 'SMS', 'SENT', $2,
         '101', 'SWUMS DLR test', '+254700000203'
       ) RETURNING id`,
      [accountId, providerMessageId],
    )
    return result.rows[0]!.id
  }

  async function postDlr(
    env: Env,
    body: Record<string, string>,
    options?: { token?: string; contentType?: 'json' | 'form' },
  ): Promise<Response> {
    const token = options?.token ?? DLR_TOKEN
    const contentType = options?.contentType ?? 'json'
    const init: RequestInit =
      contentType === 'form'
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(body).toString(),
          }
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
    return createApp().request(`http://127.0.0.1/cb/dlr/${token}`, init, env)
  }

  it('INV-14 rejects an invalid path token with 401', async () => {
    const env = testEnv(database)
    const response = await postDlr(
      env,
      { id: 'ATXid_missing', status: 'Success' },
      { token: 'wrong-token-not-matching-secret' },
    )
    expect(response.status).toBe(401)
    const json = (await response.json()) as { error: { code: string } }
    expect(json.error.code).toBe('UNAUTHENTICATED')
  })

  it('INV-14 first Success stamps delivered_at via AsOfClock; second Success leaves it unchanged', async () => {
    const providerId = `ATXid_inv14_first_${suffix}`
    const notificationId = await insertSentSms(providerId)
    const queueSend = vi.fn(async () => undefined)
    const env1 = testEnv(database, {
      asOf: '2027-01-12T11:00:00+03:00',
      queueSend,
    })

    const first = await postDlr(env1, {
      id: providerId,
      status: 'Success',
      phoneNumber: '+254700000203',
      networkCode: '63902',
      cost: 'KES 0.8000',
    })
    expect(first.status).toBe(200)

    const afterFirst = await app.query<{
      delivered_at: Date
      dlr_status: string
      cost: string
    }>(`SELECT delivered_at, dlr_status, cost FROM notifications WHERE id = $1`, [notificationId])
    expect(afterFirst.rows[0]?.dlr_status).toBe('Success')
    expect(afterFirst.rows[0]?.cost).toBe('KES 0.8000')
    const firstStamp = new Date(afterFirst.rows[0]!.delivered_at).toISOString()
    expect(firstStamp).toBe(new Date('2027-01-12T11:00:00+03:00').toISOString())

    const env2 = testEnv(database, {
      asOf: '2027-01-12T18:30:00+03:00',
      queueSend,
    })
    const second = await postDlr(env2, {
      id: providerId,
      status: 'Success',
      phoneNumber: '+254700000203',
    })
    expect(second.status).toBe(200)

    const afterSecond = await app.query<{ delivered_at: Date }>(
      `SELECT delivered_at FROM notifications WHERE id = $1`,
      [notificationId],
    )
    expect(new Date(afterSecond.rows[0]!.delivered_at).toISOString()).toBe(firstStamp)
    // INV-14: HTTP handler writes directly — never enqueues to SMS_OUTBOX.
    expect(queueSend).not.toHaveBeenCalled()
  })

  it('INV-14 form-urlencoded Success also stamps delivered_at without queue enqueue', async () => {
    const providerId = `ATXid_inv14_form_${suffix}`
    const notificationId = await insertSentSms(providerId)
    const queueSend = vi.fn(async () => undefined)
    const env = testEnv(database, {
      asOf: '2027-01-12T12:00:00+03:00',
      queueSend,
    })

    const response = await postDlr(
      env,
      {
        id: providerId,
        status: 'Success',
        phoneNumber: '+254700000203',
        networkCode: '63902',
        failureReason: '',
        retryCount: '0',
      },
      { contentType: 'form' },
    )
    expect(response.status).toBe(200)

    const row = await app.query<{ delivered_at: Date; dlr_status: string }>(
      `SELECT delivered_at, dlr_status FROM notifications WHERE id = $1`,
      [notificationId],
    )
    expect(row.rows[0]?.dlr_status).toBe('Success')
    expect(new Date(row.rows[0]!.delivered_at).toISOString()).toBe(
      new Date('2027-01-12T12:00:00+03:00').toISOString(),
    )
    expect(queueSend).not.toHaveBeenCalled()
  })

  it('INV-14 Rejected/Failed records dlr_failure_reason and keeps delivered_at NULL', async () => {
    const providerId = `ATXid_inv14_fail_${suffix}`
    const notificationId = await insertSentSms(providerId)
    const env = testEnv(database, { asOf: '2027-01-12T13:00:00+03:00' })

    const rejected = await postDlr(env, {
      id: providerId,
      status: 'Rejected',
      failureReason: 'InvalidSenderId',
      phoneNumber: '+254700000203',
    })
    expect(rejected.status).toBe(200)

    const row = await app.query<{
      delivered_at: Date | null
      dlr_status: string
      dlr_failure_reason: string
    }>(
      `SELECT delivered_at, dlr_status, dlr_failure_reason FROM notifications WHERE id = $1`,
      [notificationId],
    )
    expect(row.rows[0]?.dlr_status).toBe('Rejected')
    expect(row.rows[0]?.dlr_failure_reason).toBe('InvalidSenderId')
    expect(row.rows[0]?.delivered_at).toBeNull()

    const failed = await postDlr(env, {
      id: providerId,
      status: 'Failed',
      failureReason: 'AbsentSubscriber',
    })
    expect(failed.status).toBe(200)
    const afterFail = await app.query<{
      delivered_at: Date | null
      dlr_status: string
      dlr_failure_reason: string
    }>(
      `SELECT delivered_at, dlr_status, dlr_failure_reason FROM notifications WHERE id = $1`,
      [notificationId],
    )
    expect(afterFail.rows[0]?.dlr_status).toBe('Failed')
    expect(afterFail.rows[0]?.dlr_failure_reason).toBe('AbsentSubscriber')
    expect(afterFail.rows[0]?.delivered_at).toBeNull()
  })

  it('INV-14 unknown provider_message_id returns 200 idempotently', async () => {
    const env = testEnv(database)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const response = await postDlr(env, {
        id: 'ATXid_does_not_exist',
        status: 'Success',
        phoneNumber: '+254700000203',
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ ok: true })
      expect(warn).toHaveBeenCalled()
      const logged = String(warn.mock.calls[0]?.[0] ?? '')
      expect(logged).toMatch(/dlr.unknown_provider_message_id/)
      expect(logged).not.toContain('+254700000203')
      expect(logged).toMatch(/\+254\*\*\*\*0203|\*\*\*\*/)
    } finally {
      warn.mockRestore()
    }
  })

  it('INV-14 non-100/101/102 send status triggers the alert dispatcher', async () => {
    const pending = await app.query<{ id: string }>(
      `INSERT INTO notifications (
         account_id, period, kind, channel, status, body, to_phone
       ) VALUES (
         $1, '2027-02', 'REMINDER_12', 'SMS', 'PENDING', 'alert test', '+254700000203'
       ) RETURNING id`,
      [accountId],
    )
    const notificationId = pending.rows[0]!.id
    const events: AlertEvent[] = []
    const alerts: AlertDispatcher = {
      dispatch(event) {
        events.push(event)
      },
    }
    const fake = new FakeAfricasTalkingSmsClient({
      nextSend: async () => {
        throw new AfricasTalkingError('InvalidSenderId', {
          code: 'AT_SEND',
          transient: false,
          statusCode: 402,
        })
      },
    })
    const clock = new AsOfClock('2027-01-12T14:00:00+03:00')
    const outcome = await dispatchNotification(asSqlClient(app), notificationId, {
      clock,
      sms: fake,
      alerts,
    })
    expect(outcome.status).toBe('failed')
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'at_send_status',
        statusCode: 402,
        notificationId,
      }),
    ])
  })

  it('INV-14 bulk MANUAL notice cannot back-date recorded_at (AsOfClock now)', async () => {
    const clock = new AsOfClock('2027-01-12T15:00:00+03:00')
    expect(() => resolveManualRecordedAt(clock, '2027-01-10T10:00:00+03:00')).toThrow(/back-dated/)

    const result = await createManualNotices(asSqlClient(app), clock, {
      accountIds: [accountId],
      kind: 'BILL',
      period: '2027-03',
      note: 'Hand-delivered notice',
      recordedAt: '2027-01-10T10:00:00+03:00',
      actorEmail: 'admin@example.com',
    }).catch((error: unknown) => error)

    // createManualNotices rejects before insert when client stamp is back-dated.
    expect(result).toBeInstanceOf(Error)
    expect(String(result)).toMatch(/back-dated/)

    const ok = await createManualNotices(asSqlClient(app), clock, {
      accountIds: [accountId],
      kind: 'REMINDER_12',
      period: '2027-03',
      actorEmail: 'admin@example.com',
    })
    expect(ok.created).toBe(1)
    expect(new Date(ok.notifications[0]!.recorded_at).toISOString()).toBe(clock.now().toISOString())
    // recorded_at is AsOfClock now (12 Jan 15:00 EAT), which is still before the
    // 13 Jan 00:00 EAT exclusive end for proof_cutoff_date=2027-01-12.
    expect(
      countsAsDeliveryProof({
        proofCutoffDate: '2027-01-12',
        channel: 'MANUAL',
        recordedAt: ok.notifications[0]!.recorded_at,
      }),
    ).toBe(true)
  })
})
