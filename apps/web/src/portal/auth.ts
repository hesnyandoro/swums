/**
 * Resident sign-in sits in front of the portal API. The contract mocks do not
 * pretend to be Supabase Auth, so this client is the stand-in the screens call.
 * `VITE_RESIDENT_SIGNIN_ENABLED=false` matches RESIDENT_SIGNIN_ENABLED=false.
 * Codes are not secrets: any 6 digits except the two demo failures below.
 */

export interface PortalSession {
  accessToken: string
  phoneE164: string
  issuedAt: number
}

export type OtpFailure = 'invalid' | 'locked'

export interface CustomerAuthClient {
  readonly signInEnabled: boolean
  requestCode(phoneE164: string): Promise<'sent' | 'retry-later'>
  verifyCode(
    phoneE164: string,
    code: string,
  ): Promise<{ ok: true; session: PortalSession } | { ok: false; reason: OtpFailure }>
  /** INV-16: linking passes `{ scope: 'others' }` and waits for this to succeed. */
  signOut(options: { scope: 'others' | 'local' | 'global' }): Promise<void>
  refreshSession(session: PortalSession): Promise<PortalSession>
}

let sequence = 0

export function createMockCustomerAuth(options?: {
  signInEnabled?: boolean
  requestCode?: CustomerAuthClient['requestCode']
  verifyCode?: CustomerAuthClient['verifyCode']
  signOut?: CustomerAuthClient['signOut']
  refreshSession?: CustomerAuthClient['refreshSession']
}): CustomerAuthClient {
  const signInEnabled = options?.signInEnabled ?? import.meta.env.VITE_RESIDENT_SIGNIN_ENABLED !== 'false'
  return {
    signInEnabled,
    requestCode: options?.requestCode ?? (async () => 'sent'),
    verifyCode:
      options?.verifyCode ??
      (async (phoneE164, code) => {
        if (!/^\d{6}$/.test(code) || code === '000000') return { ok: false, reason: 'invalid' }
        if (code === '111111') return { ok: false, reason: 'locked' }
        sequence += 1
        return {
          ok: true,
          session: {
            accessToken: `mock-resident-${sequence}`,
            phoneE164,
            issuedAt: Math.floor(Date.now() / 1000),
          },
        }
      }),
    signOut: options?.signOut ?? (async () => {}),
    refreshSession:
      options?.refreshSession ??
      (async (session) => ({
        ...session,
        accessToken: `${session.accessToken}.r`,
        issuedAt: session.issuedAt + 1,
      })),
  }
}
