import { http, HttpResponse, type HttpHandler } from 'msw'
import { contractRoutes, frontendRoutes, type FrontendRoutes } from './routes'
import type { ContractRoute } from './app'
import { errorEnvelope } from './errors'

type Media = { schema?: unknown; example?: unknown }
type ResponseDef = {
  description?: string
  content?: Record<string, Media>
}

function successStatus(route: ContractRoute): number | null {
  const statuses = Object.keys(route.responses)
    .map(Number)
    .filter((code) => code >= 200 && code < 300)
    .sort((a, b) => a - b)
  return statuses[0] ?? null
}

function successPayload(route: ContractRoute): { status: number; body: unknown; contentType: string } | null {
  const status = successStatus(route)
  if (status === null) return null
  const response = route.responses[status as keyof typeof route.responses] as ResponseDef | undefined
  const content = response?.content
  if (!content) {
    return { status, body: null, contentType: 'application/json' }
  }
  if (content['application/json']) {
    return { status, body: content['application/json'].example ?? {}, contentType: 'application/json' }
  }
  if (content['text/html']) {
    return {
      status,
      body: content['text/html'].example ?? '<!doctype html><title>ok</title>',
      contentType: 'text/html; charset=utf-8',
    }
  }
  if (content['text/csv']) {
    return { status, body: content['text/csv'].example ?? '', contentType: 'text/csv; charset=utf-8' }
  }
  if (content['application/pdf']) {
    return { status, body: '%PDF-1.4\n% SWUMS example PDF placeholder\n', contentType: 'application/pdf' }
  }
  return { status, body: {}, contentType: 'application/json' }
}

function mswPath(path: string): string {
  return path.replace(/\{([^}]+)\}/g, ':$1')
}

function handlerFor(route: ContractRoute, baseUrl: string): HttpHandler {
  const url = `${baseUrl.replace(/\/$/, '')}${mswPath(route.path)}`
  const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete'
  const payload = successPayload(route)

  return http[method](url, () => {
    if (!payload) {
      return HttpResponse.json(
        errorEnvelope('NOT_IMPLEMENTED', `${route.operationId} has no success example`),
        { status: 501 },
      )
    }
    if (payload.contentType === 'application/json') {
      return HttpResponse.json(payload.body as Record<string, unknown>, { status: payload.status })
    }
    return new HttpResponse(String(payload.body ?? ''), {
      status: payload.status,
      headers: { 'content-type': payload.contentType },
    })
  })
}

/**
 * MSW handlers for every frontend contract route, built from the OpenAPI
 * success examples. /hooks/* and /cb/* are excluded so mocks never pretend to
 * be Daraja or Supabase Auth.
 */
export function createMockHandlers(options?: { baseUrl?: string }): HttpHandler[] {
  const baseUrl = options?.baseUrl ?? '*'
  return (frontendRoutes as readonly ContractRoute[]).map((route) => handlerFor(route, baseUrl))
}

/** All contract routes including hooks/callbacks — for Worker-side tests only. */
export function createAllMockHandlers(options?: { baseUrl?: string }): HttpHandler[] {
  const baseUrl = options?.baseUrl ?? '*'
  return (contractRoutes as readonly ContractRoute[]).map((route) => handlerFor(route, baseUrl))
}

export type MockFrontendRoutes = FrontendRoutes
