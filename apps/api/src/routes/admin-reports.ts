/**
 * B3.02 admin report routes: five launch reports as JSON + plain CSV.
 */

import {
  errorEnvelope,
  getReportCsvRoute,
  getReportRoute,
  implement,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import type { AuthVariables } from '../auth'
import { createClock } from '../clock'
import type { Env } from '../env'
import type { SqlClient } from '../modules/ledger'
import { asSqlClient, connectAppRw } from '../modules/payments/db'
import {
  csvFilename,
  reportToCsv,
  ReportsError,
  runReport,
  type ReportQuery,
} from '../modules/reports'

type ReportsContext = Context<{ Bindings: Env; Variables: AuthVariables }>

function envOf(c: unknown): Env {
  return (c as ReportsContext).env
}

function clockOf(env: Env) {
  return createClock({
    ENVIRONMENT: env.ENVIRONMENT,
    ALLOW_AS_OF_CLOCK:
      env.ALLOW_AS_OF_CLOCK ?? (env.AS_OF_CLOCK_ENABLED === 'true' ? 'true' : undefined),
    AS_OF: env.AS_OF,
  })
}

/** Prefer the cached Hyperdrive binding for dashboards/reports (env.ts). */
async function withReportSql<T>(env: Env, work: (client: SqlClient) => Promise<T>): Promise<T> {
  const connectionString =
    env.HYPERDRIVE_CACHED?.connectionString ?? env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new ReportsError('DATABASE_UNAVAILABLE', 'Hyperdrive connectionString is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

function queryOf(raw: Record<string, unknown>): ReportQuery {
  return {
    from: typeof raw.from === 'string' ? raw.from : undefined,
    to: typeof raw.to === 'string' ? raw.to : undefined,
    method: typeof raw.method === 'string' ? raw.method : undefined,
    status: typeof raw.status === 'string' ? raw.status : undefined,
    tab: raw.tab === 'disconnection' || raw.tab === 'all' ? raw.tab : undefined,
    disconnection_eligible:
      typeof raw.disconnection_eligible === 'boolean' ? raw.disconnection_eligible : undefined,
    period: typeof raw.period === 'string' ? raw.period : undefined,
    from_period: typeof raw.from_period === 'string' ? raw.from_period : undefined,
    to_period: typeof raw.to_period === 'string' ? raw.to_period : undefined,
    account_number: typeof raw.account_number === 'string' ? raw.account_number : undefined,
    meter_serial: typeof raw.meter_serial === 'string' ? raw.meter_serial : undefined,
    customer_category: typeof raw.customer_category === 'string' ? raw.customer_category : undefined,
  }
}

function mapError(error: unknown) {
  if (error instanceof ReportsError) {
    switch (error.code) {
      case 'NOT_FOUND':
        return { status: 404 as const, body: errorEnvelope('NOT_FOUND', error.message) }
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
      event: 'reports.error',
      message: error instanceof Error ? error.message : String(error),
    }),
  )
  return {
    status: 503 as const,
    body: errorEnvelope('DATABASE_UNAVAILABLE', 'Report query failed'),
  }
}

export const adminReportImplementations: RouteImplementation[] = [
  implement(getReportRoute, async (c) => {
    const { report } = c.req.valid('param')
    const query = queryOf(c.req.valid('query') as Record<string, unknown>)
    const env = envOf(c)
    try {
      const result = await withReportSql(env, (client) => runReport(client, clockOf(env), report, query))
      return c.json(result, 200)
    } catch (error) {
      const mapped = mapError(error)
      if (mapped.status === 404) return c.json(mapped.body, 404)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      return c.json(mapped.body, 503)
    }
  }),

  implement(getReportCsvRoute, async (c) => {
    const { report } = c.req.valid('param')
    const query = queryOf(c.req.valid('query') as Record<string, unknown>)
    const env = envOf(c)
    try {
      const clock = clockOf(env)
      const result = await withReportSql(env, (client) => runReport(client, clock, report, query))
      const csv = reportToCsv(result.columns, result.rows)
      const filename = csvFilename(report, clock.todayNairobi())
      return new Response(csv, {
        status: 200,
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="${filename}"`,
        },
      })
    } catch (error) {
      const mapped = mapError(error)
      if (mapped.status === 404) return c.json(mapped.body, 404)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      return c.json(mapped.body, 503)
    }
  }),
]
