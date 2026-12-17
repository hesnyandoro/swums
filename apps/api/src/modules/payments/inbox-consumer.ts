/// <reference types="@cloudflare/workers-types" />

/**
 * mpesa-inbox queue consumer (B1.13 / INV-01, INV-03).
 *
 * Reads the raw Daraja body from R2 via MpesaInboxMessage.r2Key, ingests in one
 * Postgres transaction, then acks. Transient failures call message.retry with the
 * §5.3 delay schedule so exhausted retries land on mpesa-inbox-dlq (B1.14).
 *
 * Kept in its own file so the Worker queue() can dispatch by queue name alongside
 * the B1.14 DLQ consumer with minimal merge conflict.
 */

import type { Env } from '../../env'
import type { SqlClient } from '../ledger/types'
import { asSqlClient, connectAppRw } from './db'
import { ingestParsedPayment, type IngestHooks, type IngestOutcome } from './ingest'
import {
  isMpesaInbox,
  isMpesaInboxMessage,
  type MpesaInboxMessage,
} from './inbox'
import { parseInboxRawBody, PayloadParseError } from './parse-payload'
import { inboxRetryDelaySeconds } from './retry'

export type ReceiptSmsEnqueue = (input: {
  notificationId: string
  paymentId: string
  accountId: string
}) => Promise<void>

export type InboxConsumerDeps = {
  now?: Date
  /** Override Hyperdrive → Postgres for tests. */
  withSql?: <T>(work: (client: SqlClient) => Promise<T>) => Promise<T>
  /** Override R2 get for tests. */
  readRawBody?: (r2Key: string) => Promise<string | null>
  /**
   * After a successful CONFIRMED commit, enqueue the receipt SMS (spec §5.2).
   * Default is a structured no-op log; B2.02 owns the SMS consumer/sweeper.
   * Failures here must not roll back the payment (sweeper recovers PENDING rows).
   */
  enqueueReceiptSms?: ReceiptSmsEnqueue
  hooks?: IngestHooks
}

export class TransientInboxError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'TransientInboxError'
  }
}

async function defaultWithSql<T>(
  env: Env,
  work: (client: SqlClient) => Promise<T>,
): Promise<T> {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new TransientInboxError('Hyperdrive connectionString is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

async function defaultReadRawBody(env: Env, r2Key: string): Promise<string | null> {
  const object = await env.OBJECTS.get(r2Key)
  if (!object) return null
  return object.text()
}

/** Best-effort receipt enqueue placeholder until the SMS outbox consumer lands. */
export async function noteReceiptPending(input: {
  notificationId: string
  paymentId: string
  accountId: string
}): Promise<void> {
  console.info(
    JSON.stringify({
      event: 'receipt.enqueue_pending',
      notificationId: input.notificationId,
      paymentId: input.paymentId,
      accountId: input.accountId,
    }),
  )
}

async function runInTransaction<T>(
  client: SqlClient,
  work: () => Promise<T>,
): Promise<T> {
  await client.query('BEGIN')
  try {
    const result = await work()
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  }
}

function isTransientCause(error: unknown): boolean {
  if (error instanceof TransientInboxError) return true
  if (error instanceof PayloadParseError) return false
  if (!error || typeof error !== 'object') return true
  const err = error as { code?: string; message?: string }
  // node-postgres connection / server errors
  if (typeof err.code === 'string') {
    if (err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT' || err.code === 'ENOTFOUND') {
      return true
    }
    // 57P01 admin_shutdown, 57P03 cannot_connect_now, 08006 connection_failure, …
    if (err.code.startsWith('08') || err.code.startsWith('57')) return true
  }
  const message = typeof err.message === 'string' ? err.message.toLowerCase() : ''
  if (
    message.includes('connection') ||
    message.includes('timeout') ||
    message.includes('econnrefused') ||
    message.includes('hyperdrive') ||
    message.includes('temporarily unavailable')
  ) {
    return true
  }
  // Default: treat unknown failures as transient so we never ack-away a payment.
  return true
}

export async function processMpesaInboxMessage(
  message: MpesaInboxMessage,
  env: Env,
  deps: InboxConsumerDeps = {},
): Promise<IngestOutcome> {
  const withSql = deps.withSql ?? ((work) => defaultWithSql(env, work))
  const readRaw = deps.readRawBody ?? ((key) => defaultReadRawBody(env, key))

  let rawBody: string | null
  try {
    rawBody = await readRaw(message.r2Key)
  } catch (error) {
    throw new TransientInboxError(`R2 get failed for ${message.r2Key}`, { cause: error })
  }
  if (rawBody === null) {
    throw new TransientInboxError(`R2 object missing for ${message.r2Key}`)
  }

  const parsed = parseInboxRawBody(message.kind, rawBody)

  return withSql(async (client) =>
    runInTransaction(client, () => ingestParsedPayment(client, parsed, deps.hooks)),
  )
}

/**
 * Handle one mpesa-inbox batch. Dispatches only when `batch.queue` is an inbox
 * name (local/test/production). Callers must not route DLQ batches here.
 */
export async function handleMpesaInbox(
  batch: MessageBatch<MpesaInboxMessage>,
  env: Env,
  deps: InboxConsumerDeps = {},
): Promise<void> {
  if (!isMpesaInbox(batch.queue)) {
    throw new Error(`mpesa-inbox handler received unexpected queue "${batch.queue}"`)
  }

  const enqueueReceiptSms = deps.enqueueReceiptSms ?? noteReceiptPending

  for (const message of batch.messages) {
    try {
      if (!isMpesaInboxMessage(message.body)) {
        // Unknown shape: retry toward DLQ rather than ack-drop a payment.
        message.retry({ delaySeconds: inboxRetryDelaySeconds(message.attempts) })
        continue
      }

      const outcome = await processMpesaInboxMessage(message.body, env, deps)

      if (outcome.status === 'confirmed' && outcome.notificationId) {
        try {
          await enqueueReceiptSms({
            notificationId: outcome.notificationId,
            paymentId: outcome.paymentId,
            accountId: outcome.accountId,
          })
        } catch {
          // Payment is committed; sweeper (B2.02) re-enqueues PENDING receipts.
        }
      }

      message.ack()
    } catch (error) {
      if (error instanceof PayloadParseError) {
        // Permanent parse failure still retries so the message lands in the DLQ
        // after max_retries rather than being silently dropped.
        message.retry({ delaySeconds: inboxRetryDelaySeconds(message.attempts) })
        continue
      }
      if (isTransientCause(error)) {
        message.retry({ delaySeconds: inboxRetryDelaySeconds(message.attempts) })
        continue
      }
      message.retry({ delaySeconds: inboxRetryDelaySeconds(message.attempts) })
    }
  }
}
