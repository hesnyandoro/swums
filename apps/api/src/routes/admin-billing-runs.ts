/**
 * B2.06 / B2.08 admin billing-run routes: create, calculate, approve, post,
 * dispatch (PDF + Bill ready), cancel, list items, and admin invoice read.
 */

import {
  approveBillingRunRoute,
  calculateBillingRunRoute,
  cancelBillingRunRoute,
  createBillingRunRoute,
  dispatchBillingRunRoute,
  errorEnvelope,
  getAdminInvoiceRoute,
  getBillingRunRoute,
  implement,
  listAdminInvoicesRoute,
  listBillingRunItemsRoute,
  listBillingRunsRoute,
  postBillingRunRoute,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { getStaffPrincipal, type AuthVariables } from '../auth'
import type { Env } from '../env'
import {
  BillingRunError,
  approveBillingRun,
  billingRunErrorHttpStatus,
  billingRunErrorToEnvelopeCode,
  calculateBillingRun,
  cancelBillingRun,
  createBillingRun,
  dispatchBillingRun,
  getAdminInvoice,
  getBillingRun,
  listAdminInvoices,
  listBillingRunItems,
  listBillingRuns,
  postBillingRun,
  withBillingTransaction,
} from '../modules/billing'
import type { SqlClient } from '../modules/ledger'
import { asSqlClient, connectAppRw } from '../modules/payments/db'

type BillingContext = Context<{ Bindings: Env; Variables: AuthVariables }>

function staffOf(c: Context) {
  return getStaffPrincipal((c as BillingContext).get('principal'))
}

function envOf(c: Context): Env {
  return (c as BillingContext).env
}

function requestIdOf(c: Context): string | null {
  return c.req.header('cf-ray') ?? c.req.header('x-request-id') ?? null
}

async function withSql<T>(env: Env, work: (client: SqlClient) => Promise<T>): Promise<T> {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new BillingRunError('DATABASE_UNAVAILABLE', 'Hyperdrive connectionString is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

function errorResponse(error: unknown) {
  if (error instanceof BillingRunError) {
    return {
      status: billingRunErrorHttpStatus(error.code),
      body: errorEnvelope(billingRunErrorToEnvelopeCode(error.code), error.message),
    }
  }
  console.error(
    JSON.stringify({
      event: 'billing_run.error',
      message: error instanceof Error ? error.message : String(error),
    }),
  )
  return {
    status: 503 as const,
    body: errorEnvelope('DATABASE_UNAVAILABLE', 'Billing run operation failed'),
  }
}

const listRunsHandler = async (c: Context) => {
  const query = c.req.valid('query' as never) as { limit?: number; cursor?: string }
  try {
    const page = await withSql(envOf(c), (client) =>
      listBillingRuns(client, { limit: query.limit, cursor: query.cursor }),
    )
    return c.json(page, 200)
  } catch (error) {
    const res = errorResponse(error)
    return c.json(res.body, res.status as 400)
  }
}

const createRunHandler = async (c: Context) => {
  const body = c.req.valid('json' as never) as { billing_period: string }
  const principal = staffOf(c)
  try {
    const run = await withSql(envOf(c), async (client) => {
      const staff = await client.query<{ id: string }>(
        `SELECT id FROM staff_users WHERE email = lower($1) AND active = true`,
        [principal.email],
      )
      const staffId = staff.rows[0]?.id
      if (!staffId) {
        throw new BillingRunError('FORBIDDEN', 'Active staff user not found')
      }
      return withBillingTransaction(client, () =>
        createBillingRun(client, {
          billingPeriod: body.billing_period,
          actorStaffId: staffId,
          actorEmail: principal.email,
          requestId: requestIdOf(c),
        }),
      )
    })
    return c.json(run, 201)
  } catch (error) {
    const res = errorResponse(error)
    return c.json(res.body, res.status as 400)
  }
}

const getRunHandler = async (c: Context) => {
  const { id } = c.req.valid('param' as never) as { id: string }
  try {
    const run = await withSql(envOf(c), (client) => getBillingRun(client, id))
    return c.json(run, 200)
  } catch (error) {
    const res = errorResponse(error)
    return c.json(res.body, res.status as 400)
  }
}

const listItemsHandler = async (c: Context) => {
  const { id } = c.req.valid('param' as never) as { id: string }
  const query = c.req.valid('query' as never) as {
    limit?: number
    cursor?: string
    status?: 'OK' | 'SKIPPED_NEEDS_READING' | 'ERROR'
  }
  try {
    const page = await withSql(envOf(c), (client) =>
      listBillingRunItems(client, id, {
        limit: query.limit,
        cursor: query.cursor,
        status: query.status,
      }),
    )
    return c.json(page, 200)
  } catch (error) {
    const res = errorResponse(error)
    return c.json(res.body, res.status as 400)
  }
}

const calculateHandler = async (c: Context) => {
  const { id } = c.req.valid('param' as never) as { id: string }
  const principal = staffOf(c)
  try {
    const run = await withSql(envOf(c), (client) =>
      calculateBillingRun(client, {
        runId: id,
        actorEmail: principal.email,
        requestId: requestIdOf(c),
      }),
    )
    return c.json(run, 202)
  } catch (error) {
    const res = errorResponse(error)
    return c.json(res.body, res.status as 400)
  }
}

const approveHandler = async (c: Context) => {
  const { id } = c.req.valid('param' as never) as { id: string }
  const principal = staffOf(c)
  try {
    const run = await withSql(envOf(c), (client) =>
      withBillingTransaction(client, () =>
        approveBillingRun(client, {
          runId: id,
          actorEmail: principal.email,
          requestId: requestIdOf(c),
        }),
      ),
    )
    return c.json(run, 200)
  } catch (error) {
    const res = errorResponse(error)
    return c.json(res.body, res.status as 400)
  }
}

const postHandler = async (c: Context) => {
  const { id } = c.req.valid('param' as never) as { id: string }
  const body = c.req.valid('json' as never) as { dump_override_reason?: string }
  const principal = staffOf(c)
  const env = envOf(c)
  try {
    const run = await withSql(env, (client) =>
      postBillingRun(client, {
        runId: id,
        actorEmail: principal.email,
        dumpOverrideReason: body.dump_override_reason,
        objects: env.OBJECTS,
        requestId: requestIdOf(c),
      }),
    )
    return c.json(run, 202)
  } catch (error) {
    const res = errorResponse(error)
    return c.json(res.body, res.status as 400)
  }
}

const dispatchHandler = async (c: Context) => {
  const { id } = c.req.valid('param' as never) as { id: string }
  const principal = staffOf(c)
  const env = envOf(c)
  if (!env.PDF_OUTBOX) {
    return c.json(
      errorEnvelope('SERVICE_UNAVAILABLE', 'PDF_OUTBOX queue binding is unavailable'),
      503,
    )
  }
  try {
    const run = await withSql(env, (client) =>
      withBillingTransaction(client, () =>
        dispatchBillingRun(client, {
          runId: id,
          actorEmail: principal.email,
          pdfQueue: env.PDF_OUTBOX,
          requestId: requestIdOf(c),
        }),
      ),
    )
    return c.json(run, 202)
  } catch (error) {
    const res = errorResponse(error)
    return c.json(res.body, res.status as 400)
  }
}

const cancelHandler = async (c: Context) => {
  const { id } = c.req.valid('param' as never) as { id: string }
  const body = c.req.valid('json' as never) as { reason: string }
  const principal = staffOf(c)
  try {
    const run = await withSql(envOf(c), (client) =>
      withBillingTransaction(client, () =>
        cancelBillingRun(client, {
          runId: id,
          reason: body.reason,
          actorEmail: principal.email,
          requestId: requestIdOf(c),
        }),
      ),
    )
    return c.json(run, 200)
  } catch (error) {
    const res = errorResponse(error)
    return c.json(res.body, res.status as 400)
  }
}

const listInvoicesHandler = async (c: Context) => {
  const query = c.req.valid('query' as never) as {
    limit?: number
    cursor?: string
    billing_period?: string
    account_id?: string
  }
  try {
    const page = await withSql(envOf(c), (client) =>
      listAdminInvoices(client, {
        limit: query.limit,
        cursor: query.cursor,
        billingPeriod: query.billing_period,
        accountId: query.account_id,
      }),
    )
    return c.json(page, 200)
  } catch (error) {
    const res = errorResponse(error)
    return c.json(res.body, res.status as 400)
  }
}

const getInvoiceHandler = async (c: Context) => {
  const { id } = c.req.valid('param' as never) as { id: string }
  try {
    const invoice = await withSql(envOf(c), (client) => getAdminInvoice(client, id))
    return c.json(invoice, 200)
  } catch (error) {
    const res = errorResponse(error)
    return c.json(res.body, res.status as 400)
  }
}

export const adminBillingRunImplementations: RouteImplementation[] = [
  implement(listBillingRunsRoute, listRunsHandler as never),
  implement(createBillingRunRoute, createRunHandler as never),
  implement(getBillingRunRoute, getRunHandler as never),
  implement(listBillingRunItemsRoute, listItemsHandler as never),
  implement(calculateBillingRunRoute, calculateHandler as never),
  implement(approveBillingRunRoute, approveHandler as never),
  implement(postBillingRunRoute, postHandler as never),
  implement(dispatchBillingRunRoute, dispatchHandler as never),
  implement(cancelBillingRunRoute, cancelHandler as never),
  implement(listAdminInvoicesRoute, listInvoicesHandler as never),
  implement(getAdminInvoiceRoute, getInvoiceHandler as never),
]
