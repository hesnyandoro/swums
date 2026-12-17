/// <reference types="@cloudflare/workers-types" />

/**
 * sms-outbox queue consumer (B2.02 / INV-15).
 *
 * Claims the Notification row, calls Africa's Talking, updates SENT/FAILED /
 * PENDING+backoff. Provider transient failures are recorded in Postgres and
 * the message is acked; the sweeper / next_attempt_at path re-enqueues. Crash
 * before ack leaves the Cloudflare message for retry (idempotent on SENT).
 */

import type { Env } from '../../env'
import { createClock } from '../../clock'
import type { SqlClient } from '../ledger/types'
import { asSqlClient, connectAppRw } from '../payments/db'
import { createAfricasTalkingSmsClient, type AfricasTalkingSmsClient } from './africastalking'
import { createConsoleAlertDispatcher, type AlertDispatcher } from './alerts'
import { dispatchNotification, type DispatchOutcome } from './outbox'
import {
  isSmsOutbox,
  isSmsOutboxMessage,
  type SmsOutboxMessage,
} from './queue'
import { smsRetryDelaySeconds } from './retry'

export type SmsOutboxConsumerDeps = {
  withSql?: <T>(work: (client: SqlClient) => Promise<T>) => Promise<T>
  sms?: AfricasTalkingSmsClient
  clock?: { now(): Date; todayNairobi(): string }
  alerts?: AlertDispatcher
}

async function defaultWithSql<T>(
  env: Env,
  work: (client: SqlClient) => Promise<T>,
): Promise<T> {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new Error('Hyperdrive connectionString is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

export async function handleSmsOutbox(
  batch: MessageBatch<SmsOutboxMessage>,
  env: Env,
  deps: SmsOutboxConsumerDeps = {},
): Promise<void> {
  if (!isSmsOutbox(batch.queue)) {
    throw new Error(`sms-outbox handler received unexpected queue "${batch.queue}"`)
  }

  const runSql = deps.withSql ?? (<T>(work: (client: SqlClient) => Promise<T>) => defaultWithSql(env, work))
  const clock =
    deps.clock ??
    createClock({
      ENVIRONMENT: env.ENVIRONMENT,
      ALLOW_AS_OF_CLOCK: env.ALLOW_AS_OF_CLOCK,
      AS_OF: env.AS_OF,
    })
  const sms = deps.sms ?? createAfricasTalkingSmsClient(env)
  const alerts = deps.alerts ?? createConsoleAlertDispatcher()

  for (const message of batch.messages) {
    try {
      if (!isSmsOutboxMessage(message.body)) {
        message.retry({ delaySeconds: smsRetryDelaySeconds(message.attempts) })
        continue
      }

      const notificationId = message.body.notificationId
      const outcome: DispatchOutcome = await runSql((client) =>
        dispatchNotification(client, notificationId, { clock, sms, alerts }),
      )

      if (
        outcome.status === 'sent' ||
        outcome.status === 'skipped_sent' ||
        outcome.status === 'failed' ||
        outcome.status === 'retry_scheduled' ||
        outcome.status === 'not_found' ||
        outcome.status === 'skipped_not_ready'
      ) {
        // Provider backoff lives on the row (next_attempt_at). Ack so CF does
        // not double-deliver; sweeper re-enqueues when due.
        message.ack()
        continue
      }

      message.ack()
    } catch {
      message.retry({ delaySeconds: smsRetryDelaySeconds(message.attempts) })
    }
  }
}
