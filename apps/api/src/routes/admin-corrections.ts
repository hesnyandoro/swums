/**
 * B1.17 admin corrections routes: credit/debit notes, payment REVERSE/REASSIGN,
 * late-fee waiver. Kept separate from B1.15 payments ops and B1.16 STK Push.
 */

import {
  createCreditNoteRoute,
  createDebitNoteRoute,
  createPaymentCorrectionRoute,
  errorEnvelope,
  implement,
  waiveLateFeeRoute,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { getStaffPrincipal, type AuthVariables } from '../auth'
import type { Env } from '../env'
import type { SqlClient } from '../modules/ledger'
import {
  createCreditNote,
  createDebitNote,
  createPaymentCorrection,
  waiveLateFee,
} from '../modules/payments/corrections'
import { asSqlClient, connectAppRw } from '../modules/payments/db'
import { PaymentsOpsError, withPaymentsTransaction } from '../modules/payments/payments-ops'

type CorrectionsContext = Context<{ Bindings: Env; Variables: AuthVariables }>

function staffOf(c: unknown) {
  return getStaffPrincipal((c as CorrectionsContext).get('principal'))
}

function envOf(c: unknown): Env {
  return (c as CorrectionsContext).env
}

function requestIdOf(c: unknown): string | null {
  return (
    (c as CorrectionsContext).req.header('cf-ray') ??
    (c as CorrectionsContext).req.header('x-request-id') ??
    null
  )
}

async function withSql<T>(env: Env, work: (client: SqlClient) => Promise<T>): Promise<T> {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new PaymentsOpsError('DATABASE_UNAVAILABLE', 'Hyperdrive connectionString is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

function opsErrorResponse(error: unknown) {
  if (error instanceof PaymentsOpsError) {
    switch (error.code) {
      case 'NOT_FOUND':
        return { status: 404 as const, body: errorEnvelope('NOT_FOUND', error.message) }
      case 'CONFLICT':
        return { status: 409 as const, body: errorEnvelope('CONFLICT', error.message) }
      case 'VALIDATION_FAILED':
        return { status: 400 as const, body: errorEnvelope('VALIDATION_FAILED', error.message) }
      case 'DATABASE_UNAVAILABLE':
        return {
          status: 503 as const,
          body: errorEnvelope('DATABASE_UNAVAILABLE', error.message),
        }
    }
  }
  if (error instanceof Error && /accounts not found for lock/i.test(error.message)) {
    return { status: 404 as const, body: errorEnvelope('NOT_FOUND', 'Account not found') }
  }
  console.error(
    JSON.stringify({
      event: 'corrections.error',
      message: error instanceof Error ? error.message : String(error),
    }),
  )
  return {
    status: 503 as const,
    body: errorEnvelope('DATABASE_UNAVAILABLE', 'Correction operation failed'),
  }
}

export const adminCorrectionImplementations: RouteImplementation[] = [
  implement(createPaymentCorrectionRoute, async (c) => {
    const { id } = c.req.valid('param')
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const correction = await withSql(envOf(c), (client) =>
        withPaymentsTransaction(client, () =>
          createPaymentCorrection(client, {
            paymentId: id,
            kind: body.kind,
            toAccountId: body.to_account_id,
            reason: body.reason,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(correction, 201)
    } catch (error) {
      const mapped = opsErrorResponse(error)
      if (mapped.status === 404) return c.json(mapped.body, 404)
      if (mapped.status === 409) return c.json(mapped.body, 409)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      return c.json(mapped.body, 503)
    }
  }),

  implement(createCreditNoteRoute, async (c) => {
    const { accountId } = c.req.valid('param')
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const note = await withSql(envOf(c), (client) =>
        withPaymentsTransaction(client, () =>
          createCreditNote(client, {
            accountId,
            amountKes: body.amount_kes,
            reason: body.reason,
            originalInvoiceId: body.original_invoice_id,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(note, 201)
    } catch (error) {
      const mapped = opsErrorResponse(error)
      if (mapped.status === 404) return c.json(mapped.body, 404)
      if (mapped.status === 409) return c.json(mapped.body, 409)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      return c.json(mapped.body, 503)
    }
  }),

  implement(createDebitNoteRoute, async (c) => {
    const { accountId } = c.req.valid('param')
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const note = await withSql(envOf(c), (client) =>
        withPaymentsTransaction(client, () =>
          createDebitNote(client, {
            accountId,
            amountKes: body.amount_kes,
            reason: body.reason,
            originalInvoiceId: body.original_invoice_id,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(note, 201)
    } catch (error) {
      const mapped = opsErrorResponse(error)
      if (mapped.status === 404) return c.json(mapped.body, 404)
      if (mapped.status === 409) return c.json(mapped.body, 409)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      return c.json(mapped.body, 503)
    }
  }),

  implement(waiveLateFeeRoute, async (c) => {
    const { id } = c.req.valid('param')
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const lateFee = await withSql(envOf(c), (client) =>
        withPaymentsTransaction(client, () =>
          waiveLateFee(client, {
            lateFeeId: id,
            reason: body.reason,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(lateFee, 200)
    } catch (error) {
      const mapped = opsErrorResponse(error)
      if (mapped.status === 404) return c.json(mapped.body, 404)
      if (mapped.status === 409) return c.json(mapped.body, 409)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      return c.json(mapped.body, 503)
    }
  }),
]
