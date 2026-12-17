import { z } from '@hono/zod-openapi'
import { StaffRoleSchema } from './enums'

/**
 * Spec §9.1. Staff roles match staff_users.role (B1.03 / B1.10 permission matrix).
 */
export const StaffPrincipalSchema = z
  .object({
    kind: z.literal('staff'),
    email: z.email(),
    role: StaffRoleSchema,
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
