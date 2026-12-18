import { PortalApiError } from './api'

/** 503 from RESIDENT_SIGNIN_ENABLED=false (INV-17). */
export function isSignInDisabled(error: unknown): boolean {
  return error instanceof PortalApiError && error.code === 'SIGNIN_DISABLED'
}

/** The bearer was revoked or issued before the current link (INV-16). */
export function isRevokedSession(error: unknown): boolean {
  return error instanceof PortalApiError && (error.code === 'UNAUTHENTICATED' || error.code === 'TOKEN_STALE')
}

/**
 * Another customer's account, or an id this sign-in does not own.
 * Object-level checks answer 404 NOT_FOUND; a bare 403 FORBIDDEN is the same idea.
 * NOT_LINKED and PHONE_MISMATCH are not foreign-account errors.
 */
export function isForeignAccount(error: unknown): boolean {
  return error instanceof PortalApiError && (error.code === 'NOT_FOUND' || error.code === 'FORBIDDEN')
}
