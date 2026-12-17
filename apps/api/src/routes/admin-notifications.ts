/**
 * B2.02 admin notification routes: list + bulk MANUAL notices.
 * Isolated from payments/readings so parallel M2 Wave 1 PRs stay mergeable.
 */

import {
  createManualNoticesRoute,
  errorEnvelope,
  implement,
  listNotificationsRoute,
  type Notification,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { getStaffPrincipal, type AuthVariables } from '../auth'
import { createClock, type Clock } from '../clock'
import type { Env } from '../env'
import type { SqlClient } from '../modules/ledger'
import {
  createManualNotices,
  listNotifications,
  NotificationsError,
  withNotificationsTransaction,
} from '../modules/notifications'
import { asSqlClient, connectAppRw } from '../modules/payments/db'

type NotificationsContext = Context<{ Bindings: Env; Variables: AuthVariables }>

function staffOf(c: unknown) {
  return getStaffPrincipal((c as NotificationsContext).get('principal'))
}

function envOf(c: unknown): Env {
  return (c as NotificationsContext).env
}

function requestIdOf(c: unknown): string | null {
  return (c as NotificationsContext).req.header('cf-ray') ?? (c as NotificationsContext).req.header('x-request-id') ?? null
}

function clockOf(env: Env, override?: Clock): Clock {
  if (override) return override
  return createClock({
    ENVIRONMENT: env.ENVIRONMENT,
    ALLOW_AS_OF_CLOCK: env.ALLOW_AS_OF_CLOCK ?? (env.AS_OF_CLOCK_ENABLED === 'true' ? 'true' : undefined),
    AS_OF: env.AS_OF,
  })
}

async function withSql<T>(env: Env, work: (client: SqlClient) => Promise<T>): Promise<T> {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new NotificationsError('DATABASE_UNAVAILABLE', 'Hyperdrive connectionString is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

function opsErrorResponse(error: unknown): {
  status: 400 | 403 | 404 | 409 | 503
  body: ReturnType<typeof errorEnvelope>
} {
  if (error instanceof NotificationsError) {
    switch (error.code) {
      case 'NOT_FOUND':
        return { status: 404, body: errorEnvelope('NOT_FOUND', error.message) }
      case 'CONFLICT':
        return { status: 409, body: errorEnvelope('CONFLICT', error.message) }
      case 'VALIDATION_FAILED':
        return { status: 400, body: errorEnvelope('VALIDATION_FAILED', error.message) }
      case 'FORBIDDEN':
        return { status: 403, body: errorEnvelope('FORBIDDEN', error.message) }
      case 'DATABASE_UNAVAILABLE':
        return { status: 503, body: errorEnvelope('DATABASE_UNAVAILABLE', error.message) }
    }
  }
  console.error(
    JSON.stringify({
      event: 'notifications.error',
      message: error instanceof Error ? error.message : String(error),
    }),
  )
  return {
    status: 503,
    body: errorEnvelope('DATABASE_UNAVAILABLE', 'Notification operation failed'),
  }
}

export const adminNotificationImplementations: RouteImplementation[] = [
  implement(listNotificationsRoute, async (c) => {
    const query = c.req.valid('query')
    try {
      const page = await withSql(envOf(c), (client) =>
        listNotifications(client, {
          limit: query.limit,
          cursor: query.cursor,
          kind: query.kind,
          status: query.status,
          account_id: query.account_id,
        }),
      )
      return c.json(
        {
          items: page.items as Notification[],
          next_cursor: page.next_cursor,
        },
        200,
      )
    } catch (error) {
      const mapped = opsErrorResponse(error)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      if (mapped.status === 503) return c.json(mapped.body, 503)
      return c.json(errorEnvelope('DATABASE_UNAVAILABLE', 'Notification list failed'), 503)
    }
  }),

  implement(createManualNoticesRoute, async (c) => {
    const body = c.req.valid('json')
    const staff = staffOf(c)
    const env = envOf(c)
    try {
      const result = await withSql(env, (client) =>
        withNotificationsTransaction(client, () =>
          createManualNotices(client, clockOf(env), {
            accountIds: body.account_ids,
            kind: body.kind,
            period: body.period,
            note: body.note,
            recordedAt: body.recorded_at,
            actorEmail: staff.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(
        {
          created: result.created,
          notifications: result.notifications as Notification[],
        },
        201,
      )
    } catch (error) {
      const mapped = opsErrorResponse(error)
      if (mapped.status === 404) return c.json(mapped.body, 404)
      if (mapped.status === 409) return c.json(mapped.body, 409)
      if (mapped.status === 400) return c.json(mapped.body, 400)
      if (mapped.status === 403) return c.json(mapped.body, 403)
      return c.json(mapped.body, 503)
    }
  }),
]
