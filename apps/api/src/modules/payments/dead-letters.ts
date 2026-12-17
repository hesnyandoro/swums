/// <reference types="@cloudflare/workers-types" />

import type { DeadLetter } from '@swums/api-contract'
import { nairobiDateString, type MpesaInboxMessage } from './inbox'

/** Spec §5.3 logical inbox name used in R2 dead-letter paths (contract examples). */
export const INBOX_QUEUE_NAME = 'mpesa-inbox' as const
/** Production DLQ name; local/test use env-suffixed names (see queue-policy.json). */
export const DEAD_LETTER_QUEUE_NAME = 'mpesa-inbox-dlq' as const

const MPESA_INBOX_DLQ = /^mpesa-inbox(?:-local|-test)?-dlq$/

/** True for local, test, or production mpesa-inbox dead-letter queues (B1.04 / B1.14). */
export function isMpesaInboxDlq(queueName: string): boolean {
  return MPESA_INBOX_DLQ.test(queueName)
}

export const DEAD_LETTER_PREFIX = 'dead-letter/'
export const DEAD_LETTER_HANDLED_PREFIX = 'dead-letter-handled/'

/** Stored under dead-letter/…; never rewritten after the first successful put (INV-04). */
export interface DeadLetterObjectV1 {
  version: 1
  sourceQueue: typeof INBOX_QUEUE_NAME
  deadLetteredAt: string
  attempts: number
  queueMessageId: string
  /** Original mpesa-inbox payload (references the immutable raw-callbacks object). */
  message: MpesaInboxMessage
  /**
   * Copy of the raw Daraja body when it could be read from message.r2Key.
   * Preserves payload history even if listing/replay runs while Postgres is down.
   */
  rawBody: string | null
}

/** Marker under dead-letter-handled/ with the same relative path (INV-04). */
export interface DeadLetterHandledMarker {
  action: 'REPLAYED' | 'DISMISSED'
  by: string
  at: string
  reason: string | null
}

const KEY_PATTERN = /^dead-letter\/([^/]+)\/(\d{4}-\d{2}-\d{2})\/([^/]+)\.json$/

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

/** R2 key: dead-letter/<queue>/YYYY-MM-DD/<id>.json (spec §5.3 / INV-03). */
export function deadLetterR2Key(
  correlationId: string,
  now: Date = new Date(),
  queue: string = INBOX_QUEUE_NAME,
): string {
  return `${DEAD_LETTER_PREFIX}${queue}/${nairobiDateString(now)}/${correlationId}.json`
}

/** Same path as the dead-letter object under dead-letter-handled/ (INV-04). */
export function deadLetterHandledR2Key(deadLetterKey: string): string {
  if (!deadLetterKey.startsWith(DEAD_LETTER_PREFIX)) {
    throw new Error(`dead-letter key must start with ${DEAD_LETTER_PREFIX}`)
  }
  return `${DEAD_LETTER_HANDLED_PREFIX}${deadLetterKey.slice(DEAD_LETTER_PREFIX.length)}`
}

export function parseDeadLetterKey(key: string): { queue: string; dead_lettered_on: string; id: string } | null {
  const match = KEY_PATTERN.exec(key)
  if (!match || match[1] === undefined || match[2] === undefined || match[3] === undefined) {
    return null
  }
  return { queue: match[1], dead_lettered_on: match[2], id: match[3] }
}

/** Best-effort structured alert hook; B2.10 replaces this with e-mail/SMS dispatch. */
export function noteOpenDeadLetter(key: string): void {
  console.info(JSON.stringify({ event: 'dead_letter.open', key }))
}

export async function readRawBodyIfPresent(objects: R2Bucket, r2Key: string): Promise<string | null> {
  const object = await objects.get(r2Key)
  if (!object) return null
  return object.text()
}

/**
 * INV-03 DLQ side: write the dead-letter object to R2 only (never Postgres).
 * If the key already exists, leave it unchanged (immutable history) and return it.
 */
