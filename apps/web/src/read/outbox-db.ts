import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { OutboxReading, OutboxStore, StoredRoute } from './outbox'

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
