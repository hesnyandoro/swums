/**
 * B1.18 — M1 hardening fault-injection tests.
 * INV-02: R2-before-queue callback path.
 * INV-01 / INV-03: inbox consumer under Postgres outage and mid-transaction crash.
 * INV-04 / INV-03: DLQ R2 listing, replay, dismiss while Postgres is down.
 */
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { examplePathToken } from '@swums/api-contract'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import { accountBalance, postLedgerEntry, wholeShillingsToLedgerMoney } from '../apps/api/src/modules/ledger'
import { asSqlClient, connectAppRw } from '../apps/api/src/modules/payments/db'
import {
  DEAD_LETTER_QUEUE_NAME,
  deadLetterHandledR2Key,
  deadLetterR2Key,
  dismissDeadLetter,
  handleMpesaInbox,
  handleMpesaInboxDlq,
  inboxRetryDelaySeconds,
  ingestParsedPayment,
  listDeadLettersFromR2,
  parseC2bPayload,
  persistRawCallbackThenEnqueue,
  rawCallbackR2Key,
  readDeadLetterObject,
  replayDeadLetter,
  writeDeadLetterObject,
  type IngestHooks,
  type MpesaInboxMessage,
} from '../apps/api/src/modules/payments'
import { runMigrations, type SetName } from '../scripts/migration-runner'

const C2B_TOKEN = examplePathToken
const STK_TOKEN = 'example-stk-path-token-not-real'
const NOW = new Date('2027-01-14T09:30:00.000Z')

const c2bBody = {
  TransactionType: 'Pay Bill',
  TransID: 'TESTTXB11801',
  TransTime: '20270114093000',
  TransAmount: '720.00',
  BusinessShortCode: '174379',
  BillRefNumber: 'H18',
  MSISDN: '254700000218',
  FirstName: 'TEST',
}

type StoredObject = { body: string; size: number }

function createMemoryR2(options?: { failPut?: boolean }) {
  const store = new Map<string, StoredObject>()
  const put = vi.fn(async (key: string, value: string | ArrayBuffer | ReadableStream | Blob | null) => {
    if (options?.failPut) throw new Error('R2 put failed (injected)')
    const body = typeof value === 'string' ? value : String(value)
    store.set(key, { body, size: body.length })
    return { key, size: body.length } as R2Object
  })
  const get = vi.fn(async (key: string) => {
    const found = store.get(key)
    if (!found) return null
    return {
      key,
      size: found.size,
      uploaded: NOW,
      text: async () => found.body,
    } as unknown as R2ObjectBody
  })
  const head = vi.fn(async (key: string) => {
    const found = store.get(key)
    if (!found) return null
    return { key, size: found.size } as R2Object
  })
  const list = vi.fn(async (opts?: R2ListOptions) => {
    const prefix = opts?.prefix ?? ''
    const keys = [...store.keys()].filter((key) => key.startsWith(prefix)).sort()
    let startIndex = 0
    if (opts?.cursor) {
      const at = keys.indexOf(opts.cursor)
      startIndex = at >= 0 ? at + 1 : 0
    }
    const limit = opts?.limit ?? 1000
    const sliced = keys.slice(startIndex, startIndex + limit)
    const objects = sliced.map((key) => ({
      key,
      size: store.get(key)!.size,
      uploaded: NOW,
    }))
    const truncated = startIndex + objects.length < keys.length
    return {
      objects,
      truncated,
      cursor: truncated ? objects[objects.length - 1]?.key : undefined,
    } as R2Objects
  })
  return { bucket: { put, get, head, list } as unknown as R2Bucket, store, put, get, head, list }
}

function createQueueRecorder(options?: { failSend?: boolean }) {
  const sends: MpesaInboxMessage[] = []
  const send = vi.fn(async (body: MpesaInboxMessage) => {
    if (options?.failSend) throw new Error('queue send failed (injected)')
    sends.push(body)
  })
  return { queue: { send } as unknown as Queue<MpesaInboxMessage>, sends, send }
}

function throwingHyperdrive(): Hyperdrive {
  return new Proxy({} as Hyperdrive, {
    get(_target, prop) {
      throw new Error(`HYPERDRIVE.${String(prop)} must not be touched`)
    },
  })
}

