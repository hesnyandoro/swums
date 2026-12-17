import { describe, expect, it } from 'vitest'
import { createApp, createTestAuthBundle } from '../apps/api/src/index'
import { assertCustomerOwnsResource, ownershipError } from '../apps/api/src/auth/ownership'
import { ids } from '@swums/api-contract'

const CUSTOMER_A = ids.customer
const CUSTOMER_B = ids.customer2
const SUBJECT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const PHONE = '+254712345678'

describe('INV-17 principals never cross', () => {
  it('rejects a Supabase customer token on /admin/* and /read/api/*', async () => {
    const bundle = await createTestAuthBundle()
    bundle.staffUsers.set({
      id: '11111111-1111-4111-8111-111111111111',
      email: 'clerk@example.com',
      role: 'ADMIN',
      active: true,
    })
    const customerToken = await bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE,
    })
    const app = createApp({ services: bundle.services })

    for (const path of ['/admin/me', '/read/api/me']) {
      const response = await app.request(`http://swums.example${path}`, {
        headers: { authorization: `Bearer ${customerToken}` },
      })
      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({
        error: { code: 'UNAUTHENTICATED', message: 'Customer tokens are not accepted on staff routes' },
      })
    }
  })

  it('rejects a Cloudflare Access token on /portal/*', async () => {
    const bundle = await createTestAuthBundle()
    const accessToken = await bundle.accessAuth.mintToken({ email: 'clerk@example.com' })
    const app = createApp({ services: bundle.services })

    const viaHeader = await app.request('http://swums.example/portal/me', {
      headers: { 'cf-access-jwt-assertion': accessToken },
    })
    expect(viaHeader.status).toBe(401)
    expect(await viaHeader.json()).toEqual({
      error: { code: 'UNAUTHENTICATED', message: 'Staff tokens are not accepted on portal routes' },
    })

    const viaBearer = await app.request('http://swums.example/portal/me', {
      headers: { authorization: `Bearer ${accessToken}` },
    })
    expect(viaBearer.status).toBe(401)
    expect(await viaBearer.json()).toEqual({
      error: { code: 'UNAUTHENTICATED', message: 'Staff tokens are not accepted on portal routes' },
    })
  })

  it('returns the staff principal on /admin/me with a valid Access token', async () => {
    const bundle = await createTestAuthBundle()
    bundle.staffUsers.set({
      id: '11111111-1111-4111-8111-111111111111',
      email: 'clerk@example.com',
      role: 'BILLING_CLERK',
      active: true,
    })
    const accessToken = await bundle.accessAuth.mintToken({ email: 'clerk@example.com' })
    const app = createApp({ services: bundle.services })

    const response = await app.request('http://swums.example/admin/me', {
      headers: { 'cf-access-jwt-assertion': accessToken },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      kind: 'staff',
      email: 'clerk@example.com',
      role: 'BILLING_CLERK',
    })
  })

  it('returns the staff principal on /read/api/me for READER', async () => {
    const bundle = await createTestAuthBundle()
    bundle.staffUsers.set({
      id: '22222222-2222-4222-8222-222222222222',
      email: 'reader@example.com',
      role: 'READER',
      active: true,
    })
    const accessToken = await bundle.accessAuth.mintToken({ email: 'reader@example.com' })
    const app = createApp({ services: bundle.services })

    const ok = await app.request('http://swums.example/read/api/me', {
      headers: { 'cf-access-jwt-assertion': accessToken },
    })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({
      kind: 'staff',
      email: 'reader@example.com',
      role: 'READER',
    })

    const blocked = await app.request('http://swums.example/admin/me', {
      headers: { 'cf-access-jwt-assertion': accessToken },
    })
    expect(blocked.status).toBe(403)
  })

  it('accepts a fresh customer token on /portal/* when linked', async () => {
    const bundle = await createTestAuthBundle()
    const linkedAt = new Date('2027-01-14T09:00:00.512Z')
    const floorLinked = Math.floor(linkedAt.getTime() / 1000)
    bundle.customerLinks.set(SUBJECT, {
      customer_id: CUSTOMER_A,
      verified_phone: PHONE,
      customer_phone: PHONE,
      linked_at: linkedAt,
    })
    const token = await bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE,
      iat: floorLinked,
    })
    const app = createApp({ services: bundle.services })

    // /portal/me is still owned by B3.01; auth must pass and the contract may 501.
    const response = await app.request('http://swums.example/portal/me', {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(response.status).not.toBe(401)
    expect(response.status).not.toBe(403)
    // B3.01 has not landed: authenticated callers still see the stub.
    expect(response.status).toBe(501)
  })

  it('rejects a stale customer token (INV-16 via portal middleware)', async () => {
    const bundle = await createTestAuthBundle()
    const linkedAt = new Date('2027-01-14T09:00:00.512Z')
    const floorLinked = Math.floor(linkedAt.getTime() / 1000)
    bundle.customerLinks.set(SUBJECT, {
      customer_id: CUSTOMER_A,
      verified_phone: PHONE,
      customer_phone: PHONE,
      linked_at: linkedAt,
    })
    const token = await bundle.customerAuth.mintToken({
      subject: SUBJECT,
      verified_phone: PHONE,
      iat: floorLinked - 3,
    })
    const app = createApp({ services: bundle.services })

    const response = await app.request('http://swums.example/portal/me', {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({
      error: { code: 'TOKEN_STALE', message: 'Access token was issued before the current link' },
    })
  })
})

describe('INV-17 object-level ownership', () => {
  it('allows the owning customer and returns 404 for another customer', () => {
    expect(assertCustomerOwnsResource(CUSTOMER_A, CUSTOMER_A)).toEqual({ ok: true })

    const denied = assertCustomerOwnsResource(CUSTOMER_A, CUSTOMER_B)
    expect(denied).toEqual({ ok: false, code: 'NOT_FOUND', message: 'Resource not found' })
    if (!denied.ok) {
      expect(ownershipError(denied)).toEqual({
        status: 404,
        body: { error: { code: 'NOT_FOUND', message: 'Resource not found' } },
      })
    }
  })

  it('returns 403 when the principal has no customer_id', () => {
    const denied = assertCustomerOwnsResource(undefined, CUSTOMER_A)
    expect(denied.ok).toBe(false)
    if (!denied.ok) {
      expect(denied.code).toBe('FORBIDDEN')
      expect(ownershipError(denied).status).toBe(403)
    }
  })
})
