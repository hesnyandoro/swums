/**
 * B2.09 admin routes: late-fee job, list late fees, no-late-fee, disconnections.
 */

import {
  errorEnvelope,
  implement,
  listDisconnectionsRoute,
  listLateFeesRoute,
  runLateFeeJobRoute,
  setInvoiceNoLateFeeRoute,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { getStaffPrincipal, roleHasPermission, type AuthVariables } from '../auth'
import { createClock } from '../clock'
import type { Env } from '../env'
import {
  listDisconnections,
  listLateFees,
  LateFeeJobError,
  runLateFeeJob,
  setInvoiceNoLateFee,
} from '../modules/billing'
import { createConsoleAlertDispatcher } from '../modules/notifications'
import type { SqlClient } from '../modules/ledger'
import { asSqlClient, connectAppRw } from '../modules/payments/db'

type LateFeeContext = Context<{ Bindings: Env; Variables: AuthVariables }>

function staffOf(c: unknown) {
  return getStaffPrincipal((c as LateFeeContext).get('principal'))
}

function envOf(c: unknown): Env {
  return (c as LateFeeContext).env
}

function requestIdOf(c: unknown): string | null {
  return (
    (c as LateFeeContext).req.header('cf-ray') ??
    (c as LateFeeContext).req.header('x-request-id') ??
    null
  )
}

async function withSql<T>(env: Env, work: (client: SqlClient) => Promise<T>): Promise<T> {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new LateFeeJobError('VALIDATION_FAILED', 'Hyperdrive connectionString is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

async function withTransaction<T>(client: SqlClient, work: () => Promise<T>): Promise<T> {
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

function resolveStaffId(client: SqlClient, email: string): Promise<string | null> {
  return client
    .query<{ id: string }>(`SELECT id FROM staff_users WHERE email = lower($1) AND active = true`, [
      email,
    ])
    .then((r) => r.rows[0]?.id ?? null)
}

function errorResponse(error: unknown): {
  status: 400 | 403 | 404 | 409 | 503
  body: ReturnType<typeof errorEnvelope>
} {
  if (error instanceof LateFeeJobError) {
    switch (error.code) {
      case 'OWNER_ONLY':
        return { status: 403, body: errorEnvelope('OWNER_ONLY', error.message) }
      case 'VALIDATION_FAILED':
        return { status: 400, body: errorEnvelope('VALIDATION_FAILED', error.message) }
      case 'NOT_FOUND':
        return { status: 404, body: errorEnvelope('NOT_FOUND', error.message) }
      case 'CONFLICT':
        return { status: 409, body: errorEnvelope('CONFLICT', error.message) }
    }
  }
  if (error instanceof Error && /not found/i.test(error.message)) {
    return { status: 404, body: errorEnvelope('NOT_FOUND', error.message) }
  }
  console.error(
    JSON.stringify({
      event: 'late_fees.error',
      message: error instanceof Error ? error.message : String(error),
    }),
  )
  return {
    status: 503,
    body: errorEnvelope('DATABASE_UNAVAILABLE', 'Late-fee operation failed'),
  }
}

function clockFor(env: Env) {
  return createClock({
    ENVIRONMENT: env.ENVIRONMENT,
    ALLOW_AS_OF_CLOCK: env.ALLOW_AS_OF_CLOCK ?? (env.AS_OF_CLOCK_ENABLED === 'true' ? 'true' : undefined),
    AS_OF: env.AS_OF,
  })
}

const runLateFeeJobHandler = async (c: LateFeeContext) => {
  const body = c.req.valid('json' as never) as {
    force?: boolean
    reason?: string
    as_of_date?: string
  }
  const principal = staffOf(c)
  const env = envOf(c)
  const force = body.force === true

  if (force && !roleHasPermission(principal.role, 'late_fee:force')) {
    return c.json(
      errorEnvelope('OWNER_ONLY', 'Only the system owner can force a late-fee run'),
      403,
    )
  }

  try {
    const run = await withSql(env, async (client) => {
      const staffId = await resolveStaffId(client, principal.email)
      if (!staffId) {
        throw new LateFeeJobError('VALIDATION_FAILED', 'Active staff user not found')
      }
      return runLateFeeJob({
        client,
        objects: env.OBJECTS,
        clock: clockFor(env),
        actor: { staffId, email: principal.email, role: principal.role },
        force,
        reason: body.reason ?? null,
        asOfDate: body.as_of_date ?? null,
        alerts: createConsoleAlertDispatcher(),
        smsOutbox: env.SMS_OUTBOX ?? null,
        withTransaction: (work) => withTransaction(client, work),
        requestId: requestIdOf(c),
      })
    })
    return c.json(run, 202)
  } catch (error) {
    const mapped = errorResponse(error)
    return c.json(mapped.body, mapped.status as 400)
  }
}

const listLateFeesHandler = async (c: LateFeeContext) => {
  const query = c.req.valid('query' as never) as {
    limit?: number
    cursor?: string
    status?: 'OPEN' | 'WAIVED'
  }
  try {
    const result = await withSql(envOf(c), (client) =>
      listLateFees(client, {
        status: query.status,
        limit: query.limit,
        cursor: query.cursor,
      }),
    )
    return c.json(result, 200)
  } catch (error) {
    const mapped = errorResponse(error)
    return c.json(mapped.body, mapped.status as 400)
  }
}

const setInvoiceNoLateFeeHandler = async (c: LateFeeContext) => {
  const { id } = c.req.valid('param' as never) as { id: string }
  const body = c.req.valid('json' as never) as { reason: string }
  const principal = staffOf(c)
  try {
    const invoice = await withSql(envOf(c), (client) =>
      withTransaction(client, () =>
        setInvoiceNoLateFee(client, {
          invoiceId: id,
          reason: body.reason,
          actorEmail: principal.email,
          requestId: requestIdOf(c),
        }),
      ),
    )
    return c.json(invoice, 200)
  } catch (error) {
    const mapped = errorResponse(error)
    return c.json(mapped.body, mapped.status as 400)
  }
}

const listDisconnectionsHandler = async (c: LateFeeContext) => {
  const query = c.req.valid('query' as never) as { limit?: number; cursor?: string }
  const env = envOf(c)
  const clock = clockFor(env)
  try {
    const result = await withSql(env, (client) =>
      listDisconnections(client, {
        asOfDate: clock.todayNairobi(),
        limit: query.limit,
        cursor: query.cursor,
      }),
    )
    return c.json(result, 200)
  } catch (error) {
    const mapped = errorResponse(error)
    return c.json(mapped.body, mapped.status as 400)
  }
}

export const adminLateFeeImplementations: RouteImplementation[] = [
  implement(runLateFeeJobRoute, runLateFeeJobHandler as never),
  implement(listLateFeesRoute, listLateFeesHandler as never),
  implement(setInvoiceNoLateFeeRoute, setInvoiceNoLateFeeHandler as never),
  implement(listDisconnectionsRoute, listDisconnectionsHandler as never),
]
