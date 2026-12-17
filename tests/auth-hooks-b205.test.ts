/**
 * B2.05 — Auth hooks & KV rate limits (INV-16, INV-17).
 *
 * Covers: Standard Webhooks signature verification, Send SMS + kill switch,
 * Before User Created, Custom Access Token claims (D7 account_ids),
 * OTP / STK / signed-link KV rate limits (AsOfClock + Retry-After),
 * and end-to-end principal isolation (INV-16 / INV-17).
 */
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import { AsOfClock } from '../apps/api/src/clock'
import {
  MemoryKv,
  OTP_RATE_LIMITS,
  checkRateLimit,
  enforceOtpRateLimits,
  enforceSignedLinkViewRateLimits,
  enforceStkInitiateRateLimits,
} from '../apps/api/src/lib/rate-limit'
import {
  FakeCustomerPhoneLookup,
  FakeSmsSender,
  SmsSendError,
  TEST_HOOK_SECRET,
  createAuthHookImplementations,
  formatOtpSms,
  handleBeforeUserCreatedHook,
  handleCustomAccessTokenHook,
  handleSendSmsHook,
  isResidentSignInEnabled,
  signStandardWebhook,
  tryNormalizeKenyaPhone,
  verifyStandardWebhook,
} from '../apps/api/src/modules/auth'
import { assertCustomerOwnsResource } from '../apps/api/src/auth/ownership'
import { createContractApp, ids } from '@swums/api-contract'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const PHONE = '+254700000301'
const PHONE_LOCAL = '0700000301'
const SUBJECT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const CUSTOMER_A = ids.customer
const CUSTOMER_B = ids.customer2
const ACCOUNT_A = ids.account
const ACCOUNT_A2 = ids.account2

const databaseUrl = process.env.DATABASE_URL

