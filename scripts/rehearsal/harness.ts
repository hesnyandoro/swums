/**
 * Shared in-process harness for the B3.06 masked dry-run (memory R2/queues,
 * fake auth). No secrets and no real resident data.
 */

import { AsOfClock } from '../../apps/api/src/clock'
import type { Env } from '../../apps/api/src/env'
import { createApp, createTestAuthBundle } from '../../apps/api/src/index'
import type { PdfOutboxMessage } from '../../apps/api/src/modules/billing'
import type { MpesaInboxMessage } from '../../apps/api/src/modules/payments'
import type { SmsOutboxMessage } from '../../apps/api/src/modules/notifications'
import { MemoryKv } from '../../apps/api/src/lib/rate-limit'
import { PostgresCustomerLinkLookup } from '../../apps/api/src/modules/portal'
import type { SqlClient } from '../../apps/api/src/modules/ledger'

export type MemoryR2Object = {
  key: string
  body: string
  customMetadata?: Record<string, string>
}

export function memoryR2(seed: MemoryR2Object[] = []): R2Bucket & {
  _objects: Map<string, MemoryR2Object>
} {
  const objects = new Map(seed.map((o) => [o.key, o]))
  const bucket = {
    _objects: objects,
    async put(
      key: string,
      value: ReadableStream | ArrayBuffer | string | Blob | null,
      options?: R2PutOptions,
    ) {
      let body = ''
      if (typeof value === 'string') body = value
      else if (value instanceof ArrayBuffer) body = new TextDecoder().decode(value)
      else if (value instanceof Blob) body = await value.text()
      objects.set(key, { key, body, customMetadata: options?.customMetadata })
      return { key } as R2Object
    },
    async get(key: string) {
      const found = objects.get(key)
      if (!found) return null
      return {
        key,
        customMetadata: found.customMetadata,
        text: async () => found.body,
        arrayBuffer: async () => new TextEncoder().encode(found.body).buffer,
      } as unknown as R2ObjectBody
    },
    async head(key: string) {
      const found = objects.get(key)
      if (!found) return null
      return { key, customMetadata: found.customMetadata } as R2Object
    },
    async list(options?: R2ListOptions) {
      const prefix = options?.prefix ?? ''
      const matched = [...objects.values()].filter((o) => o.key.startsWith(prefix))
      return {
        objects: matched.map((o) => ({
          key: o.key,
          customMetadata: o.customMetadata,
          size: o.body.length,
        })),
        truncated: false,
        delimitedPrefixes: [],
      } as unknown as R2Objects
    },
    async delete(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key)
    },
  }
  return bucket as unknown as R2Bucket & { _objects: Map<string, MemoryR2Object> }
}

export type CapturedQueueMessage<T> = { body: T }

export function memoryQueue<T>(): Queue<T> & { messages: CapturedQueueMessage<T>[] } {
  const messages: CapturedQueueMessage<T>[] = []
  return {
    messages,
    send: async (body: T) => {
      messages.push({ body })
    },
    sendBatch: async (batch: { body: T }[]) => {
      for (const item of batch) messages.push({ body: item.body })
    },
  } as unknown as Queue<T> & { messages: CapturedQueueMessage<T>[] }
}

export type RehearsalHarness = {
  databaseUrl: string
  objects: ReturnType<typeof memoryR2>
  mpesaInbox: ReturnType<typeof memoryQueue<MpesaInboxMessage>>
  smsOutbox: ReturnType<typeof memoryQueue<SmsOutboxMessage>>
  pdfOutbox: ReturnType<typeof memoryQueue<PdfOutboxMessage>>
  kv: MemoryKv
  asOfIso: string
  clock: AsOfClock
  env: Env
  setAsOf: (iso: string) => void
}

