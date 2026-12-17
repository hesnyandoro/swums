/// <reference types="@cloudflare/workers-types" />

/**
 * pdf-outbox consumer (B2.08).
 *
 * Generates the invoice PDF (pdf-lib), stores it in R2 with SHA-256 on the
 * invoice, stamps the BILL SMS body with the signed-link URL, and enqueues
 * the SMS outbox wake-up. Idempotent on replay.
 */

import type { Clock } from '../../clock'
import { createClock } from '../../clock'
import type { Env } from '../../env'
import type { SqlClient } from '../ledger/types'
import { asSqlClient, connectAppRw } from '../payments/db'
import { enqueueSmsOutbox, type SmsOutboxMessage } from '../notifications/queue'
import { nairobiDateString } from '../payments/inbox'
import { DEAD_LETTER_PREFIX, noteOpenDeadLetter } from '../payments/dead-letters'
import { smsRetryDelaySeconds } from '../notifications/retry'
import { persistInvoicePdf, DEFAULT_PAYBILL } from './pdf'
import {
  isPdfOutbox,
  isPdfOutboxDlq,
  isPdfOutboxMessage,
  type PdfOutboxMessage,
} from './pdf-queue'
import {
  resolveInvoiceLinkTtlSeconds,
  signInvoiceLinkToken,
  signedLinkUrl,
} from './signed-link'
import { renderBillReadySms } from '../notifications/templates'

