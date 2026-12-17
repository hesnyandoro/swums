import type { Env } from '../env'
import { isResidentSignInEnabled } from '../modules/auth/resident-signin'
import { createAccessJwtVerifier, type AccessJwtVerifier } from './access-jwt'
import type { CustomerAuth, CustomerLinkLookup } from './customer-auth'
import {
  FAKE_ACCESS_AUD,
  FAKE_ACCESS_ISSUER,
  FAKE_SUPABASE_ISSUER,
  FakeAccessAuth,
  FakeCustomerAuth,
  FakeCustomerLinkLookup,
} from './fake-customer-auth'
import type { AuthServices } from './middleware'
import { FakeStaffUserLookup, type StaffUserLookup } from './staff-lookup'
import { createSupabaseCustomerAuth } from './supabase-jwt'

export interface CreateAuthServicesOptions {
  /** Full override for tests. */
  services?: AuthServices
  access?: AccessJwtVerifier
  customerAuth?: CustomerAuth
  staffUsers?: StaffUserLookup
  customerLinks?: CustomerLinkLookup
  customerIssuer?: string
  accessIssuer?: string
  env?: Env
}

/**
 * Build AuthServices from Worker env, or from explicit test doubles.
 * When CF Access / Supabase secrets are absent (local unit tests), verifiers
 * that reject every token are used — never real keys in git.
 */
export function resolveAuthServices(options: CreateAuthServicesOptions = {}): AuthServices {
  if (options.services) {
    return options.services
  }

  const env = options.env
  const teamDomain = env?.CF_ACCESS_TEAM_DOMAIN
  const accessAud = env?.CF_ACCESS_AUD
  const supabaseUrl = env?.SUPABASE_URL

  let access = options.access
  let accessIssuer = options.accessIssuer
  if (!access) {
    if (teamDomain && accessAud) {
      const issuer = `https://${teamDomain}`
      accessIssuer = issuer
      access = createAccessJwtVerifier({
        audience: accessAud,
        issuer,
        jwks: new URL(`${issuer}/cdn-cgi/access/certs`),
      })
    } else {
      access = { verify: async () => null }
      accessIssuer = accessIssuer ?? FAKE_ACCESS_ISSUER
    }
  }

  let customerAuth = options.customerAuth
  let customerIssuer = options.customerIssuer
  if (!customerAuth) {
    if (supabaseUrl) {
      const issuer = `${supabaseUrl.replace(/\/$/, '')}/auth/v1`
      customerIssuer = issuer
      customerAuth = createSupabaseCustomerAuth({
        issuer,
        jwks: new URL(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/.well-known/jwks.json`),
        hs256Secret: env?.SUPABASE_JWT_SECRET,
      })
    } else {
      customerAuth = { verify: async () => null }
      customerIssuer = customerIssuer ?? FAKE_SUPABASE_ISSUER
    }
  }

  return {
    access,
    customerAuth,
    staffUsers: options.staffUsers ?? new FakeStaffUserLookup(),
    // null → portal middleware loads CustomerIdentity from Hyperdrive (B3.01).
    customerLinks: options.customerLinks ?? null,
    customerIssuer: customerIssuer ?? FAKE_SUPABASE_ISSUER,
    accessIssuer: accessIssuer ?? FAKE_ACCESS_ISSUER,
    residentSignInEnabled: isResidentSignInEnabled(env?.RESIDENT_SIGNIN_ENABLED),
  }
}

/** Test helper: FakeAccessAuth + FakeCustomerAuth wired to matching verifiers. */
export async function createTestAuthBundle(options?: {
  residentSignInEnabled?: boolean
}): Promise<{
  services: AuthServices
  accessAuth: FakeAccessAuth
  customerAuth: FakeCustomerAuth
  staffUsers: FakeStaffUserLookup
  customerLinks: FakeCustomerLinkLookup
}> {
  const accessAuth = new FakeAccessAuth()
  const customerAuth = new FakeCustomerAuth()
  const staffUsers = new FakeStaffUserLookup()
  const customerLinks = new FakeCustomerLinkLookup()
  const access = createAccessJwtVerifier({
    audience: FAKE_ACCESS_AUD,
    issuer: FAKE_ACCESS_ISSUER,
    jwks: await accessAuth.jwks(),
  })

  return {
    services: {
      access,
      customerAuth,
      staffUsers,
      customerLinks,
      customerIssuer: FAKE_SUPABASE_ISSUER,
      accessIssuer: FAKE_ACCESS_ISSUER,
      // Portal tests need sign-in on unless the case is the kill switch itself.
      residentSignInEnabled: options?.residentSignInEnabled ?? true,
    },
    accessAuth,
    customerAuth,
    staffUsers,
    customerLinks,
  }
}
