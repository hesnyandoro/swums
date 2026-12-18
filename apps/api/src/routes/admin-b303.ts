/**
 * B3.03 admin route implementations: Customer 360, meters/swaps, tariffs,
 * billing settings, approvals, dashboard, data-rights.
 */

import {
  assignMeterRoute,
  createAccountRoute,
  createCustomerDataRightsRoute,
  createCustomerRoute,
  createMeterRoute,
  createMeterSwapRoute,
  decideApprovalRoute,
  errorEnvelope,
  getAccountRoute,
  getAdminDashboardRoute,
  getBillingSettingsRoute,
  getCustomerRoute,
  getTariffRoute,
  implement,
  listAccountsRoute,
  listApprovalsRoute,
  listCustomersRoute,
  listMetersRoute,
  listTariffsRoute,
  publishTariffRoute,
  updateBillingSettingsRoute,
  updateCustomerRoute,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { getStaffPrincipal, roleHasPermission, type AuthVariables } from '../auth'
import { createClock } from '../clock'
import type { Env } from '../env'
import {
  AdminError,
  adminErrorEnvelopeCode,
  adminErrorHttpStatus,
  assignMeter,
  createAccount,
  createCustomer,
  createMeter,
  createMeterSwap,
  decideApproval,
  getAccountDetail,
  getAdminDashboard,
  getBillingSettings,
  getCustomer360,
  getTariff,
  listAccounts,
  listApprovals,
  listCustomers,
  listMeters,
  listTariffs,
  publishTariff,
  runCustomerDataRights,
  updateBillingSettings,
  updateCustomer,
  withTransaction,
} from '../modules/admin'
import { BillingRunError } from '../modules/billing'
import type { SqlClient } from '../modules/ledger'
import { asSqlClient, connectAppRw } from '../modules/payments/db'

type AdminContext = Context<{ Bindings: Env; Variables: AuthVariables }>

function staffOf(c: unknown) {
  return getStaffPrincipal((c as AdminContext).get('principal'))
}

function envOf(c: unknown): Env {
  return (c as AdminContext).env
}

function requestIdOf(c: unknown): string | null {
  return (c as AdminContext).req.header('cf-ray') ?? (c as AdminContext).req.header('x-request-id') ?? null
}

function clockOf(env: Env) {
  return createClock({
    ENVIRONMENT: env.ENVIRONMENT,
    ALLOW_AS_OF_CLOCK: env.ALLOW_AS_OF_CLOCK ?? (env.AS_OF_CLOCK_ENABLED === 'true' ? 'true' : undefined),
    AS_OF: env.AS_OF,
  })
}

async function withSql<T>(env: Env, work: (client: SqlClient) => Promise<T>): Promise<T> {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new AdminError('DATABASE_UNAVAILABLE', 'Hyperdrive connectionString is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

function mapError(error: unknown): {
  status: 400 | 403 | 404 | 409 | 503
  body: ReturnType<typeof errorEnvelope>
} {
  if (error instanceof AdminError) {
    return {
      status: adminErrorHttpStatus(error.code),
      body: errorEnvelope(adminErrorEnvelopeCode(error.code), error.message),
    }
  }
  if (error instanceof BillingRunError) {
    const code = error.code === 'SAME_APPROVER' ? 'SAME_APPROVER' : error.code === 'NOT_FOUND' ? 'NOT_FOUND' : error.code === 'INVALID_TRANSITION' || error.code === 'CONFLICT' ? 'CONFLICT' : 'VALIDATION_FAILED'
    const status = code === 'NOT_FOUND' ? 404 : code === 'SAME_APPROVER' || code === 'CONFLICT' ? 409 : 400
    return { status, body: errorEnvelope(code, error.message) }
  }
  if (error instanceof Error && /Invalid pagination cursor/i.test(error.message)) {
    return { status: 400, body: errorEnvelope('VALIDATION_FAILED', error.message) }
  }
  console.error(
    JSON.stringify({
      event: 'admin_b303.error',
      message: error instanceof Error ? error.message : String(error),
    }),
  )
  return {
    status: 503,
    body: errorEnvelope('DATABASE_UNAVAILABLE', 'Admin operation failed'),
  }
}

function respondError(c: AdminContext, error: unknown) {
  const mapped = mapError(error)
  // Route response unions differ; cast like other admin route modules.
  return c.json(mapped.body, mapped.status as 400)
}

export const adminB303Implementations: RouteImplementation[] = [
  implement(getAdminDashboardRoute, async (c) => {
    const principal = staffOf(c)
    const env = envOf(c)
    try {
      const dashboard = await withSql(env, (client) =>
        getAdminDashboard({
          client,
          clock: clockOf(env),
          objects: env.OBJECTS ?? null,
          forceRunAvailable: roleHasPermission(principal.role, 'late_fee:force'),
        }),
      )
      return c.json(dashboard, 200)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(listCustomersRoute, async (c) => {
    const query = c.req.valid('query')
    try {
      const page = await withSql(envOf(c), (client) =>
        listCustomers(client, { limit: query.limit, cursor: query.cursor, q: query.q }),
      )
      return c.json(page, 200)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(createCustomerRoute, async (c) => {
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const customer = await withSql(envOf(c), (client) =>
        withTransaction(client, () =>
          createCustomer(client, {
            name: body.name,
            phone: body.phone,
            email: body.email,
            status: body.status,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(customer, 201)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(getCustomerRoute, async (c) => {
    const { id } = c.req.valid('param')
    try {
      const detail = await withSql(envOf(c), (client) => getCustomer360(client, id))
      return c.json(detail, 200)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(updateCustomerRoute, async (c) => {
    const { id } = c.req.valid('param')
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const customer = await withSql(envOf(c), (client) =>
        withTransaction(client, () =>
          updateCustomer(client, {
            customerId: id,
            name: body.name,
            phone: body.phone,
            email: body.email,
            status: body.status,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(customer, 200)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(createCustomerDataRightsRoute, async (c) => {
    const { id } = c.req.valid('param')
    const body = c.req.valid('json')
    const principal = staffOf(c)
    const env = envOf(c)
    try {
      const result = await withSql(env, (client) =>
        withTransaction(client, () =>
          runCustomerDataRights(client, {
            customerId: id,
            kind: body.kind,
            reason: body.reason,
            correction: body.correction,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
            clock: clockOf(env),
          }),
        ),
      )
      return c.json(result, 202)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(listAccountsRoute, async (c) => {
    const query = c.req.valid('query')
    try {
      const page = await withSql(envOf(c), (client) =>
        listAccounts(client, {
          limit: query.limit,
          cursor: query.cursor,
          status: query.status,
          q: query.q,
        }),
      )
      return c.json(page, 200)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(createAccountRoute, async (c) => {
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const account = await withSql(envOf(c), (client) =>
        withTransaction(client, () =>
          createAccount(client, {
            account_number: body.account_number,
            customer_id: body.customer_id,
            property_id: body.property_id,
            property: body.property,
            tariff_category: body.tariff_category,
            opened_on: body.opened_on,
            opening_balance_date: body.opening_balance_date,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(account, 201)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(getAccountRoute, async (c) => {
    const { accountId } = c.req.valid('param')
    try {
      const detail = await withSql(envOf(c), (client) => getAccountDetail(client, accountId))
      return c.json(detail, 200)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(listMetersRoute, async (c) => {
    const query = c.req.valid('query')
    try {
      const page = await withSql(envOf(c), (client) =>
        listMeters(client, { limit: query.limit, cursor: query.cursor, status: query.status }),
      )
      return c.json(page, 200)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(createMeterRoute, async (c) => {
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const meter = await withSql(envOf(c), (client) =>
        withTransaction(client, () =>
          createMeter(client, {
            serial_number: body.serial_number,
            make: body.make,
            model: body.model,
            installation_date: body.installation_date,
            property_id: body.property_id,
            dial_digits: body.dial_digits,
            initial_reading_m3: body.initial_reading_m3,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(meter, 201)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(assignMeterRoute, async (c) => {
    const { accountId } = c.req.valid('param')
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const assignment = await withSql(envOf(c), (client) =>
        withTransaction(client, () =>
          assignMeter(client, {
            accountId,
            meterId: body.meter_id,
            fromDate: body.from_date,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(assignment, 201)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(createMeterSwapRoute, async (c) => {
    const { accountId } = c.req.valid('param')
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const swap = await withSql(envOf(c), (client) =>
        withTransaction(client, () =>
          createMeterSwap(client, {
            accountId,
            oldMeterId: body.old_meter_id,
            newMeterId: body.new_meter_id,
            oldFinalReadingM3: body.old_final_reading_m3,
            newInitialReadingM3: body.new_initial_reading_m3,
            swapDate: body.swap_date,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(swap, 201)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(listTariffsRoute, async (c) => {
    const query = c.req.valid('query')
    try {
      const page = await withSql(envOf(c), (client) =>
        listTariffs(client, { limit: query.limit, cursor: query.cursor }),
      )
      return c.json(page, 200)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(getTariffRoute, async (c) => {
    const { id } = c.req.valid('param')
    try {
      const tariff = await withSql(envOf(c), (client) => getTariff(client, id))
      return c.json(tariff, 200)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(publishTariffRoute, async (c) => {
    const { id } = c.req.valid('param')
    const principal = staffOf(c)
    try {
      const tariff = await withSql(envOf(c), (client) =>
        withTransaction(client, () =>
          publishTariff(client, {
            tariffId: id,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(tariff, 200)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(getBillingSettingsRoute, async (c) => {
    const env = envOf(c)
    try {
      const settings = await withSql(env, (client) => getBillingSettings(client, clockOf(env)))
      return c.json(settings, 200)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(updateBillingSettingsRoute, async (c) => {
    const body = c.req.valid('json')
    const principal = staffOf(c)
    try {
      const settings = await withSql(envOf(c), (client) =>
        withTransaction(client, () =>
          updateBillingSettings(client, {
            body,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(settings, 201)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(listApprovalsRoute, async (c) => {
    const query = c.req.valid('query')
    try {
      const page = await withSql(envOf(c), (client) =>
        listApprovals(client, { limit: query.limit, cursor: query.cursor, status: query.status }),
      )
      return c.json(page, 200)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),

  implement(decideApprovalRoute, async (c) => {
    const { id } = c.req.valid('param')
    const body = c.req.valid('json')
    const principal = staffOf(c)
    const env = envOf(c)
    try {
      const approval = await withSql(env, (client) =>
        withTransaction(client, () =>
          decideApproval(client, {
            approvalId: id,
            decision: body.decision,
            reason: body.reason,
            actorEmail: principal.email,
            requestId: requestIdOf(c),
            clock: clockOf(env),
          }),
        ),
      )
      return c.json(approval, 200)
    } catch (error) {
      return respondError(c as AdminContext, error)
    }
  }),
]
