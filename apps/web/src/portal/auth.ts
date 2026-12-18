/**
 * Resident sign-in sits in front of the portal API.
 * Test and CI use the fake adapter (`createFakeCustomerAuth`). A production
 * build with `VITE_CUSTOMER_AUTH_ADAPTER=supabase` plus the public Supabase
 * URL and anon key uses the phone OTP client. No service-role key lives here.
 * `VITE_RESIDENT_SIGNIN_ENABLED=false` matches RESIDENT_SIGNIN_ENABLED=false.
 * Fake codes are not secrets: any 6 digits except the two demo failures below.
 */

import { createSupabasePhoneAuth } from './supabase-auth'

export interface PortalSession {
  accessToken: string
  /** Present after a Supabase verify or refresh. The fake adapter omits it. */
  refreshToken?: string
  phoneE164: string
  /** JWT iat in whole seconds. Refresh must move this forward (INV-16). */
  issuedAt: number
}

export type OtpFailure = 'invalid' | 'locked' | 'disabled'

export interface CustomerAuthClient {
  readonly kind: 'fake' | 'supabase'
  readonly signInEnabled: boolean
  requestCode(phoneE164: string): Promise<'sent' | 'retry-later' | 'disabled'>
  verifyCode(
    phoneE164: string,
    code: string,
  ): Promise<{ ok: true; session: PortalSession } | { ok: false; reason: OtpFailure }>
  /**
   * INV-16: linking passes `{ scope: 'others', accessToken }` and waits for
   * this to succeed before POST /portal/link.
   */
  signOut(options: { scope: 'others' | 'local' | 'global'; accessToken?: string }): Promise<void>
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
    kind: 'fake',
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

/** Test and CI name for the fake adapter. */
export const createFakeCustomerAuth = createMockCustomerAuth

/** Browser entry. Fake unless the public Supabase client env is set. */
export function createBrowserCustomerAuth(): CustomerAuthClient {
  const url = import.meta.env.VITE_SUPABASE_URL
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY
  const signInEnabled = import.meta.env.VITE_RESIDENT_SIGNIN_ENABLED !== 'false'
  if (import.meta.env.VITE_CUSTOMER_AUTH_ADAPTER === 'supabase' && url && anonKey) {
    return createSupabasePhoneAuth({ url, anonKey, signInEnabled })
  }
  return createFakeCustomerAuth({ signInEnabled })
}
