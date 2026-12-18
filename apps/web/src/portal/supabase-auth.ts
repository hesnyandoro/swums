/**
 * Resident phone OTP against Supabase Auth (GoTrue), without the supabase-js
 * bundle. Test and CI keep the fake adapter in auth.ts. The anon key is a
 * public client key supplied at build time — never a service-role secret.
 */

import type { CustomerAuthClient, OtpFailure, PortalSession } from './auth'

export interface SupabasePhoneAuthConfig {
  url: string
  anonKey: string
  signInEnabled?: boolean
  fetch?: typeof fetch
}

interface TokenPayload {
  access_token?: string
  refresh_token?: string
}

function authBase(url: string): string {
  return url.replace(/\/$/, '')
}

function headers(anonKey: string, accessToken?: string): HeadersInit {
  return {
    apikey: anonKey,
    Authorization: `Bearer ${accessToken ?? anonKey}`,
    'Content-Type': 'application/json',
  }
}

async function readBody(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

function errorCode(body: unknown): string {
  if (!body || typeof body !== 'object') return ''
  const record = body as {
    error_code?: unknown
    error?: unknown
    msg?: unknown
    message?: unknown
    code?: unknown
  }
  if (typeof record.error_code === 'string') return record.error_code
  if (record.error && typeof record.error === 'object') {
    const nested = (record.error as { code?: unknown }).code
    if (typeof nested === 'string') return nested
  }
  if (typeof record.code === 'string') return record.code
  const text = [record.msg, record.message, record.error].filter((part) => typeof part === 'string').join(' ')
  return text
}

function isSignInDisabled(status: number, body: unknown): boolean {
  if (status === 503 && errorCode(body) === 'SIGNIN_DISABLED') return true
  return errorCode(body).toUpperCase().includes('SIGNIN_DISABLED')
}

function isRateLimited(status: number, body: unknown): boolean {
  if (status === 429) return true
  const code = errorCode(body).toLowerCase()
  return code.includes('rate_limit') || code.includes('over_request') || code.includes('over_sms')
}

/** JWT `iat` in whole seconds. The server verifies the signature; this only reads the claim. */
export function readJwtIat(token: string, nowSeconds = Math.floor(Date.now() / 1000)): number {
  const part = token.split('.')[1]
  if (!part) return nowSeconds
  try {
    const padded = part.replace(/-/g, '+').replace(/_/g, '/')
    const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4))
    const json = JSON.parse(atob(padded + pad)) as { iat?: unknown }
    return typeof json.iat === 'number' ? json.iat : nowSeconds
  } catch {
    return nowSeconds
  }
}

function sessionFrom(payload: TokenPayload, phoneE164: string, previous?: PortalSession): PortalSession | null {
  if (!payload.access_token) return null
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token ?? previous?.refreshToken,
    phoneE164,
    issuedAt: readJwtIat(payload.access_token),
  }
}

/**
 * Phone OTP client. `requestCode` answers `sent` for ordinary 4xx so an
 * unregistered number is not distinguishable from a code that was sent
 * (the screen copy stays neutral).
 */
export function createSupabasePhoneAuth(config: SupabasePhoneAuthConfig): CustomerAuthClient {
  const base = authBase(config.url)
  const signInEnabled = config.signInEnabled ?? true
  const fetcher = config.fetch ?? fetch

  async function post(path: string, body: unknown, accessToken?: string): Promise<Response> {
    return fetcher(`${base}${path}`, {
      method: 'POST',
      headers: headers(config.anonKey, accessToken),
      body: JSON.stringify(body),
    })
  }

  return {
    kind: 'supabase',
    signInEnabled,
    async requestCode(phoneE164) {
      if (!signInEnabled) return 'disabled'
      let response: Response
      try {
        response = await post('/auth/v1/otp', { phone: phoneE164, create_user: true })
      } catch {
        return 'retry-later'
      }
      const body = await readBody(response)
      if (isSignInDisabled(response.status, body)) return 'disabled'
      if (isRateLimited(response.status, body)) return 'retry-later'
      if (response.status >= 500) return 'retry-later'
      return 'sent'
    },
    async verifyCode(phoneE164, code) {
      if (!signInEnabled) return { ok: false, reason: 'disabled' }
      let response: Response
      try {
        response = await post('/auth/v1/verify', { type: 'sms', phone: phoneE164, token: code })
      } catch {
        return { ok: false, reason: 'invalid' }
      }
      const body = await readBody(response)
      if (isSignInDisabled(response.status, body)) return { ok: false, reason: 'disabled' }
      if (isRateLimited(response.status, body)) return { ok: false, reason: 'locked' }
      const session = sessionFrom((body ?? {}) as TokenPayload, phoneE164)
      if (!response.ok || !session) return { ok: false, reason: 'invalid' satisfies OtpFailure }
      return { ok: true, session }
    },
    async signOut(options) {
      // Local sign-out with no token is already done on this device.
      // others/global must reach Auth before a link (INV-16). A failure is
      // thrown so the caller can retry, then abort the link.
      if (!options.accessToken) {
        if (options.scope === 'local') return
        throw new Error('sign-out needs the current access token')
      }
      let response: Response
      try {
        response = await fetcher(`${base}/auth/v1/logout?scope=${options.scope}`, {
          method: 'POST',
          headers: headers(config.anonKey, options.accessToken),
        })
      } catch (error) {
        throw error instanceof Error ? error : new Error('sign-out failed')
      }
      if (!response.ok && response.status !== 204) {
        throw new Error(`sign-out failed (${response.status})`)
      }
    },
    async refreshSession(session) {
      if (!session.refreshToken) throw new Error('session has no refresh token')
      let response: Response
      try {
        response = await post('/auth/v1/token?grant_type=refresh_token', { refresh_token: session.refreshToken })
      } catch (error) {
        throw error instanceof Error ? error : new Error('session refresh failed')
      }
      const body = (await readBody(response)) as TokenPayload | null
      const next = body ? sessionFrom(body, session.phoneE164, session) : null
      if (!response.ok || !next) throw new Error('session refresh failed')
      return next
    },
  }
}
