import { createApiClient, type ApiClient } from '@swums/api-contract/client'
import type { SyncRequest, SyncResponse, SyncTransport } from './sync'

type FieldException = 'NONE' | 'NO_ACCESS' | 'METER_FAULTY'

interface SubmitReadingJson {
  client_reading_id: string
  meter_id: string
  reading_value: string | null
  reading_date: string
  captured_at_device: string
  exception_code: FieldException
  gps: { lat: number; lng: number; accuracy_m?: number } | null
  device_previous_value: string | null
  has_photo: boolean
}

interface SyncResponseSource {
  status: number
  redirected: boolean
  type: string
  headers: { get(name: string): string | null }
  text(): Promise<string>
}

function toSyncResponse(response: SyncResponseSource): SyncResponse {
  return {
    status: response.status,
    redirected: response.redirected,
    type: response.type,
    headers: response.headers,
    text: () => response.text(),
  }
}

/** Access cookies travel with the call. Redirects stay visible so an expired session is not followed. */
function browserFetch(fetchImpl: typeof fetch): typeof fetch {
  return (input, init) => {
    const previous = init as { credentials?: 'include' | 'omit' | 'same-origin' } | undefined
    // Workers RequestInit has no credentials field. The browser fetch still receives it.
    const withSession = {
      ...init,
      credentials: previous?.credentials ?? 'include',
      redirect: 'manual' as const,
    }
    return fetchImpl(input, withSession as unknown as RequestInit)
  }
}

function isSubmitReadingJson(value: unknown): value is SubmitReadingJson {
  if (!value || typeof value !== 'object') return false
  const body = value as Partial<SubmitReadingJson>
  return (
    typeof body.client_reading_id === 'string' &&
    typeof body.meter_id === 'string' &&
    (body.reading_value === null || typeof body.reading_value === 'string') &&
    typeof body.reading_date === 'string' &&
    typeof body.captured_at_device === 'string' &&
    (body.exception_code === 'NONE' || body.exception_code === 'NO_ACCESS' || body.exception_code === 'METER_FAULTY') &&
    typeof body.has_photo === 'boolean'
  )
}

function idempotencyKey(headers: Record<string, string>): string | null {
  return headers['Idempotency-Key'] ?? headers['idempotency-key'] ?? null
}

/**
 * Talks to /read/api/* through the typed Hono client.
 * A presigned photo PUT is not an API route, so that hop uses fetch.
 * Live API is the default; MSW only intercepts fetch when VITE_USE_MOCKS=true in dev.
 */
export function createHcSyncTransport(options: {
  baseUrl: string
  fetch?: typeof fetch
  headers?: Record<string, string>
}): SyncTransport {
  const fetchImpl = browserFetch(options.fetch ?? globalThis.fetch.bind(globalThis))
  const client = createApiClient(options.baseUrl, {
    fetch: fetchImpl,
    headers: options.headers,
  })

  return async (url, request) => toSyncResponse(await dispatch(client, fetchImpl, url, request))
}

async function dispatch(
  client: ApiClient,
  fetchImpl: typeof fetch,
  url: string,
  request: SyncRequest,
): Promise<SyncResponseSource> {
  const pathname = new URL(url).pathname
  if (request.method === 'GET' && pathname === '/read/api/me') {
    return client.read.api.me.$get()
  }
  if (request.method === 'GET' && pathname === '/read/api/route') {
    return client.read.api.route.$get()
  }
  if (request.method === 'POST' && pathname === '/read/api/readings') {
    const parsed: unknown = typeof request.body === 'string' ? JSON.parse(request.body) : null
    if (!isSubmitReadingJson(parsed)) throw new Error('reading body is not a submit payload')
    const key = idempotencyKey(request.headers)
    if (!key) throw new Error('Idempotency-Key is required')
    return client.read.api.readings.$post({
      json: parsed,
      header: { 'idempotency-key': key },
    })
  }
  const photo = /^\/read\/api\/readings\/([^/]+)\/photo-upload$/.exec(pathname)
  if (request.method === 'POST' && photo?.[1]) {
    const parsed: unknown = typeof request.body === 'string' ? JSON.parse(request.body) : null
    const ticket = parsed as { content_type?: unknown; size_bytes?: unknown } | null
    const contentType = ticket?.content_type === 'image/webp' ? 'image/webp' : 'image/jpeg'
    const sizeBytes = typeof ticket?.size_bytes === 'number' ? ticket.size_bytes : 0
    return client.read.api.readings[':readingId']['photo-upload'].$post({
      param: { readingId: photo[1] },
      json: { content_type: contentType, size_bytes: sizeBytes },
    })
  }
  if (request.method === 'PUT') {
    return fetchImpl(url, {
      method: 'PUT',
      headers: request.headers,
      body: request.body,
      redirect: 'manual',
    })
  }
  throw new Error(`No reader route for ${request.method} ${pathname}`)
}
