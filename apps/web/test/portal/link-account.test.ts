import { describe, expect, it } from 'vitest'
import { linkAccountInOrder, SignOutFailedError } from '../../src/portal/link-account'

describe('INV-16 link order', () => {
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
})