export function createRehearsalHarness(databaseUrl: string, asOf: string): RehearsalHarness {
  const objects = memoryR2()
  const mpesaInbox = memoryQueue<MpesaInboxMessage>()
  const smsOutbox = memoryQueue<SmsOutboxMessage>()
  const pdfOutbox = memoryQueue<PdfOutboxMessage>()
  let asOfIso = asOf
  let clock = new AsOfClock(asOfIso)
  const kv = new MemoryKv(() => clock.now().getTime())

  const hyperdrive = { connectionString: databaseUrl } as unknown as Hyperdrive
  const env = {
    HYPERDRIVE: hyperdrive,
    HYPERDRIVE_CACHED: hyperdrive,
    OBJECTS: objects,
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) } as unknown as Env['ASSETS'],
    MPESA_INBOX: mpesaInbox,
    SMS_OUTBOX: smsOutbox,
    PDF_OUTBOX: pdfOutbox,
    RATE_LIMIT_KV: kv as unknown as KVNamespace,
    ENVIRONMENT: 'test',
    RESIDENT_SIGNIN_ENABLED: 'true',
    AS_OF_CLOCK_ENABLED: 'true',
    ALLOW_AS_OF_CLOCK: 'true',
    AS_OF: asOfIso,
    CUSTOMER_AUTH_ADAPTER: 'fake',
    PAYMENTS_MODE: 'mock',
    SMS_MODE: 'mock',
    CF_ACCESS_TEAM_DOMAIN: 'placeholder.cloudflareaccess.com',
    CF_ACCESS_AUD: '0000000000000000000000000000000b',
    REAL_RESIDENT_DATA: 'false',
    DARAJA_C2B_CALLBACK_TOKEN: 'example-c2b-path-token-not-real',
    DARAJA_STK_CALLBACK_TOKEN: 'example-stk-path-token-not-real',
    AT_DLR_CALLBACK_TOKEN: 'example-dlr-path-token-not-real',
    INVOICE_LINK_SECRET: 'rehearsal-signed-link-secret-not-for-prod',
    PUBLIC_BASE_URL: 'https://portal.example.invalid',
    MPESA_PAYBILL: '123456',
  } satisfies Partial<Env> as Env

  return {
    databaseUrl,
    objects,
    mpesaInbox,
    smsOutbox,
    pdfOutbox,
    kv,
    get asOfIso() {
      return asOfIso
    },
    get clock() {
      return clock
    },
    env,
    setAsOf(iso: string) {
      asOfIso = iso
      clock = new AsOfClock(iso)
      env.AS_OF = iso
    },
  }
}

export async function staffRequest(
  harness: RehearsalHarness,
  staff: { id: string; email: string; role: 'ADMIN' | 'BILLING_CLERK' | 'READER' },
  path: string,
  init: RequestInit = {},
  sql?: SqlClient,
): Promise<Response> {
  const bundle = await createTestAuthBundle({ residentSignInEnabled: true })
  bundle.staffUsers.set({
    id: staff.id,
    email: staff.email,
    role: staff.role,
    active: true,
  })
  if (sql) {
    bundle.services.customerLinks = new PostgresCustomerLinkLookup(sql)
  }
  const accessToken = await bundle.accessAuth.mintToken({ email: staff.email })
  const app = createApp({ services: bundle.services })
  return app.request(
    `http://swums.test${path}`,
    {
      ...init,
      headers: {
        'content-type': 'application/json',
        'cf-access-jwt-assertion': accessToken,
        ...(init.headers ?? {}),
      },
    },
    harness.env,
  )
}

export async function portalRequest(
  harness: RehearsalHarness,
  sql: SqlClient,
  path: string,
  init: RequestInit & {
    /** Mint a resident bearer for this subject (same fake-auth bundle as the app). */
    mint?: { subject: string; verifiedPhone: string; iat?: number }
    /** Pre-minted bearer; must come from the same fake-auth adapter as this request. */
    token?: string
  } = {},
): Promise<Response> {
  const bundle = await createTestAuthBundle({ residentSignInEnabled: true })
  bundle.services.customerLinks = new PostgresCustomerLinkLookup(sql)
  const { mint, token: providedToken, ...requestInit } = init
  let token = providedToken
  if (mint) {
    token = await bundle.customerAuth.mintToken({
      subject: mint.subject,
      verified_phone: mint.verifiedPhone,
      iat: mint.iat ?? Math.floor(harness.clock.now().getTime() / 1000),
    })
  }
  if (!token) {
    throw new Error('portalRequest requires mint or token')
  }
  const app = createApp({ services: bundle.services })
  return app.request(
    `http://swums.test${path}`,
    {
      ...requestInit,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        ...(requestInit.headers ?? {}),
      },
    },
    harness.env,
  )
}
