/**
 * B3.01 portal route implementations — link, unlink, me, accounts, dashboard,
 * invoices, payments. STK Push stays in routes/stk-push.ts (B1.16).
 */

import {
  errorEnvelope,
  errorStatus,
  getPortalDashboardRoute,
  getPortalInvoicePdfRoute,
  getPortalInvoiceRoute,
  getPortalMeRoute,
  implement,
  linkPortalAccountRoute,
  listPortalAccountsRoute,
  unlinkPortalAccountRoute,
  listPortalInvoicesRoute,
  listPortalPaymentsRoute,
  updatePortalProfileRoute,
  type ErrorCode,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { getCustomerPrincipal, type AuthVariables } from '../../auth'
import type { VerifiedCustomerToken } from '../../auth/customer-auth'
import { createClock } from '../../clock'
import type { Env } from '../../env'
import { enforcePortalLinkRateLimits, type RateLimitKv } from '../../lib/rate-limit'
import { resolveClientIp } from '../auth/hooks'
import type { SqlClient } from '../ledger/types'
import { asSqlClient, connectAppRw } from '../payments/db'
import { PortalError } from './errors'
import {
  linkPortalAccount,
  listPortalAccountsForCustomer,
  loadPortalMe,
  unlinkCustomerIdentities,
  updatePortalProfile,
} from './identities'
import {
  getPortalDashboard,
  getPortalInvoice,
  getPortalInvoicePdfMeta,
  listPortalInvoices,
  listPortalPayments,
} from './reads'

type PortalContext = Context<{ Bindings: Env; Variables: AuthVariables }>

export type PortalRouteDeps = {
  withSql?: <T>(env: Env, work: (client: SqlClient) => Promise<T>) => Promise<T>
  rateLimitKv?: (env: Env) => RateLimitKv | null
}

async function defaultWithSql<T>(env: Env, work: (client: SqlClient) => Promise<T>): Promise<T> {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new PortalError('DATABASE_UNAVAILABLE', 'Database is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

function defaultRateLimitKv(env: Env): RateLimitKv | null {
  return env.RATE_LIMIT_KV ?? null
}

function portalJsonError(c: Context, error: unknown) {
  if (error instanceof PortalError) {
    const code = error.code as ErrorCode
    return c.json(errorEnvelope(code, error.message), errorStatus(code))
  }
  return c.json(errorEnvelope('INTERNAL', 'Portal request failed'), 500)
}

function clockFromEnv(env: Env) {
  return createClock({
    ENVIRONMENT: env.ENVIRONMENT,
    ALLOW_AS_OF_CLOCK: env.ALLOW_AS_OF_CLOCK ?? (env.AS_OF_CLOCK_ENABLED === 'true' ? 'true' : undefined),
    AS_OF: env.AS_OF,
  })
}

export function createPortalImplementations(routeDeps: PortalRouteDeps = {}): RouteImplementation[] {
  const withSql = routeDeps.withSql ?? defaultWithSql
  const kvOf = routeDeps.rateLimitKv ?? defaultRateLimitKv

  const getMe = async (c: Context) => {
    const ctx = c as PortalContext
    try {
      const principal = getCustomerPrincipal(ctx.get('principal'))
      const me = await withSql(ctx.env, (client) => loadPortalMe(client, principal.customer_id))
      return c.json(me, 200)
    } catch (error) {
      return portalJsonError(c, error)
    }
  }

  const patchMe = async (c: Context) => {
    const ctx = c as PortalContext
    try {
      const principal = getCustomerPrincipal(ctx.get('principal'))
      const body = c.req.valid('json' as never) as { email: string | null }
      const clock = clockFromEnv(ctx.env)
      const me = await withSql(ctx.env, (client) =>
        updatePortalProfile(client, principal.customer_id, body.email, clock),
      )
      return c.json(me, 200)
    } catch (error) {
      return portalJsonError(c, error)
    }
  }

  const link = async (c: Context) => {
    const ctx = c as PortalContext
    try {
      const verified = ctx.get('verifiedCustomer') as VerifiedCustomerToken | undefined
      if (!verified) {
        return c.json(
          errorEnvelope('UNAUTHENTICATED', 'Missing Supabase access token'),
          errorStatus('UNAUTHENTICATED'),
        )
      }
      const body = c.req.valid('json' as never) as { account_number: string }
      const clock = clockFromEnv(ctx.env)
      const kv = kvOf(ctx.env)
      if (kv) {
        const decision = await enforcePortalLinkRateLimits({
          kv,
          subject: verified.subject,
          ip: resolveClientIp(c.req.raw.headers),
          clock,
        })
        if (!decision.allowed) {
          return c.json(errorEnvelope('RATE_LIMITED', 'Too many link attempts'), 429, {
            'Retry-After': String(decision.retryAfterSeconds),
          })
        }
      }

      const result = await withSql(ctx.env, (client) =>
        linkPortalAccount(client, {
          subject: verified.subject,
          verifiedPhone: verified.verified_phone,
          accountNumber: body.account_number,
          clock,
          requestId: c.req.header('cf-ray') ?? undefined,
        }),
      )
      return c.json(result, 200)
    } catch (error) {
      return portalJsonError(c, error)
    }
  }

  const unlink = async (c: Context) => {
    const ctx = c as PortalContext
    try {
      const verified = ctx.get('verifiedCustomer') as VerifiedCustomerToken | undefined
      if (!verified) {
        return c.json(
          errorEnvelope('UNAUTHENTICATED', 'Missing Supabase access token'),
          errorStatus('UNAUTHENTICATED'),
        )
      }
      const principal = getCustomerPrincipal(ctx.get('principal'))
      const clock = clockFromEnv(ctx.env)
      const count = await withSql(ctx.env, (client) =>
        unlinkCustomerIdentities(client, {
          subject: verified.subject,
          clock,
          reason: 'Resident unlinked this sign-in',
          actorCustomerId: principal.customer_id,
          requestId: c.req.header('cf-ray') ?? undefined,
        }),
      )
      return c.json({ unlinked: count > 0 }, 200)
    } catch (error) {
      return portalJsonError(c, error)
    }
  }

  const listAccounts = async (c: Context) => {
    const ctx = c as PortalContext
    try {
      const principal = getCustomerPrincipal(ctx.get('principal'))
      const accounts = await withSql(ctx.env, (client) =>
        listPortalAccountsForCustomer(client, principal.customer_id),
      )
      return c.json(accounts, 200)
    } catch (error) {
      return portalJsonError(c, error)
    }
  }

  const dashboard = async (c: Context) => {
    const ctx = c as PortalContext
    try {
      const principal = getCustomerPrincipal(ctx.get('principal'))
      const { accountId } = c.req.valid('param' as never) as { accountId: string }
      const dto = await withSql(ctx.env, (client) =>
        getPortalDashboard(client, accountId, principal.customer_id),
      )
      return c.json(dto, 200)
    } catch (error) {
      return portalJsonError(c, error)
    }
  }

  const listInvoices = async (c: Context) => {
    const ctx = c as PortalContext
    try {
      const principal = getCustomerPrincipal(ctx.get('principal'))
      const { accountId } = c.req.valid('param' as never) as { accountId: string }
      const query = c.req.valid('query' as never) as { limit?: number; cursor?: string }
      const page = await withSql(ctx.env, (client) =>
        listPortalInvoices(client, accountId, principal.customer_id, query),
      )
      return c.json(page, 200)
    } catch (error) {
      return portalJsonError(c, error)
    }
  }

  const getInvoice = async (c: Context) => {
    const ctx = c as PortalContext
    try {
      const principal = getCustomerPrincipal(ctx.get('principal'))
      const { accountId, invoiceId } = c.req.valid('param' as never) as {
        accountId: string
        invoiceId: string
      }
      const invoice = await withSql(ctx.env, (client) =>
        getPortalInvoice(client, accountId, invoiceId, principal.customer_id),
      )
      return c.json(invoice, 200)
    } catch (error) {
      return portalJsonError(c, error)
    }
  }

  const getInvoicePdf = async (c: Context) => {
    const ctx = c as PortalContext
    try {
      const principal = getCustomerPrincipal(ctx.get('principal'))
      const { accountId, invoiceId } = c.req.valid('param' as never) as {
        accountId: string
        invoiceId: string
      }
      const meta = await withSql(ctx.env, (client) =>
        getPortalInvoicePdfMeta(client, accountId, invoiceId, principal.customer_id),
      )
      const object = await ctx.env.OBJECTS.get(meta.pdf_r2_key)
      if (!object) {
        return c.json(errorEnvelope('NOT_FOUND', 'Invoice PDF not found'), 404)
      }
      return new Response(object.body, {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `inline; filename="invoice-${invoiceId}.pdf"`,
          etag: meta.pdf_sha256,
        },
      })
    } catch (error) {
      return portalJsonError(c, error)
    }
  }

  const listPayments = async (c: Context) => {
    const ctx = c as PortalContext
    try {
      const principal = getCustomerPrincipal(ctx.get('principal'))
      const { accountId } = c.req.valid('param' as never) as { accountId: string }
      const query = c.req.valid('query' as never) as { limit?: number; cursor?: string }
      const page = await withSql(ctx.env, (client) =>
        listPortalPayments(client, accountId, principal.customer_id, query),
      )
      return c.json(page, 200)
    } catch (error) {
      return portalJsonError(c, error)
    }
  }

  return [
    implement(getPortalMeRoute, getMe as never),
    implement(updatePortalProfileRoute, patchMe as never),
    implement(linkPortalAccountRoute, link as never),
    implement(unlinkPortalAccountRoute, unlink as never),
    implement(listPortalAccountsRoute, listAccounts as never),
    implement(getPortalDashboardRoute, dashboard as never),
    implement(listPortalInvoicesRoute, listInvoices as never),
    implement(getPortalInvoiceRoute, getInvoice as never),
    implement(getPortalInvoicePdfRoute, getInvoicePdf as never),
    implement(listPortalPaymentsRoute, listPayments as never),
  ]
}

export const portalImplementations: RouteImplementation[] = createPortalImplementations()
