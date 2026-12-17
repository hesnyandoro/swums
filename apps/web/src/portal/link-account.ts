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

export async function linkAccountInOrder<T>(deps: {
  signOutOthers: () => Promise<void>
  link: () => Promise<T>
  refreshSession: () => Promise<void>
}, attempts = SIGN_OUT_ATTEMPTS): Promise<T> {
  let signedOut = false
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await deps.signOutOthers()
      signedOut = true
      break
    } catch {
      // Retry. Linking stays blocked until one attempt succeeds.
    }
  }
  if (!signedOut) throw new SignOutFailedError()
  const linked = await deps.link()
  await deps.refreshSession()
  return linked
}