export async function writeDeadLetterObject(
  objects: R2Bucket,
  input: {
    message: MpesaInboxMessage
    queueMessageId: string
    attempts: number
    now?: Date
    rawBody?: string | null
  },
): Promise<{ key: string; created: boolean; sizeBytes: number }> {
  const now = input.now ?? new Date()
  const key = deadLetterR2Key(input.message.correlationId, now, INBOX_QUEUE_NAME)

  const existing = await objects.head(key)
  if (existing) {
    return { key, created: false, sizeBytes: existing.size }
  }

  const rawBody =
    input.rawBody !== undefined ? input.rawBody : await readRawBodyIfPresent(objects, input.message.r2Key)

  const body: DeadLetterObjectV1 = {
    version: 1,
    sourceQueue: INBOX_QUEUE_NAME,
    deadLetteredAt: now.toISOString(),
    attempts: input.attempts,
    queueMessageId: input.queueMessageId,
    message: input.message,
    rawBody,
  }
  const payload = JSON.stringify(body)
  await objects.put(key, payload, {
    httpMetadata: { contentType: 'application/json' },
    customMetadata: {
      sourceQueue: INBOX_QUEUE_NAME,
      correlationId: input.message.correlationId,
      r2Key: input.message.r2Key,
      deadLetteredAt: body.deadLetteredAt,
    },
  })
  noteOpenDeadLetter(key)
  return { key, created: true, sizeBytes: payload.length }
}

export async function readDeadLetterObject(
  objects: R2Bucket,
  key: string,
): Promise<{ object: DeadLetterObjectV1; sizeBytes: number } | null> {
  const stored = await objects.get(key)
  if (!stored) return null
  const text = await stored.text()
  const parsed: unknown = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as Partial<DeadLetterObjectV1>
  if (record.version !== 1 || !isMpesaInboxMessage(record.message)) return null
  return {
    object: {
      version: 1,
      sourceQueue: INBOX_QUEUE_NAME,
      deadLetteredAt: typeof record.deadLetteredAt === 'string' ? record.deadLetteredAt : stored.uploaded.toISOString(),
      attempts: typeof record.attempts === 'number' ? record.attempts : 0,
      queueMessageId: typeof record.queueMessageId === 'string' ? record.queueMessageId : '',
      message: record.message,
      rawBody: typeof record.rawBody === 'string' ? record.rawBody : null,
    },
    sizeBytes: stored.size,
  }
}

export async function readHandledMarker(
  objects: R2Bucket,
  deadLetterKey: string,
): Promise<DeadLetterHandledMarker | null> {
  const markerKey = deadLetterHandledR2Key(deadLetterKey)
  const stored = await objects.get(markerKey)
  if (!stored) return null
  const parsed: unknown = JSON.parse(await stored.text())
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as Partial<DeadLetterHandledMarker>
  if (record.action !== 'REPLAYED' && record.action !== 'DISMISSED') return null
  if (typeof record.by !== 'string' || typeof record.at !== 'string') return null
  return {
    action: record.action,
    by: record.by,
    at: record.at,
    reason: typeof record.reason === 'string' ? record.reason : null,
  }
}

/**
 * INV-04: write a handled marker. Never mutates the dead-letter object.
 * The marker is the audit of record for replay/dismiss (works with Postgres down).
 */
export async function writeHandledMarker(
  objects: R2Bucket,
  deadLetterKey: string,
  marker: DeadLetterHandledMarker,
): Promise<string> {
  const markerKey = deadLetterHandledR2Key(deadLetterKey)
  await objects.put(markerKey, JSON.stringify(marker), {
    httpMetadata: { contentType: 'application/json' },
    customMetadata: {
      action: marker.action,
      by: marker.by,
      at: marker.at,
    },
  })
  return markerKey
}

export async function toDeadLetterView(objects: R2Bucket, key: string, sizeBytes: number): Promise<DeadLetter | null> {
  const parsed = parseDeadLetterKey(key)
  if (!parsed) return null
  const handled = await readHandledMarker(objects, key)
  return {
    key,
    queue: parsed.queue,
    dead_lettered_on: parsed.dead_lettered_on,
    size_bytes: sizeBytes,
    handled,
  }
}

