import { describe, expect, it, vi } from 'vitest'
import { createBrowserCustomerAuth, createFakeCustomerAuth } from '../../src/portal/auth'
import { readPortalSession, writePortalSession } from '../../src/portal/session-store'
import { createSupabasePhoneAuth, readJwtIat } from '../../src/portal/supabase-auth'

function jwt(iat: number): string {
  const payload = Buffer.from(JSON.stringify({ iat, sub: 'resident' })).toString('base64url')
  return `eyJhbGciOiJFUzI1NiJ9.${payload}.sig`
}

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
    removeItem: (key: string) => {
      values.delete(key)
    },
  }
}

describe('Supabase phone OTP client', () => {
  it('reads iat from the access token', () => {
    expect(readJwtIat(jwt(1_700_000_100))).toBe(1_700_000_100)
  })

  it('sends a code, verifies it, and refreshes so iat moves forward', async () => {
    const access = jwt(1_700_000_000)
    const refreshed = jwt(1_700_000_050)
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {}
      if (url.endsWith('/auth/v1/otp')) {
        expect(body.phone).toBe('+254712345678')
        return new Response('{}', { status: 200 })
      }
      if (url.endsWith('/auth/v1/verify')) {
        expect(body.token).toBe('123456')
        return Response.json({ access_token: access, refresh_token: 'refresh-1' })
      }
      if (url.includes('/auth/v1/token')) {
        expect(body.refresh_token).toBe('refresh-1')
        return Response.json({ access_token: refreshed, refresh_token: 'refresh-2' })
      }
      if (url.includes('/auth/v1/logout')) {
        expect(url).toContain('scope=others')
        expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${access}`)
        return new Response(null, { status: 204 })
      }
      return new Response('nope', { status: 500 })
    })

    const auth = createSupabasePhoneAuth({
      url: 'https://example.supabase.co/',
      anonKey: 'public-anon-key',
      fetch: fetchMock,
    })
    expect(auth.kind).toBe('supabase')
    expect(await auth.requestCode('+254712345678')).toBe('sent')
    const verified = await auth.verifyCode('+254712345678', '123456')
    expect(verified.ok).toBe(true)
    if (!verified.ok) return
    expect(verified.session.issuedAt).toBe(1_700_000_000)
    expect(verified.session.accessToken).toBe(access)
    await auth.signOut({ scope: 'others', accessToken: access })
    const next = await auth.refreshSession(verified.session)
    expect(next.accessToken).toBe(refreshed)
    expect(next.issuedAt).toBe(1_700_000_050)
    expect(next.refreshToken).toBe('refresh-2')
    expect(next.issuedAt).toBeGreaterThanOrEqual(verified.session.issuedAt)
  })

  it('maps the kill switch, rate limits, and a neutral unregistered number', async () => {
    const real = createSupabasePhoneAuth({
      url: 'https://example.supabase.co',
      anonKey: 'public-anon-key',
      fetch: async () => Response.json({ error: { code: 'SIGNIN_DISABLED' } }, { status: 503 }),
    })
    expect(real.signInEnabled).toBe(true)
    expect(await real.requestCode('+254712345678')).toBe('disabled')
    const limited = createSupabasePhoneAuth({
      url: 'https://example.supabase.co',
      anonKey: 'public-anon-key',
      fetch: async () => new Response('{}', { status: 429 }),
    })
    expect(await limited.requestCode('+254712345678')).toBe('retry-later')
    const unknown = createSupabasePhoneAuth({
      url: 'https://example.supabase.co',
      anonKey: 'public-anon-key',
      fetch: async () => Response.json({ error_code: 'user_not_found' }, { status: 400 }),
    })
    expect(await unknown.requestCode('+254712345678')).toBe('sent')
    const down = createSupabasePhoneAuth({
      url: 'https://example.supabase.co',
      anonKey: 'public-anon-key',
      fetch: async () => {
        throw new Error('offline')
      },
    })
    expect(await down.requestCode('+254712345678')).toBe('retry-later')
  })

  it('fails closed when sign-out of other sessions does not succeed', async () => {
    const auth = createSupabasePhoneAuth({
      url: 'https://example.supabase.co',
      anonKey: 'public-anon-key',
      fetch: async () => new Response('no', { status: 500 }),
    })
    await expect(auth.signOut({ scope: 'others' })).rejects.toThrow(/access token/)
    await expect(auth.signOut({ scope: 'others', accessToken: 'token' })).rejects.toThrow(/500/)
  })

  it('stays on the fake adapter unless the public Supabase env is set', () => {
    expect(createBrowserCustomerAuth().kind).toBe('fake')
    expect(createFakeCustomerAuth().kind).toBe('fake')
    expect(createFakeCustomerAuth({ signInEnabled: false }).signInEnabled).toBe(false)
  })
})

describe('portal session store', () => {
  it('round-trips a session and drops a bad payload', () => {
    const storage = memoryStorage()
    expect(readPortalSession(storage)).toBeNull()
    writePortalSession(
      { accessToken: 'token-a', refreshToken: 'refresh-a', phoneE164: '+254712345678', issuedAt: 10 },
      storage,
    )
    expect(readPortalSession(storage)?.accessToken).toBe('token-a')
    writePortalSession(null, storage)
    expect(readPortalSession(storage)).toBeNull()
    storage.setItem('swums.portal.session', '{')
    expect(readPortalSession(storage)).toBeNull()
  })
})
