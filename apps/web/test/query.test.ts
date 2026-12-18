import { describe, expect, it } from 'vitest'
import { PortalApiError } from '../src/portal/api'
import { HttpError, WEAK_LINK_MAX_RETRIES, shouldRetryQuery, weakLinkRetryDelay } from '../src/query'

describe('weak-link query retry', () => {
  it('backs off exponentially and caps at 30 seconds', () => {
    expect(weakLinkRetryDelay(0)).toBe(1_000)
    expect(weakLinkRetryDelay(1)).toBe(2_000)
    expect(weakLinkRetryDelay(2)).toBe(4_000)
    expect(weakLinkRetryDelay(3)).toBe(8_000)
    expect(weakLinkRetryDelay(4)).toBe(16_000)
    expect(weakLinkRetryDelay(5)).toBe(30_000)
    expect(weakLinkRetryDelay(12)).toBe(30_000)
  })

  it('retries network and server errors, and stops on 4xx', () => {
    expect(shouldRetryQuery(0, new TypeError('Failed to fetch'))).toBe(true)
    expect(shouldRetryQuery(WEAK_LINK_MAX_RETRIES - 1, new HttpError(503, 'unavailable'))).toBe(true)
    expect(shouldRetryQuery(WEAK_LINK_MAX_RETRIES, new TypeError('Failed to fetch'))).toBe(false)
    expect(shouldRetryQuery(0, new HttpError(404, 'missing'))).toBe(false)
    expect(shouldRetryQuery(0, new HttpError(401, 'sign in'))).toBe(false)
    expect(shouldRetryQuery(0, new PortalApiError(503, 'SIGNIN_DISABLED', 'Resident sign-in is not available'))).toBe(
      false,
    )
  })
})
