import type { OutboxReading, OutboxStore, RouteStop, StoredRoute } from './outbox'
import { isExpiredSession, type SessionProbe } from './session'

export interface SyncResponse extends SessionProbe {
  text(): Promise<string>
}

export interface SyncRequest {
  method: string
  headers: Record<string, string>
  body?: BodyInit
}

export type SyncTransport = (url: string, request: SyncRequest) => Promise<SyncResponse>

export type ReadingSyncResult =
  | { kind: 'synced' }
  | { kind: 'rejected'; code: string }
  | { kind: 'conflict'; code: string }
  | { kind: 'retry' }
  | { kind: 'session' }

export interface SyncReport {
  sessionExpired: boolean
  synced: number
  rejected: number
  conflict: number
  remaining: number
}

function errorCode(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const error = (data as { error?: { code?: unknown } }).error
  return error && typeof error.code === 'string' ? error.code : null
}

function readingId(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const id = (data as { id?: unknown }).id
  return typeof id === 'string' ? id : null
}

function submitBody(reading: OutboxReading): string {
  return JSON.stringify({
    client_reading_id: reading.clientReadingId,
    meter_id: reading.meterId,
    reading_value: reading.readingValue,
    reading_date: reading.readingDate,
    captured_at_device: reading.capturedAtDevice,
    exception_code: reading.exceptionCode,
    gps: reading.gps,
    device_previous_value: reading.devicePreviousValue,
    has_photo: reading.photo !== null,
  })
}

async function interpret(response: SyncResponse): Promise<{ result: ReadingSyncResult; body: unknown }> {
  if (response.redirected || response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400) || response.status === 401) {
    return { result: { kind: 'session' }, body: null }
  }
  let text: string
  try {
    text = await response.text()
  } catch {
    return { result: { kind: 'retry' }, body: null }
  }
  if (isExpiredSession(response, text)) return { result: { kind: 'session' }, body: null }
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text) as unknown
    } catch {
      data = null
    }
  }
  if (response.status === 200 || response.status === 201) {
    return { result: { kind: 'synced' }, body: data }
  }
  const code = errorCode(data) ?? `HTTP_${response.status}`
  if (response.status === 409 && (code === 'PERIOD_LOCKED' || code === 'DUPLICATE')) {
    return { result: { kind: 'conflict', code }, body: data }
  }
  if (response.status >= 400 && response.status < 500) {
    return { result: { kind: 'rejected', code }, body: data }
  }
  return { result: { kind: 'retry' }, body: data }
}

async function uploadPhoto(
  transport: SyncTransport,
  baseUrl: string,
  reading: OutboxReading,
  serverId: string,
): Promise<ReadingSyncResult> {
  const photo = reading.photo
  if (!photo) return { kind: 'synced' }
  const ticket = await transport(`${baseUrl}/read/api/readings/${serverId}/photo-upload`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ content_type: 'image/jpeg', size_bytes: photo.size }),
  })
  const ticketResult = await interpret(ticket)
  if (ticketResult.result.kind !== 'synced') return ticketResult.result
  const uploadUrl = (ticketResult.body as { upload_url?: unknown } | null)?.upload_url
  if (typeof uploadUrl !== 'string') return { kind: 'rejected', code: 'PHOTO_UPLOAD' }
  const put = await transport(uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': 'image/jpeg' },
    body: photo,
  })
  const putResult = await interpret(put)
  if (putResult.result.kind === 'synced') return { kind: 'synced' }
  return putResult.result
}

/**
 * Send every QUEUED reading. The Idempotency-Key is the client_reading_id and
 * is reused on every retry. An HTML or redirect response restores the outbox
 * record exactly and stops the batch.
 */
export async function syncOutbox(store: OutboxStore, transport: SyncTransport, baseUrl: string): Promise<SyncReport> {
  const report: SyncReport = { sessionExpired: false, synced: 0, rejected: 0, conflict: 0, remaining: 0 }
  const queued = (await store.listReadings()).filter((reading) => reading.state === 'QUEUED')

  for (const reading of queued) {
    const snapshot = await store.getReading(reading.clientReadingId)
    if (!snapshot || snapshot.state !== 'QUEUED') continue
    await store.putReading({ ...snapshot, state: 'SYNCING' })
    let outcome: ReadingSyncResult
    try {
      const response = await transport(`${baseUrl}/read/api/readings`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'Idempotency-Key': snapshot.clientReadingId,
        },
        body: submitBody(snapshot),
      })
      const interpreted = await interpret(response)
      outcome = interpreted.result
      if (outcome.kind === 'synced' && snapshot.photo) {
        const serverId = readingId(interpreted.body)
        outcome = serverId ? await uploadPhoto(transport, baseUrl, snapshot, serverId) : { kind: 'rejected', code: 'PHOTO_UPLOAD' }
      }
    } catch {
      outcome = { kind: 'retry' }
    }

    if (outcome.kind === 'session') {
      await store.putReading(snapshot)
      report.sessionExpired = true
      break
    }
    if (outcome.kind === 'retry') {
      await store.putReading(snapshot)
      break
    }
    if (outcome.kind === 'rejected') {
      await store.putReading({
        ...snapshot,
        state: 'REJECTED',
        errorCode: outcome.code,
        updatedAt: snapshot.updatedAt,
      })
      report.rejected += 1
      continue
    }
    if (outcome.kind === 'conflict') {
      await store.putReading({
        ...snapshot,
        state: 'CONFLICT',
        errorCode: outcome.code,
        updatedAt: snapshot.updatedAt,
      })
      report.conflict += 1
      continue
    }
    await store.putReading({ ...snapshot, state: 'SYNCED', errorCode: null, updatedAt: snapshot.updatedAt })
    report.synced += 1
  }

  report.remaining = (await store.listReadings()).filter((reading) => reading.state === 'QUEUED' || reading.state === 'SYNCING').length
  return report
}

function isStop(value: unknown): value is RouteStop {
  if (!value || typeof value !== 'object') return false
  const stop = value as Partial<RouteStop>
  return (
    typeof stop.meter_id === 'string' &&
    typeof stop.account_number === 'string' &&
    typeof stop.serial_number === 'string' &&
    typeof stop.dial_digits === 'number'
  )
}

/** The route payload has no local id. Stored copies use id "current". */
export function toStoredRoute(value: unknown): StoredRoute | null {
  if (!value || typeof value !== 'object') return null
  const route = value as { round_date?: unknown; generated_at?: unknown; stops?: unknown }
  if (typeof route.round_date !== 'string' || typeof route.generated_at !== 'string' || !Array.isArray(route.stops)) {
    return null
  }
  const stops = route.stops.filter(isStop)
  return { id: 'current', round_date: route.round_date, generated_at: route.generated_at, stops }
}

export async function fetchReaderJson(
  transport: SyncTransport,
  url: string,
): Promise<{ kind: 'ok'; body: unknown } | { kind: 'session' } | { kind: 'offline' }> {
  try {
    const response = await transport(url, { method: 'GET', headers: { accept: 'application/json' } })
    const text = await response.text()
    if (isExpiredSession(response, text)) return { kind: 'session' }
    if (response.status < 200 || response.status >= 300) return { kind: 'offline' }
    if (!text) return { kind: 'ok', body: null }
    try {
      return { kind: 'ok', body: JSON.parse(text) as unknown }
    } catch {
      return { kind: 'offline' }
    }
  } catch {
    return { kind: 'offline' }
  }
}
