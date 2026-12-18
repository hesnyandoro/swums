import { describe, expect, it } from 'vitest'
import {
  isLinkedTokenFresh,
  linkAccountInOrder,
  SessionRefreshFailedError,
  SignOutFailedError,
} from '../../src/portal/link-account'

const LINKED_AT = '2027-01-14T09:00:00.512+03:00'
const FLOOR_LINKED = Math.floor(Date.parse(LINKED_AT) / 1000)

describe('INV-16 link order', () => {
  it('accepts iat at floor(linked_at) - 2 and rejects one second earlier', () => {
    expect(isLinkedTokenFresh(FLOOR_LINKED - 2, LINKED_AT)).toBe(true)
    expect(isLinkedTokenFresh(FLOOR_LINKED, LINKED_AT)).toBe(true)
    expect(isLinkedTokenFresh(FLOOR_LINKED - 3, LINKED_AT)).toBe(false)
    expect(isLinkedTokenFresh(FLOOR_LINKED, 'not-a-date')).toBe(false)
  })

  it('calls sign-out before link, then refreshes', async () => {
    const calls: string[] = []
    const linked = await linkAccountInOrder({
      signOutOthers: async () => {
        calls.push('signOut:others')
      },
      link: async () => {
        calls.push('link')
        return 'linked'
      },
      refreshSession: async () => {
        calls.push('refresh')
      },
    })
    expect(linked).toBe('linked')
    expect(calls).toEqual(['signOut:others', 'link', 'refresh'])
  })

  it('retries sign-out and still links only after one succeeds', async () => {
    const calls: string[] = []
    let attempts = 0
    await linkAccountInOrder({
      signOutOthers: async () => {
        attempts += 1
        calls.push('signOut:others')
        if (attempts < 3) throw new Error('still signed in')
      },
      link: async () => {
        calls.push('link')
        return 'linked'
      },
      refreshSession: async () => {
        calls.push('refresh')
      },
    })
    expect(calls).toEqual(['signOut:others', 'signOut:others', 'signOut:others', 'link', 'refresh'])
  })

  it('blocks the link call when every sign-out attempt fails', async () => {
    const calls: string[] = []
    await expect(
      linkAccountInOrder({
        signOutOthers: async () => {
          calls.push('signOut:others')
          throw new Error('still signed in')
        },
        link: async () => {
          calls.push('link')
          return 'linked'
        },
        refreshSession: async () => {
          calls.push('refresh')
        },
      }),
    ).rejects.toBeInstanceOf(SignOutFailedError)
    expect(calls).toEqual(['signOut:others', 'signOut:others', 'signOut:others'])
  })

  it('retries a failed refresh and still requires it after the link', async () => {
    const calls: string[] = []
    let attempts = 0
    await linkAccountInOrder({
      signOutOthers: async () => {
        calls.push('signOut:others')
      },
      link: async () => {
        calls.push('link')
        return 'linked'
      },
      refreshSession: async () => {
        attempts += 1
        calls.push('refresh')
        if (attempts < 2) throw new Error('token endpoint busy')
      },
    })
    expect(calls).toEqual(['signOut:others', 'link', 'refresh', 'refresh'])
  })

  it('does not treat the link as finished when every refresh attempt fails', async () => {
    const calls: string[] = []
    await expect(
      linkAccountInOrder({
        signOutOthers: async () => {
          calls.push('signOut:others')
        },
        link: async () => {
          calls.push('link')
          return 'linked'
        },
        refreshSession: async () => {
          calls.push('refresh')
          throw new Error('refresh down')
        },
      }),
    ).rejects.toBeInstanceOf(SessionRefreshFailedError)
    expect(calls).toEqual(['signOut:others', 'link', 'refresh', 'refresh', 'refresh'])
  })
})