function testEnv(overrides: Partial<Env> & Pick<Env, 'OBJECTS' | 'MPESA_INBOX'>): Env {
  return {
    HYPERDRIVE: throwingHyperdrive(),
    HYPERDRIVE_CACHED: throwingHyperdrive(),
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) } as unknown as Env['ASSETS'],
    SMS_OUTBOX: { send: async () => undefined } as unknown as Env['SMS_OUTBOX'],
    PDF_OUTBOX: { send: async () => undefined } as unknown as Env['PDF_OUTBOX'],
    ENVIRONMENT: 'test',
    RESIDENT_SIGNIN_ENABLED: 'false',
    AS_OF_CLOCK_ENABLED: 'true',
    CUSTOMER_AUTH_ADAPTER: 'fake',
    PAYMENTS_MODE: 'mock',
    SMS_MODE: 'mock',
    CF_ACCESS_TEAM_DOMAIN: 'placeholder.cloudflareaccess.com',
    CF_ACCESS_AUD: '0000000000000000000000000000000b',
    REAL_RESIDENT_DATA: 'false',
    DARAJA_C2B_CALLBACK_TOKEN: C2B_TOKEN,
    DARAJA_STK_CALLBACK_TOKEN: STK_TOKEN,
    ...overrides,
  }
}

