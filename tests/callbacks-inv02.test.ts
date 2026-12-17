import { examplePathToken } from '@swums/api-contract'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../apps/api/src/index'
import type { Env } from '../apps/api/src/env'
import {
  nairobiDateString,
  persistRawCallbackThenEnqueue,
  rawCallbackR2Key,
  timingSafeEqualString,
  type MpesaInboxMessage,
} from '../apps/api/src/modules/payments'

const C2B_TOKEN = examplePathToken
const STK_TOKEN = 'example-stk-path-token-not-real'

const c2bBody = {
  TransactionType: 'Pay Bill',
  TransID: 'TESTTX0001',
  TransTime: '20270114093000',
  TransAmount: '3370.00',
  BusinessShortCode: '174379',
  BillRefNumber: 'H12',
  MSISDN: '254700000001',
  FirstName: 'TEST',
}

const stkBody = {
  Body: {
    stkCallback: {
      MerchantRequestID: 'test-merchant-request',
      CheckoutRequestID: 'ws_CO_140120271234567890',
      ResultCode: 0,
      ResultDesc: 'The service request is processed successfully.',
      CallbackMetadata: {
        Item: [
          { Name: 'Amount', Value: 3370 },
          { Name: 'MpesaReceiptNumber', Value: 'TESTTX0001' },
          { Name: 'TransactionDate', Value: 20270114093000 },
          { Name: 'PhoneNumber', Value: 254700000001 },
        ],
      },
    },
  },
}

type PutCall = { key: string; body: string; orderIndex: number }
type SendCall = { body: MpesaInboxMessage; orderIndex: number }

function freshEnv(options?: { r2ShouldFail?: boolean; queueShouldFail?: boolean }) {
  const order: string[] = []
  const puts: PutCall[] = []
  const sends: SendCall[] = []
  let hyperdriveAccesses = 0
  let seq = 0

  const objects = {
    put: vi.fn(async (key: string, value: string | ArrayBuffer | ReadableStream | Blob | null) => {
      order.push('r2.put')
      if (options?.r2ShouldFail) {
        throw new Error('R2 put failed (injected)')
      }
      const body = typeof value === 'string' ? value : String(value)
      puts.push({ key, body, orderIndex: seq++ })
      return { key } as R2Object
    }),
  }

  const queue = {
    send: vi.fn(async (body: MpesaInboxMessage) => {
      order.push('queue.send')
      if (options?.queueShouldFail) {
        throw new Error('queue send failed (injected)')
      }
      sends.push({ body, orderIndex: seq++ })
    }),
  }

  const hyperdrive = new Proxy({} as Hyperdrive, {
    get(_target, prop) {
      hyperdriveAccesses += 1
      throw new Error(`HYPERDRIVE.${String(prop)} must not be touched on the callback path (INV-02)`)
    },
  })

  return {
    env: {
      HYPERDRIVE: hyperdrive,
      HYPERDRIVE_CACHED: hyperdrive,
      OBJECTS: objects as unknown as R2Bucket,
      ASSETS: { fetch: async () => new Response(null, { status: 404 }) } as unknown as Env['ASSETS'],
      MPESA_INBOX: queue as unknown as Queue<MpesaInboxMessage>,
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
    } satisfies Env,
    puts,
    sends,
    order,
    getHyperdriveAccesses: () => hyperdriveAccesses,
    objectsPut: objects.put,
    queueSend: queue.send,
  }
}

