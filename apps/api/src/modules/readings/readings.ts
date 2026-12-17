/**
 * Readings domain (B2.01 / INV-19): Idempotency-Key upsert, period lock,
 * rollover / negative / anomaly flags, clerk review, admin entry, CSV import,
 * and reader route.
 */

import { randomUUID } from 'node:crypto'
import type { ImportPreview, Reading, ReaderRoute, ReadingStatus } from '@swums/api-contract'
import { BillingInputError, isInRoundWindow, readingMonth, resolveRoundDate } from '../billing'
import { recomputeConsumption } from './consumption'
import { ReadingsError } from './errors'
import { buildFlags, detectClockSkew, detectGpsDistance } from './flags'
import { rowToReading } from './map'
import type { PhotoPresigner } from './photo-presign'
import { PHOTO_MAX_BYTES } from './photo-presign'
import type {
  AdminReadingInput,
  ImportReadingsInput,
  ListReadingsQuery,
  MeterContext,
  ReadingRow,
  ReviewReadingInput,
  SqlClient,
  SubmitReadingInput,
  SubmitReadingResult,
} from './types'
import { assertFitsDials, normalizeVolumeM3, volumeFromDb } from './volume'

const READING_SELECT = `
  id, meter_id, reading_value::text, reading_date::text, round_date::text,
  consumption_m3::text, status, source, exception_code, flags,
  client_reading_id::text, captured_at_device, received_at_server,
  photo_r2_key, gps_latitude::text, gps_longitude::text
`

function toIsoOffset(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, '+00:00')
}

async function loadMeterContext(client: SqlClient, meterId: string): Promise<MeterContext> {
  const result = await client.query<{
    meter_id: string
    dial_digits: number
    serial_number: string
    property_id: string | null
    property_lat: string | null
    property_lng: string | null
    account_id: string | null
    account_number: string | null
    account_status: string | null
  }>(
    `SELECT
       m.id AS meter_id,
       m.dial_digits,
       m.serial_number,
       m.property_id,
       p.latitude::text AS property_lat,
       p.longitude::text AS property_lng,
       a.id AS account_id,
       a.account_number,
       a.status AS account_status
     FROM meters m
     LEFT JOIN properties p ON p.id = m.property_id
     LEFT JOIN meter_assignments ma ON ma.meter_id = m.id AND ma.to_date IS NULL
     LEFT JOIN accounts a ON a.id = ma.account_id
     WHERE m.id = $1`,
    [meterId],
  )
  const row = result.rows[0]
  if (!row) {
    throw new ReadingsError('NOT_FOUND', 'Meter not found')
  }
  return {
    meterId: row.meter_id,
    dialDigits: Number(row.dial_digits),
    serialNumber: row.serial_number,
    propertyId: row.property_id,
    propertyLat: row.property_lat === null ? null : Number(row.property_lat),
    propertyLng: row.property_lng === null ? null : Number(row.property_lng),
    accountId: row.account_id,
    accountNumber: row.account_number,
    accountStatus: row.account_status,
  }
}

async function loadPreviousReading(
  client: SqlClient,
  meterId: string,
  beforeRoundDate: string,
): Promise<{ value: string; readingDate: string } | null> {
  const result = await client.query<{ reading_value: string; reading_date: string }>(
    `SELECT reading_value::text, reading_date::text
       FROM meter_readings
      WHERE meter_id = $1
        AND reading_value IS NOT NULL
        AND status IN ('APPROVED', 'PENDING', 'REREAD_REQUESTED')
        AND round_date < $2::date
      ORDER BY round_date DESC, received_at_server DESC
      LIMIT 1`,
    [meterId, beforeRoundDate],
  )
  const row = result.rows[0]
  if (!row?.reading_value) return null
  return { value: normalizeVolumeM3(row.reading_value), readingDate: row.reading_date.slice(0, 10) }
}