async function postCallback(path: string, body: unknown, env: Env) {
  return createApp().request(
    `http://127.0.0.1${path}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    env,
  )
}

describe('INV-02 B1.18 fault: callback R2-before-queue', () => {
  it('INV-02: R2 failure returns non-2xx and never enqueues', async () => {
    const r2 = createMemoryR2({ failPut: true })
    const queue = createQueueRecorder()
    const env = testEnv({ OBJECTS: r2.bucket, MPESA_INBOX: queue.queue })

    const response = await postCallback(`/cb/daraja/c2b/${C2B_TOKEN}`, c2bBody, env)
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(response.status).toBeLessThan(600)
    expect(queue.send).not.toHaveBeenCalled()
    expect(r2.store.size).toBe(0)
  })

  it('INV-02: queue failure after R2 leaves the raw payload durably in R2', async () => {
    const r2 = createMemoryR2()
    const queue = createQueueRecorder({ failSend: true })
    const env = testEnv({ OBJECTS: r2.bucket, MPESA_INBOX: queue.queue })

    const response = await postCallback(`/cb/daraja/c2b/${C2B_TOKEN}`, c2bBody, env)
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(queue.send).toHaveBeenCalledTimes(1)
    expect(queue.sends).toHaveLength(0)

    const key = rawCallbackR2Key('TESTTXB11801')
    expect(r2.store.has(key)).toBe(true)
    expect(r2.store.get(key)?.body).toContain('"TransID":"TESTTXB11801"')

    // Same contract via the helper used by the handler.
    const r2b = createMemoryR2()
    const queueB = createQueueRecorder({ failSend: true })
    await expect(
      persistRawCallbackThenEnqueue({
        objects: r2b.bucket,
        queue: queueB.queue,
        kind: 'daraja_c2b',
        correlationId: 'TESTTXB11802',
        rawBody: JSON.stringify(c2bBody),
        now: NOW,
      }),
    ).rejects.toThrow(/queue send failed/)
    expect(r2b.store.has(rawCallbackR2Key('TESTTXB11802', NOW))).toBe(true)
    expect(queueB.sends).toHaveLength(0)
  })
})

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

describe.skipIf(!baseUrl)('INV-01 INV-03 B1.18 fault: queue & DB outages', () => {
  const database = `swums_b118_fault_${suffix}`
  let admin: pg.Client
  let app: pg.Client
  let staffId: string
  let tariffId: string
  let billingRunId: string
  let customerId: string
  let propertyId: string
  let accountNumber: string
  let accountId: string

  beforeAll(async () => {
    await createDatabase(database)
    await migrate(database)
    admin = await connect(database)
    app = await connect(database, 'app_rw')

    staffId = (
      await app.query<{ id: string }>(
        "INSERT INTO staff_users (email, role) VALUES ('fault@example.invalid', 'ADMIN') RETURNING id",
      )
    ).rows[0]!.id
    customerId = (
      await app.query<{ id: string }>(
        "INSERT INTO customers (name, phone) VALUES ('Synthetic Fault Resident', '+254700000219') RETURNING id",
      )
    ).rows[0]!.id
    propertyId = (
      await app.query<{ id: string }>(
        "INSERT INTO properties (address, owner_customer_id) VALUES ('Synthetic Estate, House F18', $1) RETURNING id",
        [customerId],
      )
    ).rows[0]!.id
    tariffId = (
      await app.query<{ id: string }>(
        `INSERT INTO tariffs (name, version, customer_category, effective_date, source)
         VALUES ('Domestic', 1, 'DOMESTIC', '2024-03-08', 'GN 2703') RETURNING id`,
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3) VALUES
         ($1, 1, 6, 120), ($1, 2, NULL, 135)`,
      [tariffId],
    )
    await app.query(
      "UPDATE tariffs SET status = 'PUBLISHED', published_at = now(), published_by = $2 WHERE id = $1",
      [tariffId, staffId],
    )
    billingRunId = (
      await app.query<{ id: string }>(
        `INSERT INTO billing_runs (billing_period, status, initiated_by)
         VALUES ('2027-01', 'APPROVED', $1) RETURNING id`,
        [staffId],
      )
    ).rows[0]!.id

    accountNumber = 'H18F'
    accountId = (
      await app.query<{ id: string }>(
        `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
         VALUES ($1, $2, $3, '2026-11-10', '2026-11-10') RETURNING id`,
        [accountNumber, customerId, propertyId],
      )
    ).rows[0]!.id

    const invoiceId = (
      await app.query<{ id: string }>(
        `INSERT INTO invoices (
           invoice_number, account_id, billing_run_id, billing_period, period_start, period_end,
           tariff_id, usage_m3, total_amount_kes, due_date, proof_cutoff_date, status
         ) VALUES (
           'INV-B118-FAULT', $1, $2, '2027-01', '2026-12-25'::date, '2027-01-25'::date,
           $3, 6, 720, '2027-02-15'::date, '2027-02-12'::date, 'DRAFT'
         ) RETURNING id`,
        [accountId, billingRunId, tariffId],
      )
    ).rows[0]!.id
    await app.query(
      `INSERT INTO invoice_lines (invoice_id, line_type, description, amount_kes)
       VALUES ($1, 'WATER', 'Water charge', 720)`,
      [invoiceId],
    )
    await app.query(
      `UPDATE invoices SET status = 'POSTED', posted_at = '2027-02-01T09:00:00+03' WHERE id = $1`,
      [invoiceId],
    )
    await app.query('BEGIN')
    try {
      await postLedgerEntry(app, {
        accountId,
        entryType: 'INVOICE',
        amountKes: wholeShillingsToLedgerMoney('720'),
        referenceType: 'INVOICE',
        referenceId: invoiceId,
        postedAt: '2027-02-01T09:00:00+03',
        createdBy: staffId,
      })
      await app.query('COMMIT')
    } catch (error) {
      await app.query('ROLLBACK')
      throw error
    }
  }, 60_000)

  afterAll(async () => {
    await Promise.all([admin?.end(), app?.end()])
    await dropDatabase(database)
  })

  function inboxMessage(correlationId: string): MpesaInboxMessage {
    return {
      version: 1,
      kind: 'daraja_c2b',
      correlationId,
      r2Key: `raw-callbacks/2027-01-14/${correlationId}.json`,
      receivedAt: '2027-01-14T06:30:01.000Z',
    }
  }

  function mockQueueMessage(body: MpesaInboxMessage, attempts: number) {
    return {
      id: randomUUID(),
      timestamp: new Date('2027-01-14T06:30:02.000Z'),
      attempts,
      body,
      ack: vi.fn(),
      retry: vi.fn(),
    }
  }

  function rawFor(transId: string): string {
    return JSON.stringify({
      ...c2bBody,
      TransID: transId,
      BillRefNumber: accountNumber,
      TransAmount: '720',
    })
  }

  it('INV-03: Postgres outage during mpesa-inbox retries with delaySeconds and does not ack', async () => {
    const attempts = 4
    const body = inboxMessage('TESTTXDBOUT01')
    const message = mockQueueMessage(body, attempts)
    const batch = {
      queue: 'mpesa-inbox',
      messages: [message],
    } as unknown as MessageBatch<MpesaInboxMessage>

    await handleMpesaInbox(batch, {} as Env, {
      readRawBody: async () => rawFor('TESTTXDBOUT01'),
      withSql: async () => {
        const err = new Error('connect ECONNREFUSED 127.0.0.1:5432') as Error & { code: string }
        err.code = 'ECONNREFUSED'
        throw err
      },
    })

    expect(message.ack).not.toHaveBeenCalled()
    expect(message.retry).toHaveBeenCalledTimes(1)
    expect(message.retry).toHaveBeenCalledWith({ delaySeconds: inboxRetryDelaySeconds(attempts) })
  })

  it('INV-01 INV-03: after DB recovers, retried message commits payment+ledger+allocation+receipt exactly once', async () => {
    const transId = 'TESTTXRECOVER1'
    const body = inboxMessage(transId)
    const message = mockQueueMessage(body, 2)
    const batch = {
      queue: 'mpesa-inbox',
      messages: [message],
    } as unknown as MessageBatch<MpesaInboxMessage>

    let dbUp = false
    const enqueueReceiptSms = vi.fn(async () => undefined)

    // First delivery: DB down → retry, no ack.
    await handleMpesaInbox(batch, {} as Env, {
      readRawBody: async () => rawFor(transId),
      withSql: async () => {
        const err = new Error('temporarily unavailable') as Error & { code: string }
        err.code = 'ECONNREFUSED'
        throw err
      },
      enqueueReceiptSms,
    })
    expect(message.ack).not.toHaveBeenCalled()
    expect(message.retry).toHaveBeenCalledWith({ delaySeconds: inboxRetryDelaySeconds(2) })

    // Second delivery: DB recovered → commit once.
    dbUp = true
    message.ack.mockClear()
    message.retry.mockClear()
    await handleMpesaInbox(batch, {} as Env, {
      readRawBody: async () => rawFor(transId),
      withSql: async (work) => {
        expect(dbUp).toBe(true)
        const client = await connectAppRw(urlFor(database, 'app_rw'))
        try {
          return await work(asSqlClient(client))
        } finally {
          await client.end()
        }
      },
      enqueueReceiptSms,
    })
    expect(message.retry).not.toHaveBeenCalled()
    expect(message.ack).toHaveBeenCalledTimes(1)
    expect(enqueueReceiptSms).toHaveBeenCalledTimes(1)

    // Redelivery after ack must be a duplicate with no second ledger/receipt.
    message.ack.mockClear()
    await handleMpesaInbox(batch, {} as Env, {
      readRawBody: async () => rawFor(transId),
      withSql: async (work) => {
        const client = await connectAppRw(urlFor(database, 'app_rw'))
        try {
          return await work(asSqlClient(client))
        } finally {
          await client.end()
        }
      },
      enqueueReceiptSms,
    })
    expect(message.ack).toHaveBeenCalledTimes(1)

    const counts = await app.query<{ p: string; l: string; a: string; n: string }>(
      `SELECT
         (SELECT count(*)::text FROM payments WHERE transaction_ref = $1) AS p,
         (SELECT count(*)::text FROM ledger_entries e
            JOIN payments p ON p.id = e.reference_id
           WHERE e.entry_type = 'PAYMENT' AND p.transaction_ref = $1) AS l,
         (SELECT count(*)::text FROM allocations a
            JOIN ledger_entries e ON e.id = a.credit_entry_id
            JOIN payments p ON p.id = e.reference_id
           WHERE p.transaction_ref = $1) AS a,
         (SELECT count(*)::text FROM notifications n
            JOIN payments p ON p.id = n.payment_id
           WHERE n.kind = 'RECEIPT' AND p.transaction_ref = $1) AS n`,
      [transId],
    )
    expect(counts.rows[0]).toEqual({ p: '1', l: '1', a: '1', n: '1' })
    expect(await accountBalance(app, accountId)).toBe('0.00')
  })

  it('INV-01: mid-transaction failure rolls back with zero partial rows', async () => {
    const transId = 'TESTTXMIDFAIL1'
    const parsed = parseC2bPayload(JSON.parse(rawFor(transId)))
    const hooks: IngestHooks = {
      afterAllocation: () => {
        throw new Error('injected mid-transaction failure after allocation')
      },
    }

    await app.query('BEGIN')
    try {
      await expect(ingestParsedPayment(app, parsed, hooks)).rejects.toThrow(/injected mid-transaction/)
      await app.query('ROLLBACK')
    } catch (error) {
      await app.query('ROLLBACK')
      throw error
    }

    const mid = await app.query<{ p: string; l: string; n: string }>(
      `SELECT
         (SELECT count(*)::text FROM payments WHERE transaction_ref = $1) AS p,
         (SELECT count(*)::text FROM ledger_entries WHERE reference_type = 'PAYMENT'
            AND reference_id IN (SELECT id FROM payments WHERE transaction_ref = $1)) AS l,
         (SELECT count(*)::text FROM notifications WHERE kind = 'RECEIPT'
            AND payment_id IN (SELECT id FROM payments WHERE transaction_ref = $1)) AS n`,
      [transId],
    )
    expect(mid.rows[0]).toEqual({ p: '0', l: '0', n: '0' })
  })
})

