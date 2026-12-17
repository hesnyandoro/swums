import { z } from '@hono/zod-openapi'

/** MeterReading.status, spec §4. */
export const ReadingStatusSchema = z.enum([
  'PENDING',
  'APPROVED',
  'REJECTED',
  'REREAD_REQUESTED',
  'SUPERSEDED',
])

/** MeterReading.exception_code, spec §4. PERIOD_LOCKED is an API error, not this enum. */
export const ReadingExceptionSchema = z.enum([
  'NONE',
  'ROLLOVER_SUSPECTED',
  'NEGATIVE',
  'HIGH_CONSUMPTION',
  'NO_ACCESS',
  'METER_FAULTY',
  'DUPLICATE',
])

/** Payment.status, spec §4. */
export const PaymentStatusSchema = z.enum(['UNMATCHED', 'CONFIRMED', 'REVERSED'])

/** Payment.method, spec §4. */
export const PaymentMethodSchema = z.enum(['PAYBILL', 'TILL', 'STK_PUSH', 'CASH', 'BANK'])

/** Reader outbox state, spec §8.1. */
export const OutboxStateSchema = z.enum(['QUEUED', 'SYNCING', 'SYNCED', 'REJECTED', 'CONFLICT'])

export type ReadingStatus = z.infer<typeof ReadingStatusSchema>
export type ReadingException = z.infer<typeof ReadingExceptionSchema>
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>
export type OutboxState = z.infer<typeof OutboxStateSchema>