async function assertPeriodUnlocked(client: SqlClient, roundDate: string): Promise<void> {
  const period = readingMonth(roundDate)
  const locked = await client.query<{ id: string }>(
    `SELECT id FROM billing_runs
      WHERE billing_period = $1
        AND status <> 'CANCELLED'
        AND status <> 'DRAFT'
      LIMIT 1`,
    [period],
  )
  if (locked.rows[0]) {
    throw new ReadingsError(
      'PERIOD_LOCKED',
      `PERIOD_LOCKED: billing period ${period} has a run past DRAFT`,
    )
  }
}

async function resolveStaffId(client: SqlClient, email: string): Promise<string> {
  const result = await client.query<{ id: string }>(
    `SELECT id FROM staff_users WHERE email = lower($1) AND active = true`,
    [email],
  )
  const id = result.rows[0]?.id
  if (!id) {
    throw new ReadingsError('FORBIDDEN', 'Unknown or inactive staff identity')
  }
  return id
}

async function insertAudit(
  client: SqlClient,
  input: {
    staffId: string
    action: string
    entityId: string
    reason?: string | null
    oldValues?: Record<string, unknown> | null
    newValues?: Record<string, unknown> | null
    requestId?: string | null
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (
       actor_kind, actor_staff_id, action, entity_type, entity_id, reason, old_values, new_values, request_id
     ) VALUES (
       'STAFF', $1, $2, 'meter_reading', $3, $4, $5::jsonb, $6::jsonb, $7
     )`,
    [
      input.staffId,
      input.action,
      input.entityId,
      input.reason ?? null,
      input.oldValues ? JSON.stringify(input.oldValues) : null,
      input.newValues ? JSON.stringify(input.newValues) : null,
      input.requestId ?? null,
    ],
  )
}

async function fetchReading(client: SqlClient, id: string): Promise<ReadingRow | null> {
  const result = await client.query<ReadingRow>(
    `SELECT ${READING_SELECT} FROM meter_readings WHERE id = $1`,
    [id],
  )
  return result.rows[0] ?? null
}

async function fetchByClientReadingId(
  client: SqlClient,
  clientReadingId: string,
): Promise<ReadingRow | null> {
  const result = await client.query<ReadingRow>(
    `SELECT ${READING_SELECT} FROM meter_readings WHERE client_reading_id = $1`,
    [clientReadingId],
  )
  return result.rows[0] ?? null
}

async function countPeersForPeriod(
  client: SqlClient,
  meterId: string,
  roundDate: string,
): Promise<number> {
  const result = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count
       FROM meter_readings
      WHERE meter_id = $1
        AND round_date = $2::date
        AND status NOT IN ('SUPERSEDED', 'REJECTED')`,
    [meterId, roundDate],
  )
  return Number(result.rows[0]?.count ?? '0')
}

function resolveSubmitRoundDate(readingDate: string): string {
  try {
    return resolveRoundDate(readingDate)
  } catch (error) {
    if (error instanceof BillingInputError) {
      throw new ReadingsError('VALIDATION_FAILED', error.message)
    }
    throw error
  }
}

/**
 * INV-19: upsert on client_reading_id / Idempotency-Key.
 * A second distinct key for the same meter+round is PENDING + DUPLICATE.
 */
