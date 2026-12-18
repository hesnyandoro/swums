/**
 * B3.01 — Portal APIs, link/unlink, CustomerIdentity, rate limits & audit
 * (INV-16, INV-17, D6, D7).
 *
 * Runs against real Postgres as app_rw. Fake CustomerAuth mints JWTs; links
 * live in customer_identities (no Supabase Auth user rows to delete).
 */
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import { AsOfClock } from '../apps/api/src/clock'
import type { Env } from '../apps/api/src/env'
import {
  MemoryKv,
  LINK_RATE_LIMITS,
  enforcePortalLinkRateLimits,
} from '../apps/api/src/lib/rate-limit'
import {
  PostgresCustomerLinkLookup,
  linkPortalAccount,
  unlinkCustomerIdentities,
} from '../apps/api/src/modules/portal'
import { asSqlClient } from '../apps/api/src/modules/payments/db'
import { defaultSets, runMigrations } from '../scripts/migration-runner'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const baseUrl = process.env.DATABASE_URL
const dbRoot = fileURLToPath(new URL('../db', import.meta.url))
const suffix = `${process.pid}_${Date.now()}`

const SUBJECT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const SUBJECT_OTHER = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'
const PHONE_A = '+254700000401'
const PHONE_B = '+254700000402'
const PHONE_STK = '+254711000499'
const LINKED_AT = new Date('2027-01-14T09:00:00.512Z')
const FLOOR_LINKED = Math.floor(LINKED_AT.getTime() / 1000)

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

async function createDatabase(database: string): Promise<void> {
  const admin = new pg.Client({ connectionString: baseUrl })
  await admin.connect()
  await admin.query(`DROP DATABASE IF EXISTS ${database}`)
  await admin.query(`CREATE DATABASE ${database}`)
  await admin.end()
}

async function dropDatabase(database: string): Promise<void> {
  const admin = new pg.Client({ connectionString: baseUrl })
  await admin.connect()
  await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
  await admin.end()
}

async function migrate(database: string): Promise<void> {
  await runMigrations({
    root: dbRoot,
    sets: defaultSets('local'),
    adminUrl: urlFor(database),
    migratorUrl: urlFor(database, 'migrator'),
  })
}

