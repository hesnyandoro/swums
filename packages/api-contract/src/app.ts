import { OpenAPIHono } from '@hono/zod-openapi'
import { healthRoute } from './health'

export const openApiInfo = {
  openapi: '3.1.0' as const,
  info: {
    title: 'SWUMS API',
    version: '0.0.0',
    description:
      'Phase 1 skeleton. B1.02 adds the route groups. Generated from the zod routes; do not edit openapi.json by hand.',
  },
}

export function createContractApp() {
  return new OpenAPIHono().openapi(healthRoute, (c) => c.json({ status: 'ok' as const }, 200))
}

export type ContractApp = ReturnType<typeof createContractApp>

export function renderOpenApiDocument(): string {
  const document = createContractApp().getOpenAPI31Document(openApiInfo)
  return `${JSON.stringify(document, null, 2)}\n`
}
