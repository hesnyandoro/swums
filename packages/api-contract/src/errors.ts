import { z } from '@hono/zod-openapi'

/**
 * Spec-named stable codes (§5.3, §8.1). CROSS_SITE_REJECTED is the B1.01
 * write-guard code; it is not a spec code.
 */
export const ERROR_CODES = [
  'PERIOD_LOCKED',
  'DUPLICATE',
  'INTENT_MISMATCH',
  'CROSS_SITE_REJECTED',
] as const

export const ErrorCodeSchema = z.enum(ERROR_CODES)

export type ErrorCode = z.infer<typeof ErrorCodeSchema>

export const ErrorEnvelopeSchema = z
  .object({
    error: z.object({
      code: ErrorCodeSchema,
      message: z.string().min(1),
    }),
  })
  .strict()

export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>

export function errorEnvelope(code: ErrorCode, message: string): ErrorEnvelope {
  return { error: { code, message } }
}