export interface ListDeadLettersInput {
  objects: R2Bucket
  limit?: number
  cursor?: string
  queue?: string
  /** When true (default for admin UI), only objects with no handled marker. */
  openOnly?: boolean
}

export interface ListDeadLettersResult {
  items: DeadLetter[]
  next_cursor: string | null
}

/**
 * INV-04: list dead letters from R2 only. Never touches Postgres.
 */
export async function listDeadLettersFromR2(input: ListDeadLettersInput): Promise<ListDeadLettersResult> {
  const limit = input.limit ?? 50
  const openOnly = input.openOnly ?? false
  const prefix = input.queue ? `${DEAD_LETTER_PREFIX}${input.queue}/` : DEAD_LETTER_PREFIX

  const listed = await input.objects.list({
    prefix,
    cursor: input.cursor,
    // Fetch a wider page when filtering open letters so a single R2 page can fill `limit`.
    limit: Math.min(1000, openOnly ? Math.max(limit * 4, 100) : limit),
  })

  const items: DeadLetter[] = []
  for (const object of listed.objects) {
    if (!object.key.endsWith('.json')) continue
    if (!parseDeadLetterKey(object.key)) continue
    const view = await toDeadLetterView(input.objects, object.key, object.size)
    if (!view) continue
    if (openOnly && view.handled !== null) continue
    items.push(view)
    if (items.length >= limit) break
  }

  const next_cursor = listed.truncated ? (listed.cursor ?? null) : null
  return { items, next_cursor }
}

export async function replayDeadLetter(input: {
  objects: R2Bucket
  queue: Queue<MpesaInboxMessage>
  key: string
  by: string
  now?: Date
}): Promise<DeadLetter> {
  const stored = await readDeadLetterObject(input.objects, input.key)
  if (!stored) {
    throw new DeadLetterNotFoundError(input.key)
  }

  // Re-enqueue the original inbox message so r2Key / metadata stay intact (INV-04).
  await input.queue.send(stored.object.message)

  const at = (input.now ?? new Date()).toISOString()
  const marker: DeadLetterHandledMarker = {
    action: 'REPLAYED',
    by: input.by,
    at,
    reason: null,
  }
  await writeHandledMarker(input.objects, input.key, marker)

  const view = await toDeadLetterView(input.objects, input.key, stored.sizeBytes)
  if (!view) {
    throw new DeadLetterNotFoundError(input.key)
  }
  return view
}

export async function dismissDeadLetter(input: {
  objects: R2Bucket
  key: string
  by: string
  reason: string
  now?: Date
}): Promise<DeadLetter> {
  const beforeObject = await input.objects.get(input.key)
  if (!beforeObject) {
    throw new DeadLetterNotFoundError(input.key)
  }
  const beforeBytes = await beforeObject.text()
  const stored = await readDeadLetterObject(input.objects, input.key)
  if (!stored) {
    throw new DeadLetterNotFoundError(input.key)
  }

  const at = (input.now ?? new Date()).toISOString()
  const marker: DeadLetterHandledMarker = {
    action: 'DISMISSED',
    by: input.by,
    at,
    reason: input.reason,
  }
  await writeHandledMarker(input.objects, input.key, marker)

  // INV-04: the dead-letter object itself is never changed.
  const afterObject = await input.objects.get(input.key)
  const afterBytes = afterObject ? await afterObject.text() : null
  if (afterBytes !== beforeBytes) {
    throw new Error('INV-04: dismiss must not rewrite the dead-letter object')
  }

  const view = await toDeadLetterView(input.objects, input.key, stored.sizeBytes)
  if (!view) {
    throw new DeadLetterNotFoundError(input.key)
  }
  return view
}

export class DeadLetterNotFoundError extends Error {
  readonly key: string
  constructor(key: string) {
    super(`Dead letter not found: ${key}`)
    this.name = 'DeadLetterNotFoundError'
    this.key = key
  }
}
