import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { GeoPoint } from './gps'

/** Client outbox states, spec §8.1. Labels live in the shared UI catalog. */
export const OUTBOX_STATES = ['QUEUED', 'SYNCING', 'SYNCED', 'REJECTED', 'CONFLICT'] as const
export type OutboxState = (typeof OUTBOX_STATES)[number]

export type FieldException = 'NONE' | 'NO_ACCESS' | 'METER_FAULTY'

export interface OutboxReading {
  clientReadingId: string
  meterId: string
  accountNumber: string
  serialNumber: string
  propertyAddress: string
  dialDigits: number
  readingValue: string | null
  exceptionCode: FieldException
  readingDate: string
  capturedAtDevice: string
  gps: GeoPoint | null
  devicePreviousValue: string | null
  photo: Blob | null
  state: OutboxState
  errorCode: string | null
  createdAt: string
  updatedAt: string
}

export interface RouteStop {
  meter_id: string
  serial_number: string
  dial_digits: number
  account_number: string
  property_address: string
  geo: GeoPoint | null
  previous_reading: { value: string; reading_date: string } | null
  last_photo_ref: string | null
}

export interface StoredRoute {
  id: 'current'
  round_date: string
  generated_at: string
  stops: RouteStop[]
}

export interface OutboxStore {
  listReadings(): Promise<OutboxReading[]>
  getReading(id: string): Promise<OutboxReading | undefined>
  putReading(reading: OutboxReading): Promise<void>
  deleteReading(id: string): Promise<void>
  getRoute(): Promise<StoredRoute | undefined>
  putRoute(route: StoredRoute): Promise<void>
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** One id per capture. Retries reuse it as Idempotency-Key. A re-read is a new id. */
export function createClientReadingId(randomUUID: () => string = () => crypto.randomUUID()): string {
  const id = randomUUID()
  if (!UUID_V4.test(id)) throw new Error('client_reading_id must be a UUID v4')
  return id
}

/** Edit and delete exist only while the reading is still QUEUED. */
export function canEditOrDelete(state: OutboxState): boolean {
  return state === 'QUEUED'
}

/** Not accepted by the server yet. CONFLICT was sent to the office. */
export function isUnsent(state: OutboxState): boolean {
  return state === 'QUEUED' || state === 'SYNCING' || state === 'REJECTED'
}

export function unsentCount(readings: readonly Pick<OutboxReading, 'state'>[]): number {
  return readings.filter((reading) => isUnsent(reading.state)).length
}

export function endOfDayClear(readings: readonly Pick<OutboxReading, 'state'>[]): boolean {
  return unsentCount(readings) === 0
}

export interface ReadingDraft {
  meterId: string
  accountNumber: string
  serialNumber: string
  propertyAddress: string
  dialDigits: number
  readingValue: string | null
  exceptionCode: FieldException
  readingDate: string
  capturedAtDevice: string
  gps: GeoPoint | null
  devicePreviousValue: string | null
  photo: Blob | null
}

export function newQueuedReading(draft: ReadingDraft, clientReadingId: string, now: string): OutboxReading {
  return {
    ...draft,
    clientReadingId,
    state: 'QUEUED',
    errorCode: null,
    createdAt: now,
    updatedAt: now,
  }
}

export type MutationResult = 'ok' | 'denied' | 'missing'

/**
 * Replace the payload of a QUEUED reading. The client_reading_id stays so the
 * next sync retries the same Idempotency-Key.
 */
export async function editQueued(
  store: OutboxStore,
  id: string,
  draft: ReadingDraft,
  now: string,
): Promise<MutationResult> {
  const current = await store.getReading(id)
  if (!current) return 'missing'
  if (!canEditOrDelete(current.state)) return 'denied'
  await store.putReading({
    ...current,
    ...draft,
    clientReadingId: current.clientReadingId,
    meterId: current.meterId,
    state: 'QUEUED',
    errorCode: null,
    createdAt: current.createdAt,
    updatedAt: now,
  })
  return 'ok'
}

export async function deleteQueued(store: OutboxStore, id: string): Promise<MutationResult> {
  const current = await store.getReading(id)
  if (!current) return 'missing'
  if (!canEditOrDelete(current.state)) return 'denied'
  await store.deleteReading(id)
  return 'ok'
}

/** A rejected payload can return to QUEUED so the reader can correct it, same id. */
export async function requeueRejected(store: OutboxStore, id: string, now: string): Promise<MutationResult> {
  const current = await store.getReading(id)
  if (!current) return 'missing'
  if (current.state !== 'REJECTED') return 'denied'
  await store.putReading({ ...current, state: 'QUEUED', errorCode: null, updatedAt: now })
  return 'ok'
}

/** A crash mid-send must not leave a reading stuck in SYNCING. */
export async function recoverStuckSync(store: OutboxStore): Promise<void> {
  const readings = await store.listReadings()
  for (const reading of readings) {
    if (reading.state === 'SYNCING') {
      await store.putReading({ ...reading, state: 'QUEUED' })
    }
  }
}

export function memoryOutboxStore(seed?: { readings?: OutboxReading[]; route?: StoredRoute }): OutboxStore {
  const readings = new Map<string, OutboxReading>((seed?.readings ?? []).map((reading) => [reading.clientReadingId, reading]))
  let route = seed?.route
  return {
    async listReadings() {
      return [...readings.values()]
    },
    async getReading(id) {
      return readings.get(id)
    },
    async putReading(reading) {
      readings.set(reading.clientReadingId, reading)
    },
    async deleteReading(id) {
      readings.delete(id)
    },
    async getRoute() {
      return route
    },
    async putRoute(next) {
      route = next
    },
  }
}

interface ReaderDB extends DBSchema {
  readings: {
    key: string
    value: OutboxReading
  }
  route: {
    key: string
    value: StoredRoute
  }
}

const databases = new Map<string, Promise<IDBPDatabase<ReaderDB>>>()

export function readerDatabase(name: string): Promise<IDBPDatabase<ReaderDB>> {
  const existing = databases.get(name)
  if (existing) return existing
  const opening = openDB<ReaderDB>(name, 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('readings')) {
        db.createObjectStore('readings', { keyPath: 'clientReadingId' })
      }
      if (!db.objectStoreNames.contains('route')) {
        db.createObjectStore('route', { keyPath: 'id' })
      }
    },
  })
  databases.set(name, opening)
  return opening
}

export class IdbOutboxStore implements OutboxStore {
  constructor(private readonly name: string) {}

  private db(): Promise<IDBPDatabase<ReaderDB>> {
    return readerDatabase(this.name)
  }

  async listReadings(): Promise<OutboxReading[]> {
    return (await this.db()).getAll('readings')
  }

  async getReading(id: string): Promise<OutboxReading | undefined> {
    return (await this.db()).get('readings', id)
  }

  async putReading(reading: OutboxReading): Promise<void> {
    await (await this.db()).put('readings', reading)
  }

  async deleteReading(id: string): Promise<void> {
    await (await this.db()).delete('readings', id)
  }

  async getRoute(): Promise<StoredRoute | undefined> {
    return (await this.db()).get('route', 'current')
  }

  async putRoute(route: StoredRoute): Promise<void> {
    await (await this.db()).put('route', route)
  }
}

export async function closeReaderDatabase(name: string): Promise<void> {
  const pending = databases.get(name)
  if (!pending) return
  const db = await pending
  db.close()
  databases.delete(name)
}

export async function deleteReaderDatabase(name: string): Promise<void> {
  await closeReaderDatabase(name)
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error ?? new Error('deleteDatabase failed'))
    request.onblocked = () => resolve()
  })
}
