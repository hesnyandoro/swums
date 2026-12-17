import { z } from '@hono/zod-openapi'

/**
 * Stable error codes. Clients branch on `code`, never on `message`.
 * Codes are only ever added, never renamed or removed (build plan §5).
 */
export const ERROR_STATUS = {
  // Named in the spec.
  /** §8.1: a billing run for the reading's period is past DRAFT. */
  PERIOD_LOCKED: 409,
  /** §8.1: a second reading for the same meter and period, or another duplicate submission. */
  DUPLICATE: 409,
  /** §5.3: callback amount or phone does not match its STK intent; the payment is held UNMATCHED. */
  INTENT_MISMATCH: 409,
  /** §9.1: RESIDENT_SIGNIN_ENABLED is off. */
  SIGNIN_DISABLED: 503,
  /** §9.1: no active CustomerIdentity for the token's subject. */
  NOT_LINKED: 403,
  /** §9.1: the subject already has an active link. */
  ALREADY_LINKED: 409,
  /** §9.1: the verified phone does not equal Customer.phone. */
  PHONE_MISMATCH: 403,
  /** §9.1: token iat is before floor(linked_at) − 2. */
  TOKEN_STALE: 401,
  /** §9.1, §9.2: OTP and linking rate limits. */
  RATE_LIMITED: 429,
  /** §4: a late fee that is already WAIVED. */
  ALREADY_WAIVED: 409,
  /** §7.3, §10: posting needs a verified dump from the last 2 hours or an override reason. */
  DUMP_GATE_BLOCKED: 409,
  /** §7.3: only one non-cancelled billing run per period. */
  RUN_EXISTS: 409,
  /** §7.3: the requested billing-run transition is not allowed from the current status. */
  INVALID_TRANSITION: 409,
  /** §4, §9.2: approver must differ from the initiator when more than one admin exists. */
  SAME_APPROVER: 409,
  /** §5.1: owner-only force run of the late-fee job. */
  OWNER_ONLY: 403,
  /** §9.1: the signed bill link is older than 30 days. */
  LINK_EXPIRED: 410,
  /** §10 K4: Postgres is paused or unreachable. */
  DATABASE_UNAVAILABLE: 503,
  // Generic.
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  /** B1.01 write guard. */
  CROSS_SITE_REJECTED: 403,
  INTERNAL: 500,
  /** Contract route with no implementation yet (build plan §5). */
  NOT_IMPLEMENTED: 501,
  /** A dependency other than Postgres (R2, Queues, SMS provider) failed. */
  SERVICE_UNAVAILABLE: 503,
} as const satisfies Record<string, 400 | 401 | 403 | 404 | 409 | 410 | 429 | 500 | 501 | 503>

export type ErrorCode = keyof typeof ERROR_STATUS

export const ERROR_CODES = Object.keys(ERROR_STATUS) as [ErrorCode, ...ErrorCode[]]

/** The three codes the build plan §5 names explicitly. */
export const SPEC_NAMED_ERROR_CODES = ['PERIOD_LOCKED', 'DUPLICATE', 'INTENT_MISMATCH'] as const

export const ErrorCodeSchema = z.enum(ERROR_CODES).openapi('ErrorCode')

export const ErrorDetailSchema = z
  .object({
    path: z.string(),
    message: z.string(),
  })
  .openapi('ErrorDetail')

export const ErrorEnvelopeSchema = z
  .object({
    error: z
      .object({
        code: ErrorCodeSchema,
        message: z.string().min(1),
        details: z.array(ErrorDetailSchema).optional(),
      })
      .strict(),
  })
  .strict()
  .openapi('ErrorEnvelope', {
    example: { error: { code: 'PERIOD_LOCKED', message: 'Billing period 2027-01 is locked' } },
  })

export type ErrorDetail = z.infer<typeof ErrorDetailSchema>
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>

export function errorEnvelope(code: ErrorCode, message: string, details?: ErrorDetail[]): ErrorEnvelope {
  return details ? { error: { code, message, details } } : { error: { code, message } }
}

export function errorStatus(code: ErrorCode): (typeof ERROR_STATUS)[ErrorCode] {
  return ERROR_STATUS[code]
}
