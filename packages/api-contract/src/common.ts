import { z } from '@hono/zod-openapi'

/** Every entity id in the spec §4 data model is a UUID. */
export const UuidSchema = z.uuid().openapi('Uuid', { example: '00000000-0000-4000-8000-000000000001' })

/** A calendar date in Africa/Nairobi (spec §5.1: all dates are DATE in Africa/Nairobi). */
export const DateSchema = z
  .string()
  .regex(/^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/)
  .openapi('Date', { description: 'YYYY-MM-DD, Africa/Nairobi calendar date.', example: '2027-01-15' })

/** TIMESTAMPTZ on the wire. An explicit offset is required, never a zone-less local time. */
export const TimestampSchema = z.iso
  .datetime({ offset: true })
  .openapi('Timestamp', {
    description: 'ISO 8601 with an explicit offset (Z or +03:00).',
    example: '2027-01-14T09:30:00+03:00',
  })

/** Billing period YYYY-MM: the reading month ending on the current reading's round date (spec §7.3). */
export const BillingPeriodSchema = z
  .string()
  .regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/)
  .openapi('BillingPeriod', { example: '2027-01' })

/** Volume in m³, NUMERIC(12,3) as a string. */
export const VolumeM3Schema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)(\.[0-9]{1,3})?$/)
  .openapi('VolumeM3', { description: 'Cubic metres, up to 3 decimals, as a string.', example: '25.000' })

/** Rate per m³, NUMERIC(10,2) as a string. */
export const RateSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)\.[0-9]{2}$/)
  .openapi('Rate', { description: 'KSh per m³, 2 decimals, as a string.', example: '135.00' })

/** Sign-in phone in +254 format (spec §4 Customer.phone). */
export const PhoneSchema = z
  .string()
  .regex(/^\+254[0-9]{9}$/)
  .openapi('Phone', { example: '+254700000001' })

/**
 * STK Push phone input (Decision D6): any valid Kenyan MSISDN form.
 * The Worker normalises to +254[17]XXXXXXXX before Daraja and intent insert.
 */
export const KenyaMsisdnInputSchema = z
  .string()
  .trim()
  .min(9)
  .max(16)
  .openapi('KenyaMsisdnInput', {
    description:
      'Kenyan MSISDN as 07…, 01…, 254…, or +254… (D6). Server normalises to +254[17]XXXXXXXX.',
    example: '0700000001',
  })

/** House / account number printed on the bill; matched trimmed and upper-cased (spec §5.3). */
export const AccountNumberSchema = z
  .string()
  .min(1)
  .max(32)
  .openapi('AccountNumber', { example: 'H12' })

export const GeoPointSchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracy_m: z.number().nonnegative().optional(),
  })
  .openapi('GeoPoint')

/** Reason text for audited actions (dismiss, waive, override, force run). */
export const ReasonSchema = z.string().trim().min(3).max(500)

/**
 * Query-string boolean. `z.coerce.boolean()` treats the string "false" as true
 * (Boolean("false") === true), so admin filters must parse true/false explicitly.
 */
export const BooleanQuerySchema = z
  .union([
    z.boolean(),
    z.literal('true').transform(() => true),
    z.literal('false').transform(() => false),
    z.literal('1').transform(() => true),
    z.literal('0').transform(() => false),
  ])
  .openapi({ type: 'boolean' })

/**
 * Cursor pagination. `limit` defaults to 50 server-side; `cursor` is opaque
 * and comes from the previous page's `next_cursor`.
 */
export const PageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().openapi({ example: 50 }),
  cursor: z.string().min(1).optional(),
})

export const DateRangeQuerySchema = z.object({
  from: DateSchema.optional(),
  to: DateSchema.optional(),
})

export function pageOf<T extends z.ZodType>(item: T, name: string) {
  return z
    .object({
      items: z.array(item),
      next_cursor: z.string().nullable(),
    })
    .openapi(name)
}

export type PageQuery = z.infer<typeof PageQuerySchema>
export type DateRangeQuery = z.infer<typeof DateRangeQuerySchema>
