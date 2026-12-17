import { describe, expect, it } from 'vitest'
import { memoryOutboxStore, newQueuedReading, type OutboxReading, type ReadingDraft } from '../../src/read/outbox'
import { syncOutbox, type SyncResponse, type SyncTransport } from '../../src/read/sync'

const ID = '58000000-0000-4000-8000-000000000001'
const NOW = '2026-12-18T00:03:00+03:00'
const BASE = 'http://127.0.0.1:8787'

function draft(): ReadingDraft {
  return {
    meterId: '40000000-0000-4000-8000-000000000001',
    accountNumber: 'H12',
    serialNumber: 'M-100',
    propertyAddress: '12 Ridge Road',
    dialDigits: 5,
    readingValue: '1234.567',
    exceptionCode: 'NONE',
    readingDate: '2026-12-18',
    capturedAtDevice: NOW,
    gps: { lat: -1.32, lng: 36.92, accuracy_m: 8 },
    devicePreviousValue: '1225.000',
    photo: null,
  }
}

function queued(): OutboxReading {
  return newQueuedReading(draft(), ID, NOW)
}

function response(status: number, body: string, contentType: string, extras: Partial<SyncResponse> = {}): SyncResponse {
  return {
    status,
    redirected: false,
    type: 'basic',
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? contentType : null) },
    text: async () => body,
    ...extras,
  }
}

describe('reading sync', () => {
  it('sends the same Idempotency-Key and client_reading_id on every retry', async () => {
    const store = memoryOutboxStore({ readings: [queued()] })
    const seen: { key: string | undefined; clientReadingId: string }[] = []
    let attempt = 0
    const transport: SyncTransport = async (_url, request) => {
      const body = JSON.parse(String(request.body)) as { client_reading_id: string }
      seen.push({ key: request.headers['Idempotency-Key'], clientReadingId: body.client_reading_id })
      attempt += 1
      if (attempt === 1) return response(503, '', 'application/json')
      return response(201, JSON.stringify({ id: '50000000-0000-4000-8000-000000000099' }), 'application/json')
    }

    const first = await syncOutbox(store, transport, BASE)
    expect(first.remaining).toBe(1)
    expect((await store.getReading(ID))?.state).toBe('QUEUED')

    const second = await syncOutbox(store, transport, BASE)
    expect(second.synced).toBe(1)
    expect(seen).toEqual([
      { key: ID, clientReadingId: ID },
      { key: ID, clientReadingId: ID },
    ])
    expect((await store.getReading(ID))?.state).toBe('SYNCED')
  })

  it('restores the outbox exactly when the API answers with HTML or a redirect', async () => {
    const reading = queued()
    const store = memoryOutboxStore({ readings: [reading] })
    const before = await store.listReadings()
    const transport: SyncTransport = async () =>
      response(200, '<!doctype html><title>Sign in</title>', 'text/html; charset=utf-8')

    const report = await syncOutbox(store, transport, BASE)
    expect(report.sessionExpired).toBe(true)
    expect(report.synced).toBe(0)
    expect(await store.listReadings()).toEqual(before)

    const redirected = memoryOutboxStore({ readings: [queued()] })
    const snapshot = await redirected.listReadings()
    const opaque: SyncTransport = async () =>
      response(0, '', 'text/plain', {
        redirected: true,
        type: 'opaqueredirect',
        text: async () => {
          throw new Error('opaque body')
        },
      })
    const again = await syncOutbox(redirected, opaque, BASE)
    expect(again.sessionExpired).toBe(true)
    expect(await redirected.listReadings()).toEqual(snapshot)
  })

  it('keeps a locked period as CONFLICT and a validation failure as REJECTED', async () => {
    const locked = memoryOutboxStore({ readings: [queued()] })
    await syncOutbox(
      locked,
      async () => response(409, JSON.stringify({ error: { code: 'PERIOD_LOCKED' } }), 'application/json'),
      BASE,
    )
    expect((await locked.getReading(ID))?.state).toBe('CONFLICT')
    expect((await locked.getReading(ID))?.errorCode).toBe('PERIOD_LOCKED')

    const invalid = memoryOutboxStore({ readings: [queued()] })
    await syncOutbox(
      invalid,
      async () => response(400, JSON.stringify({ error: { code: 'VALIDATION_FAILED' } }), 'application/json'),
      BASE,
    )
    const rejected = await invalid.getReading(ID)
    expect(rejected?.state).toBe('REJECTED')
    expect(rejected?.errorCode).toBe('VALIDATION_FAILED')
    expect(rejected?.readingValue).toBe('1234.567')
  })
})
