import { createRoute, z } from '@hono/zod-openapi'
import { json, security } from '../responses'

export const HealthResponseSchema = z
  .object({
    status: z.literal('ok'),
  })
  .openapi('HealthResponse')

export type HealthResponse = z.infer<typeof HealthResponseSchema>

export const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  operationId: 'getHealth',
  tags: ['health'],
  'x-swums-owner': 'B1.01',
  security: security.none,
  responses: {
    200: json(HealthResponseSchema, 'Worker is up. This route does not touch Postgres.', { status: 'ok' }),
  },
})

export const healthRoutes = [healthRoute] as const
