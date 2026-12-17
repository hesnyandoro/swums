/// <reference types="@cloudflare/workers-types" />

/**
 * sms-outbox DLQ consumer (B2.02).
 * Parks the message under dead-letter/<queue>/YYYY-MM-DD/<id>.json in R2 and
 * acks. Never touches Postgres (same INV-03 pattern as mpesa-inbox-dlq).
 */

import type { Env } from '../../env'
import { nairobiDateString } from '../payments/inbox'
import { DEAD_LETTER_PREFIX, noteOpenDeadLetter } from '../payments/dead-letters'
import { isSmsOutboxDlq, isSmsOutboxMessage, type SmsOutboxMessage } from './queue'

export function smsDeadLetterR2Key(
  notificationId: string,
  now: Date = new Date(),
  queue: string = 'sms-outbox',
): string {
  return `${DEAD_LETTER_PREFIX}${queue}/${nairobiDateString(now)}/${notificationId}.json`
}

export async function handleSmsOutboxDlq(
  batch: MessageBatch<SmsOutboxMessage>,
  env: Env,
  options?: { now?: Date },
): Promise<void> {
  if (!isSmsOutboxDlq(batch.queue)) {
    throw new Error(`SMS DLQ handler received unexpected queue "${batch.queue}"`)
  }

  const now = options?.now ?? new Date()
  // Map env-suffixed DLQ name → source queue for the R2 path.
  const sourceQueue = batch.queue.replace(/-dlq$/, '')

  for (const message of batch.messages) {
    try {
      const body = isSmsOutboxMessage(message.body)
        ? message.body
        : ({
            version: 1,
            kind: 'sms_send',
            notificationId: `unknown-${message.id}`,
            enqueuedAt: message.timestamp.toISOString(),
          } satisfies SmsOutboxMessage)

      const key = smsDeadLetterR2Key(body.notificationId, now, sourceQueue)
      const existing = await env.OBJECTS.head(key)
      if (!existing) {
        await env.OBJECTS.put(
          key,
          JSON.stringify({
            version: 1,
            sourceQueue,
            deadLetteredAt: now.toISOString(),
            attempts: message.attempts,
            queueMessageId: message.id,
            message: body,
          }),
          { httpMetadata: { contentType: 'application/json' } },
        )
        noteOpenDeadLetter(key)
      }
      message.ack()
    } catch {
      message.retry({ delaySeconds: 60 })
    }
  }
}
