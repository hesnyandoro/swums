import type { Reading, ReadingFlag, ReadingException, ReadingSource, ReadingStatus } from '@swums/api-contract'
import type { ReadingRow } from './types'
import { volumeFromDb } from './volume'

function toIsoOffset(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  return date.toISOString().replace(/\.\d{3}Z$/, '+00:00')
}

function toDateOnly(value: Date | string): string {
  if (typeof value === 'string') {
    return value.slice(0, 10)
  }
  return value.toISOString().slice(0, 10)
}

const KNOWN_FLAGS = new Set<ReadingFlag>([
  'CLOCK_SKEW',
  'GPS_DISTANCE',
  'PREVIOUS_MISMATCH',
  'PHOTO_PENDING',
])

export function rowToReading(row: ReadingRow): Reading {
  const flags = (row.flags ?? []).filter((f): f is ReadingFlag => KNOWN_FLAGS.has(f as ReadingFlag))
  return {
    id: row.id,
    meter_id: row.meter_id,
    reading_value: volumeFromDb(row.reading_value),
    reading_date: toDateOnly(row.reading_date),
    round_date: toDateOnly(row.round_date),
    consumption_m3: volumeFromDb(row.consumption_m3),
    status: row.status as ReadingStatus,
    source: row.source as ReadingSource,
    exception_code: row.exception_code as ReadingException,
    flags,
    client_reading_id: row.client_reading_id,
    captured_at_device: row.captured_at_device ? toIsoOffset(row.captured_at_device) : null,
    received_at_server: toIsoOffset(row.received_at_server),
    photo_ref: row.photo_r2_key,
  }
}