async function postJson(path: string, body: unknown, env: Env) {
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

describe('INV-02 constant-time callback token check', () => {
  it('accepts an equal token and rejects missing, invalid, and wrong-length tokens', () => {
    expect(timingSafeEqualString(C2B_TOKEN, C2B_TOKEN)).toBe(true)
    expect(timingSafeEqualString(C2B_TOKEN, 'wrong-token-also-long-enough')).toBe(false)
    expect(timingSafeEqualString(C2B_TOKEN, '')).toBe(false)
    expect(timingSafeEqualString(C2B_TOKEN, 'short')).toBe(false)
    expect(timingSafeEqualString(C2B_TOKEN, `${C2B_TOKEN}x`)).toBe(false)
  })

  it('returns 401 for a bad C2B path token without writing R2 or the queue', async () => {
    const ctx = freshEnv()
    const response = await postJson(`/cb/daraja/c2b/wrong-token-not-the-secret`, c2bBody, ctx.env)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({
      error: { code: 'UNAUTHENTICATED', message: 'Callback path token is invalid' },
    })
    expect(ctx.objectsPut).not.toHaveBeenCalled()
    expect(ctx.queueSend).not.toHaveBeenCalled()
  })

  it('returns 401 for an STK path token with a different length (still ≥16 so zod accepts the param)', async () => {
    const ctx = freshEnv()
    const wrongLength = `${STK_TOKEN}-extra`
    expect(wrongLength.length).not.toBe(STK_TOKEN.length)
    expect(wrongLength.length).toBeGreaterThanOrEqual(16)
    const response = await postJson(`/cb/daraja/stk/${wrongLength}`, stkBody, ctx.env)
    expect(response.status).toBe(401)
    expect(ctx.objectsPut).not.toHaveBeenCalled()
    expect(ctx.queueSend).not.toHaveBeenCalled()
  })
})

describe('INV-02 R2-before-queue ordering', () => {
  it('awaits R2 put before queue send and references the R2 key in the enqueue payload', async () => {
    const ctx = freshEnv()
    const response = await postJson(`/cb/daraja/c2b/${C2B_TOKEN}`, c2bBody, ctx.env)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ResultCode: 0, ResultDesc: 'Accepted' })

    expect(ctx.order).toEqual(['r2.put', 'queue.send'])
    expect(ctx.puts).toHaveLength(1)
    expect(ctx.sends).toHaveLength(1)

    const expectedKey = rawCallbackR2Key('TESTTX0001')
    expect(ctx.puts[0]?.key).toBe(expectedKey)
    expect(ctx.puts[0]?.body).toContain('"TransID":"TESTTX0001"')
    expect(ctx.sends[0]?.body).toEqual(
      expect.objectContaining({
        version: 1,
        kind: 'daraja_c2b',
        correlationId: 'TESTTX0001',
        r2Key: expectedKey,
      }),
    )
    expect(ctx.sends[0]?.body.r2Key).toBe(ctx.puts[0]?.key)
    expect(ctx.puts[0]!.orderIndex).toBeLessThan(ctx.sends[0]!.orderIndex)
  })

  it('never calls queue send when R2 put throws', async () => {
    const ctx = freshEnv({ r2ShouldFail: true })
    const response = await postJson(`/cb/daraja/c2b/${C2B_TOKEN}`, c2bBody, ctx.env)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Failed to persist callback to R2 or mpesa-inbox',
      },
    })
    expect(ctx.order).toEqual(['r2.put'])
    expect(ctx.queueSend).not.toHaveBeenCalled()
  })

  it('returns 503 when queue send fails after R2 put', async () => {
    const ctx = freshEnv({ queueShouldFail: true })
    const response = await postJson(`/cb/daraja/stk/${STK_TOKEN}`, stkBody, ctx.env)
    expect(response.status).toBe(503)
    expect(ctx.order).toEqual(['r2.put', 'queue.send'])
    expect(ctx.puts).toHaveLength(1)
    expect(ctx.puts[0]?.key).toBe(rawCallbackR2Key('ws_CO_140120271234567890'))
    expect(ctx.sends).toHaveLength(0)
  })

  it('persistRawCallbackThenEnqueue itself enforces R2-then-queue and skips send on R2 failure', async () => {
    const order: string[] = []
    const queueSend = vi.fn(async () => {
      order.push('queue.send')
    })
    const objectsPut = vi.fn(async () => {
      order.push('r2.put')
      throw new Error('R2 unavailable')
    })

    await expect(
      persistRawCallbackThenEnqueue({
        objects: { put: objectsPut } as unknown as R2Bucket,
        queue: { send: queueSend } as unknown as Queue<MpesaInboxMessage>,
        kind: 'daraja_stk',
        correlationId: 'ws_CO_TEST',
        rawBody: '{"ok":true}',
        now: new Date('2027-01-14T06:30:00.000Z'),
      }),
    ).rejects.toThrow('R2 unavailable')

    expect(order).toEqual(['r2.put'])
    expect(queueSend).not.toHaveBeenCalled()
    expect(rawCallbackR2Key('ws_CO_TEST', new Date('2027-01-14T06:30:00.000Z'))).toBe(
      `raw-callbacks/${nairobiDateString(new Date('2027-01-14T06:30:00.000Z'))}/ws_CO_TEST.json`,
    )
  })
})

describe('INV-02 DB-down resilience', () => {
  it('returns Daraja success with a throwing Hyperdrive binding and zero DB access', async () => {
    const ctx = freshEnv()
    const response = await postJson(`/cb/daraja/c2b/${C2B_TOKEN}`, c2bBody, ctx.env)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ResultCode: 0, ResultDesc: 'Accepted' })
    expect(ctx.getHyperdriveAccesses()).toBe(0)
    expect(ctx.puts).toHaveLength(1)
    expect(ctx.sends).toHaveLength(1)
  })

  it('succeeds for STK with the same throwing Hyperdrive binding', async () => {
    const ctx = freshEnv()
    const response = await postJson(`/cb/daraja/stk/${STK_TOKEN}`, stkBody, ctx.env)
    expect(response.status).toBe(200)
    expect(ctx.getHyperdriveAccesses()).toBe(0)
    expect(ctx.sends[0]?.body).toEqual(
      expect.objectContaining({
        kind: 'daraja_stk',
        correlationId: 'ws_CO_140120271234567890',
        r2Key: rawCallbackR2Key('ws_CO_140120271234567890'),
      }),
    )
  })
})

describe('INV-02 handler source guards', () => {
  it('does not use waitUntil or === on callback tokens in the payments module', async () => {
    const { readFileSync } = await import('node:fs')
    const callbacks = readFileSync(new URL('../apps/api/src/modules/payments/callbacks.ts', import.meta.url), 'utf8')
    const timing = readFileSync(new URL('../apps/api/src/modules/payments/timing-safe.ts', import.meta.url), 'utf8')
    const inbox = readFileSync(new URL('../apps/api/src/modules/payments/inbox.ts', import.meta.url), 'utf8')
    const index = readFileSync(new URL('../apps/api/src/index.ts', import.meta.url), 'utf8')

    expect(callbacks).not.toMatch(/\bwaitUntil\s*\(/)
    expect(inbox).not.toMatch(/\bwaitUntil\s*\(/)
    expect(index).not.toMatch(/\bwaitUntil\s*\(/)
    expect(timing).toContain('timingSafeEqualString')
    expect(callbacks).toContain('timingSafeEqualString')
    expect(callbacks).not.toMatch(/DARAJA_.*TOKEN\s*===/)
    expect(callbacks).not.toMatch(/providedToken\s*===/)
    expect(callbacks).not.toMatch(/expectedToken\s*===/)
  })
})
