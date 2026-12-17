import type { ErrorCode } from '@swums/api-contract'

export type ReadingsErrorCode =
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PERIOD_LOCKED'
  | 'DUPLICATE'
  | 'VALIDATION_FAILED'
  | 'FORBIDDEN'
  | 'DATABASE_UNAVAILABLE'
  | 'INTERNAL'

export class ReadingsError extends Error {
  readonly code: ReadingsErrorCode

  constructor(code: ReadingsErrorCode, message: string) {
    super(message)
    this.name = 'ReadingsError'
    this.code = code
  }
}

export function readingsErrorToApi(code: ReadingsErrorCode): ErrorCode {
  switch (code) {
    case 'NOT_FOUND':
      return 'NOT_FOUND'
    case 'CONFLICT':
      return 'CONFLICT'
    case 'PERIOD_LOCKED':
      return 'PERIOD_LOCKED'
    case 'DUPLICATE':
      return 'DUPLICATE'
    case 'VALIDATION_FAILED':
      return 'VALIDATION_FAILED'
    case 'FORBIDDEN':
      return 'FORBIDDEN'
    case 'DATABASE_UNAVAILABLE':
      return 'DATABASE_UNAVAILABLE'
    case 'INTERNAL':
      return 'INTERNAL'
  }
}
