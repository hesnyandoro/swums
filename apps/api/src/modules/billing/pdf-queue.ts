/// <reference types="@cloudflare/workers-types" />

/**
 * pdf-outbox queue contract (B2.08 / §7.3).
 * Message wakes the PDF consumer for one POSTED invoice. Source of truth for
 * “PDF ready” is invoices.pdf_r2_key / pdf_sha256.
 */

export type PdfOutboxMessage = {
  version: 1
  kind: 'invoice_pdf'
  invoiceId: string
  billingRunId: string
  /** ISO-8601 when the enqueue happened (diagnostics only). */
  enqueuedAt: string
}

/** Production queue name; local/test use env-suffixed names. */
export const PDF_OUTBOX_QUEUE_NAME = 'pdf-outbox' as const

const PDF_OUTBOX = /^pdf-outbox(?:-local|-test)?$/
const PDF_OUTBOX_DLQ = /^pdf-outbox(?:-local|-test)?-dlq$/

export function isPdfOutbox(queueName: string): boolean {
  return PDF_OUTBOX.test(queueName)
}

export function isPdfOutboxDlq(queueName: string): boolean {
  return PDF_OUTBOX_DLQ.test(queueName)
}

export function isPdfOutboxMessage(value: unknown): value is PdfOutboxMessage {
  if (!value || typeof value !== 'object') return false
  const body = value as Record<string, unknown>
  return (
    body.version === 1 &&
    body.kind === 'invoice_pdf' &&
    typeof body.invoiceId === 'string' &&
    body.invoiceId.length > 0 &&
    typeof body.billingRunId === 'string' &&
    body.billingRunId.length > 0 &&
    typeof body.enqueuedAt === 'string'
  )
}

export function buildPdfOutboxMessage(
  input: { invoiceId: string; billingRunId: string },
  now: Date = new Date(),
): PdfOutboxMessage {
  return {
    version: 1,
    kind: 'invoice_pdf',
    invoiceId: input.invoiceId,
    billingRunId: input.billingRunId,
    enqueuedAt: now.toISOString(),
  }
}

export async function enqueuePdfOutbox(
  queue: Queue<PdfOutboxMessage>,
  input: { invoiceId: string; billingRunId: string },
  now: Date = new Date(),
): Promise<PdfOutboxMessage> {
  const message = buildPdfOutboxMessage(input, now)
  await queue.send(message)
  return message
}
