/// <reference types="@cloudflare/workers-types" />

import { createContractApp } from '@swums/api-contract'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import {
  createPortalAuthMiddleware,
  createStaffAuthMiddleware,
  getStaffPrincipal,
  requirePermission,
  resolveAuthServices,
  roleHasPermission,
  type AuthServices,
  type AuthVariables,
  type CreateAuthServicesOptions,
  type Permission,
} from './auth'
import type { Env } from './env'
import { crossSiteWriteGuard } from './guards/cross-site-write'
import { createClock } from './clock'
import {
  ensureDraftBillingRunForClosingPeriod,
  handlePdfOutbox,
  handlePdfOutboxDlq,
  isPdfOutbox,
  isPdfOutboxDlq,
  runLateFeeJobIfDue,
  type PdfOutboxMessage,
} from './modules/billing'
import {
  callbackImplementations,
  createDarajaStkClient,
  handleMpesaInbox,
  handleMpesaInboxDlq,
  isMpesaInbox,
  isMpesaInboxDlq,
  runStkQueryJob,
  type MpesaInboxMessage,
} from './modules/payments'
import { authHookImplementations } from './modules/auth'
import { asSqlClient, connectAppRw } from './modules/payments/db'
import {
  createConsoleAlertDispatcher,
  dispatchScheduledReminders,
  dlrImplementations,
  enqueueSmsOutbox,
  handleDeliveryReportRequest,
  handleSmsOutbox,
  handleSmsOutboxDlq,
  isSmsOutbox,
  isSmsOutboxDlq,
  runReceiptSweeper,
  type SmsOutboxMessage,
} from './modules/notifications'
import { adminB303Implementations } from './routes/admin-b303'
import { adminBillingRunImplementations } from './routes/admin-billing-runs'
import { adminCorrectionImplementations } from './routes/admin-corrections'
import { adminLateFeeImplementations } from './routes/admin-late-fees'
import { adminNotificationImplementations } from './routes/admin-notifications'
import { adminPaymentImplementations } from './routes/admin-payments'
import { adminStatementImplementations } from './routes/admin-statements'
import { deadLetterImplementations } from './routes/dead-letters'
import { meImplementations } from './routes/me'
import { readingsImplementations } from './routes/readings'
import { signedLinkImplementations } from './routes/signed-link'
import { stkPushImplementations } from './routes/stk-push'

export type { Env }
export {
  meImplementations,
  deadLetterImplementations,
  adminPaymentImplementations,
  adminCorrectionImplementations,
  adminBillingRunImplementations,
  adminLateFeeImplementations,
  adminNotificationImplementations,
  adminStatementImplementations,
  adminB303Implementations,
  readingsImplementations,
  stkPushImplementations,
}
export * from './auth'

export interface CreateAppOptions extends CreateAuthServicesOptions {
  /** When false, skip mounting auth middleware (contract-only smoke). Default true. */
  enableAuth?: boolean
}

