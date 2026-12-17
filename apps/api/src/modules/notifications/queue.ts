/// <reference types="@cloudflare/workers-types" />

/**
 * sms-outbox queue contract (B2.02 / INV-15).
 * The Notification row is the source of truth; the queue message only wakes the
 * send consumer for a specific id (or a batch wake-up).
 */

export type SmsOutboxMessage = {
  version: 1
  kind: 'sms_send'
  notificationId: string
  /** ISO-8601 when the enqueue happened (diagnostics only). */
  enqueuedAt: string
}

/** Production outbox name; local/test use env-suffixed names. */
export const SMS_OUTBOX_QUEUE_NAME = 'sms-outbox' as const

const SMS_OUTBOX = /^sms-outbox(?:-local|-test)?$/
const SMS_OUTBOX_DLQ = /^sms-outbox(?:-local|-test)?-dlq$/

export function isSmsOutbox(queueName: string): boolean {
  return SMS_OUTBOX.test(queueName)
}

export function isSmsOutboxDlq(queueName: string): boolean {
  return SMS_OUTBOX_DLQ.test(queueName)
}

export function isSmsOutboxMessage(value: unknown): value is SmsOutboxMessage {
  if (!value || typeof value !== 'object') return false
  const body = value as Record<string, unknown>
  return (
    body.version === 1 &&
    body.kind === 'sms_send' &&
    typeof body.notificationId === 'string' &&
    body.notificationId.length > 0 &&
    typeof body.enqueuedAt === 'string'
  )
}

export function buildSmsOutboxMessage(
  notificationId: string,
  now: Date = new Date(),
): SmsOutboxMessage {
  return {
    version: 1,
    kind: 'sms_send',
    notificationId,
    enqueuedAt: now.toISOString(),
  }
}

/** Enqueue one SMS send. Safe to call after a payment commit (INV-01 / INV-15). */
export async function enqueueSmsOutbox(
  queue: Queue<SmsOutboxMessage>,
  notificationId: string,
  now: Date = new Date(),
): Promise<SmsOutboxMessage> {
  const message = buildSmsOutboxMessage(notificationId, now)
  await queue.send(message)
  return message
}
