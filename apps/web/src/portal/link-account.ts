/**
 * INV-16 client order (spec §9.1): signOut({ scope: 'others' }) must succeed
 * before the link call. A failed sign-out blocks linking. The session is
 * refreshed only after the link returns.
 */
export const SIGN_OUT_ATTEMPTS = 3

export class SignOutFailedError extends Error {
  constructor() {
    super('signOut({scope:"others"}) failed')
    this.name = 'SignOutFailedError'
  }
}

export class SessionRefreshFailedError extends Error {
  constructor() {
    super('session refresh failed after link')
    this.name = 'SessionRefreshFailedError'
  }
}

/**
 * INV-16 iat rule, matching `isCustomerTokenStale`: the refreshed access
 * token is usable only when `iat >= floor(linked_at) - 2`.
 */
export function isLinkedTokenFresh(iatSeconds: number, linkedAt: string): boolean {
  const linkedMs = Date.parse(linkedAt)
  if (!Number.isFinite(linkedMs)) return false
  return iatSeconds >= Math.floor(linkedMs / 1000) - 2
}

async function tryRepeatedly(run: () => Promise<void>, attempts: number): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await run()
      return true
    } catch {
      // Bounded retry. The next step stays blocked until one attempt succeeds.
    }
  }
  return false
}

export async function linkAccountInOrder<T>(deps: {
  signOutOthers: () => Promise<void>
  link: () => Promise<T>
  refreshSession: () => Promise<void>
}, attempts = SIGN_OUT_ATTEMPTS): Promise<T> {
  const signedOut = await tryRepeatedly(deps.signOutOthers, attempts)
  if (!signedOut) throw new SignOutFailedError()
  const linked = await deps.link()
  // The new JWT iat must satisfy iat >= floor(linked_at) - 2. Retry a
  // transient refresh, then fail closed so the stale bearer is not reused.
  const refreshed = await tryRepeatedly(deps.refreshSession, attempts)
  if (!refreshed) throw new SessionRefreshFailedError()
  return linked
}
