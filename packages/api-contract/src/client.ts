import { hc } from 'hono/client'
import type { ContractApp } from './app'

export function createApiClient(
  baseUrl: string,
  options?: { fetch?: typeof fetch; headers?: Record<string, string> },
) {
  return hc<ContractApp>(baseUrl, options)
}

export type ApiClient = ReturnType<typeof createApiClient>
