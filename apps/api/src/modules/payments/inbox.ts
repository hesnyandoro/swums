/// <reference types="@cloudflare/workers-types" />

/**
 * mpesa-inbox queue contract (B1.12 → B1.13).
 * The raw Daraja body lives only in R2; the queue message references that key.
 */
export type MpesaInboxKind = 'daraja_c2b' | 'daraja_stk'

export interface MpesaInboxMessage {
  version: 1
  kind: MpesaInboxKind
  /** TransID (C2B) or CheckoutRequestID (STK). */
  correlationId: string
  r2Key: string
  /** ISO-8601 timestamp when the Worker accepted the callback. */
  receivedAt: string
}

/** Production inbox name; local/test use env-suffixed names (B1.04). */
export const INBOX_QUEUE_NAME = 'mpesa-inbox' as const

const MPESA_INBOX = /^mpesa-inbox(?:-local|-test)?$/

/**
 * True for local, test, or production mpesa-inbox (not the DLQ).
 * Pair with B1.14's `isMpesaInboxDlq` in the Worker `queue()` dispatcher.
 */
export function isMpesaInbox(queueName: string): boolean {
  return MPESA_INBOX.test(queueName)
}

export function isMpesaInboxMessage(value: unknown): value is MpesaInboxMessage {
  if (!value || typeof value !== 'object') return false
  const body = value as Record<string, unknown>
  return (
    body.version === 1 &&
    (body.kind === 'daraja_c2b' || body.kind === 'daraja_stk') &&
    typeof body.correlationId === 'string' &&
    body.correlationId.length > 0 &&
    typeof body.r2Key === 'string' &&
    body.r2Key.length > 0 &&
    typeof body.receivedAt === 'string'
  )
}

export interface PersistCallbackInput {
  objects: R2Bucket
  queue: Queue<MpesaInboxMessage>
  kind: MpesaInboxKind
  correlationId: string
  rawBody: string
  /** Clock override for tests; defaults to now. */
  now?: Date
}

export interface PersistCallbackResult {
  r2Key: string
  message: MpesaInboxMessage
}

/** Africa/Nairobi calendar date as YYYY-MM-DD (spec §5.1). */
export function nairobiDateString(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

/** R2 key: raw-callbacks/YYYY-MM-DD/<TransID or CheckoutRequestID>.json (spec §5.3). */
export function rawCallbackR2Key(correlationId: string, now: Date = new Date()): string {
  return `raw-callbacks/${nairobiDateString(now)}/${correlationId}.json`
}

/**
 * INV-02: await R2 put, then await queue send on the request path (no
 * background deferral — both writes finish before the Daraja response).
 * If R2 fails, do not enqueue. If queue fails after R2 succeeded, throw so
 * the handler returns an error and the provider retries.
 */
export async function persistRawCallbackThenEnqueue(
  input: PersistCallbackInput,
): Promise<PersistCallbackResult> {
  const now = input.now ?? new Date()
  const r2Key = rawCallbackR2Key(input.correlationId, now)
  const receivedAt = now.toISOString()
  const message: MpesaInboxMessage = {
    version: 1,
    kind: input.kind,
    correlationId: input.correlationId,
    r2Key,
    receivedAt,
  }

  await input.objects.put(r2Key, input.rawBody, {
    httpMetadata: { contentType: 'application/json' },
    customMetadata: {
      kind: input.kind,
      correlationId: input.correlationId,
      receivedAt,
    },
  })

  await input.queue.send(message)

  return { r2Key, message }
}
