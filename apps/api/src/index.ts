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
import { callbackImplementations } from './modules/payments'
import { meImplementations } from './routes/me'

export type { Env }
export { meImplementations }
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
    app.use('/read/api/*', staffAuth)
    app.use('/read/api/*', requirePermission('reader:sync'))
    app.use('/portal/*', portalAuth)
  }

  app.route('/', createContractApp([...meImplementations, ...callbackImplementations]))
  return app
}

const app = createApp()

export default {
  fetch: app.fetch,
  /**
   * Skeleton consumer for mpesa-inbox. B1.13 replaces it with the ingestion
   * transaction and the 1, 2, 5, 10, 30 minute then hourly retry schedule.
   * Do not ack here: acknowledging would drop a payment. Do not touch Postgres.
   */
  async queue(batch: MessageBatch): Promise<void> {
    for (const message of batch.messages) {
      message.retry({ delaySeconds: 60 })
    }
  },
} satisfies ExportedHandler<Env>
