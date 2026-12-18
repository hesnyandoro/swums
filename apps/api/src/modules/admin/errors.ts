/**
 * B3.03 admin domain errors. Mapped to the shared error envelope in routes.
 */

export type AdminErrorCode =
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'VALIDATION_FAILED'
  | 'FORBIDDEN'
  | 'SAME_APPROVER'
  | 'DATABASE_UNAVAILABLE'

export class AdminError extends Error {
  readonly code: AdminErrorCode

  constructor(code: AdminErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'AdminError'
    this.code = code
  }
}

export function adminErrorHttpStatus(code: AdminErrorCode): 400 | 403 | 404 | 409 | 503 {
  switch (code) {
    case 'VALIDATION_FAILED':
      return 400
    case 'FORBIDDEN':
      return 403
    case 'NOT_FOUND':
      return 404
    case 'CONFLICT':
    case 'SAME_APPROVER':
      return 409
    case 'DATABASE_UNAVAILABLE':
      return 503
  }
}

export function adminErrorEnvelopeCode(
  code: AdminErrorCode,
): 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'SAME_APPROVER' | 'DATABASE_UNAVAILABLE' {
  return code === 'SAME_APPROVER' ? 'SAME_APPROVER' : code
}
