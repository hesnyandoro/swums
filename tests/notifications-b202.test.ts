/**
 * B2.02 — Notification core (INV-15).
 *
 * Real Postgres as app_rw: outbox dispatch via fake Africa's Talking, idempotency,
 * transient retry + backoff, permanent/exhausted → FAILED, bulk MANUAL notices
 * (audit + cannot back-date via AsOfClock), and RBAC.
 */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { AsOfClock } from '../apps/api/src/clock'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import {
  AfricasTalkingError,
  FakeAfricasTalkingSmsClient,
  claimNotificationForSend,
  createManualNotices,
  dispatchNotification,
  listNotifications,
  listReceiptsNeedingEnqueue,
  resolveManualRecordedAt,
  runReceiptSweeper,
  smsRetryDelaySeconds,
  withNotificationsTransaction,
} from '../apps/api/src/modules/notifications'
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

function testEnv(database: string): Env {
  return {
    HYPERDRIVE: hyperdriveFor(database),
    HYPERDRIVE_CACHED: hyperdriveFor(database),
    OBJECTS: new Proxy({} as R2Bucket, {
      get() {
        throw new Error('R2 must not be required for B2.02 notification core')
      },
    }),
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
    ALLOW_AS_OF_CLOCK: 'true',
    AS_OF: '2027-01-12T11:00:00+03:00',
  }
}

describe('B2.02 SMS retry schedule', () => {
  it('INV-15 uses 1/2/5/10/30 min then hourly delays', () => {
    expect(smsRetryDelaySeconds(1)).toBe(60)
    expect(smsRetryDelaySeconds(2)).toBe(120)
    expect(smsRetryDelaySeconds(3)).toBe(300)
    expect(smsRetryDelaySeconds(4)).toBe(600)
    expect(smsRetryDelaySeconds(5)).toBe(1800)
    expect(smsRetryDelaySeconds(6)).toBe(3600)
    expect(smsRetryDelaySeconds(20)).toBe(3600)
  })

  it('INV-14 rejects back-dated MANUAL stamps against AsOfClock', () => {
    const clock = new AsOfClock('2027-01-12T11:00:00+03:00')
    expect(resolveManualRecordedAt(clock, undefined).toISOString()).toBe(clock.now().toISOString())
    expect(() => resolveManualRecordedAt(clock, '2027-01-11T10:00:00+03:00')).toThrow(/back-dated/)
  })
})

