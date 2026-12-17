import { describe, expect, it } from 'vitest'
import { isCustomerTokenFresh, isCustomerTokenStale } from '../apps/api/src/auth/iat-check'

describe('INV-16 pure iat check (spec §9.1)', () => {
  // linked_at has sub-second precision; floor(epoch_seconds(linked_at)) is the baseline.
  const linkedAt = new Date('2027-01-14T09:00:00.512Z')
  const floorLinked = Math.floor(linkedAt.getTime() / 1000)

  it('rejects iat at floor(linked_at) - 3', () => {
    expect(isCustomerTokenStale(floorLinked - 3, linkedAt)).toBe(true)
    expect(isCustomerTokenFresh(floorLinked - 3, linkedAt)).toBe(false)
  })

  it('accepts iat at floor(linked_at) - 2 (clock-skew tolerance)', () => {
    expect(isCustomerTokenStale(floorLinked - 2, linkedAt)).toBe(false)
    expect(isCustomerTokenFresh(floorLinked - 2, linkedAt)).toBe(true)
  })

  it('accepts iat equal to floor(linked_at) (same-second refresh)', () => {
    expect(isCustomerTokenStale(floorLinked, linkedAt)).toBe(false)
    expect(isCustomerTokenFresh(floorLinked, linkedAt)).toBe(true)
  })

  it('accepts iat after linked_at', () => {
    expect(isCustomerTokenStale(floorLinked + 1, linkedAt)).toBe(false)
  })
})
