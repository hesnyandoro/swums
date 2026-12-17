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
import {
  callbackImplementations,
  handleMpesaInbox,
  handleMpesaInboxDlq,
  isMpesaInbox,
  isMpesaInboxDlq,
  type MpesaInboxMessage,
} from './modules/payments'
import { adminCorrectionImplementations } from './routes/admin-corrections'
import { adminPaymentImplementations } from './routes/admin-payments'
import { deadLetterImplementations } from './routes/dead-letters'
import { meImplementations } from './routes/me'

export type { Env }
export {
  meImplementations,
  deadLetterImplementations,
  adminPaymentImplementations,
  adminCorrectionImplementations,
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
    app.use('/read/api/*', staffAuth)
    app.use('/read/api/*', requirePermission('reader:sync'))
    app.use('/portal/*', portalAuth)
  }

  app.route(
    '/',
    createContractApp([
      ...meImplementations,
      ...callbackImplementations,
      ...deadLetterImplementations,
      ...adminPaymentImplementations,
      ...adminCorrectionImplementations,
    ]),
  )
  return app
}

const app = createApp()

export default {
  fetch: app.fetch,
  /**
   * Queue dispatch by name:
   * - mpesa-inbox-dlq (B1.14 / INV-03): write R2 dead-letter, never Postgres
   * - mpesa-inbox (B1.13 / INV-01, INV-03): atomic ingest + retry delays
   * Unknown queues keep the safe skeleton (retry, never ack-drop).
   */
  async queue(batch: MessageBatch, env: Env): Promise<void> {
    if (isMpesaInboxDlq(batch.queue)) {
      await handleMpesaInboxDlq(batch as MessageBatch<MpesaInboxMessage>, env)
      return
    }

    if (isMpesaInbox(batch.queue)) {
      await handleMpesaInbox(batch as MessageBatch<MpesaInboxMessage>, env)
      return
    }

    for (const message of batch.messages) {
      message.retry({ delaySeconds: 60 })
    }
  },
} satisfies ExportedHandler<Env>
