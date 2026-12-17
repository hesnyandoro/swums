import { z } from '@hono/zod-openapi'

/**
 * Spec §9.1. `role` stays an open string until the permission matrix lands
 * (build plan §9, due with B1.10).
 */
export const PrincipalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('staff'),
    email: z.string().email(),
    role: z.string().min(1),
  }),
  z.object({
    kind: z.literal('customer'),
    customer_id: z.string().uuid(),
  }),
])

export type Principal = z.infer<typeof PrincipalSchema>
