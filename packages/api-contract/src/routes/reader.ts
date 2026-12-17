import { createRoute, z } from '@hono/zod-openapi'
import { DateSchema, GeoPointSchema, PageQuerySchema, TimestampSchema, UuidSchema, VolumeM3Schema, pageOf } from '../common'
import { FieldReadingExceptionSchema } from '../enums'
import { ids, meterExample, propertyExample, readingExample, staffEmail } from '../examples'
import { StaffPrincipalSchema } from '../principal'
import { PhotoUploadSchema, ReaderRouteSchema, ReadingSchema } from '../resources'
import { conflict, error, json, jsonBody, notFound, responses, security, staffErrors } from '../responses'

const tags = ['reader']

export const SubmitReadingBodySchema = z
  .object({
    client_reading_id: UuidSchema.openapi({ description: 'UUID v4 made on the device; must equal the Idempotency-Key header.' }),
    meter_id: UuidSchema,
    reading_value: VolumeM3Schema.nullable().openapi({ description: 'Null only with NO_ACCESS or METER_FAULTY.' }),
    reading_date: DateSchema,
    captured_at_device: TimestampSchema,
    exception_code: FieldReadingExceptionSchema.default('NONE'),
    gps: GeoPointSchema.nullable(),
    device_previous_value: VolumeM3Schema.nullable().openapi({
      description: 'Advisory. The server recomputes from its own previous reading and flags a mismatch.',
    }),
    has_photo: z.boolean().openapi({ description: 'True when a photo will follow through the presigned upload.' }),
  })
  .openapi('SubmitReadingBody')

export const IdempotencyHeaderSchema = z.object({
  'idempotency-key': UuidSchema.openapi({ description: 'The client_reading_id (spec §8.1).' }),
})

const submitReadingExample = {
  client_reading_id: ids.clientReading,
  meter_id: ids.meter,
  reading_value: '1250.000',
  reading_date: '2026-12-25',
  captured_at_device: '2026-12-25T10:15:00+03:00',
  exception_code: 'NONE' as const,
  gps: { lat: -1.36, lng: 36.93, accuracy_m: 8 },
  device_previous_value: '1225.000',
  has_photo: true,
}

export const getReaderMeRoute = createRoute({
  method: 'get',
  path: '/read/api/me',
  operationId: 'getReaderMe',
  summary: 'Who is signed in. An HTML or redirect answer means the Access session expired: show "Sign in to sync".',
  tags,
  'x-swums-owner': 'B1.10',
  security: security.staff,
  responses: responses(
    {
      200: json(StaffPrincipalSchema, 'The staff principal.', { kind: 'staff', email: staffEmail, role: 'reader' }),
    },
    staffErrors,
  ),
})

export const getReaderRouteRoute = createRoute({
  method: 'get',
  path: '/read/api/route',
  operationId: 'getReaderRoute',
  summary: "Today's meters: every INSTALLED meter with an open assignment on an ACTIVE account (spec §8.1).",
  tags,
  'x-swums-owner': 'B2.01',
  security: security.staff,
  responses: responses(
    {
      200: json(ReaderRouteSchema, 'Route for offline capture.', {
        round_date: '2026-12-25',
        generated_at: '2026-12-24T07:00:00+03:00',
        stops: [
          {
            meter_id: ids.meter,
            serial_number: meterExample.serial_number,
            dial_digits: meterExample.dial_digits,
            account_number: 'H12',
            property_address: propertyExample.address,
            geo: propertyExample.geo,
            previous_reading: { value: '1225.000', reading_date: '2026-11-25' },
            last_photo_ref: null,
          },
        ],
      }),
    },
    staffErrors,
  ),
})

export const submitReadingRoute = createRoute({
  method: 'post',
  path: '/read/api/readings',
  operationId: 'submitReading',
  summary:
    'Upload one reading. Upserts on client_reading_id: a retry returns the stored record. A second reading for the same meter and period is stored PENDING with exception DUPLICATE.',
  tags,
  'x-swums-owner': 'B2.01',
  security: security.staff,
  request: {
    headers: IdempotencyHeaderSchema,
    body: jsonBody(SubmitReadingBodySchema, submitReadingExample),
  },
  responses: responses(
    {
      200: json(ReadingSchema, 'Replay: the same key returns the first result and changes nothing.', readingExample),
      201: json(ReadingSchema, 'Stored.', readingExample),
    },
    notFound,
    conflict('PERIOD_LOCKED: the period has a billing run past DRAFT. Keep the reading on the device as CONFLICT.'),
    staffErrors,
  ),
})

export const listReaderReadingsRoute = createRoute({
  method: 'get',
  path: '/read/api/readings',
  operationId: 'listReaderReadings',
  summary: 'Readings the server holds for a round, so the device can confirm what synced.',
  tags,
  'x-swums-owner': 'B2.01',
  security: security.staff,
  request: {
    query: PageQuerySchema.extend({ round_date: DateSchema.optional() }),
  },
  responses: responses(
    {
      200: json(pageOf(ReadingSchema, 'ReadingPage'), 'Readings.', { items: [readingExample], next_cursor: null }),
    },
    staffErrors,
  ),
})

export const createReadingPhotoUploadRoute = createRoute({
  method: 'post',
  path: '/read/api/readings/{readingId}/photo-upload',
  operationId: 'createReadingPhotoUpload',
  summary: 'Presigned R2 upload URL for the reading photo (about 300 KB after on-device compression).',
  tags,
  'x-swums-owner': 'B2.01',
  security: security.staff,
  request: {
    params: z.object({ readingId: UuidSchema }),
    body: jsonBody(
      z.object({ content_type: z.enum(['image/jpeg', 'image/webp']), size_bytes: z.number().int().positive() }).openapi('PhotoUploadBody'),
      { content_type: 'image/jpeg', size_bytes: 298_000 },
    ),
  },
  responses: responses(
    {
      201: json(PhotoUploadSchema, 'Upload with a PUT to upload_url before expires_at.', {
        upload_url: 'https://uploads.example.com/photos/50000000-0000-4000-8000-000000000001.jpg?signature=example',
        photo_ref: `photos/2026-12-25/${ids.reading}.jpg`,
        expires_at: '2026-12-25T18:17:11+03:00',
        max_bytes: 512_000,
      }),
      413: error('VALIDATION_FAILED: photo too large.'),
    },
    notFound,
    staffErrors,
  ),
})

export const readerRoutes = [
  getReaderMeRoute,
  getReaderRouteRoute,
  submitReadingRoute,
  listReaderReadingsRoute,
  createReadingPhotoUploadRoute,
] as const