export type PdfConsumerDeps = {
  withSql?: <T>(work: (client: SqlClient) => Promise<T>) => Promise<T>
  clock?: Clock
  smsQueue?: Queue<SmsOutboxMessage>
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

export type ProcessInvoicePdfOutcome =
  | { status: 'processed'; invoiceId: string; r2Key: string; sha256: string; regenerated: boolean }
  | { status: 'skipped'; invoiceId: string; reason: string }
  | { status: 'not_found'; invoiceId: string }

/**
 * One invoice: PDF → R2 → pdf keys → BILL body with signed URL → SMS enqueue.
 * Safe to retry. Never duplicates SMS when the BILL row is already SENT (INV-15).
 */
export async function processInvoicePdfJob(
  client: SqlClient,
  input: {
    invoiceId: string
    objects: R2Bucket
    clock: Clock
    linkSecret: string
    publicBaseUrl: string
    paybill?: string
    ttlSeconds?: number
    smsQueue?: Queue<SmsOutboxMessage> | null
  },
): Promise<ProcessInvoicePdfOutcome> {
  const invoice = await client.query<{
    id: string
    account_id: string
    billing_period: string
    status: string
    pdf_r2_key: string | null
    pdf_sha256: string | null
  }>(
    `SELECT id, account_id, billing_period, status, pdf_r2_key, pdf_sha256
       FROM invoices WHERE id = $1`,
    [input.invoiceId],
  )
  const row = invoice.rows[0]
  if (!row) return { status: 'not_found', invoiceId: input.invoiceId }
  if (row.status !== 'POSTED') {
    return { status: 'skipped', invoiceId: input.invoiceId, reason: `status ${row.status}` }
  }

  const persisted = await persistInvoicePdf(client, input.objects, input.invoiceId, {
    paybill: input.paybill ?? DEFAULT_PAYBILL,
  })
  if (!persisted) {
    return { status: 'skipped', invoiceId: input.invoiceId, reason: 'persist_failed' }
  }

  const { token } = await signInvoiceLinkToken(
    input.linkSecret,
    input.invoiceId,
    input.clock.now(),
    input.ttlSeconds,
  )
  const url = signedLinkUrl(input.publicBaseUrl, token)

  const account = await client.query<{ account_number: string }>(
    `SELECT account_number FROM accounts WHERE id = $1`,
    [row.account_id],
  )
  const accountNumber = account.rows[0]?.account_number ?? null
  const body = renderBillReadySms({
    accountNumber,
    period: row.billing_period,
    signedLinkUrl: url,
  })

  // Stamp body on the B2.06 BILL outbox row when still PENDING (or missing body).
  // INV-15 unique index: never insert a second BILL SMS for the same account/period.
  const bill = await client.query<{ id: string; status: string; body: string | null }>(
    `SELECT id, status, body FROM notifications
      WHERE account_id = $1 AND period = $2 AND kind = 'BILL' AND channel = 'SMS'
      LIMIT 1`,
    [row.account_id, row.billing_period],
  )
  let notificationId = bill.rows[0]?.id ?? null
  if (!notificationId) {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO notifications (account_id, period, kind, channel, status, body)
       VALUES ($1, $2, 'BILL', 'SMS', 'PENDING', $3)
       ON CONFLICT (account_id, period, kind, channel)
         WHERE kind IN ('BILL', 'REMINDER_12', 'REMINDER_15')
       DO NOTHING
       RETURNING id`,
      [row.account_id, row.billing_period, body],
    )
    notificationId = inserted.rows[0]?.id ?? null
    if (!notificationId) {
      const again = await client.query<{ id: string }>(
        `SELECT id FROM notifications
          WHERE account_id = $1 AND period = $2 AND kind = 'BILL' AND channel = 'SMS'
          LIMIT 1`,
        [row.account_id, row.billing_period],
      )
      notificationId = again.rows[0]?.id ?? null
    }
  }

  if (notificationId) {
    await client.query(
      `UPDATE notifications
          SET body = $3,
              updated_at = now()
        WHERE id = $1
          AND status <> 'SENT'
          AND (body IS NULL OR position($2 in body) = 0)`,
      [notificationId, url, body],
    )

    if (input.smsQueue) {
      await enqueueSmsOutbox(input.smsQueue, notificationId, input.clock.now())
    }
  }

  return {
    status: 'processed',
    invoiceId: input.invoiceId,
    r2Key: persisted.r2Key,
    sha256: persisted.sha256,
    regenerated: persisted.status === 'created',
  }
}

export async function handlePdfOutbox(
  batch: MessageBatch<PdfOutboxMessage>,
  env: Env,
  deps: PdfConsumerDeps = {},
): Promise<void> {
  if (!isPdfOutbox(batch.queue)) {
    throw new Error(`pdf-outbox handler received unexpected queue "${batch.queue}"`)
  }

  const runSql = deps.withSql ?? (<T>(work: (client: SqlClient) => Promise<T>) => defaultWithSql(env, work))
  const clock =
    deps.clock ??
    createClock({
      ENVIRONMENT: env.ENVIRONMENT,
      ALLOW_AS_OF_CLOCK: env.ALLOW_AS_OF_CLOCK ?? (env.AS_OF_CLOCK_ENABLED === 'true' ? 'true' : undefined),
      AS_OF: env.AS_OF,
    })
  const secret = env.INVOICE_LINK_SECRET?.trim() ?? ''
  if (!secret) {
    for (const message of batch.messages) {
      message.retry({ delaySeconds: smsRetryDelaySeconds(message.attempts) })
    }
    return
  }
  const publicBaseUrl = (env.PUBLIC_BASE_URL?.trim() || 'https://example.invalid').replace(/\/+$/, '')
  const ttl = resolveInvoiceLinkTtlSeconds(env.INVOICE_LINK_TTL_SECONDS)
  const paybill = env.MPESA_PAYBILL?.trim() || env.DARAJA_SHORTCODE?.trim() || DEFAULT_PAYBILL
  const smsQueue = deps.smsQueue ?? env.SMS_OUTBOX

  for (const message of batch.messages) {
    try {
      if (!isPdfOutboxMessage(message.body)) {
        message.retry({ delaySeconds: smsRetryDelaySeconds(message.attempts) })
        continue
      }
      await runSql((client) =>
        processInvoicePdfJob(client, {
          invoiceId: message.body.invoiceId,
          objects: env.OBJECTS,
          clock,
          linkSecret: secret,
          publicBaseUrl,
          paybill,
          ttlSeconds: ttl,
          smsQueue,
        }),
      )
      message.ack()
    } catch {
      message.retry({ delaySeconds: smsRetryDelaySeconds(message.attempts) })
    }
  }
}

export function pdfDeadLetterR2Key(
  invoiceId: string,
  now: Date = new Date(),
  queue: string = 'pdf-outbox',
): string {
  return `${DEAD_LETTER_PREFIX}${queue}/${nairobiDateString(now)}/${invoiceId}.json`
}

export async function handlePdfOutboxDlq(
  batch: MessageBatch<PdfOutboxMessage>,
  env: Env,
  options?: { now?: Date },
): Promise<void> {
  if (!isPdfOutboxDlq(batch.queue)) {
    throw new Error(`PDF DLQ handler received unexpected queue "${batch.queue}"`)
  }
  const now = options?.now ?? new Date()
  const sourceQueue = batch.queue.replace(/-dlq$/, '')

  for (const message of batch.messages) {
    try {
      const body = isPdfOutboxMessage(message.body)
        ? message.body
        : ({
            version: 1,
            kind: 'invoice_pdf',
            invoiceId: `unknown-${message.id}`,
            billingRunId: 'unknown',
            enqueuedAt: message.timestamp.toISOString(),
          } satisfies PdfOutboxMessage)

      const key = pdfDeadLetterR2Key(body.invoiceId, now, sourceQueue)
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
