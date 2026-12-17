import { describe, expect, it, vi } from 'vitest'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import {
  DEAD_LETTER_QUEUE_NAME,
  deadLetterHandledR2Key,
  deadLetterR2Key,
  dismissDeadLetter,
  handleMpesaInboxDlq,
  listDeadLettersFromR2,
  parseDeadLetterKey,
  readDeadLetterObject,
  replayDeadLetter,
  writeDeadLetterObject,
  type MpesaInboxMessage,
} from '../apps/api/src/modules/payments'

const NOW = new Date('2027-01-14T09:30:00.000Z')
const RAW_BODY = JSON.stringify({ TransID: 'QAB1C2D3E4', TransAmount: '3370.00' })
const INBOX_MESSAGE: MpesaInboxMessage = {
  version: 1,
  kind: 'daraja_c2b',
  correlationId: 'QAB1C2D3E4',
  r2Key: 'raw-callbacks/2027-01-14/QAB1C2D3E4.json',
  receivedAt: '2027-01-14T09:00:00.000Z',
}

type StoredObject = {
  body: string
  size: number
  customMetadata?: Record<string, string>
}

function createMemoryR2() {
  const store = new Map<string, StoredObject>()
  const put = vi.fn(async (key: string, value: string | ArrayBuffer | ReadableStream | Blob | null) => {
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
  const list = vi.fn(async (options?: R2ListOptions) => {
    const prefix = options?.prefix ?? ''
    const keys = [...store.keys()].filter((key) => key.startsWith(prefix)).sort()
    let startIndex = 0
    if (options?.cursor) {
      const at = keys.indexOf(options.cursor)
      startIndex = at >= 0 ? at + 1 : 0
    }
    const limit = options?.limit ?? 1000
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

  return {
    bucket: { put, get, head, list } as unknown as R2Bucket,
    store,
    put,
    get,
    head,
    list,
  }
}

function throwingHyperdrive(): Hyperdrive {
  return new Proxy({} as Hyperdrive, {
    get(_target, prop) {
      throw new Error(`HYPERDRIVE.${String(prop)} must not be touched (INV-03/INV-04)`)
    },
  })
}

function createQueueRecorder() {
  const sends: MpesaInboxMessage[] = []
  const send = vi.fn(async (body: MpesaInboxMessage) => {
    sends.push(body)
  })
  return { queue: { send } as unknown as Queue<MpesaInboxMessage>, sends, send }
}

function dlqMessage(body: MpesaInboxMessage, options?: { id?: string; attempts?: number }) {
  const ack = vi.fn()
  const retry = vi.fn()
  const message = {
    id: options?.id ?? 'queue-msg-1',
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

async function staffApp(role: 'ADMIN' | 'BILLING_CLERK' | 'SUPPORT' | 'MANAGER' | 'READER' = 'ADMIN') {
  const bundle = await createTestAuthBundle()
  bundle.staffUsers.set({
    id: '11111111-1111-4111-8111-111111111111',
    email: 'admin@example.com',
    role,
    active: true,
  })
  const accessToken = await bundle.accessAuth.mintToken({ email: 'admin@example.com' })
  const app = createApp({ services: bundle.services })
  return { app, accessToken, bundle }
}

describe('INV-03 DLQ consumer writes R2 dead-letter objects', () => {
  it('writes dead-letter/<queue>/YYYY-MM-DD/<id>.json with the inbox payload and raw body, never touching Postgres', async () => {
    const r2 = createMemoryR2()
    await r2.bucket.put(INBOX_MESSAGE.r2Key, RAW_BODY)
    const { message, ack, retry } = dlqMessage(INBOX_MESSAGE)
    const env = {
      HYPERDRIVE: throwingHyperdrive(),
      OBJECTS: r2.bucket,
      MPESA_INBOX: createQueueRecorder().queue,
      DARAJA_C2B_CALLBACK_TOKEN: 'example-c2b-path-token-not-real',
      DARAJA_STK_CALLBACK_TOKEN: 'example-stk-path-token-not-real',
    } satisfies Env

    await handleMpesaInboxDlq(dlqBatch([message]), env, { now: NOW })

    const expectedKey = deadLetterR2Key('QAB1C2D3E4', NOW)
    expect(expectedKey).toBe('dead-letter/mpesa-inbox/2027-01-14/QAB1C2D3E4.json')
    expect(parseDeadLetterKey(expectedKey)).toEqual({
      queue: 'mpesa-inbox',
      dead_lettered_on: '2027-01-14',
      id: 'QAB1C2D3E4',
    })
    expect(ack).toHaveBeenCalledOnce()
    expect(retry).not.toHaveBeenCalled()

    const stored = await readDeadLetterObject(r2.bucket, expectedKey)
    expect(stored?.object.message).toEqual(INBOX_MESSAGE)
    expect(stored?.object.rawBody).toBe(RAW_BODY)
    expect(stored?.object.sourceQueue).toBe('mpesa-inbox')
    expect(r2.store.has(INBOX_MESSAGE.r2Key)).toBe(true)
  })

  it('leaves an existing dead-letter object unchanged on redelivery and still acks', async () => {
    const r2 = createMemoryR2()
    const first = await writeDeadLetterObject(r2.bucket, {
      message: INBOX_MESSAGE,
      queueMessageId: 'queue-msg-1',
      attempts: 101,
      now: NOW,
      rawBody: RAW_BODY,
    })
    const before = r2.store.get(first.key)!.body

    const { message, ack } = dlqMessage(INBOX_MESSAGE, { id: 'queue-msg-2', attempts: 102 })
    await handleMpesaInboxDlq(
      dlqBatch([message]),
      {
        HYPERDRIVE: throwingHyperdrive(),
        OBJECTS: r2.bucket,
        MPESA_INBOX: createQueueRecorder().queue,
        DARAJA_C2B_CALLBACK_TOKEN: 'example-c2b-path-token-not-real',
        DARAJA_STK_CALLBACK_TOKEN: 'example-stk-path-token-not-real',
      } satisfies Env,
      { now: NOW },
    )

    expect(ack).toHaveBeenCalledOnce()
    expect(r2.store.get(first.key)!.body).toBe(before)
  })

  it('retries when R2 put throws and never acks', async () => {
    const put = vi.fn(async () => {
      throw new Error('R2 unavailable')
    })
    const head = vi.fn(async () => null)
    const get = vi.fn(async () => null)
    const { message, ack, retry } = dlqMessage(INBOX_MESSAGE)

    await handleMpesaInboxDlq(
      dlqBatch([message]),
      {
        HYPERDRIVE: throwingHyperdrive(),
        OBJECTS: { put, get, head, list: vi.fn() } as unknown as R2Bucket,
        MPESA_INBOX: createQueueRecorder().queue,
        DARAJA_C2B_CALLBACK_TOKEN: 'example-c2b-path-token-not-real',
        DARAJA_STK_CALLBACK_TOKEN: 'example-stk-path-token-not-real',
      } satisfies Env,
    )

    expect(ack).not.toHaveBeenCalled()
    expect(retry).toHaveBeenCalledWith({ delaySeconds: 60 })
  })
})

describe('INV-04 dead-letter list, replay and dismiss (R2 markers)', () => {
  it('lists open dead letters from R2 while Postgres is explicitly unavailable', async () => {
    const r2 = createMemoryR2()
    const key = (
      await writeDeadLetterObject(r2.bucket, {
        message: INBOX_MESSAGE,
        queueMessageId: 'queue-msg-1',
        attempts: 101,
        now: NOW,
        rawBody: RAW_BODY,
      })
    ).key

    const page = await listDeadLettersFromR2({
      objects: r2.bucket,
      openOnly: true,
    })
    expect(page.items).toEqual([
      {
        key,
        queue: 'mpesa-inbox',
        dead_lettered_on: '2027-01-14',
        size_bytes: expect.any(Number),
        handled: null,
      },
    ])

    const { app, accessToken } = await staffApp('ADMIN')
    const env = {
      HYPERDRIVE: throwingHyperdrive(),
      OBJECTS: r2.bucket,
      MPESA_INBOX: createQueueRecorder().queue,
      DARAJA_C2B_CALLBACK_TOKEN: 'example-c2b-path-token-not-real',
      DARAJA_STK_CALLBACK_TOKEN: 'example-stk-path-token-not-real',
    } satisfies Env

    const response = await app.request(
      'http://swums.example/admin/dead-letters?open_only=true',
      { headers: { 'cf-access-jwt-assertion': accessToken } },
      env,
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toEqual({
      items: [
        {
          key,
          queue: 'mpesa-inbox',
          dead_lettered_on: '2027-01-14',
          size_bytes: expect.any(Number),
          handled: null,
        },
      ],
      next_cursor: null,
    })
  })

  it('replays onto mpesa-inbox with the original r2Key/metadata and writes a handled marker', async () => {
    const r2 = createMemoryR2()
    const recorder = createQueueRecorder()
    const key = (
      await writeDeadLetterObject(r2.bucket, {
        message: INBOX_MESSAGE,
        queueMessageId: 'queue-msg-1',
        attempts: 101,
        now: NOW,
        rawBody: RAW_BODY,
      })
    ).key
    const before = r2.store.get(key)!.body

    const result = await replayDeadLetter({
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
    expect(result.handled).toEqual({
      action: 'REPLAYED',
      by: 'admin@example.com',
      at: '2027-01-14T12:30:00.000Z',
      reason: null,
    })

    const { app, accessToken } = await staffApp('ADMIN')
    const env = {
      HYPERDRIVE: throwingHyperdrive(),
      OBJECTS: r2.bucket,
      MPESA_INBOX: recorder.queue,
      DARAJA_C2B_CALLBACK_TOKEN: 'example-c2b-path-token-not-real',
      DARAJA_STK_CALLBACK_TOKEN: 'example-stk-path-token-not-real',
    } satisfies Env
    // Seed a second open letter for the HTTP path.
    const secondMessage: MpesaInboxMessage = { ...INBOX_MESSAGE, correlationId: 'QAB1C2D3E5', r2Key: 'raw-callbacks/2027-01-14/QAB1C2D3E5.json' }
    const secondKey = (
      await writeDeadLetterObject(r2.bucket, {
        message: secondMessage,
        queueMessageId: 'queue-msg-2',
        attempts: 101,
        now: NOW,
        rawBody: RAW_BODY,
      })
    ).key

    const response = await app.request(
      'http://swums.example/admin/dead-letters/replay',
      {
        method: 'POST',
        headers: {
          'cf-access-jwt-assertion': accessToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ key: secondKey }),
      },
      env,
    )
    expect(response.status).toBe(200)
    expect(recorder.sends.at(-1)).toEqual(secondMessage)
  })

  it('dismiss requires a reason, writes a handled marker, and preserves immutable dead-letter bytes', async () => {
    const r2 = createMemoryR2()
    const key = (
      await writeDeadLetterObject(r2.bucket, {
        message: INBOX_MESSAGE,
        queueMessageId: 'queue-msg-1',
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
      reason: 'Poison message inspected; ignore',
      now: new Date('2027-01-14T12:30:00.000Z'),
    })

    expect(r2.store.get(key)!.body).toBe(before)
    expect(result.handled).toEqual({
      action: 'DISMISSED',
      by: 'admin@example.com',
      at: '2027-01-14T12:30:00.000Z',
      reason: 'Poison message inspected; ignore',
    })

    const open = await listDeadLettersFromR2({ objects: r2.bucket, openOnly: true })
    expect(open.items).toEqual([])

    const { app, accessToken } = await staffApp('ADMIN')
    const env = {
      HYPERDRIVE: throwingHyperdrive(),
      OBJECTS: r2.bucket,
      MPESA_INBOX: createQueueRecorder().queue,
      DARAJA_C2B_CALLBACK_TOKEN: 'example-c2b-path-token-not-real',
      DARAJA_STK_CALLBACK_TOKEN: 'example-stk-path-token-not-real',
    } satisfies Env

    const missingReason = await app.request(
      'http://swums.example/admin/dead-letters/dismiss',
      {
        method: 'POST',
        headers: {
          'cf-access-jwt-assertion': accessToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ key }),
      },
      env,
    )
    expect(missingReason.status).toBe(400)

    const shortReason = await app.request(
      'http://swums.example/admin/dead-letters/dismiss',
      {
        method: 'POST',
        headers: {
          'cf-access-jwt-assertion': accessToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ key, reason: 'no' }),
      },
      env,
    )
    expect(shortReason.status).toBe(400)
  })
})

describe('INV-04 RBAC and cross-token protection on dead-letter admin endpoints', () => {
  const paths = [
    { method: 'GET', path: '/admin/dead-letters' },
    { method: 'POST', path: '/admin/dead-letters/replay', body: { key: 'dead-letter/mpesa-inbox/2027-01-14/QAB1C2D3E4.json' } },
    {
      method: 'POST',
      path: '/admin/dead-letters/dismiss',
      body: { key: 'dead-letter/mpesa-inbox/2027-01-14/QAB1C2D3E4.json', reason: 'Poison message inspected; ignore' },
    },
  ] as const

  it('rejects unauthenticated requests and customer portal tokens on all three endpoints', async () => {
    const r2 = createMemoryR2()
    const env = {
      HYPERDRIVE: throwingHyperdrive(),
      OBJECTS: r2.bucket,
      MPESA_INBOX: createQueueRecorder().queue,
      DARAJA_C2B_CALLBACK_TOKEN: 'example-c2b-path-token-not-real',
      DARAJA_STK_CALLBACK_TOKEN: 'example-stk-path-token-not-real',
    } satisfies Env
    const { app, bundle } = await staffApp('ADMIN')
    const customerToken = await bundle.customerAuth.mintToken({
      subject: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      verified_phone: '+254712345678',
    })

    for (const route of paths) {
      const unauth = await app.request(
        `http://swums.example${route.path}`,
        {
          method: route.method,
          headers: route.method === 'POST' ? { 'content-type': 'application/json' } : undefined,
          body: route.method === 'POST' ? JSON.stringify(route.body) : undefined,
        },
        env,
      )
      expect(unauth.status).toBe(401)

      const customer = await app.request(
        `http://swums.example${route.path}`,
        {
          method: route.method,
          headers: {
            authorization: `Bearer ${customerToken}`,
            ...(route.method === 'POST' ? { 'content-type': 'application/json' } : {}),
          },
          body: route.method === 'POST' ? JSON.stringify(route.body) : undefined,
        },
        env,
      )
      expect(customer.status).toBe(401)
      expect(await customer.json()).toEqual({
        error: { code: 'UNAUTHENTICATED', message: 'Customer tokens are not accepted on staff routes' },
      })
    }
  })

  it('rejects BILLING_CLERK and READER (no dead_letters:manage) while ADMIN succeeds', async () => {
    const r2 = createMemoryR2()
    await writeDeadLetterObject(r2.bucket, {
      message: INBOX_MESSAGE,
      queueMessageId: 'queue-msg-1',
      attempts: 101,
      now: NOW,
      rawBody: RAW_BODY,
    })
    const env = {
      HYPERDRIVE: throwingHyperdrive(),
      OBJECTS: r2.bucket,
      MPESA_INBOX: createQueueRecorder().queue,
      DARAJA_C2B_CALLBACK_TOKEN: 'example-c2b-path-token-not-real',
      DARAJA_STK_CALLBACK_TOKEN: 'example-stk-path-token-not-real',
    } satisfies Env

    for (const role of ['BILLING_CLERK', 'READER'] as const) {
      const { app, accessToken } = await staffApp(role)
      const response = await app.request(
        'http://swums.example/admin/dead-letters',
        { headers: { 'cf-access-jwt-assertion': accessToken } },
        env,
      )
      // READER lacks staff:me on /admin/*; clerk lacks dead_letters:manage.
      expect(response.status).toBe(403)
    }

    const { app, accessToken } = await staffApp('ADMIN')
    const ok = await app.request(
      'http://swums.example/admin/dead-letters',
      { headers: { 'cf-access-jwt-assertion': accessToken } },
      env,
    )
    expect(ok.status).toBe(200)
  })
})
