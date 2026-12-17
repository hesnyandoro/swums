import type { ErrorCode } from '@swums/api-contract'

/**
 * Domain errors for the monthly billing run (B2.06 / INV-18).
 * Mapped to the stable error envelope codes in the API contract.
 */
export type BillingRunErrorCode =
  | 'NOT_FOUND'
  | 'RUN_EXISTS'
  | 'INVALID_TRANSITION'
  | 'SAME_APPROVER'
  | 'DUMP_GATE_BLOCKED'
  | 'VALIDATION_FAILED'
  | 'FORBIDDEN'
  | 'DATABASE_UNAVAILABLE'
  | 'CONFLICT'

export class BillingRunError extends Error {
  readonly code: BillingRunErrorCode

  constructor(code: BillingRunErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'BillingRunError'
    this.code = code
  }
}

export function billingRunErrorToEnvelopeCode(code: BillingRunErrorCode): ErrorCode {
  switch (code) {
    case 'NOT_FOUND':
      return 'NOT_FOUND'
    case 'RUN_EXISTS':
      return 'RUN_EXISTS'
    case 'INVALID_TRANSITION':
      return 'INVALID_TRANSITION'
    case 'SAME_APPROVER':
      return 'SAME_APPROVER'
    case 'DUMP_GATE_BLOCKED':
      return 'DUMP_GATE_BLOCKED'
    case 'VALIDATION_FAILED':
      return 'VALIDATION_FAILED'
    case 'FORBIDDEN':
      return 'FORBIDDEN'
    case 'DATABASE_UNAVAILABLE':
      return 'DATABASE_UNAVAILABLE'
    case 'CONFLICT':
      return 'CONFLICT'
  }
}

export function billingRunErrorHttpStatus(code: BillingRunErrorCode): 400 | 403 | 404 | 409 | 503 {
  switch (code) {
    case 'VALIDATION_FAILED':
      return 400
    case 'FORBIDDEN':
      return 403
    case 'NOT_FOUND':
      return 404
    case 'RUN_EXISTS':
    case 'INVALID_TRANSITION':
    case 'SAME_APPROVER':
    case 'DUMP_GATE_BLOCKED':
    case 'CONFLICT':
      return 409
    case 'DATABASE_UNAVAILABLE':
      return 503
  }
}
