import { createRoute, z } from '@hono/zod-openapi'

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
})

export type HealthResponse = z.infer<typeof HealthResponseSchema>

export const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  tags: ['health'],
  responses: {
    200: {
      description: 'Worker is up. This route does not touch Postgres.',
      content: {
        'application/json': {
          schema: HealthResponseSchema,
        },
      },
    },
  },
})
