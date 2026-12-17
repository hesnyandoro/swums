/**
 * B2.01 readings routes: reader submit/list/route/photo + admin review/entry/import.
 * Kept under routes/ with domain logic in modules/readings/ to isolate parallel work.
 */

import {
  createAdminReadingRoute,
  createReadingPhotoUploadRoute,
  errorEnvelope,
  errorStatus,
  getReaderRouteRoute,
  implement,
  importReadingsRoute,
  listAdminReadingsRoute,
  listReaderReadingsRoute,
  reviewReadingRoute,
  submitReadingRoute,
  type ErrorCode,
  type RouteImplementation,
} from '@swums/api-contract'
import type { Context } from 'hono'
import { getStaffPrincipal, type AuthVariables } from '../auth'
import { createClock } from '../clock'
import type { Env } from '../env'
import type { SqlClient } from '../modules/ledger/types'
import { asSqlClient, connectAppRw } from '../modules/payments/db'
import {
  ReadingsError,
  createAdminReading,
  createReadingPhotoUpload,
  getReaderRoute,
  importReadings,
  listReadings,
  readingsErrorToApi,
  resolvePhotoPresigner,
  reviewReading,
  submitReading,
  withReadingsTransaction,
  type PhotoPresigner,
} from '../modules/readings'

type StaffContext = Context<{ Bindings: Env; Variables: AuthVariables }>

export type ReadingsRouteDeps = {
  withSql?: <T>(env: Env, work: (client: SqlClient) => Promise<T>) => Promise<T>
  resolvePresigner?: (env: Env) => PhotoPresigner
}

async function defaultWithSql<T>(env: Env, work: (client: SqlClient) => Promise<T>): Promise<T> {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) {
    throw new ReadingsError('DATABASE_UNAVAILABLE', 'Database is unavailable')
  }
  const client = await connectAppRw(connectionString)
  try {
    return await work(asSqlClient(client))
  } finally {
    await client.end().catch(() => undefined)
  }
}

function staffOf(c: unknown) {
  return getStaffPrincipal((c as StaffContext).get('principal'))
}

function envOf(c: unknown): Env {
  return (c as StaffContext).env
}

function requestIdOf(c: unknown): string | null {
  return (c as StaffContext).req.header('cf-ray') ?? (c as StaffContext).req.header('x-request-id') ?? null
}

function errorResponse(error: unknown): {
  status: number
  body: ReturnType<typeof errorEnvelope>
} {
  if (error instanceof ReadingsError) {
    if (error.message === 'Photo too large') {
      return { status: 413, body: errorEnvelope('VALIDATION_FAILED', error.message) }
    }
    const code = readingsErrorToApi(error.code) as ErrorCode
    return { status: errorStatus(code), body: errorEnvelope(code, error.message) }
  }
  console.error(
    JSON.stringify({
      event: 'readings.error',
      message: error instanceof Error ? error.message : String(error),
    }),
  )
  return {
    status: 503,
    body: errorEnvelope('DATABASE_UNAVAILABLE', 'Readings operation failed'),
  }
}

