/**
 * B1.15 admin payment ops routes: list unmatched, assign, dismiss, CASH/BANK entry.
 * Kept separate from STK Push (B1.16) so parallel branches touch different files.
 */

import {
  assignPaymentRoute,
  createManualPaymentRoute,
  dismissPaymentRoute,
  errorEnvelope,
  implement,
  listPaymentsRoute,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { getStaffPrincipal, type AuthVariables } from '../auth'
import type { Env } from '../env'
import type { SqlClient } from '../modules/ledger'
import { asSqlClient, connectAppRw } from '../modules/payments/db'
import {
  assignUnmatchedPayment,
  createManualPayment,
  dismissUnmatchedPayment,
  listPayments,
  PaymentsOpsError,
  withPaymentsTransaction,
} from '../modules/payments/payments-ops'

type PaymentsContext = Context<{ Bindings: Env; Variables: AuthVariables }>

function staffOf(c: unknown) {
  return getStaffPrincipal((c as PaymentsContext).get('principal'))
}

function envOf(c: unknown): Env {
  return (c as PaymentsContext).env
}

function requestIdOf(c: unknown): string | null {
  return (c as PaymentsContext).req.header('cf-ray') ?? (c as PaymentsContext).req.header('x-request-id') ?? null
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
      event: 'payments_ops.error',
      message: error instanceof Error ? error.message : String(error),
    }),
  )
  return {
    status: 503 as const,
    body: errorEnvelope('DATABASE_UNAVAILABLE', 'Payment operation failed'),
  }
}

export const adminPaymentImplementations: RouteImplementation[] = [
  implement(listPaymentsRoute, async (c) => {
    const query = c.req.valid('query')
    try {
      const page = await withSql(envOf(c), (client) =>
        listPayments(client, {
          limit: query.limit,
          cursor: query.cursor,
          status: query.status,
          dismissed: query.dismissed,
          method: query.method,
          from: query.from,
          to: query.to,
        }),
      )
      return c.json(page, 200)
    } catch (error) {
      const mapped = opsErrorResponse(error)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      if (mapped.status === 503) return c.json(mapped.body, 503)
      return c.json(errorEnvelope('DATABASE_UNAVAILABLE', 'Payment list failed'), 503)
    }
  }),

  implement(assignPaymentRoute, async (c) => {
    const { id } = c.req.valid('param')
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const payment = await withSql(envOf(c), (client) =>
        withPaymentsTransaction(client, () =>
          assignUnmatchedPayment(client, {
            paymentId: id,
            accountId: body.account_id,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(payment, 200)
    } catch (error) {
      const mapped = opsErrorResponse(error)
      if (mapped.status === 404) return c.json(mapped.body, 404)
      if (mapped.status === 409) return c.json(mapped.body, 409)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      return c.json(mapped.body, 503)
    }
  }),

  implement(dismissPaymentRoute, async (c) => {
    const { id } = c.req.valid('param')
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const payment = await withSql(envOf(c), (client) =>
        withPaymentsTransaction(client, () =>
          dismissUnmatchedPayment(client, {
            paymentId: id,
            reason: body.reason,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(payment, 200)
    } catch (error) {
      const mapped = opsErrorResponse(error)
      if (mapped.status === 404) return c.json(mapped.body, 404)
      if (mapped.status === 409) return c.json(mapped.body, 409)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      return c.json(mapped.body, 503)
    }
  }),

  implement(createManualPaymentRoute, async (c) => {
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const result = await withSql(envOf(c), (client) =>
        withPaymentsTransaction(client, () =>
          createManualPayment(client, {
            accountId: body.account_id,
            amountKes: body.amount_kes,
            method: body.method,
            paidAt: body.paid_at,
            reference: body.reference,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      // Idempotent retry of the same reference returns the stored row with 201 (safe re-submit).
      return c.json(result.payment, 201)
    } catch (error) {
      const mapped = opsErrorResponse(error)
      if (mapped.status === 404) return c.json(mapped.body, 404)
      if (mapped.status === 409) return c.json(mapped.body, 409)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      return c.json(mapped.body, 503)
    }
  }),
]
