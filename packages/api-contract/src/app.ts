import { OpenAPIHono, type Hook, type RouteConfig, type RouteHandler } from '@hono/zod-openapi'
import type { Handler } from 'hono'
import { errorEnvelope } from './errors'
import { healthRoute } from './routes/health'
import { contractRoutes, type ContractRoutes, type FrontendRoutes } from './routes'

export const openApiInfo = {
  openapi: '3.1.0' as const,
  info: {
    title: 'SWUMS API',
    version: '0.1.0',
    description:
      'Contract v0 (B1.02). Generated from the zod routes in packages/api-contract; do not edit openapi.json by hand. ' +
      'Money is always a string. Routes whose work item has not landed answer 501 NOT_IMPLEMENTED; ' +
      'x-swums-owner names the item that implements each route.',
  },
  tags: [
    { name: 'health', description: 'Liveness. Never touches Postgres.' },
    { name: 'reader', description: '/read/api/*: field reader, behind Cloudflare Access (spec §8.1, §9.1).' },
    { name: 'portal', description: '/portal/*: residents, Supabase access token only (spec §2.1, §9.1).' },
    { name: 'admin', description: '/admin/*: staff, Cloudflare Access only (spec §2.2, §9.1).' },
    { name: 'signed-link', description: '/s/*: signed bill link, no account needed, valid 30 days (spec §9.1).' },
    { name: 'hooks', description: '/hooks/*: Supabase Auth hooks. Not in the frontend client (spec §9.1).' },
    { name: 'callbacks', description: '/cb/*: Daraja and delivery reports. Not in the frontend client (spec §5.3, §5.5).' },
  ],
}

/** A route in the contract. `x-swums-owner` is the build-plan item that implements it. */
export type ContractRoute = RouteConfig & { operationId: string; 'x-swums-owner': string }

export interface RouteImplementation {
  route: ContractRoute
  handler: Handler
}

/** Pair a contract route with its typed handler. Implementation items pass these to createContractApp. */
export function implement<R extends ContractRoute>(route: R, handler: RouteHandler<R>): RouteImplementation {
  return { route, handler: handler as unknown as Handler }
}

export const healthImplementation = implement(healthRoute, (c) => c.json({ status: 'ok' as const }, 200))

type RouteInputs<T extends readonly RouteConfig[]> = { readonly [K in keyof T]: { route: T[K]; handler: Handler } }

/** Used only to name the `hc` app schema; never called at runtime. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- ReturnType source for FrontendApp / ContractApp
function openapiRoutesApp<const T extends readonly RouteConfig[]>(inputs: RouteInputs<T>) {
  return new OpenAPIHono().openapiRoutes(inputs)
}

/** Typed app schema for `hc`. Stubs still answer 501 at runtime. */
export type AppForRoutes<T extends readonly RouteConfig[]> = ReturnType<typeof openapiRoutesApp<T>>

/** Everything except /hooks/* and /cb/*: the shape the web app's client sees. */
export type FrontendApp = ReturnType<typeof openapiRoutesApp<FrontendRoutes>>
export type ContractApp = ReturnType<typeof openapiRoutesApp<ContractRoutes>>

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const validationHook: Hook<unknown, any, string, unknown> = (result, c) => {
  if (result.success) return
  const details = result.error.issues.map((issue) => ({
    path: [result.target, ...issue.path.map(String)].join('.'),
    message: issue.message,
  }))
  return c.json(errorEnvelope('VALIDATION_FAILED', 'Request failed validation', details), 400)
}

function honoPath(path: string): string {
  return path.replace(/\{([^}]+)\}/g, ':$1')
}

function notImplementedHandler(route: ContractRoute): Handler {
  const message = `${route.operationId} is in the contract but not implemented yet (owner ${route['x-swums-owner']})`
  return (c) => c.json(errorEnvelope('NOT_IMPLEMENTED', message), 501)
}

export interface RouteSummary {
  operationId: string
  method: string
  path: string
  owner: string
}

function summarize(route: ContractRoute): RouteSummary {
  return {
    operationId: route.operationId,
    method: route.method.toUpperCase(),
    path: route.path,
    owner: route['x-swums-owner'],
  }
}

function implementationMap(implementations: readonly RouteImplementation[]) {
  const known = new Set(contractRoutes.map((route) => route.operationId))
  const map = new Map<string, RouteImplementation>()
  for (const implementation of [healthImplementation, ...implementations]) {
    const id = implementation.route.operationId
    if (!known.has(id)) {
      throw new Error(`${id} is not in the contract. Add the route to packages/api-contract first.`)
    }
    map.set(id, implementation)
  }
  return map
}

/**
 * Every contract route, in contract order. Implemented routes validate their
 * input with zod; the rest answer 501 before any validation, so the stub is
 * always what a caller sees until the owning item lands.
 */
export function createContractApp(implementations: readonly RouteImplementation[] = []): ContractApp {
  const implemented = implementationMap(implementations)
  const app = new OpenAPIHono({ defaultHook: validationHook })

  app.openAPIRegistry.registerComponent('securitySchemes', 'cfAccess', {
    type: 'apiKey',
    in: 'header',
    name: 'Cf-Access-Jwt-Assertion',
    description: 'Cloudflare Access JWT. Staff and reader routes only; verified against the team keys, AUD, issuer and expiry.',
  })
  app.openAPIRegistry.registerComponent('securitySchemes', 'supabaseBearer', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description: 'Supabase access token (aud authenticated). /portal/* only; customer_id comes from CustomerIdentity, never the token.',
  })
  app.openAPIRegistry.registerComponent('securitySchemes', 'standardWebhooks', {
    type: 'apiKey',
    in: 'header',
    name: 'webhook-signature',
    description: 'Standard Webhooks signature (with webhook-id and webhook-timestamp) from Supabase Auth hooks.',
  })

  for (const route of contractRoutes) {
    const implementation = implemented.get(route.operationId)
    if (implementation) {
      app.openapi(implementation.route, implementation.handler as never)
    } else {
      app.openAPIRegistry.registerPath(route)
      app.on(route.method.toUpperCase(), honoPath(route.path), notImplementedHandler(route))
    }
  }

  return app as unknown as ContractApp
}

export function listContractRoutes(): RouteSummary[] {
  return contractRoutes.map(summarize)
}

/** Routes that still answer 501, given the implementations a Worker registers. */
export function listUnimplementedRoutes(implementations: readonly RouteImplementation[] = []): RouteSummary[] {
  const implemented = implementationMap(implementations)
  return contractRoutes.filter((route) => !implemented.has(route.operationId)).map(summarize)
}

export function renderOpenApiDocument(): string {
  const document = (createContractApp() as unknown as OpenAPIHono).getOpenAPI31Document(openApiInfo)
  return `${JSON.stringify(document, null, 2)}\n`
}
