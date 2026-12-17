/**
 * Billing-run dispatch (B2.08): enqueue PDF jobs for POSTED invoices, then
 * POSTED → DISPATCHED. Queue consumers generate PDFs and "Bill ready" SMS.
 */

import type { SqlClient } from '../ledger/types'
import { BillingRunError } from './errors'
import { enqueuePdfOutbox, type PdfOutboxMessage } from './pdf-queue'
import { getBillingRun, type BillingRunDto } from './run'

type RunRow = {
  id: string
  billing_period: string
  status: string
}

async function resolveStaff(client: SqlClient, email: string): Promise<{ id: string }> {
  const result = await client.query<{ id: string }>(
    `SELECT id FROM staff_users WHERE email = lower($1) AND active = true`,
    [email],
  )
  const row = result.rows[0]
  if (!row) {
    throw new BillingRunError('FORBIDDEN', 'Active staff user not found')
  }
  return row
}

async function insertAudit(
  client: SqlClient,
  input: {
    staffId: string
    action: string
    entityType: string
    entityId: string
    oldValues?: Record<string, unknown>
    newValues?: Record<string, unknown>
    requestId?: string | null
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (
       actor_kind, actor_staff_id, action, entity_type, entity_id, old_values, new_values, request_id
     ) VALUES ('STAFF', $1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)`,
    [
      input.staffId,
      input.action,
      input.entityType,
      input.entityId,
      input.oldValues ? JSON.stringify(input.oldValues) : null,
      input.newValues ? JSON.stringify(input.newValues) : null,
      input.requestId ?? null,
    ],
  )
}

/**
 * Enqueue PDF generation for every POSTED invoice on the run, then mark the
 * run DISPATCHED. Idempotent for already-enqueued invoices (consumer is
 * idempotent). Requires status POSTED (or re-entry while still POSTED).
 */
export async function dispatchBillingRun(
  client: SqlClient,
  input: {
    runId: string
    actorEmail: string
    pdfQueue: Queue<PdfOutboxMessage>
    now?: Date
    requestId?: string | null
  },
): Promise<BillingRunDto> {
  const staff = await resolveStaff(client, input.actorEmail)
  const run = await client.query<RunRow>(
    `SELECT id, billing_period, status FROM billing_runs WHERE id = $1 FOR UPDATE`,
    [input.runId],
  )
  const row = run.rows[0]
  if (!row) {
    throw new BillingRunError('NOT_FOUND', `Billing run ${input.runId} not found`)
  }
  if (row.status !== 'POSTED' && row.status !== 'DISPATCHED') {
    throw new BillingRunError(
      'INVALID_TRANSITION',
      `INVALID_TRANSITION: cannot dispatch from ${row.status}`,
    )
  }

  const invoices = await client.query<{ id: string }>(
    `SELECT id FROM invoices
      WHERE billing_run_id = $1 AND status = 'POSTED'
      ORDER BY id`,
    [input.runId],
  )

  const now = input.now ?? new Date()
  for (const invoice of invoices.rows) {
    await enqueuePdfOutbox(
      input.pdfQueue,
      { invoiceId: invoice.id, billingRunId: input.runId },
      now,
    )
  }

  if (row.status === 'POSTED') {
    await client.query(
      `UPDATE billing_runs
          SET status = 'DISPATCHED', updated_at = now()
        WHERE id = $1 AND status = 'POSTED'`,
      [input.runId],
    )
    await insertAudit(client, {
      staffId: staff.id,
      action: 'billing_run.dispatch',
      entityType: 'billing_run',
      entityId: input.runId,
      oldValues: { status: 'POSTED' },
      newValues: { status: 'DISPATCHED', pdf_jobs: invoices.rows.length },
      requestId: input.requestId,
    })
  }

  return getBillingRun(client, input.runId)
}
