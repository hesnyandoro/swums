import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { createHcSyncTransport } from '../../src/read/live'
import { closeReaderDatabase, deleteReaderDatabase, IdbOutboxStore } from '../../src/read/outbox-db'
import { memoryOutboxStore, newQueuedReading, type ReadingDraft } from '../../src/read/outbox'
import { cacheReaderRoute, syncOutbox } from '../../src/read/sync'

const BASE = 'http://127.0.0.1:8787'
const METER = '40000000-0000-4000-8000-000000000001'
const ID = '58000000-0000-4000-8000-000000000001'
const SERVER = '50000000-0000-4000-8000-000000000099'
const NOW = '2026-12-25T10:15:00+03:00'

function draft(overrides: Partial<ReadingDraft> = {}): ReadingDraft {
  return {
    meterId: METER,
    accountNumber: 'H12',
    serialNumber: 'M-100',
    propertyAddress: '12 Ridge Road',
    dialDigits: 5,
    readingValue: '1234.567',
    exceptionCode: 'NONE',
    readingDate: '2026-12-25',
    capturedAtDevice: NOW,
    gps: null,
    devicePreviousValue: '1225.000',
    photo: null,
    ...overrides,
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('hc reader transport', () => {
  const names: string[] = []

  afterEach(async () => {
    await Promise.all(names.splice(0).map((name) => deleteReaderDatabase(name)))
  })

  it('sends Idempotency-Key through hc and keeps the route in IndexedDB', async () => {
    const calls: { method: string; path: string; key: string | null; body: string }[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      const body = request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text()
      calls.push({ method: request.method, path: url.pathname, key: request.headers.get('idempotency-key'), body })
      if (url.pathname === '/read/api/me') return json({ kind: 'staff', email: 'reader@example.com', role: 'READER' })
      if (url.pathname === '/read/api/route') {
        return json({
          round_date: '2026-12-25',
          generated_at: '2026-12-17T07:00:00+03:00',
          stops: [
            {
              meter_id: METER,
              serial_number: 'M-100',
              dial_digits: 5,
              account_number: 'H12',
              property_address: '12 Ridge Road',
              geo: null,
              previous_reading: { value: '1225.000', reading_date: '2026-11-25' },
              last_photo_ref: null,
            },
          ],
        })
      }
      if (url.pathname === `/read/api/readings/${SERVER}/photo-upload`) {
        return json(
          {
            upload_url: 'https://uploads.example.com/photos/x.jpg?signature=example',
            photo_ref: 'photos/x.jpg',
            expires_at: '2026-12-25T18:00:00+03:00',
            max_bytes: 512_000,
          },
          201,
        )
      }
      return json({ id: SERVER, exception_code: 'NONE', reading_value: '1234.567' }, 201)
    }

    const name = `swums-reader-live-${crypto.randomUUID()}`
    names.push(name)
    const store = new IdbOutboxStore(name)
    const transport = createHcSyncTransport({ baseUrl: BASE, fetch: fetchImpl })
    const cached = await cacheReaderRoute(store, transport, BASE)
    expect(cached.kind).toBe('cached')
    if (cached.kind !== 'cached') return
    expect(cached.route.stops[0]?.meter_id).toBe(METER)
    expect(cached.route.stops[0]?.dial_digits).toBe(5)

    const photo = new Blob([Uint8Array.from([1, 2, 3])], { type: 'image/jpeg' })
    await store.putReading(newQueuedReading(draft({ photo }), ID, NOW))
    const report = await syncOutbox(store, transport, BASE)
    expect(report.synced).toBe(1)
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([])

    const submit = calls.find((call) => call.method === 'POST' && call.path === '/read/api/readings')
    expect(submit?.key).toBe(ID)
    expect(JSON.parse(submit?.body ?? '{}')).toMatchObject({
      client_reading_id: ID,
      reading_value: '1234.567',
      has_photo: true,
    })
    expect(calls.some((call) => call.path === `/read/api/readings/${SERVER}/photo-upload`)).toBe(true)

    await closeReaderDatabase(name)
    const reopened = new IdbOutboxStore(name)
    expect((await reopened.getRoute())?.stops[0]?.account_number).toBe('H12')
    expect((await reopened.getReading(ID))?.state).toBe('SYNCED')
    expect((await reopened.getReading(ID))?.readingValue).toBe('1234.567')
  })

  it('leaves the outbox queued when hc receives 401', async () => {
    const store = memoryOutboxStore({ readings: [newQueuedReading(draft(), ID, NOW)] })
    const before = await store.listReadings()
    const transport = createHcSyncTransport({
      baseUrl: BASE,
      fetch: async () => json({ error: { code: 'UNAUTHENTICATED', message: 'Missing Cloudflare Access token' } }, 401),
    })
    const report = await syncOutbox(store, transport, BASE)
    expect(report.sessionExpired).toBe(true)
    expect(report.synced).toBe(0)
    expect(await store.listReadings()).toEqual(before)
  })
})