async function signedHeaders(
  rawBody: string,
  secret = TEST_HOOK_SECRET,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<Headers> {
  const msgId = crypto.randomUUID()
  const signature = await signStandardWebhook({
    secret,
    msgId,
    timestampSeconds: nowSeconds,
    rawBody,
  })
  return new Headers({
    'content-type': 'application/json',
    'webhook-id': msgId,
    'webhook-timestamp': String(nowSeconds),
    'webhook-signature': signature,
    'cf-connecting-ip': '203.0.113.10',
  })
}

describe('B2.05 webhook signature verification', () => {
  it('accepts a valid Standard Webhooks signature', async () => {
    const rawBody = JSON.stringify({ ok: true })
    const now = 1_800_000_000
    const msgId = 'msg_test_1'
    const signature = await signStandardWebhook({
      secret: TEST_HOOK_SECRET,
      msgId,
      timestampSeconds: now,
      rawBody,
    })
    const ok = await verifyStandardWebhook({
      secret: TEST_HOOK_SECRET,
      rawBody,
      headers: { id: msgId, timestamp: String(now), signature },
      nowSeconds: now,
    })
    expect(ok).toBe(true)
  })

  it('rejects a tampered body and a wrong secret', async () => {
    const rawBody = JSON.stringify({ ok: true })
    const now = 1_800_000_000
    const msgId = 'msg_test_2'
    const signature = await signStandardWebhook({
      secret: TEST_HOOK_SECRET,
      msgId,
      timestampSeconds: now,
      rawBody,
    })
    expect(
      await verifyStandardWebhook({
        secret: TEST_HOOK_SECRET,
        rawBody: JSON.stringify({ ok: false }),
        headers: { id: msgId, timestamp: String(now), signature },
        nowSeconds: now,
      }),
    ).toBe(false)
    expect(
      await verifyStandardWebhook({
        secret: 'v1,whsec_d3Jvbmc=',
        rawBody,
        headers: { id: msgId, timestamp: String(now), signature },
        nowSeconds: now,
      }),
    ).toBe(false)
  })
})

describe('B2.05 phone normalisation and kill switch', () => {
  it('normalises 07… and +254… to the same canonical phone', () => {
    expect(tryNormalizeKenyaPhone(PHONE_LOCAL)).toBe(PHONE)
    expect(tryNormalizeKenyaPhone(PHONE)).toBe(PHONE)
    expect(tryNormalizeKenyaPhone('not-a-phone')).toBeNull()
  })

  it('treats only the string true as RESIDENT_SIGNIN_ENABLED', () => {
    expect(isResidentSignInEnabled('true')).toBe(true)
    expect(isResidentSignInEnabled('TRUE')).toBe(true)
    expect(isResidentSignInEnabled('false')).toBe(false)
    expect(isResidentSignInEnabled(undefined)).toBe(false)
    expect(isResidentSignInEnabled('')).toBe(false)
  })

  it('formats the OTP SMS without logging the code in the helper name', () => {
    expect(formatOtpSms('123456')).toContain('123456')
    expect(formatOtpSms('123456')).toContain('Syokimau Estate')
  })
})

describe('B2.05 Send SMS and Before User Created hooks', () => {
  const customers = new FakeCustomerPhoneLookup()
  const sms = new FakeSmsSender()
  let kv: MemoryKv
  const clock = new AsOfClock('2027-01-14T10:00:00+03:00')

  beforeEach(() => {
    customers.clear()
    customers.set({
      customerId: CUSTOMER_A,
      phone: PHONE,
      status: 'ACTIVE',
      accountIds: [ACCOUNT_A, ACCOUNT_A2],
    })
    sms.sent.length = 0
    sms.failNextWith = null
    kv = new MemoryKv(() => clock.now().getTime())
  })

  function deps(overrides: Partial<Parameters<typeof handleSendSmsHook>[2]> = {}) {
    return {
      sendSmsSecret: TEST_HOOK_SECRET,
      beforeUserCreatedSecret: TEST_HOOK_SECRET,
      customAccessTokenSecret: TEST_HOOK_SECRET,
      residentSignInEnabled: true,
      customers,
      sms,
      kv,
      clock,
      clientIp: '203.0.113.10',
      ...overrides,
    }
  }

  it('sends an OTP for an active Customer phone after a valid signature', async () => {
    const rawBody = JSON.stringify({
      user: {
        id: SUBJECT,
        aud: 'authenticated',
        role: 'authenticated',
        phone: PHONE_LOCAL,
      },
      sms: { otp: '654321' },
    })
    const headers = await signedHeaders(rawBody, TEST_HOOK_SECRET, Math.floor(clock.now().getTime() / 1000))
    const result = await handleSendSmsHook(rawBody, headers, deps())
    expect(result.status).toBe(200)
    expect(result.body).toEqual({})
    expect(sms.sent).toHaveLength(1)
    expect(sms.sent[0]?.phone).toBe(PHONE)
    expect(sms.sent[0]?.otp).toBe('654321')
  })

  it('rejects an invalid signature without sending SMS', async () => {
    const rawBody = JSON.stringify({
      user: { id: SUBJECT, aud: 'authenticated', role: 'authenticated', phone: PHONE },
      sms: { otp: '111111' },
    })
    const headers = new Headers({
      'webhook-id': 'x',
      'webhook-timestamp': String(Math.floor(clock.now().getTime() / 1000)),
      'webhook-signature': 'v1,dGFtcGVyZWQ=',
    })
    const result = await handleSendSmsHook(rawBody, headers, deps())
    expect(result.status).toBe(401)
    expect(sms.sent).toHaveLength(0)
  })

  it('returns SIGNIN_DISABLED when RESIDENT_SIGNIN_ENABLED is false (does not block staff)', async () => {
    const rawBody = JSON.stringify({
      user: { id: SUBJECT, aud: 'authenticated', role: 'authenticated', phone: PHONE },
      sms: { otp: '222222' },
    })
    const headers = await signedHeaders(rawBody, TEST_HOOK_SECRET, Math.floor(clock.now().getTime() / 1000))
    const result = await handleSendSmsHook(rawBody, headers, deps({ residentSignInEnabled: false }))
    expect(result.status).toBe(503)
    expect(result.body).toEqual({
      error: { code: 'SIGNIN_DISABLED', message: 'Resident sign-in is not available' },
    })
    expect(sms.sent).toHaveLength(0)

    // Staff Access still works with the kill switch off.
    const bundle = await createTestAuthBundle({ residentSignInEnabled: false })
    bundle.staffUsers.set({
      id: '11111111-1111-4111-8111-111111111111',
      email: 'clerk@example.com',
      role: 'ADMIN',
      active: true,
    })
    const accessToken = await bundle.accessAuth.mintToken({ email: 'clerk@example.com' })
    const app = createApp({ services: bundle.services })
    const staff = await app.request('http://swums.example/admin/me', {
      headers: { 'cf-access-jwt-assertion': accessToken },
    })
    expect(staff.status).toBe(200)
  })

  it('returns 400 for an unknown phone without revealing registration', async () => {
    const rawBody = JSON.stringify({
      user: { id: SUBJECT, aud: 'authenticated', role: 'authenticated', phone: '+254711111111' },
      sms: { otp: '333333' },
    })
    const headers = await signedHeaders(rawBody, TEST_HOOK_SECRET, Math.floor(clock.now().getTime() / 1000))
    const result = await handleSendSmsHook(rawBody, headers, deps())
    expect(result.status).toBe(400)
    expect(result.body).toEqual({
      error: { http_code: 400, message: 'Phone is not registered for this estate.' },
    })
  })

  it('returns 503 + Retry-After when the SMS sender fails', async () => {
    sms.failNextWith = new SmsSendError("Africa's Talking failed", 45)
    const rawBody = JSON.stringify({
      user: { id: SUBJECT, aud: 'authenticated', role: 'authenticated', phone: PHONE },
      sms: { otp: '444444' },
    })
    const headers = await signedHeaders(rawBody, TEST_HOOK_SECRET, Math.floor(clock.now().getTime() / 1000))
    const result = await handleSendSmsHook(rawBody, headers, deps())
    expect(result.status).toBe(503)
    expect(result.headers?.['Retry-After']).toBe('45')
  })

  it('Before User Created allows an active Customer and rejects strangers', async () => {
    const allowBody = JSON.stringify({
      metadata: {
        uuid: crypto.randomUUID(),
        time: '2027-01-14T09:00:00+03:00',
        name: 'before-user-created',
      },
      user: { id: SUBJECT, aud: 'authenticated', role: '', phone: PHONE },
    })
    const allowHeaders = await signedHeaders(
      allowBody,
      TEST_HOOK_SECRET,
      Math.floor(clock.now().getTime() / 1000),
    )
    expect(await handleBeforeUserCreatedHook(allowBody, allowHeaders, deps())).toMatchObject({
      status: 200,
    })

    const denyBody = JSON.stringify({
      metadata: {
        uuid: crypto.randomUUID(),
        time: '2027-01-14T09:00:00+03:00',
        name: 'before-user-created',
      },
      user: { id: SUBJECT, aud: 'authenticated', role: '', phone: '+254722222222' },
    })
    const denyHeaders = await signedHeaders(
      denyBody,
      TEST_HOOK_SECRET,
      Math.floor(clock.now().getTime() / 1000),
    )
    expect(await handleBeforeUserCreatedHook(denyBody, denyHeaders, deps())).toMatchObject({
      status: 400,
    })
  })
})

describe('B2.05 Custom Access Token claims (D7)', () => {
  it('enriches app_metadata with customer_id, account_ids and swums_role RESIDENT', async () => {
    const customers = new FakeCustomerPhoneLookup()
    customers.set({
      customerId: CUSTOMER_A,
      phone: PHONE,
      status: 'ACTIVE',
      accountIds: [ACCOUNT_A, ACCOUNT_A2],
    })
    const clock = new AsOfClock('2027-01-14T10:00:00+03:00')
    const rawBody = JSON.stringify({
      user_id: SUBJECT,
      authentication_method: 'otp',
      claims: {
        aud: 'authenticated',
        exp: 1_800_003_600,
        iat: 1_800_000_000,
        sub: SUBJECT,
        phone: PHONE,
        app_metadata: { provider: 'phone' },
        user_metadata: {},
        role: 'authenticated',
        aal: 'aal1',
        amr: [{ method: 'otp', timestamp: 1_800_000_000 }],
        session_id: '4b938a09-5372-4177-a314-cfa292099ea2',
        is_anonymous: false,
      },
    })
    const headers = await signedHeaders(rawBody, TEST_HOOK_SECRET, Math.floor(clock.now().getTime() / 1000))
    const result = await handleCustomAccessTokenHook(rawBody, headers, {
      sendSmsSecret: TEST_HOOK_SECRET,
      beforeUserCreatedSecret: TEST_HOOK_SECRET,
      customAccessTokenSecret: TEST_HOOK_SECRET,
      residentSignInEnabled: true,
      customers,
      sms: new FakeSmsSender(),
      kv: new MemoryKv(),
      clock,
    })
    expect(result.status).toBe(200)
    const body = result.body as { claims: { role: string; app_metadata: Record<string, unknown> } }
    expect(body.claims.role).toBe('authenticated')
    expect(body.claims.app_metadata.swums_role).toBe('RESIDENT')
    expect(body.claims.app_metadata.customer_id).toBe(CUSTOMER_A)
    expect(body.claims.app_metadata.account_ids).toEqual([ACCOUNT_A, ACCOUNT_A2])
  })
})

describe('B2.05 KV rate limits (AsOfClock)', () => {
  it('enforces OTP per-phone burst and returns Retry-After', async () => {
    const clock = new AsOfClock('2027-01-14T10:00:00+03:00')
    const kv = new MemoryKv(() => clock.now().getTime())
    for (let i = 0; i < OTP_RATE_LIMITS.phoneBurst.limit; i += 1) {
      const ok = await enforceOtpRateLimits({ kv, phone: PHONE, ip: '1.1.1.1', clock })
      expect(ok.allowed).toBe(true)
    }
    const denied = await enforceOtpRateLimits({ kv, phone: PHONE, ip: '1.1.1.1', clock })
    expect(denied.allowed).toBe(false)
    if (!denied.allowed) {
      expect(denied.retryAfterSeconds).toBeGreaterThan(0)
    }
  })

  it('enforces STK and signed-link windows independently', async () => {
    const clock = new AsOfClock('2027-01-14T10:00:00+03:00')
    const kv = new MemoryKv(() => clock.now().getTime())

    for (let i = 0; i < 5; i += 1) {
      expect(
        (await enforceStkInitiateRateLimits({ kv, accountId: ACCOUNT_A, ip: '2.2.2.2', clock })).allowed,
      ).toBe(true)
    }
    const stkDenied = await enforceStkInitiateRateLimits({
      kv,
      accountId: ACCOUNT_A,
      ip: '2.2.2.2',
      clock,
    })
    expect(stkDenied.allowed).toBe(false)

    const linkKv = new MemoryKv(() => clock.now().getTime())
    for (let i = 0; i < 60; i += 1) {
      expect(
        (await enforceSignedLinkViewRateLimits({ kv: linkKv, tokenId: 'tok', ip: '3.3.3.3', clock }))
          .allowed,
      ).toBe(true)
    }
    expect(
      (await enforceSignedLinkViewRateLimits({ kv: linkKv, tokenId: 'tok', ip: '3.3.3.3', clock }))
        .allowed,
    ).toBe(false)
  })

  it('checkRateLimit peeks without incrementing when peek=true', async () => {
    const clock = new AsOfClock('2027-01-14T10:00:00+03:00')
    const kv = new MemoryKv(() => clock.now().getTime())
    const window = { name: 'peek_test', limit: 1, windowSeconds: 60 }
    const peek = await checkRateLimit({ kv, subject: 's', window, clock, peek: true })
    expect(peek.allowed).toBe(true)
    const again = await checkRateLimit({ kv, subject: 's', window, clock, peek: true })
    expect(again.allowed).toBe(true)
    await checkRateLimit({ kv, subject: 's', window, clock })
    const denied = await checkRateLimit({ kv, subject: 's', window, clock })
    expect(denied.allowed).toBe(false)
  })
})

describe('INV-16 / INV-17 end-to-end with B2.05 kill switch and ownership', () => {
  it('INV-17: resident JWT is rejected on staff endpoints; staff Access still works', async () => {
    const bundle = await createTestAuthBundle({ residentSignInEnabled: true })
    bundle.staffUsers.set({
      id: '11111111-1111-4111-8111-111111111111',
      email: 'clerk@example.com',
      role: 'BILLING_CLERK',
      active: true,
    })
    const customerToken = await bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE,
    })
    const accessToken = await bundle.accessAuth.mintToken({ email: 'clerk@example.com' })
    const app = createApp({ services: bundle.services })

    const cross = await app.request('http://swums.example/admin/me', {
      headers: { authorization: `Bearer ${customerToken}` },
    })
    expect(cross.status).toBe(401)

    const staff = await app.request('http://swums.example/admin/me', {
      headers: { 'cf-access-jwt-assertion': accessToken },
    })
    expect(staff.status).toBe(200)
  })

  it('INV-16 / INV-17: resident cannot access another customer account (ownership)', () => {
    const denied = assertCustomerOwnsResource(CUSTOMER_A, CUSTOMER_B)
    expect(denied).toEqual({ ok: false, code: 'NOT_FOUND', message: 'Resource not found' })
    expect(assertCustomerOwnsResource(CUSTOMER_A, CUSTOMER_A)).toEqual({ ok: true })
  })

  it('portal answers SIGNIN_DISABLED when the kill switch is off', async () => {
    const bundle = await createTestAuthBundle({ residentSignInEnabled: false })
    const token = await bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE,
    })
    const app = createApp({ services: bundle.services })
    const response = await app.request('http://swums.example/portal/me', {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: { code: 'SIGNIN_DISABLED', message: 'Resident sign-in is not available' },
    })
  })
})