describe.skipIf(!baseUrl)('B3.01 portal APIs (INV-16, INV-17, D6, D7)', () => {
  const database = `swums_b301_portal_${suffix}`
  let admin: pg.Client
  let appDb: pg.Client
  let sql: ReturnType<typeof asSqlClient>
  let customerA: string
  let customerB: string
  let accountA1: string
  let accountA2: string
  let accountB1: string
  let accountA1Number: string
  let accountA2Number: string
  let accountB1Number: string
  let propertyA: string
  let propertyB: string
  let kv: MemoryKv

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    admin = await connect(database)
    appDb = await connect(database, 'app_rw')
    sql = asSqlClient(appDb)

    customerA = (
      await appDb.query<{ id: string }>(
        `INSERT INTO customers (name, phone) VALUES ('Portal Resident A', $1) RETURNING id`,
        [PHONE_A],
      )
    ).rows[0]!.id
    customerB = (
      await appDb.query<{ id: string }>(
        `INSERT INTO customers (name, phone) VALUES ('Portal Resident B', $1) RETURNING id`,
        [PHONE_B],
      )
    ).rows[0]!.id
    propertyA = (
      await appDb.query<{ id: string }>(
        `INSERT INTO properties (address, owner_customer_id) VALUES ('House PA1', $1) RETURNING id`,
        [customerA],
      )
    ).rows[0]!.id
    propertyB = (
      await appDb.query<{ id: string }>(
        `INSERT INTO properties (address, owner_customer_id) VALUES ('House PB1', $1) RETURNING id`,
        [customerB],
      )
    ).rows[0]!.id

    accountA1Number = 'PA1'
    accountA2Number = 'PA2'
    accountB1Number = 'PB1'
    accountA1 = (
      await appDb.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
         VALUES ($1, $2, $3, '2026-11-10', '2026-11-10') RETURNING id`,
        [accountA1Number, customerA, propertyA],
      )
    ).rows[0]!.id
    accountA2 = (
      await appDb.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
         VALUES ($1, $2, $3, '2026-11-10', '2026-11-10') RETURNING id`,
        [accountA2Number, customerA, propertyA],
      )
    ).rows[0]!.id
    accountB1 = (
      await appDb.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
         VALUES ($1, $2, $3, '2026-11-10', '2026-11-10') RETURNING id`,
        [accountB1Number, customerB, propertyB],
      )
    ).rows[0]!.id
  }, 120_000)

  afterAll(async () => {
    await Promise.all([admin?.end(), appDb?.end()])
    await dropDatabase(database)
  })

  beforeEach(async () => {
    kv = new MemoryKv(() => LINKED_AT.getTime())
    // app_rw has no DELETE on append-only / history tables — clean via migrator owner.
    await admin.query(`DELETE FROM audit_log WHERE action LIKE 'identity.%'`)
    await admin.query(`DELETE FROM customer_identities`)
    await admin.query(`DELETE FROM payment_intents`)
  })

  async function buildApp(options?: { residentSignInEnabled?: boolean }) {
    const bundle = await createTestAuthBundle({
      residentSignInEnabled: options?.residentSignInEnabled ?? true,
    })
    bundle.services.customerLinks = new PostgresCustomerLinkLookup(sql)
    const app = createApp({ services: bundle.services })

    const hyperdrive = { connectionString: urlFor(database, 'app_rw') } as Hyperdrive
    const env = {
      ENVIRONMENT: 'test',
      RESIDENT_SIGNIN_ENABLED: options?.residentSignInEnabled === false ? 'false' : 'true',
      AS_OF_CLOCK_ENABLED: 'true',
      ALLOW_AS_OF_CLOCK: 'true',
      AS_OF: LINKED_AT.toISOString(),
      CUSTOMER_AUTH_ADAPTER: 'fake',
      PAYMENTS_MODE: 'mock',
      SMS_MODE: 'mock',
      CF_ACCESS_TEAM_DOMAIN: 'swums-test.cloudflareaccess.com',
      CF_ACCESS_AUD: 'test-access-aud-not-for-production',
      REAL_RESIDENT_DATA: 'false',
      DARAJA_C2B_CALLBACK_TOKEN: 'test-c2b-token',
      DARAJA_STK_CALLBACK_TOKEN: 'test-stk-token',
      HYPERDRIVE: hyperdrive,
      HYPERDRIVE_CACHED: hyperdrive,
      RATE_LIMIT_KV: kv as unknown as KVNamespace,
      OBJECTS: { get: async () => null } as unknown as R2Bucket,
      ASSETS: {} as Fetcher,
      MPESA_INBOX: {} as Queue,
      SMS_OUTBOX: {} as Queue,
    } satisfies Partial<Env> as Env

    return {
      bundle,
      async request(path: string, init?: RequestInit) {
        return app.request(`http://swums.test${path}`, init, env)
      },
    }
  }

  it('INV-16: iat = floor(linked_at)-2 and equal pass; floor-3 is 401 TOKEN_STALE', async () => {
    const clock = new AsOfClock(LINKED_AT)
    await linkPortalAccount(sql, {
      subject: SUBJECT,
      verifiedPhone: PHONE_A,
      accountNumber: accountA1Number,
      clock,
    })

    const harness = await buildApp()
    const passMinus2 = await harness.bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE_A,
      iat: FLOOR_LINKED - 2,
    })
    const passEqual = await harness.bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE_A,
      iat: FLOOR_LINKED,
    })
    const rejectMinus3 = await harness.bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE_A,
      iat: FLOOR_LINKED - 3,
    })

    expect(
      (
        await harness.request('/portal/me', {
          headers: { authorization: `Bearer ${passMinus2}` },
        })
      ).status,
    ).toBe(200)

    expect(
      (
        await harness.request('/portal/me', {
          headers: { authorization: `Bearer ${passEqual}` },
        })
      ).status,
    ).toBe(200)

    const stale = await harness.request('/portal/me', {
      headers: { authorization: `Bearer ${rejectMinus3}` },
    })
    expect(stale.status).toBe(401)
    expect(await stale.json()).toEqual({
      error: { code: 'TOKEN_STALE', message: 'Access token was issued before the current link' },
    })
  })

  it('INV-16: active link uniqueness; second active link for the same subject is rejected', async () => {
    const clock = new AsOfClock(LINKED_AT)
    await linkPortalAccount(sql, {
      subject: SUBJECT,
      verifiedPhone: PHONE_A,
      accountNumber: accountA1Number,
      clock,
    })

    await expect(
      linkPortalAccount(sql, {
        subject: SUBJECT,
        verifiedPhone: PHONE_A,
        accountNumber: accountA2Number,
        clock,
      }),
    ).rejects.toMatchObject({ code: 'ALREADY_LINKED' })

    const active = await appDb.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM customer_identities WHERE subject = $1 AND unlinked_at IS NULL`,
      [SUBJECT],
    )
    expect(active.rows[0]?.count).toBe('1')
  })

  it('INV-16: unlink leaves Auth subject intact and immediately revokes /portal/*', async () => {
    const clock = new AsOfClock(LINKED_AT)
    await linkPortalAccount(sql, {
      subject: SUBJECT,
      verifiedPhone: PHONE_A,
      accountNumber: accountA1Number,
      clock,
    })

    const harness = await buildApp()
    const token = await harness.bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE_A,
      iat: FLOOR_LINKED,
    })

    expect(
      (await harness.request('/portal/me', { headers: { authorization: `Bearer ${token}` } })).status,
    ).toBe(200)

    const unlinked = await unlinkCustomerIdentities(sql, {
      subject: SUBJECT,
      clock: new AsOfClock(new Date(LINKED_AT.getTime() + 60_000)),
      reason: 'Phone changed (test)',
    })
    expect(unlinked).toBe(1)

    const after = await harness.request('/portal/me', {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(after.status).toBe(403)
    expect(await after.json()).toEqual({
      error: { code: 'NOT_LINKED', message: 'No active customer link for this sign-in' },
    })

    await linkPortalAccount(sql, {
      subject: SUBJECT,
      verifiedPhone: PHONE_A,
      accountNumber: accountA1Number,
      clock: new AsOfClock(new Date(LINKED_AT.getTime() + 120_000)),
    })
    const rows = await appDb.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM customer_identities WHERE subject = $1`,
      [SUBJECT],
    )
    expect(Number(rows.rows[0]?.count)).toBeGreaterThanOrEqual(2)
  })

  it('INV-16: POST /portal/unlink revokes the old bearer and keeps the subject row', async () => {
    const harness = await buildApp()
    const token = await harness.bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE_A,
      iat: FLOOR_LINKED,
    })
    const linked = await harness.request('/portal/link', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ account_number: accountA1Number }),
    })
    expect(linked.status).toBe(200)

    const unlinked = await harness.request('/portal/unlink', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    })
    expect(unlinked.status).toBe(200)
    expect(await unlinked.json()).toEqual({ unlinked: true })

    const after = await harness.request('/portal/me', {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(after.status).toBe(403)
    expect(await after.json()).toEqual({
      error: { code: 'NOT_LINKED', message: 'No active customer link for this sign-in' },
    })

    const row = await appDb.query<{ subject: string; unlinked_at: Date | null }>(
      `SELECT subject, unlinked_at FROM customer_identities WHERE subject = $1`,
      [SUBJECT],
    )
    expect(row.rows).toHaveLength(1)
    expect(row.rows[0]?.subject).toBe(SUBJECT)
    expect(row.rows[0]?.unlinked_at).not.toBeNull()
  })

  it('INV-16: phone mismatch on link is rejected; rate-limit + audit log recorded', async () => {
    const harness = await buildApp()
    const wrongPhoneToken = await harness.bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE_B,
      iat: FLOOR_LINKED,
    })

    const mismatch = await harness.request('/portal/link', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${wrongPhoneToken}`,
        'content-type': 'application/json',
        'cf-connecting-ip': '203.0.113.40',
      },
      body: JSON.stringify({ account_number: accountA1Number }),
    })
    expect(mismatch.status).toBe(403)
    expect(await mismatch.json()).toMatchObject({
      error: { code: 'PHONE_MISMATCH' },
    })

    const okToken = await harness.bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE_A,
      iat: FLOOR_LINKED,
    })
    const linked = await harness.request('/portal/link', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${okToken}`,
        'content-type': 'application/json',
        'cf-connecting-ip': '203.0.113.40',
      },
      body: JSON.stringify({ account_number: accountA1Number }),
    })
    expect(linked.status).toBe(200)
    const body = (await linked.json()) as { linked_at: string; accounts: { id: string }[] }
    expect(body.linked_at).toBeTruthy()
    expect(body.accounts.map((a) => a.id).sort()).toEqual([accountA1, accountA2].sort())

    const audits = await appDb.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE action = 'identity.link' AND actor_customer_id = $1`,
      [customerA],
    )
    expect(audits.rows.length).toBeGreaterThanOrEqual(1)

    for (let i = 0; i < LINK_RATE_LIMITS.subject.limit; i += 1) {
      await enforcePortalLinkRateLimits({
        kv,
        subject: SUBJECT_OTHER,
        ip: '203.0.113.99',
        clock: new AsOfClock(LINKED_AT),
      })
    }
    const limited = await enforcePortalLinkRateLimits({
      kv,
      subject: SUBJECT_OTHER,
      ip: '203.0.113.99',
      clock: new AsOfClock(LINKED_AT),
    })
    expect(limited.allowed).toBe(false)
  })

  it('INV-17: RESIDENT_SIGNIN_ENABLED=false blocks /portal/* with 503 SIGNIN_DISABLED', async () => {
    const harness = await buildApp({ residentSignInEnabled: false })
    const token = await harness.bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE_A,
      iat: FLOOR_LINKED,
    })
    const response = await harness.request('/portal/me', {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: { code: 'SIGNIN_DISABLED', message: 'Resident sign-in is not available' },
    })
  })

  it('D7: linking one account number returns all accounts for that customer_id; other customer forbidden', async () => {
    const harness = await buildApp()
    const token = await harness.bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE_A,
      iat: FLOOR_LINKED,
    })

    const linked = await harness.request('/portal/link', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ account_number: accountA1Number }),
    })
    expect(linked.status).toBe(200)
    const me = (await linked.json()) as {
      customer: { id: string }
      accounts: { id: string; account_number: string }[]
    }
    expect(me.customer.id).toBe(customerA)
    expect(me.accounts.map((a) => a.account_number).sort()).toEqual(
      [accountA1Number, accountA2Number].sort(),
    )

    const list = await harness.request('/portal/accounts', {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(list.status).toBe(200)
    const accounts = (await list.json()) as { id: string }[]
    expect(accounts.map((a) => a.id).sort()).toEqual([accountA1, accountA2].sort())

    const other = await harness.request(`/portal/accounts/${accountB1}/dashboard`, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(other.status).toBe(404)
    expect(await other.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })
  })

  it('D6: portal STK Push accepts a partial whole-shilling amount and another valid Kenyan phone', async () => {
    const clock = new AsOfClock(LINKED_AT)
    await linkPortalAccount(sql, {
      subject: SUBJECT,
      verifiedPhone: PHONE_A,
      accountNumber: accountA1Number,
      clock,
    })

    const harness = await buildApp()
    const token = await harness.bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE_A,
      iat: FLOOR_LINKED,
    })

    const response = await harness.request(`/portal/accounts/${accountA1}/stk-push`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'cf-connecting-ip': '203.0.113.50',
      },
      body: JSON.stringify({ amount_kes: '500', phone: PHONE_STK }),
    })
    expect(response.status).toBe(202)
    const intent = (await response.json()) as {
      amount_kes: string
      account_id: string
    }
    expect(intent.amount_kes).toBe('500')
    expect(intent.account_id).toBe(accountA1)

    const stored = await appDb.query<{ phone: string; amount_kes: string }>(
      `SELECT phone, amount_kes::text AS amount_kes FROM payment_intents WHERE account_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [accountA1],
    )
    expect(stored.rows[0]?.phone).toBe(PHONE_STK)
    expect(toWhole(stored.rows[0]?.amount_kes ?? '')).toBe('500')
  })
})

function toWhole(raw: string): string {
  return raw.includes('.') ? (raw.split('.')[0] ?? raw) : raw
}
