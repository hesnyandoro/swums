/**
 * B2.04 admin statement import and reconciliation routes (INV-13).
 * Isolated from payments ops so parallel M2 items touch different files.
 */

import {
  errorEnvelope,
  getReconciliationRoute,
  implement,
  importStatementRoute,
  listStatementsRoute,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { getStaffPrincipal, type AuthVariables } from '../auth'
import { createClock } from '../clock'
import type { Env } from '../env'
import type { SqlClient } from '../modules/ledger'
import { asSqlClient, connectAppRw } from '../modules/payments/db'
import {
  getReconciliation,
  importPaybillStatement,
  listStatements,
  ReconciliationError,
  withReconciliationTransaction,
} from '../modules/reconciliation'

type StatementsContext = Context<{ Bindings: Env; Variables: AuthVariables }>

function staffOf(c: unknown) {
  return getStaffPrincipal((c as StatementsContext).get('principal'))
}

function envOf(c: unknown): Env {
  return (c as StatementsContext).env
}

function clockOf(env: Env) {
  return createClock({
    ENVIRONMENT: env.ENVIRONMENT,
    ALLOW_AS_OF_CLOCK: env.ALLOW_AS_OF_CLOCK,
    AS_OF: env.AS_OF,
  })
}

async function withSql<T>(env: Env, work: (client: SqlClient) => Promise<T>): Promise<T> {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new ReconciliationError('DATABASE_UNAVAILABLE', 'Hyperdrive connectionString is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

function opsErrorResponse(error: unknown) {
  if (error instanceof ReconciliationError) {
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
  console.error(
    JSON.stringify({
      event: 'statements.error',
      message: error instanceof Error ? error.message : String(error),
    }),
  )
  return {
    status: 503 as const,
    body: errorEnvelope('DATABASE_UNAVAILABLE', 'Statement operation failed'),
  }
}

export const adminStatementImplementations: RouteImplementation[] = [
  implement(listStatementsRoute, async (c) => {
    const query = c.req.valid('query')
    try {
      const page = await withSql(envOf(c), (client) =>
        listStatements(client, { limit: query.limit, cursor: query.cursor }),
      )
      return c.json(page, 200)
    } catch (error) {
      const mapped = opsErrorResponse(error)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      return c.json(mapped.body, 503)
    }
  }),

  implement(importStatementRoute, async (c) => {
    const body = c.req.valid('json')
    const principal = staffOf(c)
    const env = envOf(c)
    const clock = clockOf(env)
    try {
      const result = await withSql(env, (client) =>
        withReconciliationTransaction(client, () =>
          importPaybillStatement(client, {
            csv: body.csv,
            coveredThrough: body.covered_through,
            actorEmail: principal.email,
            clock,
          }),
        ),
      )
      // Idempotent re-import still returns 201 with the stored statement (contract).
      return c.json(result.statement, 201)
    } catch (error) {
      const mapped = opsErrorResponse(error)
      if (mapped.status === 400 || mapped.status === 409) return c.json(mapped.body, 400)
      return c.json(mapped.body, 503)
    }
  }),

  implement(getReconciliationRoute, async (c) => {
    const { id } = c.req.valid('param')
    const env = envOf(c)
    const clock = clockOf(env)
    try {
      const reconciliation = await withSql(env, (client) =>
        withReconciliationTransaction(client, () => getReconciliation(client, id, clock)),
      )
      return c.json(reconciliation, 200)
    } catch (error) {
      const mapped = opsErrorResponse(error)
      if (mapped.status === 404) return c.json(mapped.body, 404)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      return c.json(mapped.body, 503)
    }
  }),
]