describe('B2.05 contract route registration', () => {
  it('registers hook implementations (no longer 501)', async () => {
    const customers = new FakeCustomerPhoneLookup()
    customers.set({
      customerId: CUSTOMER_A,
      phone: PHONE,
      status: 'ACTIVE',
      accountIds: [ACCOUNT_A],
    })
    const sms = new FakeSmsSender()
    const kv = new MemoryKv()
    const clock = new AsOfClock('2027-01-14T10:00:00+03:00')
    const implementations = createAuthHookImplementations({
      customers,
      sms,
      kv,
      clock,
      residentSignInEnabled: true,
      secrets: {
        sendSms: TEST_HOOK_SECRET,
        beforeUserCreated: TEST_HOOK_SECRET,
        customAccessToken: TEST_HOOK_SECRET,
      },
    })
    const app = createContractApp(implementations)
    const rawBody = JSON.stringify({
      user: { id: SUBJECT, aud: 'authenticated', role: 'authenticated', phone: PHONE },
      sms: { otp: '999999' },
    })
    const now = Math.floor(clock.now().getTime() / 1000)
    const headers = await signedHeaders(rawBody, TEST_HOOK_SECRET, now)
    const response = await app.request('http://swums.example/hooks/send-sms', {
      method: 'POST',
      headers,
      body: rawBody,
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({})
    expect(sms.sent).toHaveLength(1)
  })
})

describe.skipIf(!databaseUrl)('B2.05 Postgres customer lookup (app_rw)', () => {
  const suffix = `${process.pid}_${Date.now()}`
  const dbName = `swums_b205_${suffix}`
  let appRw: pg.Client

  function urlFor(database: string, role?: string): string {
    const url = new URL(databaseUrl!)
    url.pathname = `/${database}`
    if (role) {
      url.username = role
      url.password = ''
    }
    return url.toString()
  }

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: databaseUrl })
    await admin.connect()
    await admin.query(`CREATE DATABASE ${dbName}`)
    await admin.end()

    const { runMigrations } = await import('../scripts/migration-runner')
    const { fileURLToPath } = await import('node:url')
    const dbRoot = fileURLToPath(new URL('../db', import.meta.url))
    await runMigrations({
      root: dbRoot,
      sets: ['bootstrap', 'migrations', 'grants'],
      adminUrl: urlFor(dbName),
      migratorUrl: urlFor(dbName, 'migrator'),
    })

    appRw = new pg.Client({ connectionString: urlFor(dbName, 'app_rw') })
    await appRw.connect()
  }, 120_000)

  afterAll(async () => {
    await appRw?.end().catch(() => undefined)
    const drop = new pg.Client({ connectionString: databaseUrl })
    await drop.connect()
    await drop.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
    await drop.end()
  })

  it('finds an ACTIVE customer by phone and lists ACTIVE account ids', async () => {
    const { PostgresCustomerPhoneLookup } = await import('../apps/api/src/modules/auth/customers')
    const { asSqlClient } = await import('../apps/api/src/modules/payments/db')
    const phone = '+254700000399'
    const customer = await appRw.query<{ id: string }>(
      `INSERT INTO customers (name, phone, status)
       VALUES ('B2.05 Synthetic', $1, 'ACTIVE')
       RETURNING id`,
      [phone],
    )
    const customerId = customer.rows[0]!.id
    const property = await appRw.query<{ id: string }>(
      `INSERT INTO properties (address) VALUES ('House B205') RETURNING id`,
    )
    const account = await appRw.query<{ id: string }>(
      `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, status)
       VALUES ('B205', $1, $2, '2026-11-01', 'ACTIVE')
       RETURNING id`,
      [customerId, property.rows[0]!.id],
    )

    const lookup = new PostgresCustomerPhoneLookup(asSqlClient(appRw))
    const found = await lookup.findActiveByPhone('0700000399')
    expect(found?.customerId).toBe(customerId)
    expect(found?.accountIds).toEqual([account.rows[0]!.id])
  })
})
