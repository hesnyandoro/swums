import { describe, expect, it } from 'vitest'
import { FakeCustomerAuth, FakeCustomerLinkLookup } from '../apps/api/src/auth/fake-customer-auth'

describe('FakeCustomerAuth adapter', () => {
  it('mints and verifies a deterministic token without live Supabase', async () => {
    const auth = new FakeCustomerAuth()
    const iat = Math.floor(Date.now() / 1000)
    const token = await auth.mintToken({
      subject: 'subj-1',
      verified_phone: '+254700000001',
      iat,
    })
    const verified = await auth.verify(token)
    expect(verified).toEqual({
      subject: 'subj-1',
      verified_phone: '+254700000001',
      iat,
      issuer: auth.issuer,
      audience: 'authenticated',
    })
  })

  it('rejects an unknown token', async () => {
    const auth = new FakeCustomerAuth()
    expect(await auth.verify('not.a.jwt')).toBeNull()
  })

  it('stores active links for portal middleware tests', async () => {
    const links = new FakeCustomerLinkLookup()
    const linkedAt = new Date('2027-01-01T00:00:00.000Z')
    links.set('subj-1', {
      customer_id: '10000000-0000-4000-8000-000000000001',
      verified_phone: '+254700000001',
      customer_phone: '+254700000001',
      linked_at: linkedAt,
    })
    expect(await links.findActiveBySubject('subj-1')).toMatchObject({
      customer_id: '10000000-0000-4000-8000-000000000001',
    })
    expect(await links.findActiveBySubject('missing')).toBeNull()
  })
})
