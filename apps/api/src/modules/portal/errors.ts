import type { ErrorCode } from '@swums/api-contract'

export class PortalError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = 'PortalError'
    this.code = code
  }
}