export async function submitReading(
  client: SqlClient,
  input: SubmitReadingInput,
): Promise<SubmitReadingResult> {
  if (input.idempotencyKey !== input.clientReadingId) {
    throw new ReadingsError(
      'VALIDATION_FAILED',
      'Idempotency-Key must equal client_reading_id',
    )
  }

  const existing = await fetchByClientReadingId(client, input.clientReadingId)
  if (existing) {
    return { reading: rowToReading(existing), created: false }
  }

  if (
    (input.exceptionCode === 'NO_ACCESS' || input.exceptionCode === 'METER_FAULTY') &&
    input.readingValue !== null
  ) {
    throw new ReadingsError(
      'VALIDATION_FAILED',
      'reading_value must be null when reporting NO_ACCESS or METER_FAULTY',
    )
  }
  if (input.exceptionCode === 'NONE' && input.readingValue === null) {
    throw new ReadingsError('VALIDATION_FAILED', 'reading_value is required when exception_code is NONE')
  }

  const meter = await loadMeterContext(client, input.meterId)
  if (meter.accountStatus !== 'ACTIVE') {
    throw new ReadingsError('VALIDATION_FAILED', 'Meter has no open assignment on an ACTIVE account')
  }

  const roundDate = resolveSubmitRoundDate(input.readingDate)
  await assertPeriodUnlocked(client, roundDate)

  let normalizedValue: string | null = null
  if (input.readingValue !== null) {
    normalizedValue = normalizeVolumeM3(input.readingValue)
    assertFitsDials(normalizedValue, meter.dialDigits)
  }

  const previous = await loadPreviousReading(client, input.meterId, roundDate)
  const consumption = recomputeConsumption({
    readingValue: normalizedValue,
    previousValue: previous?.value ?? null,
    dialDigits: meter.dialDigits,
    fieldException: input.exceptionCode,
  })

  let exceptionCode = consumption.exceptionCode
  const peers = await countPeersForPeriod(client, input.meterId, roundDate)
  if (peers > 0 && exceptionCode !== 'NO_ACCESS' && exceptionCode !== 'METER_FAULTY') {
    exceptionCode = 'DUPLICATE'
  }

  const capturedAt = new Date(input.capturedAtDevice)
  if (Number.isNaN(capturedAt.getTime())) {
    throw new ReadingsError('VALIDATION_FAILED', 'captured_at_device is not a valid timestamp')
  }

  const previousMismatch =
    input.devicePreviousValue !== null &&
    previous !== null &&
    normalizeVolumeM3(input.devicePreviousValue) !== previous.value

  const propertyGeo =
    meter.propertyLat !== null && meter.propertyLng !== null
      ? { lat: meter.propertyLat, lng: meter.propertyLng }
      : null

  const flags = buildFlags({
    clockSkew: detectClockSkew(capturedAt, input.now),
    gpsDistance: detectGpsDistance(input.gps, propertyGeo),
    previousMismatch,
    photoPending: input.hasPhoto,
  })

  const inserted = await client.query<ReadingRow>(
    `INSERT INTO meter_readings (
       meter_id, reading_value, reading_date, round_date, consumption_m3,
       status, source, client_reading_id, captured_at_device, received_at_server,
       exception_code, flags, gps_latitude, gps_longitude
     ) VALUES (
       $1, $2::numeric, $3::date, $4::date, $5::numeric,
       'PENDING', 'FIELD_APP', $6, $7::timestamptz, $8::timestamptz,
       $9, $10::text[], $11::numeric, $12::numeric
     )
     ON CONFLICT (client_reading_id) DO NOTHING
     RETURNING ${READING_SELECT}`,
    [
      input.meterId,
      normalizedValue,
      input.readingDate,
      roundDate,
      consumption.consumptionM3,
      input.clientReadingId,
      input.capturedAtDevice,
      toIsoOffset(input.now),
      exceptionCode,
      flags,
      input.gps?.lat ?? null,
      input.gps?.lng ?? null,
    ],
  )

  if (inserted.rows[0]) {
    return { reading: rowToReading(inserted.rows[0]), created: true }
  }

  // Concurrent duplicate of the same Idempotency-Key: return the winner.
  const raced = await fetchByClientReadingId(client, input.clientReadingId)
  if (!raced) {
    throw new ReadingsError('INTERNAL', 'Idempotent insert raced without a stored row')
  }
  return { reading: rowToReading(raced), created: false }
}

