/**
 * B3.04 admin account import routes: template, preview (dry-run), confirm.
 */

import {
  confirmAccountImportRoute,
  errorEnvelope,
  getAccountImportTemplateRoute,
  implement,
  previewAccountImportRoute,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { getStaffPrincipal, type AuthVariables } from '../auth'
import { createClock } from '../clock'
import type { Env } from '../env'
import {
  ACCOUNT_IMPORT_TEMPLATE,
  AccountImportError,
  confirmAccountImport,
  previewAccountImport,
  rawRowsFromJson,
  withAccountImportTransaction,
  type AccountImportRawRow,
  type SqlClient,
} from '../modules/account-import'
import { asSqlClient, connectAppRw } from '../modules/payments/db'

type ImportContext = Context<{ Bindings: Env; Variables: AuthVariables }>

function staffOf(c: unknown) {
  return getStaffPrincipal((c as ImportContext).get('principal'))
}

function envOf(c: unknown): Env {
  return (c as ImportContext).env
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
    throw new AccountImportError('DATABASE_UNAVAILABLE', 'Hyperdrive connectionString is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

function bodyToRaw(body: {
  csv?: string
  rows?: Array<{
    account_number: string
    customer_name: string
    phone: string
    email?: string | null
    address: string
    tariff_category?: string | null
    opening_balance_date: string
    opening_reading_m3: string
    opening_balance_kes: string
    meter_serial: string
    dial_digits: number
    meter_make?: string | null
    meter_model?: string | null
    installation_date?: string | null
  }>
}): { csv?: string; rows?: AccountImportRawRow[] } {
  if (body.csv) return { csv: body.csv }
  if (body.rows) return { rows: rawRowsFromJson(body.rows) }
  return {}
}

function importErrorResponse(error: unknown) {
  if (error instanceof AccountImportError) {
    switch (error.code) {
      case 'NOT_FOUND':
        return { status: 404 as const, body: errorEnvelope('NOT_FOUND', error.message) }
      case 'CONFLICT':
        return { status: 409 as const, body: errorEnvelope('CONFLICT', error.message) }
      case 'FORBIDDEN':
        return { status: 403 as const, body: errorEnvelope('FORBIDDEN', error.message) }
      case 'VALIDATION_FAILED':
        return {
          status: 400 as const,
          body: errorEnvelope('VALIDATION_FAILED', error.message, error.details),
        }
      case 'DATABASE_UNAVAILABLE':
        return {
          status: 503 as const,
          body: errorEnvelope('DATABASE_UNAVAILABLE', error.message),
        }
    }
  }
  console.error(
    JSON.stringify({
      event: 'account_import.error',
      message: error instanceof Error ? error.message : String(error),
    }),
  )
  return {
    status: 503 as const,
    body: errorEnvelope('DATABASE_UNAVAILABLE', 'Account import operation failed'),
  }
}

export const adminAccountImportImplementations: RouteImplementation[] = [
  implement(getAccountImportTemplateRoute, async (c) => {
    return c.body(ACCOUNT_IMPORT_TEMPLATE, 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="swums-account-import-template.csv"',
    })
  }),

  implement(previewAccountImportRoute, async (c) => {
    const body = c.req.valid('json')
    const principal = staffOf(c)
    const env = envOf(c)
    const clock = clockOf(env)
    try {
      const preview = await withSql(env, (client) =>
        previewAccountImport(client, {
          ...bodyToRaw(body),
          actorEmail: principal.email,
          now: clock.now(),
          dryRun: true,
        }),
      )
      return c.json(preview, 200)
    } catch (error) {
      const mapped = importErrorResponse(error)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      if (mapped.status === 403) return c.json(mapped.body, 403)
      return c.json(mapped.body, 503)
    }
  }),

  implement(confirmAccountImportRoute, async (c) => {
    const body = c.req.valid('json')
    const idempotencyKey = c.req.header('idempotency-key') ?? null
    const principal = staffOf(c)
    const env = envOf(c)
    const clock = clockOf(env)
    try {
      const result = await withSql(env, (client) =>
        withAccountImportTransaction(client, () =>
          confirmAccountImport(client, {
            importId: body.import_id,
            ...bodyToRaw(body),
            contentSha256: body.content_sha256,
            idempotencyKey,
            actorEmail: principal.email,
            now: clock.now(),
            requestId: c.req.header('cf-ray') ?? null,
          }),
        ),
      )
      return c.json(result, 201)
    } catch (error) {
      const mapped = importErrorResponse(error)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      if (mapped.status === 403) return c.json(mapped.body, 403)
      if (mapped.status === 404) return c.json(mapped.body, 404)
      if (mapped.status === 409) return c.json(mapped.body, 409)
      return c.json(mapped.body, 503)
    }
  }),
]
