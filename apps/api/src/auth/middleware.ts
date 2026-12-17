import {
  errorEnvelope,
  errorStatus,
  type CustomerPrincipal,
  type Principal,
  type StaffPrincipal,
  type StaffRole,
} from '@swums/api-contract'
import { createMiddleware } from 'hono/factory'
import { isResidentSignInEnabled } from '../modules/auth/resident-signin'
import type { AccessJwtVerifier } from './access-jwt'
import type { CustomerAuth, CustomerLinkLookup } from './customer-auth'
import { bearerToken } from './http'
import { isCustomerTokenStale } from './iat-check'
import { roleHasPermission, type Permission } from './roles'
import type { StaffUserLookup } from './staff-lookup'

export type AuthVariables = {
  principal: Principal
}

export interface AuthServices {
  access: AccessJwtVerifier
  customerAuth: CustomerAuth
  staffUsers: StaffUserLookup
  customerLinks: CustomerLinkLookup
  /**
   * Issuer of customer tokens (Supabase). Used for INV-17: a Bearer whose
   * issuer matches is treated as a customer token on staff routes.
   */
  customerIssuer: string
  /**
   * Issuer of Access tokens. Used for INV-17: an Access assertion on /portal/*
   * is rejected even before customer verification.
   */
  accessIssuer: string
  /**
   * RESIDENT_SIGNIN_ENABLED (spec §9.1). Portal only — staff Access is never gated.
   * Defaults to false when unset so Phase 1 stays closed.
   */
  residentSignInEnabled?: boolean
}

function staffError(code: 'UNAUTHENTICATED' | 'FORBIDDEN', message: string) {
  return new Response(JSON.stringify(errorEnvelope(code, message)), {
    status: errorStatus(code),
    headers: { 'content-type': 'application/json' },
  })
}

function portalError(
  code: 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_LINKED' | 'PHONE_MISMATCH' | 'TOKEN_STALE' | 'SIGNIN_DISABLED',
  message: string,
) {
  return new Response(JSON.stringify(errorEnvelope(code, message)), {
    status: errorStatus(code),
    headers: { 'content-type': 'application/json' },
  })
}

/**
 * Peek at a JWT payload without verifying the signature. Used only to classify
 * the token kind for INV-17 cross-token rejection before the right verifier runs.
 */
export function peekJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length < 2) return null
  try {
    const json = atob(parts[1]!.replace(/-/g, '+').replace(/_/g, '/'))
    const parsed: unknown = JSON.parse(json)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function issuerOf(token: string): string | null {
  const payload = peekJwtPayload(token)
  return typeof payload?.iss === 'string' ? payload.iss : null
}

/**
 * Staff and reader routes (INV-17): accept only Cloudflare Access.
 * A Supabase customer Bearer on these paths is rejected.
 */
export function createStaffAuthMiddleware(services: AuthServices) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const bearer = bearerToken(c.req.header('authorization'))
    if (bearer) {
      const iss = issuerOf(bearer)
      if (iss && (iss === services.customerIssuer || iss.includes('supabase'))) {
        return staffError('UNAUTHENTICATED', 'Customer tokens are not accepted on staff routes')
      }
      // Also try verifying as a customer token (covers forged iss claims).
      const asCustomer = await services.customerAuth.verify(bearer)
      if (asCustomer) {
        return staffError('UNAUTHENTICATED', 'Customer tokens are not accepted on staff routes')
      }
    }

    const assertion = c.req.header('cf-access-jwt-assertion')
    if (!assertion) {
      return staffError('UNAUTHENTICATED', 'Missing Cloudflare Access token')
    }

    const claims = await services.access.verify(assertion)
    if (!claims) {
      return staffError('UNAUTHENTICATED', 'Invalid Cloudflare Access token')
    }

    const staff = await services.staffUsers.findByEmail(claims.email)
    if (!staff || !staff.active) {
      return staffError('FORBIDDEN', 'Unknown or inactive staff identity')
    }

    const principal: StaffPrincipal = {
      kind: 'staff',
      email: staff.email,
      role: staff.role,
    }
    c.set('principal', principal)
    await next()
  })
}

