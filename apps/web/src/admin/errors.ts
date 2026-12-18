import { HttpError } from '../query'
import type { M3Key } from './m3-copy'

/** Map a staff API error code onto admin copy. Clients branch on the code, never the message. */
export function staffErrorKey(error: unknown): M3Key {
  const code = error instanceof HttpError ? error.message : ''
  if (code === 'SAME_APPROVER') return 'action.sameApprover'
  if (code === 'OWNER_ONLY') return 'action.ownerOnly'
  if (code === 'CONFLICT' || code === 'ALREADY_WAIVED') return 'action.conflict'
  return 'action.failed'
}

export function isSameApprover(error: unknown): boolean {
  return error instanceof HttpError && error.message === 'SAME_APPROVER'
}
