import { createApiClient } from '@swums/api-contract/client'
import { HttpError } from './query'

export const apiBaseUrl = import.meta.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:8787'

/** Typed Hono client. Route changes in the contract break this build. */
export const api = createApiClient(apiBaseUrl)

export async function getHealth(): Promise<{ status: 'ok' }> {
  const response = await api.health.$get()
  if (!response.ok) {
    throw new HttpError(response.status, `Health check failed (${response.status})`)
  }
  return response.json()
}
