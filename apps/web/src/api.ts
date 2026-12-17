import { createApiClient } from '@swums/api-contract/client'

const baseUrl = import.meta.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:8787'

export const api = createApiClient(baseUrl)

export function healthPath(): string {
  return api.health.$url().pathname
}