export function createApp(options: CreateAppOptions = {}) {
  const enableAuth = options.enableAuth !== false
  const authOptions: CreateAuthServicesOptions = {
    services: options.services,
    access: options.access,
    customerAuth: options.customerAuth,
    staffUsers: options.staffUsers,
    customerLinks: options.customerLinks,
    customerIssuer: options.customerIssuer,
    accessIssuer: options.accessIssuer,
    env: options.env,
  }
  const services: AuthServices = resolveAuthServices(authOptions)

  const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>()
  app.use('*', crossSiteWriteGuard)

  // B2.03 / INV-14: accept AT form-urlencoded and JSON before the OpenAPI sub-app
  // (dual content-type schemas cross-validate and reject JSON as missing form fields).
  app.post('/cb/dlr/:token', (c) => handleDeliveryReportRequest(c))

  if (enableAuth) {
    const staffAuth = createStaffAuthMiddleware(services)
    const portalAuth = createPortalAuthMiddleware(services)

    app.use('/admin/*', staffAuth)
    // Desk roles only on /admin/*; READER is limited to /read/api/* (spec §9.1).
    app.use('/admin/*', requirePermission('staff:me'))
    // B1.14: dead-letter list / replay / dismiss need dead_letters:manage (ADMIN).
    app.use('/admin/dead-letters', requirePermission('dead_letters:manage'))
    app.use('/admin/dead-letters/*', requirePermission('dead_letters:manage'))
    // B1.15: unmatched assign/dismiss vs manual CASH/BANK vs list (distinct permissions).
    app.use('/admin/payments/*/assign', requirePermission('payments:assign'))
    app.use('/admin/payments/*/dismiss', requirePermission('payments:assign'))
    // B1.17: corrections need payments:write (ADMIN / BILLING_CLERK).
    app.use('/admin/payments/*/corrections', requirePermission('payments:write'))
    app.use('/admin/accounts/*/credit-notes', requirePermission('payments:write'))
    app.use('/admin/accounts/*/debit-notes', requirePermission('payments:write'))
    app.use('/admin/late-fees/*/waive', requirePermission('payments:write'))
    // B2.09: late-fee list/job and disconnection list need payments:read / billing:run.
    app.use('/admin/late-fees', requirePermission('payments:read'))
    app.use('/admin/late-fee-job/run', requirePermission('billing:run'))
    app.use('/admin/disconnections', requirePermission('reports:read'))
    app.use('/admin/invoices/*/no-late-fee', requirePermission('payments:write'))
    app.use(
      '/admin/payments',
      createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(async (c, next) => {
        const permission: Permission = c.req.method === 'POST' ? 'payments:write' : 'payments:read'
        const principal = getStaffPrincipal(c.get('principal'))
        if (!roleHasPermission(principal.role, permission)) {
          return new Response(
            JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Staff role does not allow this action' } }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          )
        }
        await next()
      }),
    )
    // B2.04: statement import needs payments:write; list/reconciliation need payments:read.
    app.use('/admin/statements/import', requirePermission('payments:write'))
    app.use(
      '/admin/statements',
      createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(async (c, next) => {
        if (c.req.method === 'POST') {
          await next()
          return
        }
        const principal = getStaffPrincipal(c.get('principal'))
        if (!roleHasPermission(principal.role, 'payments:read')) {
          return new Response(
            JSON.stringify({
              error: { code: 'FORBIDDEN', message: 'Staff role does not allow this action' },
            }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          )
        }
        await next()
      }),
    )
    app.use('/admin/statements/*', requirePermission('payments:read'))
    // B2.01: clerk/admin reading review and entry.
    app.use('/admin/readings', requirePermission('readings:review'))
    app.use('/admin/readings/*', requirePermission('readings:review'))
    // B2.02: notification list vs bulk MANUAL (distinct permissions).
    app.use('/admin/notifications/manual', requirePermission('notifications:manual'))
    app.use(
      '/admin/notifications',
      createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(async (c, next) => {
        const permission: Permission =
          c.req.method === 'POST' ? 'notifications:manual' : 'notifications:read'
        const principal = getStaffPrincipal(c.get('principal'))
        if (!roleHasPermission(principal.role, permission)) {
          return new Response(
            JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Staff role does not allow this action' } }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          )
        }
        await next()
      }),
    )
    // B2.06: billing run create/calculate/post vs approve (distinct permissions).
    app.use('/admin/billing-runs/*/approve', requirePermission('billing:approve'))
    app.use(
      '/admin/billing-runs',
      createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(async (c, next) => {
        if (c.req.path.endsWith('/approve')) {
          await next()
          return
        }
        const principal = getStaffPrincipal(c.get('principal'))
        if (!roleHasPermission(principal.role, 'billing:run')) {
          return new Response(
            JSON.stringify({
              error: { code: 'FORBIDDEN', message: 'Staff role does not allow this action' },
            }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          )
        }
        await next()
      }),
    )
    app.use(
      '/admin/billing-runs/*',
      createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(async (c, next) => {
        if (c.req.path.endsWith('/approve')) {
          await next()
          return
        }
        const principal = getStaffPrincipal(c.get('principal'))
        if (!roleHasPermission(principal.role, 'billing:run')) {
          return new Response(
            JSON.stringify({
              error: { code: 'FORBIDDEN', message: 'Staff role does not allow this action' },
            }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          )
        }
        await next()
      }),
    )
    app.use('/admin/invoices', requirePermission('billing:run'))
    app.use('/admin/invoices/*', requirePermission('billing:run'))
    // B3.03: Customer 360, meters/swaps, tariffs, billing settings, approvals, dashboard, data-rights.
    app.use('/admin/dashboard', requirePermission('customers:read'))
    app.use('/admin/customers/*/data-rights', requirePermission('data_rights:run'))
    app.use(
      '/admin/customers',
      createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(async (c, next) => {
        const permission: Permission = c.req.method === 'GET' ? 'customers:read' : 'customers:write'
        const principal = getStaffPrincipal(c.get('principal'))
        if (!roleHasPermission(principal.role, permission)) {
          return new Response(
            JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Staff role does not allow this action' } }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          )
        }
        await next()
      }),
    )
    app.use(
      '/admin/customers/*',
      createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(async (c, next) => {
        if (c.req.path.includes('/data-rights')) {
          await next()
          return
        }
        const permission: Permission = c.req.method === 'GET' ? 'customers:read' : 'customers:write'
        const principal = getStaffPrincipal(c.get('principal'))
        if (!roleHasPermission(principal.role, permission)) {
          return new Response(
            JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Staff role does not allow this action' } }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          )
        }
        await next()
      }),
    )
    app.use('/admin/accounts/*/meters/assign', requirePermission('customers:write'))
    app.use('/admin/accounts/*/meter-swaps', requirePermission('customers:write'))
    app.use(
      '/admin/accounts',
      createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(async (c, next) => {
        // Credit/debit notes are payments:write (wired above on more specific paths).
        if (c.req.path.includes('/credit-notes') || c.req.path.includes('/debit-notes')) {
          await next()
          return
        }
        const permission: Permission = c.req.method === 'GET' ? 'customers:read' : 'customers:write'
        const principal = getStaffPrincipal(c.get('principal'))
        if (!roleHasPermission(principal.role, permission)) {
          return new Response(
            JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Staff role does not allow this action' } }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          )
        }
        await next()
      }),
    )
    app.use(
      '/admin/accounts/*',
      createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(async (c, next) => {
        if (
          c.req.path.includes('/credit-notes') ||
          c.req.path.includes('/debit-notes') ||
          c.req.path.includes('/meters/assign') ||
          c.req.path.includes('/meter-swaps') ||
          c.req.path.endsWith('/ledger')
        ) {
          await next()
          return
        }
        const permission: Permission = c.req.method === 'GET' ? 'customers:read' : 'customers:write'
        const principal = getStaffPrincipal(c.get('principal'))
        if (!roleHasPermission(principal.role, permission)) {
          return new Response(
            JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Staff role does not allow this action' } }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          )
        }
        await next()
      }),
    )
    app.use(
      '/admin/meters',
      createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(async (c, next) => {
        const permission: Permission = c.req.method === 'GET' ? 'customers:read' : 'customers:write'
        const principal = getStaffPrincipal(c.get('principal'))
        if (!roleHasPermission(principal.role, permission)) {
          return new Response(
            JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Staff role does not allow this action' } }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          )
        }
        await next()
      }),
    )
    app.use('/admin/tariffs/*/publish', requirePermission('settings:write'))
    app.use('/admin/tariffs', requirePermission('customers:read'))
    app.use(
      '/admin/tariffs/*',
      createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(async (c, next) => {
        if (c.req.path.endsWith('/publish')) {
          await next()
          return
        }
        const principal = getStaffPrincipal(c.get('principal'))
        if (!roleHasPermission(principal.role, 'customers:read')) {
          return new Response(
            JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Staff role does not allow this action' } }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          )
        }
        await next()
      }),
    )
    app.use(
      '/admin/billing-settings',
      createMiddleware<{ Bindings: Env; Variables: AuthVariables }>(async (c, next) => {
        const permission: Permission = c.req.method === 'GET' ? 'customers:read' : 'settings:write'
        const principal = getStaffPrincipal(c.get('principal'))
        if (!roleHasPermission(principal.role, permission)) {
          return new Response(
            JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Staff role does not allow this action' } }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          )
        }
        await next()
      }),
    )
    app.use('/admin/approvals/*/decide', requirePermission('approvals:decide'))
    app.use('/admin/approvals', requirePermission('approvals:decide'))
    app.use('/read/api/*', staffAuth)
    app.use('/read/api/*', requirePermission('reader:sync'))
    app.use('/portal/*', portalAuth)
  }

  app.route(
    '/',
    createContractApp([
      ...meImplementations,
      ...callbackImplementations,
      ...dlrImplementations,
      ...deadLetterImplementations,
      ...adminPaymentImplementations,
      ...adminCorrectionImplementations,
      ...adminBillingRunImplementations,
      ...adminLateFeeImplementations,
      ...adminNotificationImplementations,
      ...adminStatementImplementations,
      ...adminB303Implementations,
      ...stkPushImplementations,
      ...readingsImplementations,
      // B2.05: Supabase Auth hooks (Send SMS, Before User Created, Custom Access Token).
      ...authHookImplementations,
      // B2.08: signed bill link (HTML + balance + PDF).
      ...signedLinkImplementations,
    ]),
  )
  return app
}

const app = createApp()

async function runScheduledJobs(env: Env): Promise<void> {
  const clock = createClock({
    ENVIRONMENT: env.ENVIRONMENT,
    ALLOW_AS_OF_CLOCK: env.ALLOW_AS_OF_CLOCK ?? (env.AS_OF_CLOCK_ENABLED === 'true' ? 'true' : undefined),
    AS_OF: env.AS_OF,
  })
  const daraja = createDarajaStkClient(env, { now: () => clock.now() })
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    console.error(JSON.stringify({ event: 'scheduled.skipped', reason: 'no_hyperdrive' }))
    return
  }
  const client = await connectAppRw(connectionString)
  try {
    const sql = asSqlClient(client)
    const stkSummary = await runStkQueryJob(sql, { clock, daraja })
    console.info(JSON.stringify({ event: 'stk_query.completed', ...stkSummary }))

    // INV-15 receipt sweeper: re-enqueue PENDING RECEIPT rows (15 min … 48 h).
    if (env.SMS_OUTBOX) {
      const sweep = await runReceiptSweeper(sql, { clock, queue: env.SMS_OUTBOX })
      console.info(JSON.stringify({ event: 'receipt_sweeper.completed', ...sweep }))
    }

    // B2.07: REMINDER_12 / REMINDER_15 on the 12th and 15th Africa/Nairobi (no-op other days).
    if (env.SMS_OUTBOX) {
      const reminders = await dispatchScheduledReminders(sql, {
        clock,
        queue: env.SMS_OUTBOX,
        paybill: env.DARAJA_SHORTCODE ?? null,
      })
      console.info(JSON.stringify({ event: 'reminders.completed', ...reminders }))
    }
  } finally {
    await client.end().catch(() => undefined)
  }
}

/** B2.06: on the 1st, ensure a DRAFT run for the closing period. Never posts or sends bills. */
async function runScheduledBillingDraft(env: Env): Promise<void> {
  const clock = createClock({
    ENVIRONMENT: env.ENVIRONMENT,
    ALLOW_AS_OF_CLOCK: env.ALLOW_AS_OF_CLOCK ?? (env.AS_OF_CLOCK_ENABLED === 'true' ? 'true' : undefined),
    AS_OF: env.AS_OF,
  })
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    console.error(JSON.stringify({ event: 'billing_run.cron.skipped', reason: 'no_hyperdrive' }))
    return
  }
  const client = await connectAppRw(connectionString)
  try {
    const result = await ensureDraftBillingRunForClosingPeriod(asSqlClient(client), {
      todayNairobi: clock.todayNairobi(),
    })
    console.info(
      JSON.stringify({
        event: 'billing_run.cron',
        created: result.created,
        reason: result.created ? undefined : result.reason,
        runId: result.run?.id ?? null,
        billingPeriod: result.run?.billing_period ?? null,
      }),
    )
  } finally {
    await client.end().catch(() => undefined)
  }
}

/** B2.09 / INV-12: late-fee job from late_fee_day through month-end; gates always enforced. */
async function runScheduledLateFees(env: Env): Promise<void> {
  const clock = createClock({
    ENVIRONMENT: env.ENVIRONMENT,
    ALLOW_AS_OF_CLOCK: env.ALLOW_AS_OF_CLOCK ?? (env.AS_OF_CLOCK_ENABLED === 'true' ? 'true' : undefined),
    AS_OF: env.AS_OF,
  })
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    console.error(JSON.stringify({ event: 'late_fee.cron.skipped', reason: 'no_hyperdrive' }))
    return
  }
  if (!env.OBJECTS) {
    console.error(JSON.stringify({ event: 'late_fee.cron.skipped', reason: 'no_objects' }))
    return
  }
  const pgClient = await connectAppRw(connectionString)
  const sql = asSqlClient(pgClient)
  try {
    const run = await runLateFeeJobIfDue({
      client: sql,
      objects: env.OBJECTS,
      clock,
      actor: null,
      force: false,
      alerts: createConsoleAlertDispatcher(),
      smsOutbox: env.SMS_OUTBOX ?? null,
      // No Cloudflare queue metrics on the producer binding → R2 fallback (INV-12).
      queueBacklog: null,
      withTransaction: async (work) => {
        await sql.query('BEGIN')
        try {
          const result = await work()
          await sql.query('COMMIT')
          return result
        } catch (error) {
          await sql.query('ROLLBACK').catch(() => undefined)
          throw error
        }
      },
    })
    if (!run) {
      console.info(JSON.stringify({ event: 'late_fee.cron', skipped: true, reason: 'outside_window' }))
      return
    }
    console.info(
      JSON.stringify({
        event: 'late_fee.cron',
        outcome: run.outcome,
        feesApplied: run.fees_applied,
        blockingGates: run.blocking_gates,
        runId: run.id,
      }),
    )
  } finally {
    await pgClient.end().catch(() => undefined)
  }
}

export default {
  fetch: app.fetch,
  /**
   * Queue dispatch by name:
   * - mpesa-inbox-dlq (B1.14 / INV-03): write R2 dead-letter, never Postgres
   * - mpesa-inbox (B1.13 / INV-01, INV-03): atomic ingest + retry delays
   * - sms-outbox-dlq (B2.02): write R2 dead-letter, never Postgres
   * - sms-outbox (B2.02 / INV-15): claim Notification + Africa's Talking send
   * - pdf-outbox-dlq (B2.08): write R2 dead-letter, never Postgres
   * - pdf-outbox (B2.08): invoice PDF + Bill ready signed link
   * Unknown queues keep the safe skeleton (retry, never ack-drop).
   */
  async queue(batch: MessageBatch, env: Env): Promise<void> {
    if (isMpesaInboxDlq(batch.queue)) {
      await handleMpesaInboxDlq(batch as MessageBatch<MpesaInboxMessage>, env)
      return
    }

    if (isMpesaInbox(batch.queue)) {
      await handleMpesaInbox(batch as MessageBatch<MpesaInboxMessage>, env, {
        enqueueReceiptSms: async (input) => {
          if (!env.SMS_OUTBOX) {
            console.info(
              JSON.stringify({
                event: 'receipt.enqueue_pending',
                notificationId: input.notificationId,
                reason: 'SMS_OUTBOX unbound',
              }),
            )
            return
          }
          await enqueueSmsOutbox(env.SMS_OUTBOX, input.notificationId)
        },
      })
      return
    }

    if (isSmsOutboxDlq(batch.queue)) {
      await handleSmsOutboxDlq(batch as MessageBatch<SmsOutboxMessage>, env)
      return
    }

    if (isSmsOutbox(batch.queue)) {
      await handleSmsOutbox(batch as MessageBatch<SmsOutboxMessage>, env)
      return
    }

    if (isPdfOutboxDlq(batch.queue)) {
      await handlePdfOutboxDlq(batch as MessageBatch<PdfOutboxMessage>, env)
      return
    }

    if (isPdfOutbox(batch.queue)) {
      await handlePdfOutbox(batch as MessageBatch<PdfOutboxMessage>, env)
      return
    }

    for (const message of batch.messages) {
      message.retry({ delaySeconds: 60 })
    }
  },
  /**
   * Scheduled jobs:
   * - B1.16: STK Query + EXPIRED sweep
   * - B2.02: receipt sweeper (INV-15)
   * - B2.07: REMINDER_12 / REMINDER_15 on the 12th and 15th EAT
   * - B2.06: 1st-of-month DRAFT billing run (idempotent; never posts or sends)
   * - B2.09: late-fee job (INV-11/12) mid-month window with safe-to-run gates
   */
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await runScheduledJobs(env)
    await runScheduledBillingDraft(env)
    await runScheduledLateFees(env)
  },
} satisfies ExportedHandler<Env>