describe.skipIf(!baseUrl)('B2.02 notifications (Postgres app_rw)', () => {
  const database = `swums_b202_notif_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let staffId: string
  let clerkId: string
  let supportId: string
  let managerId: string
  let customerId: string
  let propertyId: string
  let accountId: string
  let account2Id: string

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
        "INSERT INTO customers (name, phone) VALUES ('Synthetic Notif Resident', '+254700000202') RETURNING id",
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address) VALUES ('B2.02 Synthetic Plot') RETURNING id",
      )
    ).rows[0]!.id
    accountId = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on)
         VALUES ('N202', $1, $2, '2026-12-01'::date) RETURNING id`,
        [customerId, propertyId],
      )
    ).rows[0]!.id
    account2Id = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on)
         VALUES ('N203', $1, $2, '2026-12-01'::date) RETURNING id`,
        [customerId, propertyId],
      )
    ).rows[0]!.id
  }, 120_000)

  afterAll(async () => {
    await app?.end().catch(() => undefined)
    await admin?.end().catch(() => undefined)
    await dropDatabase(database)
  }, 120_000)

  async function insertPendingSms(params?: {
    kind?: string
    period?: string | null
    status?: string
    paymentId?: string | null
    maxAttempts?: number
  }): Promise<string> {
    const result = await app.query<{ id: string }>(
      `INSERT INTO notifications (
         account_id, period, kind, channel, status, payment_id, max_attempts, body, to_phone
       ) VALUES (
         $1, $2, $3, 'SMS', $4, $5, $6, $7, '+254700000202'
       ) RETURNING id`,
      [
        accountId,
        params?.period ?? '2026-12',
        params?.kind ?? 'BILL',
        params?.status ?? 'PENDING',
        params?.paymentId ?? null,
        params?.maxAttempts ?? 10,
        'SWUMS test SMS body',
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

  it('INV-15 dispatches PENDING → SENT via fake Africa\'s Talking', async () => {
    const id = await insertPendingSms({ kind: 'REMINDER_12', period: '2027-01' })
    const fake = new FakeAfricasTalkingSmsClient()
    const clock = new AsOfClock('2027-01-12T11:00:00+03:00')
    const sql = asSqlClient(app)

    const outcome = await dispatchNotification(sql, id, { clock, sms: fake })
    expect(outcome).toMatchObject({ status: 'sent', notificationId: id })
    expect(fake.sends).toHaveLength(1)
    expect(fake.sends[0]?.to).toBe('+254700000202')

    const row = await app.query<{ status: string; provider_message_id: string; attempt_count: number }>(
      `SELECT status, provider_message_id, attempt_count FROM notifications WHERE id = $1`,
      [id],
    )
    expect(row.rows[0]?.status).toBe('SENT')
    expect(row.rows[0]?.provider_message_id).toMatch(/^ATXid_fake_/)
    expect(row.rows[0]?.attempt_count).toBe(1)
  })

  it('INV-15 does not re-send an already SENT notification', async () => {
    const id = await insertPendingSms({ kind: 'REMINDER_15', period: '2027-01' })
    const fake = new FakeAfricasTalkingSmsClient()
    const clock = new AsOfClock('2027-01-12T11:00:00+03:00')
    const sql = asSqlClient(app)

    await dispatchNotification(sql, id, { clock, sms: fake })
    expect(fake.sends).toHaveLength(1)

    const second = await dispatchNotification(sql, id, { clock, sms: fake })
    expect(second.status).toBe('skipped_sent')
    expect(fake.sends).toHaveLength(1)

    const claim = await claimNotificationForSend(sql, id, clock.now())
    expect(claim).toBeNull()
  })

  it('INV-15 schedules retry with backoff on transient Africa\'s Talking errors', async () => {
    const id = await insertPendingSms({ kind: 'BILL', period: '2027-02' })
    const fake = new FakeAfricasTalkingSmsClient({
      nextSend: async () => {
        throw new AfricasTalkingError('temporary upstream failure', {
          code: 'AT_NETWORK',
          transient: true,
        })
      },
    })
    const clock = new AsOfClock('2027-01-12T11:00:00+03:00')
    const sql = asSqlClient(app)

    const outcome = await dispatchNotification(sql, id, { clock, sms: fake })
    expect(outcome.status).toBe('retry_scheduled')
    if (outcome.status === 'retry_scheduled') {
      expect(outcome.delaySeconds).toBe(60)
    }

    const row = await app.query<{
      status: string
      attempt_count: number
      next_attempt_at: Date
      last_error: string
    }>(`SELECT status, attempt_count, next_attempt_at, last_error FROM notifications WHERE id = $1`, [id])
    expect(row.rows[0]?.status).toBe('PENDING')
    expect(row.rows[0]?.attempt_count).toBe(1)
    expect(row.rows[0]?.last_error).toMatch(/temporary/)
    expect(new Date(row.rows[0]!.next_attempt_at).getTime()).toBeGreaterThan(clock.now().getTime())
  })

  it('INV-15 marks FAILED on permanent provider errors without losing the row', async () => {
    const id = await insertPendingSms({ kind: 'LATE_FEE_NOTICE', period: null })
    const fake = new FakeAfricasTalkingSmsClient({
      nextSend: async () => {
        throw new AfricasTalkingError('InvalidSenderId', {
          code: 'AT_SEND',
          transient: false,
          statusCode: 402,
        })
      },
    })
    const clock = new AsOfClock('2027-01-12T11:00:00+03:00')
    const sql = asSqlClient(app)

    const outcome = await dispatchNotification(sql, id, { clock, sms: fake })
    expect(outcome).toMatchObject({ status: 'failed', notificationId: id })

    const row = await app.query<{ status: string; last_error: string; provider_status_code: string }>(
      `SELECT status, last_error, provider_status_code FROM notifications WHERE id = $1`,
      [id],
    )
    expect(row.rows[0]?.status).toBe('FAILED')
    expect(row.rows[0]?.provider_status_code).toBe('402')
    expect(row.rows[0]?.last_error).toMatch(/InvalidSenderId/)
  })

  it('INV-15 marks FAILED when attempts are exhausted', async () => {
    const id = await insertPendingSms({
      kind: 'SIGNED_LINK',
      period: null,
      maxAttempts: 1,
    })
    const fake = new FakeAfricasTalkingSmsClient({
      nextSend: async () => {
        throw new AfricasTalkingError('still failing', { code: 'AT_NETWORK', transient: true })
      },
    })
    const clock = new AsOfClock('2027-01-12T11:00:00+03:00')
    const sql = asSqlClient(app)

    const outcome = await dispatchNotification(sql, id, { clock, sms: fake })
    expect(outcome.status).toBe('failed')

    const row = await app.query<{ status: string; attempt_count: number }>(
      `SELECT status, attempt_count FROM notifications WHERE id = $1`,
      [id],
    )
    expect(row.rows[0]?.status).toBe('FAILED')
    expect(row.rows[0]?.attempt_count).toBe(1)
  })

  it('INV-15 receipt sweeper lists PENDING receipts in the 15m–48h window', async () => {
    const paymentId = randomUUID()
    // payments table requires a real row for FK — insert a minimal confirmed payment.
    await app.query(
      `INSERT INTO payments (id, account_id, amount_kes, method, transaction_ref, paid_at, status)
       VALUES ($1, $2, 100.00, 'CASH', $3, '2027-01-10T09:00:00+03'::timestamptz, 'CONFIRMED')`,
      [paymentId, accountId, `B202RCP${Date.now()}`],
    )
    const notificationId = (
      await app.query<{ id: string }>(
        `INSERT INTO notifications (account_id, kind, channel, status, payment_id, created_at)
         VALUES ($1, 'RECEIPT', 'SMS', 'PENDING', $2, '2027-01-12T10:00:00+03'::timestamptz)
         RETURNING id`,
        [accountId, paymentId],
      )
    ).rows[0]!.id

    const clock = new AsOfClock('2027-01-12T11:00:00+03:00')
    const sql = asSqlClient(app)
    const due = await listReceiptsNeedingEnqueue(sql, clock.now())
    expect(due).toContain(notificationId)

    const enqueued: string[] = []
    const summary = await runReceiptSweeper(sql, {
      clock,
      queue: { send: async () => undefined },
      enqueue: async (id) => {
        enqueued.push(id)
      },
    })
    expect(summary.enqueued).toBeGreaterThanOrEqual(1)
    expect(enqueued).toContain(notificationId)
  })

  it('INV-14 bulk MANUAL notices stamp recorded_at from AsOfClock and write audit', async () => {
    const clock = new AsOfClock('2027-01-12T11:00:00+03:00')
    const sql = asSqlClient(app)
    const result = await withNotificationsTransaction(sql, () =>
      createManualNotices(sql, clock, {
        accountIds: [accountId, account2Id],
        kind: 'BILL',
        period: '2027-03',
        note: 'Hand-delivered printed bills',
        actorEmail: 'admin@example.com',
      }),
    )
    expect(result.created).toBe(2)
    expect(result.notifications.every((n) => n.channel === 'MANUAL')).toBe(true)
    expect(result.notifications.every((n) => n.status === 'SENT')).toBe(true)
    expect(result.notifications[0]?.recorded_at).toContain('2027-01-12')

    const audit = await app.query<{ action: string; entity_type: string }>(
      `SELECT action, entity_type FROM audit_log
       WHERE action = 'notification.manual_create' AND entity_id = $1`,
      [result.notifications[0]!.id],
    )
    expect(audit.rows).toHaveLength(1)

    await expect(
      withNotificationsTransaction(sql, () =>
        createManualNotices(sql, clock, {
          accountIds: [accountId],
          kind: 'BILL',
          period: '2027-03',
          recordedAt: '2027-01-01T09:00:00+03:00',
          actorEmail: 'admin@example.com',
        }),
      ),
    ).rejects.toThrow(/back-dated/)
  })

  it('lists notifications and enforces RBAC on list + MANUAL', async () => {
    const { app: hono, accessToken, env } = await staffHttp('ADMIN')
    const list = await hono.request(
      'http://127.0.0.1/admin/notifications?limit=10',
      { headers: { 'cf-access-jwt-assertion': accessToken } },
      env,
    )
    expect(list.status).toBe(200)
    const listBody = (await list.json()) as { items: unknown[] }
    expect(Array.isArray(listBody.items)).toBe(true)

    const support = await staffHttp('SUPPORT')
    const supportManual = await support.app.request(
      'http://127.0.0.1/admin/notifications/manual',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-access-jwt-assertion': support.accessToken,
        },
        body: JSON.stringify({
          account_ids: [accountId],
          kind: 'REMINDER_12',
          period: '2027-04',
        }),
      },
      support.env,
    )
    expect(supportManual.status).toBe(403)

    const clerk = await staffHttp('BILLING_CLERK')
    const clerkManual = await clerk.app.request(
      'http://127.0.0.1/admin/notifications/manual',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-access-jwt-assertion': clerk.accessToken,
        },
        body: JSON.stringify({
          account_ids: [account2Id],
          kind: 'REMINDER_12',
          period: '2027-04',
          note: 'Door notice',
        }),
      },
      clerk.env,
    )
    expect(clerkManual.status).toBe(201)

    const backDate = await clerk.app.request(
      'http://127.0.0.1/admin/notifications/manual',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-access-jwt-assertion': clerk.accessToken,
        },
        body: JSON.stringify({
          account_ids: [account2Id],
          kind: 'REMINDER_15',
          period: '2027-04',
          recorded_at: '2027-01-01T08:00:00+03:00',
        }),
      },
      clerk.env,
    )
    expect(backDate.status).toBe(400)
    const backBody = (await backDate.json()) as { error: { code: string } }
    expect(backBody.error.code).toBe('VALIDATION_FAILED')

    // Service-level list still works as app_rw.
    const page = await listNotifications(asSqlClient(app), { limit: 5, kind: 'BILL' })
    expect(page.items.length).toBeGreaterThan(0)
  })
})
