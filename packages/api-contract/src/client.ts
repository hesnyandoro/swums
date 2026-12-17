import { hc } from 'hono/client'
import type { FrontendApp } from './app'

/**
 * Typed client for the web app. Its type covers /health, /read/api/*,
 * /portal/*, /admin/* and /s/*; /hooks/* and /cb/* are not reachable from it.
 */
export function createApiClient(
  baseUrl: string,
  options?: { fetch?: typeof fetch; headers?: Record<string, string> },
) {
  return hc<FrontendApp>(baseUrl, options)
}

export type ApiClient = ReturnType<typeof createApiClient>