describe('INV-03 INV-04 B1.18 fault: DLQ R2 listing & replay while Postgres is down', () => {
  const RAW_BODY = JSON.stringify({ TransID: 'QAB118DLQ01', TransAmount: '720.00' })
  const INBOX_MESSAGE: MpesaInboxMessage = {
    version: 1,
    kind: 'daraja_c2b',
    correlationId: 'QAB118DLQ01',
    r2Key: 'raw-callbacks/2027-01-14/QAB118DLQ01.json',
    receivedAt: '2027-01-14T09:00:00.000Z',
  }

  function dlqMessage(body: MpesaInboxMessage, options?: { id?: string; attempts?: number }) {
    const ack = vi.fn()
    const retry = vi.fn()
    const message = {
      id: options?.id ?? 'queue-msg-dlq-1',
      timestamp: NOW,
      body,
      attempts: options?.attempts ?? 101,
      ack,
      retry,
    } as unknown as Message<MpesaInboxMessage>
    return { message, ack, retry }
  }

  function dlqBatch(messages: Message<MpesaInboxMessage>[]): MessageBatch<MpesaInboxMessage> {
    return {
      queue: DEAD_LETTER_QUEUE_NAME,
      messages,
      metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
      ackAll: vi.fn(),
      retryAll: vi.fn(),
    } as unknown as MessageBatch<MpesaInboxMessage>
  }

  it('INV-03 INV-04: exhausted retries write R2 dead-letter; list works with Postgres down; replay keeps r2Key', async () => {
    const r2 = createMemoryR2()
    await r2.bucket.put(INBOX_MESSAGE.r2Key, RAW_BODY)
    const { message, ack, retry } = dlqMessage(INBOX_MESSAGE)
    const env = testEnv({
      OBJECTS: r2.bucket,
      MPESA_INBOX: createQueueRecorder().queue,
    })

    await handleMpesaInboxDlq(dlqBatch([message]), env, { now: NOW })
    expect(ack).toHaveBeenCalledOnce()
    expect(retry).not.toHaveBeenCalled()

    const key = deadLetterR2Key('QAB118DLQ01', NOW)
    expect(key).toBe('dead-letter/mpesa-inbox/2027-01-14/QAB118DLQ01.json')
    const stored = await readDeadLetterObject(r2.bucket, key)
    expect(stored?.object.message).toEqual(INBOX_MESSAGE)
    expect(stored?.object.rawBody).toBe(RAW_BODY)

    // Admin list with Hyperdrive throwing (Postgres completely down).
    const page = await listDeadLettersFromR2({ objects: r2.bucket, openOnly: true })
    expect(page.items.map((item) => item.key)).toEqual([key])

    const bundle = await createTestAuthBundle()
    bundle.staffUsers.set({
      id: '11111111-1111-4111-8111-111111111118',
      email: 'admin@example.com',
      role: 'ADMIN',
      active: true,
    })
    const accessToken = await bundle.accessAuth.mintToken({ email: 'admin@example.com' })
    const hono = createApp({ services: bundle.services })
    const listResponse = await hono.request(
      'http://swums.example/admin/dead-letters?open_only=true',
      { headers: { 'cf-access-jwt-assertion': accessToken } },
      env,
    )
    expect(listResponse.status).toBe(200)

    // Replay re-enqueues onto mpesa-inbox with the original r2Key; original object untouched.
    const recorder = createQueueRecorder()
    const before = r2.store.get(key)!.body
    const replayed = await replayDeadLetter({
      objects: r2.bucket,
      queue: recorder.queue,
      key,
      by: 'admin@example.com',
      now: new Date('2027-01-14T12:30:00.000Z'),
    })
    expect(recorder.sends).toEqual([INBOX_MESSAGE])
    expect(recorder.sends[0]?.r2Key).toBe(INBOX_MESSAGE.r2Key)
    expect(r2.store.get(key)!.body).toBe(before)
    expect(r2.store.has(deadLetterHandledR2Key(key))).toBe(true)
    expect(replayed.handled?.action).toBe('REPLAYED')
  })

  it('INV-04: dismissed dead letters stay auditable without mutating original R2 objects', async () => {
    const r2 = createMemoryR2()
    const key = (
      await writeDeadLetterObject(r2.bucket, {
        message: { ...INBOX_MESSAGE, correlationId: 'QAB118DLQ02', r2Key: 'raw-callbacks/2027-01-14/QAB118DLQ02.json' },
        queueMessageId: 'queue-msg-dlq-2',
        attempts: 101,
        now: NOW,
        rawBody: RAW_BODY,
      })
    ).key
    const before = r2.store.get(key)!.body

    const result = await dismissDeadLetter({
      objects: r2.bucket,
      key,
      by: 'admin@example.com',
      reason: 'Hardening dismiss: poison inspected',
      now: new Date('2027-01-14T13:00:00.000Z'),
    })

    expect(r2.store.get(key)!.body).toBe(before)
    expect(result.handled).toEqual({
      action: 'DISMISSED',
      by: 'admin@example.com',
      at: '2027-01-14T13:00:00.000Z',
      reason: 'Hardening dismiss: poison inspected',
    })
    expect(r2.store.has(deadLetterHandledR2Key(key))).toBe(true)

    const open = await listDeadLettersFromR2({ objects: r2.bucket, openOnly: true })
    expect(open.items.find((item) => item.key === key)).toBeUndefined()

    const all = await listDeadLettersFromR2({ objects: r2.bucket, openOnly: false })
    const dismissed = all.items.find((item) => item.key === key)
    expect(dismissed?.handled?.action).toBe('DISMISSED')
  })

  it('INV-01 INV-04: replayed dead letter ingests cleanly once the database returns', async () => {
    if (!baseUrl) return

    const database = `swums_b118_replay_${suffix}`
    await createDatabase(database)
    await migrate(database)
    const localApp = await connect(database, 'app_rw')
    try {
      const staffId = (
        await localApp.query<{ id: string }>(
          "INSERT INTO staff_users (email, role) VALUES ('replay@example.invalid', 'ADMIN') RETURNING id",
        )
      ).rows[0]!.id
      const customerId = (
        await localApp.query<{ id: string }>(
          "INSERT INTO customers (name, phone) VALUES ('Synthetic Replay Resident', '+254700000220') RETURNING id",
        )
      ).rows[0]!.id
      const propertyId = (
        await localApp.query<{ id: string }>(
          "INSERT INTO properties (address, owner_customer_id) VALUES ('Synthetic Estate, House R18', $1) RETURNING id",
          [customerId],
        )
      ).rows[0]!.id
      const tariffId = (
        await localApp.query<{ id: string }>(
          `INSERT INTO tariffs (name, version, customer_category, effective_date, source)
           VALUES ('Domestic', 1, 'DOMESTIC', '2024-03-08', 'GN 2703') RETURNING id`,
        )
      ).rows[0]!.id
      await localApp.query(
        `INSERT INTO tariff_slabs (tariff_id, slab_no, upper_m3, rate_per_m3) VALUES
           ($1, 1, 6, 120), ($1, 2, NULL, 135)`,
        [tariffId],
      )
      await localApp.query(
        "UPDATE tariffs SET status = 'PUBLISHED', published_at = now(), published_by = $2 WHERE id = $1",
        [tariffId, staffId],
      )
      const billingRunId = (
        await localApp.query<{ id: string }>(
          `INSERT INTO billing_runs (billing_period, status, initiated_by)
           VALUES ('2027-01', 'APPROVED', $1) RETURNING id`,
          [staffId],
        )
      ).rows[0]!.id
      const acctNumber = 'H18R'
      const acctId = (
        await localApp.query<{ id: string }>(
          `INSERT INTO accounts (account_number, customer_id, property_id, opened_on, opening_balance_date)
           VALUES ($1, $2, $3, '2026-11-10', '2026-11-10') RETURNING id`,
          [acctNumber, customerId, propertyId],
        )
      ).rows[0]!.id
      const invoiceId = (
        await localApp.query<{ id: string }>(
          `INSERT INTO invoices (
             invoice_number, account_id, billing_run_id, billing_period, period_start, period_end,
             tariff_id, usage_m3, total_amount_kes, due_date, proof_cutoff_date, status
           ) VALUES (
             'INV-B118-REPLAY', $1, $2, '2027-01', '2026-12-25'::date, '2027-01-25'::date,
             $3, 6, 720, '2027-02-15'::date, '2027-02-12'::date, 'DRAFT'
           ) RETURNING id`,
          [acctId, billingRunId, tariffId],
        )
      ).rows[0]!.id
      await localApp.query(
        `INSERT INTO invoice_lines (invoice_id, line_type, description, amount_kes)
         VALUES ($1, 'WATER', 'Water charge', 720)`,
        [invoiceId],
      )
      await localApp.query(
        `UPDATE invoices SET status = 'POSTED', posted_at = '2027-02-01T09:00:00+03' WHERE id = $1`,
        [invoiceId],
      )
      await localApp.query('BEGIN')
      try {
        await postLedgerEntry(localApp, {
          accountId: acctId,
          entryType: 'INVOICE',
          amountKes: wholeShillingsToLedgerMoney('720'),
          referenceType: 'INVOICE',
          referenceId: invoiceId,
          postedAt: '2027-02-01T09:00:00+03',
          createdBy: staffId,
        })
        await localApp.query('COMMIT')
      } catch (error) {
        await localApp.query('ROLLBACK')
        throw error
      }

      const transId = 'TESTTXREPLAY01'
      const r2Key = `raw-callbacks/2027-01-14/${transId}.json`
      const message: MpesaInboxMessage = {
        version: 1,
        kind: 'daraja_c2b',
        correlationId: transId,
        r2Key,
        receivedAt: '2027-01-14T09:00:00.000Z',
      }
      const raw = JSON.stringify({
        ...c2bBody,
        TransID: transId,
        BillRefNumber: acctNumber,
        TransAmount: '720',
      })

      const r2 = createMemoryR2()
      await r2.bucket.put(r2Key, raw)
      const deadKey = (
        await writeDeadLetterObject(r2.bucket, {
          message,
          queueMessageId: 'queue-msg-replay',
          attempts: 101,
          now: NOW,
          rawBody: raw,
        })
      ).key

      const recorder = createQueueRecorder()
      await replayDeadLetter({
        objects: r2.bucket,
        queue: recorder.queue,
        key: deadKey,
        by: 'admin@example.com',
        now: new Date('2027-01-14T14:00:00.000Z'),
      })
      expect(recorder.sends[0]?.r2Key).toBe(r2Key)

      const queueMessage = {
        id: randomUUID(),
        timestamp: NOW,
        attempts: 1,
        body: recorder.sends[0]!,
        ack: vi.fn(),
        retry: vi.fn(),
      }
      await handleMpesaInbox(
        { queue: 'mpesa-inbox', messages: [queueMessage] } as unknown as MessageBatch<MpesaInboxMessage>,
        {} as Env,
        {
          readRawBody: async (key) => {
            const obj = await r2.bucket.get(key)
            return obj ? await obj.text() : null
          },
          withSql: async (work) => {
            const client = await connectAppRw(urlFor(database, 'app_rw'))
            try {
              return await work(asSqlClient(client))
            } finally {
              await client.end()
            }
          },
        },
      )
      expect(queueMessage.ack).toHaveBeenCalledTimes(1)
      expect(queueMessage.retry).not.toHaveBeenCalled()

      const payments = await localApp.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM payments WHERE transaction_ref = $1`,
        [transId],
      )
      expect(payments.rows[0]?.count).toBe('1')
      expect(await accountBalance(localApp, acctId)).toBe('0.00')
    } finally {
      await localApp.end()
      await dropDatabase(database)
    }
  })
})
