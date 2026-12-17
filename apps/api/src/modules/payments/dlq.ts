/// <reference types="@cloudflare/workers-types" />

import type { Env } from '../../env'
import { isMpesaInboxDlq, isMpesaInboxMessage, writeDeadLetterObject } from './dead-letters'
import type { MpesaInboxMessage } from './inbox'

/**
 * INV-03 DLQ consumer for mpesa-inbox(-local|-test)?-dlq.
 * Writes dead-letter/<queue>/YYYY-MM-DD/<id>.json to R2 and acks.
 * Never touches Postgres (the database may be what failed).
 */
export async function handleMpesaInboxDlq(
  batch: MessageBatch<MpesaInboxMessage>,
  env: Env,
  options?: { now?: Date },
): Promise<void> {
  // Guard: this handler is only for the payment DLQ (any environment name).
  if (!isMpesaInboxDlq(batch.queue)) {
    throw new Error(`DLQ handler received unexpected queue "${batch.queue}"`)
  }

  const now = options?.now

  for (const message of batch.messages) {
    try {
      if (!isMpesaInboxMessage(message.body)) {
        // Poison / unknown shape: still park it under a synthetic id so it is
        // inspectable, then ack so it does not loop forever.
        const fallback: MpesaInboxMessage = {
          version: 1,
          kind: 'daraja_c2b',
          correlationId: `unknown-${message.id}`,
          r2Key: `raw-callbacks/unknown/${message.id}.json`,
          receivedAt: message.timestamp.toISOString(),
        }
        await writeDeadLetterObject(env.OBJECTS, {
          message: fallback,
          queueMessageId: message.id,
          attempts: message.attempts,
          now,
          rawBody: JSON.stringify(message.body),
        })
        message.ack()
        continue
      }

      await writeDeadLetterObject(env.OBJECTS, {
        message: message.body,
        queueMessageId: message.id,
        attempts: message.attempts,
        now,
      })
      message.ack()
    } catch {
      // R2 write failed — retry; do not ack. Never fall back to Postgres.
      message.retry({ delaySeconds: 60 })
    }
  }
}
