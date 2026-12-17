import { z } from '@hono/zod-openapi'

/**
 * Spec §9.1. `role` stays an open string until the permission matrix lands
 * (build plan §9, due with B1.10).
 */
export const StaffPrincipalSchema = z
  .object({
    kind: z.literal('staff'),
    email: z.email(),
    role: z.string().min(1),
  })
  .openapi('StaffPrincipal')

export const CustomerPrincipalSchema = z
  .object({
    kind: z.literal('customer'),
    customer_id: z.uuid(),
  })
  .openapi('CustomerPrincipal')

export const PrincipalSchema = z
  .discriminatedUnion('kind', [StaffPrincipalSchema, CustomerPrincipalSchema])
  .openapi('Principal')

export type StaffPrincipal = z.infer<typeof StaffPrincipalSchema>
export type CustomerPrincipal = z.infer<typeof CustomerPrincipalSchema>
export type Principal = z.infer<typeof PrincipalSchema>
