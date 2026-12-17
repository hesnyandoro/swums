/// <reference types="@cloudflare/workers-types" />

import { createContractApp } from '@swums/api-contract'
import { Hono } from 'hono'
import {
  createPortalAuthMiddleware,
  createStaffAuthMiddleware,
  requirePermission,
  resolveAuthServices,
  type AuthServices,
  type AuthVariables,
  type CreateAuthServicesOptions,
} from './auth'
import type { Env } from './env'
import { crossSiteWriteGuard } from './guards/cross-site-write'
import {
  DEAD_LETTER_QUEUE_NAME,
  callbackImplementations,
  handleMpesaInboxDlq,
  type MpesaInboxMessage,
} from './modules/payments'
import { deadLetterImplementations } from './routes/dead-letters'
import { meImplementations } from './routes/me'

export type { Env }
export { meImplementations, deadLetterImplementations }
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
    app.use('/read/api/*', staffAuth)
    app.use('/read/api/*', requirePermission('reader:sync'))
    app.use('/portal/*', portalAuth)
  }

  app.route(
    '/',
    createContractApp([...meImplementations, ...callbackImplementations, ...deadLetterImplementations]),
  )
  return app
}

const app = createApp()

export default {
  fetch: app.fetch,
  /**
   * Queue entry: mpesa-inbox stays a B1.13 skeleton (retry, no ack).
   * mpesa-inbox-dlq is handled here (B1.14 / INV-03): write R2, never Postgres.
   */
  async queue(batch: MessageBatch, env: Env): Promise<void> {
    if (batch.queue === DEAD_LETTER_QUEUE_NAME) {
      await handleMpesaInboxDlq(batch as MessageBatch<MpesaInboxMessage>, env)
      return
    }

    for (const message of batch.messages) {
      message.retry({ delaySeconds: 60 })
    }
  },
} satisfies ExportedHandler<Env>
