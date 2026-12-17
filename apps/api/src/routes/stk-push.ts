/**
 * Portal STK Push routes (B1.16): createStkPush + getPortalPaymentIntent.
 * Kept separate from payments ops (B1.15) to reduce merge conflicts.
 */

import {
  createStkPushRoute,
  errorEnvelope,
  errorStatus,
  getPortalPaymentIntentRoute,
  implement,
  type ErrorCode,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import {
  assertCustomerOwnsResource,
  getCustomerPrincipal,
  ownershipError,
  type AuthVariables,
} from '../auth'
import { createClock } from '../clock'
import type { Env } from '../env'
import {
  enforceStkInitiateRateLimits,
  type RateLimitKv,
} from '../lib/rate-limit'
import { resolveClientIp } from '../modules/auth/hooks'
import type { SqlClient } from '../modules/ledger/types'
import { asSqlClient, connectAppRw } from '../modules/payments/db'
import {
  initiateStkPush,
  loadPaymentIntentForCustomer,
  resolveStkPushDeps,
  StkPushError,
  toPaymentIntentApi,
  type StkPushDeps,
} from '../modules/payments/stk-push'

type PortalContext = Context<{ Bindings: Env; Variables: AuthVariables }>

export type StkRouteDeps = {
  withSql?: <T>(env: Env, work: (client: SqlClient) => Promise<T>) => Promise<T>
  resolveDeps?: (env: Env) => StkPushDeps
  defaultPhoneForCustomer?: (env: Env, customerId: string, client: SqlClient) => Promise<string>
  /**
   * Optional KV for B2.05 initiate ceilings. When omitted and env has no
   * RATE_LIMIT_KV, the B1.16 open-prompt DB gate alone applies (existing tests).
   */
  rateLimitKv?: RateLimitKv
}

async function defaultWithSql<T>(env: Env, work: (client: SqlClient) => Promise<T>): Promise<T> {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new StkPushError('SERVICE_UNAVAILABLE', 'Database is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

async function loadCustomerPhone(customerId: string, client: SqlClient): Promise<string> {
  const result = await client.query<{ phone: string }>(
    `SELECT phone FROM customers WHERE id = $1`,
    [customerId],
  )
  const phone = result.rows[0]?.phone
  if (!phone) {
    throw new StkPushError('VALIDATION_FAILED', 'Customer phone is missing')
  }
  return phone
}

export function createStkPushImplementations(
  routeDeps: StkRouteDeps = {},
): RouteImplementation[] {
  const withSql = routeDeps.withSql ?? defaultWithSql
  const phoneFor =
    routeDeps.defaultPhoneForCustomer ??
    ((_env: Env, customerId: string, client: SqlClient) => loadCustomerPhone(customerId, client))

  const createHandler = async (c: Context) => {
    const ctx = c as PortalContext
    const principal = getCustomerPrincipal(ctx.get('principal'))
    const { accountId } = c.req.valid('param' as never) as { accountId: string }
    const body = c.req.valid('json' as never) as { amount_kes: string; phone?: string }
    const env = ctx.env

    try {
      const clock = createClock({ ENVIRONMENT: env.ENVIRONMENT })
      const deps = routeDeps.resolveDeps?.(env) ?? resolveStkPushDeps(env, { clock })

      const kv = routeDeps.rateLimitKv ?? env.RATE_LIMIT_KV
      if (kv) {
        const limited = await enforceStkInitiateRateLimits({
          kv,
          accountId,
          ip: resolveClientIp(c.req.raw.headers),
          clock,
        })
        if (!limited.allowed) {
          c.header('Retry-After', String(limited.retryAfterSeconds))
          return c.json(
            errorEnvelope('RATE_LIMITED', 'Too many STK Push attempts. Try again later.'),
            errorStatus('RATE_LIMITED'),
          )
        }
      }

      const api = await withSql(env, async (client) => {
        const ownershipRow = await client.query<{
          customer_id: string
          account_number: string
        }>(
          `SELECT customer_id, account_number FROM accounts
            WHERE id = $1 AND status = 'ACTIVE'`,
          [accountId],
        )
        const owned = assertCustomerOwnsResource(
          principal.customer_id,
          ownershipRow.rows[0]?.customer_id,
        )
        if (!owned.ok) {
          const denied = ownershipError(owned)
          throw new StkPushError(
            denied.body.error.code === 'FORBIDDEN' ? 'FORBIDDEN' : 'NOT_FOUND',
            denied.body.error.message,
          )
        }

        const defaultPhone = await phoneFor(env, principal.customer_id, client)
        const result = await initiateStkPush(client, {
          accountId,
          customerId: principal.customer_id,
          amountKes: body.amount_kes,
          phone: body.phone,
          defaultPhone,
          accountNumber: ownershipRow.rows[0]!.account_number,
          clock: deps.clock,
          daraja: deps.daraja,
          callbackUrl: deps.callbackUrl,
        })
        return result.api
      })

      return c.json(api, 202)
    } catch (error) {
      if (error instanceof StkPushError) {
        const code = error.code as ErrorCode
        return c.json(errorEnvelope(code, error.message), errorStatus(code))
      }
      return c.json(errorEnvelope('INTERNAL', 'STK Push failed'), 500)
    }
  }

  const getHandler = async (c: Context) => {
    const ctx = c as PortalContext
    const principal = getCustomerPrincipal(ctx.get('principal'))
    const { intentId } = c.req.valid('param' as never) as { intentId: string }
    const env = ctx.env

    try {
      const api = await withSql(env, async (client) => {
        const intent = await loadPaymentIntentForCustomer(client, intentId, principal.customer_id)
        if (!intent) {
          throw new StkPushError('NOT_FOUND', 'Payment intent not found')
        }
        return toPaymentIntentApi(intent)
      })
      return c.json(api, 200)
    } catch (error) {
      if (error instanceof StkPushError) {
        const code = error.code as ErrorCode
        return c.json(errorEnvelope(code, error.message), errorStatus(code))
      }
      return c.json(errorEnvelope('INTERNAL', 'Failed to load payment intent'), 500)
    }
  }

  return [
    implement(createStkPushRoute, createHandler as never),
    implement(getPortalPaymentIntentRoute, getHandler as never),
  ]
}

/** Default Worker registrations for B1.16 portal STK routes. */
export const stkPushImplementations: RouteImplementation[] = createStkPushImplementations()