export async function createAdminReading(
  client: SqlClient,
  input: AdminReadingInput,
): Promise<Reading> {
  const actorStaffId = await resolveStaffId(client, input.actorEmail)
  const meter = await loadMeterContext(client, input.meterId)
  let roundDate: string
  try {
    roundDate = resolveRoundDate(input.readingDate, input.roundDate)
  } catch (error) {
    if (error instanceof BillingInputError) {
      throw new ReadingsError('VALIDATION_FAILED', error.message)
    }
    throw error
  }
  await assertPeriodUnlocked(client, roundDate)

  const normalizedValue = normalizeVolumeM3(input.readingValue)
  assertFitsDials(normalizedValue, meter.dialDigits)

  const previous = await loadPreviousReading(client, input.meterId, roundDate)
  const consumption = recomputeConsumption({
    readingValue: normalizedValue,
    previousValue: previous?.value ?? null,
    dialDigits: meter.dialDigits,
    fieldException: 'NONE',
  })

  let exceptionCode = consumption.exceptionCode
  const peers = await countPeersForPeriod(client, input.meterId, roundDate)
  if (peers > 0) {
    exceptionCode = 'DUPLICATE'
  }

  const inserted = await client.query<ReadingRow>(
    `INSERT INTO meter_readings (
       meter_id, reading_value, reading_date, round_date, consumption_m3,
       status, source, received_at_server, exception_code, flags
     ) VALUES (
       $1, $2::numeric, $3::date, $4::date, $5::numeric,
       'PENDING', $6, $7::timestamptz, $8, '{}'::text[]
     )
     RETURNING ${READING_SELECT}`,
    [
      input.meterId,
      normalizedValue,
      input.readingDate,
      roundDate,
      consumption.consumptionM3,
      input.source,
      toIsoOffset(input.now),
      exceptionCode,
    ],
  )
  const row = inserted.rows[0]
  if (!row) {
    throw new ReadingsError('INTERNAL', 'Failed to insert admin reading')
  }

  await insertAudit(client, {
    staffId: actorStaffId,
    action: 'reading.create',
    entityId: row.id,
    newValues: { source: input.source, reading_value: normalizedValue, round_date: roundDate },
    requestId: input.requestId,
  })

  return rowToReading(row)
}

export async function reviewReading(client: SqlClient, input: ReviewReadingInput): Promise<Reading> {
  const actorStaffId = await resolveStaffId(client, input.actorEmail)
  const existing = await fetchReading(client, input.readingId)
  if (!existing) {
    throw new ReadingsError('NOT_FOUND', 'Reading not found')
  }
  if (existing.status === 'SUPERSEDED' || existing.status === 'REJECTED') {
    throw new ReadingsError('CONFLICT', `Reading is already ${existing.status}`)
  }

  await assertPeriodUnlocked(client, toDateOnly(existing.round_date))

  let nextStatus: ReadingStatus
  if (input.action === 'APPROVE') {
    nextStatus = 'APPROVED'
  } else if (input.action === 'REJECT') {
    nextStatus = 'REJECTED'
  } else {
    nextStatus = 'REREAD_REQUESTED'
  }

  let roundDate = toDateOnly(existing.round_date)
  if (input.roundDate) {
    try {
      roundDate = resolveRoundDate(toDateOnly(existing.reading_date), input.roundDate)
    } catch (error) {
      if (error instanceof BillingInputError) {
        throw new ReadingsError('VALIDATION_FAILED', error.message)
      }
      throw error
    }
  }

  if (input.action === 'APPROVE') {
    // Spec §8.1: older peer becomes SUPERSEDED only when the clerk approves the newer.
    await client.query(
      `UPDATE meter_readings
          SET status = 'SUPERSEDED', updated_at = now()
        WHERE meter_id = $1
          AND round_date = $2::date
          AND id <> $3
          AND status NOT IN ('SUPERSEDED', 'REJECTED')`,
      [existing.meter_id, roundDate, existing.id],
    )
  }

  const updated = await client.query<ReadingRow>(
    `UPDATE meter_readings
        SET status = $2, round_date = $3::date, updated_at = now()
      WHERE id = $1
      RETURNING ${READING_SELECT}`,
    [existing.id, nextStatus, roundDate],
  )
  const row = updated.rows[0]
  if (!row) {
    throw new ReadingsError('INTERNAL', 'Failed to update reading')
  }

  await insertAudit(client, {
    staffId: actorStaffId,
    action: `reading.${input.action.toLowerCase()}`,
    entityId: existing.id,
    reason: input.reason ?? null,
    oldValues: { status: existing.status },
    newValues: { status: nextStatus, round_date: roundDate },
    requestId: input.requestId,
  })

  return rowToReading(row)
}

