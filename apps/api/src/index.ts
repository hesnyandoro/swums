/// <reference types="@cloudflare/workers-types" />

import { createContractApp } from '@swums/api-contract'
import { Hono } from 'hono'
import type { Env } from './env'
import { crossSiteWriteGuard } from './guards/cross-site-write'

export function createApp() {
  const app = new Hono()
  app.use('*', crossSiteWriteGuard)
  app.route('/', createContractApp())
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