/**
 * Portal routes (INV-17): accept only the Supabase customer Bearer.
 * A Cloudflare Access assertion on these paths is rejected.
 */
export function createPortalAuthMiddleware(services: AuthServices) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    // Kill switch: never blocks staff Access (INV-17 staff path is separate).
    const enabled =
      services.residentSignInEnabled ??
      isResidentSignInEnabled(
        (c.env as { RESIDENT_SIGNIN_ENABLED?: string } | undefined)?.RESIDENT_SIGNIN_ENABLED,
      )
    if (!enabled) {
      return portalError('SIGNIN_DISABLED', 'Resident sign-in is not available')
    }

    // INV-17: /portal/* is never behind Access; any Access assertion is a cross-token.
    if (c.req.header('cf-access-jwt-assertion')) {
      return portalError('UNAUTHENTICATED', 'Staff tokens are not accepted on portal routes')
    }

    const bearer = bearerToken(c.req.header('authorization'))
    if (!bearer) {
      return portalError('UNAUTHENTICATED', 'Missing Supabase access token')
    }

    // INV-17: reject an Access token presented as Bearer on /portal/*.
    const bearerIss = issuerOf(bearer)
    if (bearerIss === services.accessIssuer || (bearerIss !== null && bearerIss.includes('cloudflareaccess.com'))) {
      return portalError('UNAUTHENTICATED', 'Staff tokens are not accepted on portal routes')
    }
    const asAccessBearer = await services.access.verify(bearer)
    if (asAccessBearer) {
      return portalError('UNAUTHENTICATED', 'Staff tokens are not accepted on portal routes')
    }

    const verified = await services.customerAuth.verify(bearer)
    if (!verified) {
      return portalError('UNAUTHENTICATED', 'Invalid Supabase access token')
    }

    const link = await services.customerLinks.findActiveBySubject(verified.subject)
    if (!link) {
      return portalError('NOT_LINKED', 'No active customer link for this sign-in')
    }

    if (link.verified_phone !== link.customer_phone || verified.verified_phone !== link.customer_phone) {
      return portalError('PHONE_MISMATCH', 'Verified phone does not match the customer record')
    }

    // INV-16 pure iat check.
    if (isCustomerTokenStale(verified.iat, link.linked_at)) {
      return portalError('TOKEN_STALE', 'Access token was issued before the current link')
    }

    const principal: CustomerPrincipal = {
      kind: 'customer',
      customer_id: link.customer_id,
    }
    c.set('principal', principal)
    await next()
  })
}

/** RBAC gate after staff auth. ADMIN satisfies every permission via the matrix. */
export function requirePermission(...permissions: Permission[]) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const principal = c.get('principal')
    if (!principal || principal.kind !== 'staff') {
      return staffError('UNAUTHENTICATED', 'Staff principal required')
    }
    const allowed = permissions.every((permission) => roleHasPermission(principal.role, permission))
    if (!allowed) {
      return staffError('FORBIDDEN', 'Staff role does not allow this action')
    }
    await next()
  })
}

/** Require one of the listed roles (cleaner for reader-only vs admin-only mounts). */
export function requireRoles(...roles: StaffRole[]) {
  const allowed = new Set(roles)
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const principal = c.get('principal')
    if (!principal || principal.kind !== 'staff') {
      return staffError('UNAUTHENTICATED', 'Staff principal required')
    }
    if (!allowed.has(principal.role)) {
      return staffError('FORBIDDEN', 'Staff role does not allow this action')
    }
    await next()
  })
}

export function getStaffPrincipal(principal: Principal): StaffPrincipal {
  if (principal.kind !== 'staff') {
    throw new Error('Expected staff principal')
  }
  return principal
}

export function getCustomerPrincipal(principal: Principal): CustomerPrincipal {
  if (principal.kind !== 'customer') {
    throw new Error('Expected customer principal')
  }
  return principal
}