function toDateOnly(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10)
  return value.toISOString().slice(0, 10)
}

type CursorPayload = { received_at: string; id: string }

function encodeCursor(receivedAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ received_at: receivedAt, id } satisfies CursorPayload), 'utf8').toString(
    'base64url',
  )
}

function decodeCursor(cursor: string): CursorPayload {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof (parsed as CursorPayload).received_at !== 'string' ||
      typeof (parsed as CursorPayload).id !== 'string'
    ) {
      throw new Error('bad cursor')
    }
    return parsed as CursorPayload
  } catch {
    throw new ReadingsError('VALIDATION_FAILED', 'Invalid pagination cursor')
  }
}

export async function listReadings(
  client: SqlClient,
  query: ListReadingsQuery,
): Promise<{ items: Reading[]; next_cursor: string | null }> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200)
  const params: unknown[] = []
  const where: string[] = ['TRUE']

  if (query.status) {
    params.push(query.status)
    where.push(`status = $${params.length}`)
  }
  if (query.roundDate) {
    params.push(query.roundDate)
    where.push(`round_date = $${params.length}::date`)
  }
  if (query.flagged === true) {
    where.push(`(exception_code <> 'NONE' OR cardinality(flags) > 0)`)
  }
  if (query.meterIds && query.meterIds.length > 0) {
    params.push(query.meterIds)
    where.push(`meter_id = ANY($${params.length}::uuid[])`)
  }
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor)
    params.push(cursor.received_at, cursor.id)
    where.push(
      `(received_at_server, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
    )
  }

  params.push(limit + 1)
  const result = await client.query<ReadingRow>(
    `SELECT ${READING_SELECT}
       FROM meter_readings
      WHERE ${where.join(' AND ')}
      ORDER BY received_at_server DESC, id DESC
      LIMIT $${params.length}`,
    params,
  )

  const rows = result.rows
  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const last = page[page.length - 1]
  const nextCursor =
    hasMore && last
      ? encodeCursor(toIsoOffset(new Date(last.received_at_server)), last.id)
      : null

  return { items: page.map(rowToReading), next_cursor: nextCursor }
}

export async function getReaderRoute(client: SqlClient, now: Date): Promise<ReaderRoute> {
  // Prefer the current month's 25th when "today" is in/near the reading window;
  // otherwise the next upcoming 25th.
  const nairobiParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const year = Number(nairobiParts.find((p) => p.type === 'year')?.value)
  const month = Number(nairobiParts.find((p) => p.type === 'month')?.value)
  const day = Number(nairobiParts.find((p) => p.type === 'day')?.value)
  const roundDate =
    day <= 28
      ? `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-25`
      : month === 12
        ? `${year + 1}-01-25`
        : `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-25`

  const result = await client.query<{
    meter_id: string
    serial_number: string
    dial_digits: number
    account_number: string
    property_address: string
    lat: string | null
    lng: string | null
    prev_value: string | null
    prev_date: string | null
    last_photo: string | null
  }>(
    `SELECT
       m.id AS meter_id,
       m.serial_number,
       m.dial_digits,
       a.account_number,
       p.address AS property_address,
       p.latitude::text AS lat,
       p.longitude::text AS lng,
       prev.reading_value::text AS prev_value,
       prev.reading_date::text AS prev_date,
       prev.photo_r2_key AS last_photo
     FROM meters m
     INNER JOIN meter_assignments ma ON ma.meter_id = m.id AND ma.to_date IS NULL
     INNER JOIN accounts a ON a.id = ma.account_id AND a.status = 'ACTIVE'
     INNER JOIN properties p ON p.id = m.property_id
     LEFT JOIN LATERAL (
       SELECT reading_value, reading_date, photo_r2_key
         FROM meter_readings mr
        WHERE mr.meter_id = m.id
          AND mr.reading_value IS NOT NULL
          AND mr.status IN ('APPROVED', 'PENDING', 'REREAD_REQUESTED')
        ORDER BY mr.round_date DESC, mr.received_at_server DESC
        LIMIT 1
     ) prev ON TRUE
     WHERE m.status = 'INSTALLED'
     ORDER BY a.account_number ASC, m.serial_number ASC`,
  )

  return {
    round_date: roundDate,
    generated_at: toIsoOffset(now),
    stops: result.rows.map((row) => ({
      meter_id: row.meter_id,
      serial_number: row.serial_number,
      dial_digits: Number(row.dial_digits),
      account_number: row.account_number,
      property_address: row.property_address,
      geo:
        row.lat !== null && row.lng !== null
          ? { lat: Number(row.lat), lng: Number(row.lng) }
          : null,
      previous_reading:
        row.prev_value && row.prev_date
          ? { value: normalizeVolumeM3(row.prev_value), reading_date: row.prev_date.slice(0, 10) }
          : null,
      last_photo_ref: row.last_photo,
    })),
  }
}

export async function createReadingPhotoUpload(
  client: SqlClient,
  input: {
    readingId: string
    contentType: 'image/jpeg' | 'image/webp'
    sizeBytes: number
    now: Date
    presigner: PhotoPresigner
  },
): Promise<{ upload_url: string; photo_ref: string; expires_at: string; max_bytes: number }> {
  const reading = await fetchReading(client, input.readingId)
  if (!reading) {
    throw new ReadingsError('NOT_FOUND', 'Reading not found')
  }
  if (input.sizeBytes > PHOTO_MAX_BYTES) {
    throw new ReadingsError('VALIDATION_FAILED', 'Photo too large')
  }

  let grant
  try {
    grant = await input.presigner.createUpload({
      readingId: reading.id,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      roundDate: toDateOnly(reading.round_date),
      now: input.now,
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'PHOTO_TOO_LARGE') {
      throw new ReadingsError('VALIDATION_FAILED', 'Photo too large')
    }
    throw error
  }

  const nextFlags = (reading.flags ?? []).filter((f) => f !== 'PHOTO_PENDING')
  await client.query(
    `UPDATE meter_readings
        SET photo_r2_key = $2, flags = $3::text[], updated_at = now()
      WHERE id = $1`,
    [reading.id, grant.photoRef, nextFlags],
  )

  return {
    upload_url: grant.uploadUrl,
    photo_ref: grant.photoRef,
    expires_at: grant.expiresAt,
    max_bytes: grant.maxBytes,
  }
}

type CsvRow = {
  rowNo: number
  serialNumber: string
  readingValue: string
  readingDate: string
}

function parseReadingsCsv(csv: string): { rows: CsvRow[]; errors: { row_no: number; key: string | null; errors: string[] }[] } {
  const lines = csv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (lines.length === 0) {
    return { rows: [], errors: [{ row_no: 1, key: null, errors: ['CSV is empty'] }] }
  }

  const header = lines[0]!.toLowerCase().split(',').map((h) => h.trim())
  const serialIdx = header.indexOf('serial_number')
  const valueIdx = header.indexOf('reading_value')
  const dateIdx = header.indexOf('reading_date')
  if (serialIdx < 0 || valueIdx < 0 || dateIdx < 0) {
    return {
      rows: [],
      errors: [
        {
          row_no: 1,
          key: null,
          errors: ['Header must include serial_number,reading_value,reading_date'],
        },
      ],
    }
  }

  const rows: CsvRow[] = []
  const errors: { row_no: number; key: string | null; errors: string[] }[] = []
  for (let i = 1; i < lines.length; i += 1) {
    const rowNo = i + 1
    const cols = lines[i]!.split(',').map((c) => c.trim())
    const serialNumber = cols[serialIdx] ?? ''
    const readingValue = cols[valueIdx] ?? ''
    const readingDate = cols[dateIdx] ?? ''
    const rowErrors: string[] = []
    if (!serialNumber) rowErrors.push('serial_number is required')
    if (!readingValue) rowErrors.push('reading_value is required')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(readingDate)) rowErrors.push('reading_date must be YYYY-MM-DD')
    if (rowErrors.length > 0) {
      errors.push({ row_no: rowNo, key: serialNumber || null, errors: rowErrors })
      continue
    }
    rows.push({ rowNo, serialNumber, readingValue, readingDate })
  }
  return { rows, errors }
}

export async function importReadings(
  client: SqlClient,
  input: ImportReadingsInput,
): Promise<ImportPreview> {
  if (!input.dryRun && !input.importId) {
    throw new ReadingsError('VALIDATION_FAILED', 'import_id is required when dry_run is false')
  }

  const actorStaffId = await resolveStaffId(client, input.actorEmail)
  const importId = input.importId ?? randomUUID()
  const parsed = parseReadingsCsv(input.csv)
  const rowResults = [...parsed.errors]
  let validCount = 0

  for (const row of parsed.rows) {
    const meter = await client.query<{ id: string; dial_digits: number }>(
      `SELECT id, dial_digits FROM meters WHERE serial_number = $1`,
      [row.serialNumber],
    )
    const meterRow = meter.rows[0]
    if (!meterRow) {
      rowResults.push({
        row_no: row.rowNo,
        key: row.serialNumber,
        errors: [`Unknown meter serial_number ${row.serialNumber}`],
      })
      continue
    }

    try {
      const normalized = normalizeVolumeM3(row.readingValue)
      assertFitsDials(normalized, Number(meterRow.dial_digits))
      if (!isInRoundWindow(row.readingDate)) {
        throw new ReadingsError(
          'VALIDATION_FAILED',
          'CSV import requires reading_date in the 22nd–28th window',
        )
      }
      const roundDate = resolveRoundDate(row.readingDate)
      await assertPeriodUnlocked(client, roundDate)

      if (!input.dryRun) {
        await createAdminReading(client, {
          meterId: meterRow.id,
          readingValue: normalized,
          readingDate: row.readingDate,
          source: 'IMPORT',
          actorEmail: input.actorEmail,
          now: input.now,
          requestId: input.requestId,
        })
      }
      validCount += 1
      rowResults.push({ row_no: row.rowNo, key: row.serialNumber, errors: [] })
    } catch (error) {
      const message =
        error instanceof ReadingsError || error instanceof BillingInputError
          ? error.message
          : 'Invalid row'
      rowResults.push({ row_no: row.rowNo, key: row.serialNumber, errors: [message] })
    }
  }

  rowResults.sort((a, b) => a.row_no - b.row_no)
  const errorCount = rowResults.filter((r) => r.errors.length > 0).length
  const expires = new Date(input.now.getTime() + 60 * 60 * 1000)

  if (!input.dryRun) {
    await insertAudit(client, {
      staffId: actorStaffId,
      action: 'reading.import',
      entityId: importId,
      newValues: { valid_count: validCount, error_count: errorCount },
      requestId: input.requestId,
    })
  }

  return {
    import_id: importId,
    valid_count: validCount,
    error_count: errorCount,
    rows: rowResults,
    expires_at: toIsoOffset(expires),
  }
}

export async function withReadingsTransaction<T>(
  client: SqlClient,
  work: () => Promise<T>,
): Promise<T> {
  await client.query('BEGIN')
  try {
    const result = await work()
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

// Re-export for callers that need volume helpers in tests.
export { volumeFromDb, normalizeVolumeM3, assertFitsDials }
