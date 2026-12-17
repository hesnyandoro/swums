import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { IdbOutboxStore, closeReaderDatabase, deleteReaderDatabase } from '../../src/read/outbox-db'
import {
  canEditOrDelete,
  createClientReadingId,
  deleteQueued,
  editQueued,
  endOfDayClear,
  memoryOutboxStore,
  newQueuedReading,
  recoverStuckSync,
  requeueRejected,
  unsentCount,
  type OutboxReading,
  type ReadingDraft,
} from '../../src/read/outbox'

const ID = '58000000-0000-4000-8000-000000000001'
const NOW = '2026-12-18T00:03:00+03:00'

function draft(overrides: Partial<ReadingDraft> = {}): ReadingDraft {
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
    gps: null,
    devicePreviousValue: '1225.000',
    photo: null,
    ...overrides,
  }
}

function queued(overrides: Partial<OutboxReading> = {}): OutboxReading {
  return { ...newQueuedReading(draft(), ID, NOW), ...overrides }
}

describe('outbox state machine', () => {
  it('allows edit and delete only while QUEUED', async () => {
    expect(canEditOrDelete('QUEUED')).toBe(true)
    expect(canEditOrDelete('SYNCING')).toBe(false)
    expect(canEditOrDelete('SYNCED')).toBe(false)
    expect(canEditOrDelete('REJECTED')).toBe(false)
    expect(canEditOrDelete('CONFLICT')).toBe(false)

    const store = memoryOutboxStore({ readings: [queued({ state: 'SYNCED' })] })
    const before = await store.listReadings()
    expect(await editQueued(store, ID, draft({ readingValue: '9' }), NOW)).toBe('denied')
    expect(await deleteQueued(store, ID)).toBe('denied')
    expect(await store.listReadings()).toEqual(before)

    const rejected = memoryOutboxStore({ readings: [queued({ state: 'REJECTED', errorCode: 'VALIDATION_FAILED' })] })
    expect(await editQueued(rejected, ID, draft(), NOW)).toBe('denied')
    expect(await requeueRejected(rejected, ID, NOW)).toBe('ok')
    expect(await editQueued(rejected, ID, draft({ readingValue: '1234.500' }), NOW)).toBe('ok')
    const edited = await rejected.getReading(ID)
    expect(edited?.state).toBe('QUEUED')
    expect(edited?.clientReadingId).toBe(ID)
    expect(edited?.readingValue).toBe('1234.500')
    expect(edited?.errorCode).toBeNull()
  })

  it('counts unsent readings and treats a zero count as a clear end of day', () => {
    const readings = [queued(), queued({ clientReadingId: '58000000-0000-4000-8000-000000000002', state: 'SYNCED' }), queued({ clientReadingId: '58000000-0000-4000-8000-000000000003', state: 'CONFLICT' })]
    expect(unsentCount(readings)).toBe(1)
    expect(endOfDayClear(readings)).toBe(false)
    expect(endOfDayClear(readings.filter((reading) => reading.state !== 'QUEUED'))).toBe(true)
  })

  it('returns a crashed SYNCING reading to QUEUED', async () => {
    const store = memoryOutboxStore({ readings: [queued({ state: 'SYNCING' })] })
    await recoverStuckSync(store)
    expect((await store.getReading(ID))?.state).toBe('QUEUED')
  })

  it('keeps one UUID v4 as the client reading id', () => {
    expect(createClientReadingId(() => ID)).toBe(ID)
    expect(() => createClientReadingId(() => 'not-a-uuid')).toThrow(/UUID v4/)
  })
})

describe('IndexedDB outbox', () => {
  const names: string[] = []

  afterEach(async () => {
    await Promise.all(names.splice(0).map((name) => deleteReaderDatabase(name)))
  })

  it('keeps a reading after the database connection is closed', async () => {
    const name = `swums-reader-test-${crypto.randomUUID()}`
    names.push(name)
    const first = new IdbOutboxStore(name)
    await first.putReading(queued({ photo: new Blob(['meter'], { type: 'image/jpeg' }) }))
    await first.putRoute({
      id: 'current',
      round_date: '2026-12-18',
      generated_at: NOW,
      stops: [],
    })
    await closeReaderDatabase(name)

    const second = new IdbOutboxStore(name)
    const stored = await second.getReading(ID)
    expect(stored?.readingValue).toBe('1234.567')
    expect(stored?.state).toBe('QUEUED')
    expect(stored?.photo).toBeInstanceOf(Blob)
    expect((await second.getRoute())?.round_date).toBe('2026-12-18')
  })
})
