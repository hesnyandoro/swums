import { QueryClient } from '@tanstack/react-query'

/** Retries after the first attempt. Default TanStack Query is 3; weak links get two more. */
export const WEAK_LINK_MAX_RETRIES = 5
export const WEAK_LINK_RETRY_CAP_MS = 30_000

/**
 * Exponential backoff, capped at 30s. `failureCount` is the number of failures
 * so far, starting at 0 for the delay before the first retry (TanStack Query).
 */
export function weakLinkRetryDelay(failureCount: number): number {
  return Math.min(1000 * 2 ** failureCount, WEAK_LINK_RETRY_CAP_MS)
}

export class HttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

function errorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return error.code
  }
  return undefined
}

/** Retry network failures and 5xx. A 4xx will not succeed by waiting. SIGNIN_DISABLED is a 503 that will not change by waiting. */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (errorCode(error) === 'SIGNIN_DISABLED') return false
  if (error instanceof HttpError && error.status >= 400 && error.status < 500) return false
  return failureCount < WEAK_LINK_MAX_RETRIES
}

/**
 * In-memory server state only. The portal is online-only: this client is not
 * persisted, so a saved balance cannot be shown next to a later Pay button.
 * `networkMode: 'online'` pauses fetches while offline instead of answering
 * from a cache.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetryQuery,
        retryDelay: weakLinkRetryDelay,
        networkMode: 'online',
        refetchOnReconnect: true,
      },
    },
  })
}
