export { createAccessJwtVerifier, type AccessJwtClaims, type AccessJwtConfig, type AccessJwtVerifier } from './access-jwt'
export {
  type ActiveCustomerLink,
  type CustomerAuth,
  type CustomerLinkLookup,
  type VerifiedCustomerToken,
} from './customer-auth'
export {
  FAKE_ACCESS_AUD,
  FAKE_ACCESS_ISSUER,
  FAKE_SUPABASE_ISSUER,
  FakeAccessAuth,
  FakeCustomerAuth,
  FakeCustomerLinkLookup,
  type FakeAccessIdentity,
  type FakeCustomerRecord,
} from './fake-customer-auth'
export { bearerToken, jsonError } from './http'
export { isCustomerTokenFresh, isCustomerTokenStale } from './iat-check'
export {
  createPortalAuthMiddleware,
  createStaffAuthMiddleware,
  getCustomerPrincipal,
  getStaffPrincipal,
  peekJwtPayload,
  requirePermission,
  requireRoles,
  type AuthServices,
  type AuthVariables,
} from './middleware'
export {
  assertCustomerOwnsResource,
  ownershipError,
  type OwnershipDenial,
  type OwnershipOk,
  type OwnershipResult,
} from './ownership'
export {
  ROLE_PERMISSIONS,
  STAFF_ROLES,
  isStaffRole,
  roleHasPermission,
  type Permission,
} from './roles'
export { FakeStaffUserLookup, parseStaffRole, type StaffUserLookup, type StaffUserRecord } from './staff-lookup'
export { createSupabaseCustomerAuth, type SupabaseJwtConfig } from './supabase-jwt'
export {
  createTestAuthBundle,
  resolveAuthServices,
  type CreateAuthServicesOptions,
} from './resolve-services'
