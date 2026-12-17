import { errorEnvelope, errorStatus, type ErrorCode, type ErrorEnvelope } from '@swums/api-contract'

/**
 * INV-17 object-level check (spec §9.2): every portal call that names an account
 * (or other customer-owned resource) must belong to the signed-in customer.
 *
 * Other customers' resources answer 404 so existence is not leaked. A principal
 * that somehow has no customer_id answers 403.
 */
export type OwnershipDenial = {
  ok: false
  code: Extract<ErrorCode, 'NOT_FOUND' | 'FORBIDDEN'>
  message: string
}

export type OwnershipOk = { ok: true }

export type OwnershipResult = OwnershipOk | OwnershipDenial

export function assertCustomerOwnsResource(
  principalCustomerId: string | null | undefined,
  resourceCustomerId: string | null | undefined,
): OwnershipResult {
  if (!principalCustomerId) {
    return { ok: false, code: 'FORBIDDEN', message: 'Customer principal is required' }
  }
  if (!resourceCustomerId || resourceCustomerId !== principalCustomerId) {
    return { ok: false, code: 'NOT_FOUND', message: 'Resource not found' }
  }
  return { ok: true }
}

export function ownershipError(result: OwnershipDenial): { status: 403 | 404; body: ErrorEnvelope } {
  return {
    status: errorStatus(result.code) as 403 | 404,
    body: errorEnvelope(result.code, result.message),
  }
}
