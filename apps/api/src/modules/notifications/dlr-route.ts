/// <reference types="@cloudflare/workers-types" />

/**
 * B2.03 HTTP route for Africa's Talking delivery reports (INV-14).
 *
 * Path token auth (constant-time), direct Postgres update via AsOfClock, never
 * enqueues to a queue. Unknown provider_message_id → 200 (idempotent).
 *
 * Mounted on the Worker Hono app (not only via zod-openapi) so both
 * application/x-www-form-urlencoded (AT) and application/json (tests) work
 * without dual-schema cross-validation failures.
 */

import {
  deliveryReportRoute,
  errorEnvelope,
  implement,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { createClock } from '../../clock'
import type { Env } from '../../env'
import { asSqlClient, connectAppRw } from '../payments/db'
import { timingSafeEqualString } from '../payments/timing-safe'
import {
  createConsoleAlertDispatcher,
  redactPhone,
  type AlertDispatcher,
} from './alerts'
import { applyDeliveryReport, normalizeDlrPayload, type DlrPayload } from './dlr'

export type DlrRouteDeps = {
  /** Override DB access (tests). */
  withSql?: <T>(work: (client: ReturnType<typeof asSqlClient>) => Promise<T>) => Promise<T>
  alerts?: AlertDispatcher
  /** Mutable clock factory; default createClock(env). */
  createClock?: typeof createClock
}

function unauthorized() {
  return errorEnvelope('UNAUTHENTICATED', 'Callback path token is invalid')
}

function unavailable() {
  return errorEnvelope('DATABASE_UNAVAILABLE', 'Delivery report could not be stored')
}

async function defaultWithSql<T>(
  env: Env,
  work: (client: ReturnType<typeof asSqlClient>) => Promise<T>,
): Promise<T> {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new Error('Hyperdrive connectionString is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

async function readDlrPayload(c: Context): Promise<DlrPayload> {
  const contentType = (c.req.header('content-type') ?? '').toLowerCase()
  if (contentType.includes('application/json')) {
    return normalizeDlrPayload((await c.req.json()) as Record<string, unknown>)
  }
  // Africa's Talking posts application/x-www-form-urlencoded in production.
  const body = await c.req.parseBody()
  return normalizeDlrPayload(body as Record<string, unknown>)
}

export async function handleDeliveryReportRequest(
  c: Context,
  deps: DlrRouteDeps = {},
): Promise<Response> {
  const env = c.env as Env
  const token = c.req.param('token') ?? ''
  const expected = env.AT_DLR_CALLBACK_TOKEN ?? ''
  if (!expected || !timingSafeEqualString(expected, token)) {
    return c.json(unauthorized(), 401)
  }

  let payload: DlrPayload
  try {
    payload = await readDlrPayload(c)
  } catch {
    return c.json(errorEnvelope('VALIDATION_FAILED', 'Delivery report body is invalid'), 400)
  }

  if (!payload.id) {
    return c.json(errorEnvelope('VALIDATION_FAILED', 'Delivery report id is required'), 400)
  }

  const clock = (deps.createClock ?? createClock)({
    ENVIRONMENT: env.ENVIRONMENT,
    ALLOW_AS_OF_CLOCK:
      env.ALLOW_AS_OF_CLOCK ?? (env.AS_OF_CLOCK_ENABLED === 'true' ? 'true' : undefined),
    AS_OF: env.AS_OF,
  })
  const alerts = deps.alerts ?? createConsoleAlertDispatcher()
  const runSql =
    deps.withSql ??
    (<T>(work: (client: ReturnType<typeof asSqlClient>) => Promise<T>) => defaultWithSql(env, work))

  try {
    const result = await runSql((client) => applyDeliveryReport(client, payload, { clock, alerts }))

    if (result.outcome === 'unknown_provider_message_id') {
      console.warn(
        JSON.stringify({
          event: 'dlr.unknown_provider_message_id',
          providerMessageId: result.providerMessageId,
          phoneRedacted: redactPhone(payload.phoneNumber),
          status: payload.status,
        }),
      )
      return c.json({ ok: true as const }, 200)
    }

    console.info(
      JSON.stringify({
        event: 'dlr.applied',
        notificationId: result.notificationId,
        dlrStatus: result.dlrStatus,
        firstSuccess: result.firstSuccess,
        phoneRedacted: redactPhone(payload.phoneNumber),
      }),
    )
    return c.json({ ok: true as const }, 200)
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'dlr.database_unavailable',
        message: error instanceof Error ? error.message : 'unknown',
      }),
    )
    return c.json(unavailable(), 503)
  }
}

/**
 * Build the delivery-report route implementation (OpenAPI registry / 501 tracking).
 * Runtime requests are handled by `handleDeliveryReportRequest` mounted on the Worker.
 */
export function createDeliveryReportImplementation(
  deps: DlrRouteDeps = {},
): RouteImplementation {
  return implement(deliveryReportRoute, ((c: Context) => handleDeliveryReportRequest(c, deps)) as never)
}

export const deliveryReportImplementation = createDeliveryReportImplementation()

/** B2.03 route implementations registered for contract ownership / OpenAPI. */
export const dlrImplementations: readonly RouteImplementation[] = [deliveryReportImplementation]
