import type {
  Reading,
  ReadingException,
  ReadingFlag,
  ReadingSource,
  ReadingStatus,
  ReaderRoute,
} from '@swums/api-contract'
import type { SqlClient } from '../ledger/types'

export type { SqlClient }

export type ReadingRow = {
  id: string
  meter_id: string
  reading_value: string | null
  reading_date: string
  round_date: string
  consumption_m3: string | null
  status: ReadingStatus
  source: ReadingSource
  exception_code: ReadingException
  flags: string[] | null
  client_reading_id: string | null
  captured_at_device: Date | string | null
  received_at_server: Date | string
  photo_r2_key: string | null
  gps_latitude: string | null
  gps_longitude: string | null
}

export type MeterContext = {
  meterId: string
  dialDigits: number
  serialNumber: string
  propertyId: string | null
  propertyLat: number | null
  propertyLng: number | null
  accountId: string | null
  accountNumber: string | null
  accountStatus: string | null
}

export type SubmitReadingInput = {
  clientReadingId: string
  idempotencyKey: string
  meterId: string
  readingValue: string | null
  readingDate: string
  capturedAtDevice: string
  exceptionCode: 'NONE' | 'NO_ACCESS' | 'METER_FAULTY'
  gps: { lat: number; lng: number; accuracy_m?: number } | null
  devicePreviousValue: string | null
  hasPhoto: boolean
  now: Date
}

export type SubmitReadingResult = {
  reading: Reading
  created: boolean
}

export type AdminReadingInput = {
  meterId: string
  readingValue: string
  readingDate: string
  roundDate?: string | null
  source: 'ADMIN_ENTRY' | 'IMPORT'
  actorEmail: string
  now: Date
  requestId?: string | null
}

export type ReviewReadingInput = {
  readingId: string
  action: 'APPROVE' | 'REJECT' | 'REQUEST_REREAD'
  reason?: string | null
  roundDate?: string | null
  actorEmail: string
  now: Date
  requestId?: string | null
}

export type ListReadingsQuery = {
  limit?: number
  cursor?: string
  status?: ReadingStatus
  roundDate?: string
  flagged?: boolean
  meterIds?: string[]
}

export type ImportReadingsInput = {
  csv: string
  dryRun: boolean
  importId?: string | null
  actorEmail: string
  now: Date
  requestId?: string | null
}

export type ReadingApi = Reading
export type ReaderRouteApi = ReaderRoute
export type ReadingFlagName = ReadingFlag