export function createReadingsImplementations(deps: ReadingsRouteDeps = {}): RouteImplementation[] {
  const withSql = deps.withSql ?? defaultWithSql
  const resolvePresigner = deps.resolvePresigner ?? resolvePhotoPresigner

  const getRouteHandler = async (c: Context) => {
    const env = envOf(c)
    try {
      const clock = createClock({ ENVIRONMENT: env.ENVIRONMENT })
      const route = await withSql(env, (client) => getReaderRoute(client, clock.now()))
      return c.json(route, 200)
    } catch (error) {
      const res = errorResponse(error)
      return c.json(res.body, res.status as 400)
    }
  }

  const submitHandler = async (c: Context) => {
    const env = envOf(c)
    const headers = c.req.valid('header' as never) as { 'idempotency-key': string }
    const body = c.req.valid('json' as never) as {
      client_reading_id: string
      meter_id: string
      reading_value: string | null
      reading_date: string
      captured_at_device: string
      exception_code: 'NONE' | 'NO_ACCESS' | 'METER_FAULTY'
      gps: { lat: number; lng: number; accuracy_m?: number } | null
      device_previous_value: string | null
      has_photo: boolean
    }
    try {
      const clock = createClock({ ENVIRONMENT: env.ENVIRONMENT })
      const result = await withSql(env, (client) =>
        withReadingsTransaction(client, () =>
          submitReading(client, {
            clientReadingId: body.client_reading_id,
            idempotencyKey: headers['idempotency-key'],
            meterId: body.meter_id,
            readingValue: body.reading_value,
            readingDate: body.reading_date,
            capturedAtDevice: body.captured_at_device,
            exceptionCode: body.exception_code,
            gps: body.gps,
            devicePreviousValue: body.device_previous_value,
            hasPhoto: body.has_photo,
            now: clock.now(),
          }),
        ),
      )
      return c.json(result.reading, result.created ? 201 : 200)
    } catch (error) {
      const res = errorResponse(error)
      return c.json(res.body, res.status as 400)
    }
  }

  const listReaderHandler = async (c: Context) => {
    const env = envOf(c)
    const query = c.req.valid('query' as never) as {
      limit?: number
      cursor?: string
      round_date?: string
    }
    try {
      const page = await withSql(env, (client) =>
        listReadings(client, {
          limit: query.limit,
          cursor: query.cursor,
          roundDate: query.round_date,
        }),
      )
      return c.json(page, 200)
    } catch (error) {
      const res = errorResponse(error)
      return c.json(res.body, res.status as 400)
    }
  }

  const photoHandler = async (c: Context) => {
    const env = envOf(c)
    const { readingId } = c.req.valid('param' as never) as { readingId: string }
    const body = c.req.valid('json' as never) as {
      content_type: 'image/jpeg' | 'image/webp'
      size_bytes: number
    }
    try {
      const clock = createClock({ ENVIRONMENT: env.ENVIRONMENT })
      const grant = await withSql(env, (client) =>
        createReadingPhotoUpload(client, {
          readingId,
          contentType: body.content_type,
          sizeBytes: body.size_bytes,
          now: clock.now(),
          presigner: resolvePresigner(env),
        }),
      )
      return c.json(grant, 201)
    } catch (error) {
      const res = errorResponse(error)
      return c.json(res.body, res.status as 400)
    }
  }

  const listAdminHandler = async (c: Context) => {
    const env = envOf(c)
    const query = c.req.valid('query' as never) as {
      limit?: number
      cursor?: string
      status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'REREAD_REQUESTED' | 'SUPERSEDED'
      round_date?: string
      flagged?: boolean
    }
    try {
      const page = await withSql(env, (client) =>
        listReadings(client, {
          limit: query.limit,
          cursor: query.cursor,
          status: query.status,
          roundDate: query.round_date,
          flagged: query.flagged,
        }),
      )
      return c.json(page, 200)
    } catch (error) {
      const res = errorResponse(error)
      return c.json(res.body, res.status as 400)
    }
  }

  const reviewHandler = async (c: Context) => {
    const env = envOf(c)
    const staff = staffOf(c)
    const { id } = c.req.valid('param' as never) as { id: string }
    const body = c.req.valid('json' as never) as {
      action: 'APPROVE' | 'REJECT' | 'REQUEST_REREAD'
      reason?: string
      round_date?: string
    }
    try {
      const clock = createClock({ ENVIRONMENT: env.ENVIRONMENT })
      const reading = await withSql(env, (client) =>
        withReadingsTransaction(client, () =>
          reviewReading(client, {
            readingId: id,
            action: body.action,
            reason: body.reason,
            roundDate: body.round_date,
            actorEmail: staff.email,
            now: clock.now(),
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(reading, 200)
    } catch (error) {
      const res = errorResponse(error)
      return c.json(res.body, res.status as 400)
    }
  }

  const createAdminHandler = async (c: Context) => {
    const env = envOf(c)
    const staff = staffOf(c)
    const body = c.req.valid('json' as never) as {
      meter_id: string
      reading_value: string
      reading_date: string
      round_date?: string
      source?: 'ADMIN_ENTRY' | 'IMPORT'
    }
    try {
      const clock = createClock({ ENVIRONMENT: env.ENVIRONMENT })
      const reading = await withSql(env, (client) =>
        withReadingsTransaction(client, () =>
          createAdminReading(client, {
            meterId: body.meter_id,
            readingValue: body.reading_value,
            readingDate: body.reading_date,
            roundDate: body.round_date,
            source: body.source ?? 'ADMIN_ENTRY',
            actorEmail: staff.email,
            now: clock.now(),
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(reading, 201)
    } catch (error) {
      const res = errorResponse(error)
      return c.json(res.body, res.status as 400)
    }
  }

  const importHandler = async (c: Context) => {
    const env = envOf(c)
    const staff = staffOf(c)
    const body = c.req.valid('json' as never) as {
      csv: string
      dry_run?: boolean
      import_id?: string
    }
    try {
      const clock = createClock({ ENVIRONMENT: env.ENVIRONMENT })
      const preview = await withSql(env, (client) =>
        withReadingsTransaction(client, () =>
          importReadings(client, {
            csv: body.csv,
            dryRun: body.dry_run ?? true,
            importId: body.import_id,
            actorEmail: staff.email,
            now: clock.now(),
            requestId: requestIdOf(c),
          }),
        ),
      )
      return c.json(preview, 200)
    } catch (error) {
      const res = errorResponse(error)
      return c.json(res.body, res.status as 400)
    }
  }

  return [
    implement(getReaderRouteRoute, getRouteHandler as never),
    implement(submitReadingRoute, submitHandler as never),
    implement(listReaderReadingsRoute, listReaderHandler as never),
    implement(createReadingPhotoUploadRoute, photoHandler as never),
    implement(listAdminReadingsRoute, listAdminHandler as never),
    implement(reviewReadingRoute, reviewHandler as never),
    implement(createAdminReadingRoute, createAdminHandler as never),
    implement(importReadingsRoute, importHandler as never),
  ]
}

export const readingsImplementations: RouteImplementation[] = createReadingsImplementations()
