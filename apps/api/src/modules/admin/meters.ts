/**
 * B3.03 meters: list, create, assign, atomic swap (NUMERIC(12,3), D5).
 */

import type { Meter, MeterSwap } from '@swums/api-contract'
import { lockAccount, type SqlClient } from '../ledger'
import { assertFitsDials, normalizeVolumeM3 } from '../readings/volume'
import { insertAudit, resolveStaff } from './audit'
import { AdminError } from './errors'
import { decodeCursor, encodeCursor, formatDateOnly, formatTimestamp } from './time'

export type ListMetersQuery = {
  limit?: number
  cursor?: string
  status?: Meter['status']
}

function mapMeter(row: {
  id: string
  serial_number: string
  make: string | null
  model: string | null
  installation_date: Date | string | null
  property_id: string | null
  dial_digits: number
  initial_reading_m3: string
  status: Meter['status']
}): Meter {
  if (!row.property_id) {
    throw new AdminError('VALIDATION_FAILED', `Meter ${row.id} has no property_id`)
  }
  return {
    id: row.id,
    serial_number: row.serial_number,
    make: row.make,
    model: row.model,
    installation_date: formatDateOnly(row.installation_date ?? '1970-01-01'),
    property_id: row.property_id,
    dial_digits: row.dial_digits,
    initial_reading_m3: normalizeVolumeM3(row.initial_reading_m3),
    status: row.status,
  }
}

export async function listMeters(
  client: SqlClient,
  query: ListMetersQuery,
): Promise<{ items: Meter[]; next_cursor: string | null }> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200)
  const params: unknown[] = []
  const where: string[] = ['m.property_id IS NOT NULL']

  if (query.status) {
    params.push(query.status)
    where.push(`m.status = $${params.length}`)
  }
  if (query.cursor) {
    let cursor: { createdAt: string; id: string }
    try {
      cursor = decodeCursor(query.cursor)
    } catch {
      throw new AdminError('VALIDATION_FAILED', 'Invalid pagination cursor')
    }
    params.push(cursor.createdAt, cursor.id)
    where.push(`(m.created_at, m.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`)
  }

  params.push(limit + 1)
  const result = await client.query<{
    id: string
    serial_number: string
    make: string | null
    model: string | null
    installation_date: Date | string | null
    property_id: string | null
    dial_digits: number
    initial_reading_m3: string
    status: Meter['status']
    created_at: Date | string
  }>(
    `SELECT m.id, m.serial_number, m.make, m.model, m.installation_date, m.property_id,
            m.dial_digits, m.initial_reading_m3::text AS initial_reading_m3, m.status, m.created_at
       FROM meters m
      WHERE ${where.join(' AND ')}
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT $${params.length}`,
    params,
  )

  const hasMore = result.rows.length > limit
  const page = hasMore ? result.rows.slice(0, limit) : result.rows
  const last = page[page.length - 1]
  return {
    items: page.map(mapMeter),
    next_cursor: hasMore && last ? encodeCursor(formatTimestamp(last.created_at), last.id) : null,
  }
}

export async function createMeter(
  client: SqlClient,
  input: {
    serial_number: string
    make?: string | null
    model?: string | null
    installation_date: string
    property_id: string
    dial_digits: number
    initial_reading_m3: string
    actorEmail: string
    requestId?: string | null
  },
): Promise<Meter> {
  const staff = await resolveStaff(client, input.actorEmail).catch(() => {
    throw new AdminError('VALIDATION_FAILED', `Active staff user not found for ${input.actorEmail}`)
  })
  const prop = await client.query<{ id: string }>(`SELECT id FROM properties WHERE id = $1`, [
    input.property_id,
  ])
  if (!prop.rows[0]) throw new AdminError('NOT_FOUND', 'Property not found')

  const initial = normalizeVolumeM3(input.initial_reading_m3, 'initial_reading_m3')
  try {
    assertFitsDials(initial, input.dial_digits, 'initial_reading_m3')
  } catch (error) {
    throw new AdminError(
      'VALIDATION_FAILED',
      error instanceof Error ? error.message : 'invalid initial_reading_m3',
      { cause: error },
    )
  }

  try {
    const inserted = await client.query<{
      id: string
      serial_number: string
      make: string | null
      model: string | null
      installation_date: Date | string | null
      property_id: string | null
      dial_digits: number
      initial_reading_m3: string
      status: Meter['status']
    }>(
      `INSERT INTO meters (
         serial_number, make, model, installation_date, property_id, dial_digits, initial_reading_m3, status
       ) VALUES ($1, $2, $3, $4::date, $5, $6, $7::numeric, 'INSTALLED')
       RETURNING id, serial_number, make, model, installation_date, property_id, dial_digits,
                 initial_reading_m3::text AS initial_reading_m3, status`,
      [
        input.serial_number.trim(),
        input.make ?? null,
        input.model ?? null,
        input.installation_date,
        input.property_id,
        input.dial_digits,
        initial,
      ],
    )
    const row = inserted.rows[0]!
    await insertAudit(client, {
      staffId: staff.id,
      action: 'meter.create',
      entityType: 'meter',
      entityId: row.id,
      newValues: { serial_number: row.serial_number, property_id: row.property_id, dial_digits: row.dial_digits },
      requestId: input.requestId,
    })
    return mapMeter(row)
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === '23505'
    ) {
      throw new AdminError('CONFLICT', 'Serial number already exists', { cause: error })
    }
    throw error
  }
}

export async function assignMeter(
  client: SqlClient,
  input: {
    accountId: string
    meterId: string
    fromDate: string
    actorEmail: string
    requestId?: string | null
  },
): Promise<{
  id: string
  account_id: string
  meter_id: string
  from_date: string
  to_date: string | null
}> {
  const staff = await resolveStaff(client, input.actorEmail).catch(() => {
    throw new AdminError('VALIDATION_FAILED', `Active staff user not found for ${input.actorEmail}`)
  })
  await lockAccount(client, input.accountId)

  const account = await client.query<{ id: string; property_id: string; status: string }>(
    `SELECT id, property_id, status FROM accounts WHERE id = $1`,
    [input.accountId],
  )
  if (!account.rows[0]) throw new AdminError('NOT_FOUND', 'Account not found')
  if (account.rows[0].status !== 'ACTIVE') {
    throw new AdminError('CONFLICT', 'Cannot assign a meter to a CLOSED account')
  }

  const meter = await client.query<{ id: string; status: string; property_id: string | null }>(
    `SELECT id, status, property_id FROM meters WHERE id = $1 FOR UPDATE`,
    [input.meterId],
  )
  if (!meter.rows[0]) throw new AdminError('NOT_FOUND', 'Meter not found')
  if (meter.rows[0].status !== 'INSTALLED') {
    throw new AdminError('CONFLICT', 'Only INSTALLED meters can be assigned')
  }

  const openAccount = await client.query<{ id: string }>(
    `SELECT id FROM meter_assignments WHERE account_id = $1 AND to_date IS NULL`,
    [input.accountId],
  )
  if (openAccount.rows[0]) {
    throw new AdminError('CONFLICT', 'Account already has an open meter assignment')
  }
  const openMeter = await client.query<{ id: string }>(
    `SELECT id FROM meter_assignments WHERE meter_id = $1 AND to_date IS NULL`,
    [input.meterId],
  )
  if (openMeter.rows[0]) {
    throw new AdminError('CONFLICT', 'Meter already has an open assignment')
  }

  if (!meter.rows[0].property_id) {
    await client.query(`UPDATE meters SET property_id = $2, updated_at = now() WHERE id = $1`, [
      input.meterId,
      account.rows[0].property_id,
    ])
  }

  try {
    const inserted = await client.query<{
      id: string
      account_id: string
      meter_id: string
      from_date: Date | string
      to_date: Date | string | null
    }>(
      `INSERT INTO meter_assignments (account_id, meter_id, from_date)
       VALUES ($1, $2, $3::date)
       RETURNING id, account_id, meter_id, from_date, to_date`,
      [input.accountId, input.meterId, input.fromDate],
    )
    const row = inserted.rows[0]!
    await insertAudit(client, {
      staffId: staff.id,
      action: 'meter.assign',
      entityType: 'meter_assignment',
      entityId: row.id,
      newValues: { account_id: row.account_id, meter_id: row.meter_id, from_date: input.fromDate },
      requestId: input.requestId,
    })
    return {
      id: row.id,
      account_id: row.account_id,
      meter_id: row.meter_id,
      from_date: formatDateOnly(row.from_date),
      to_date: row.to_date ? formatDateOnly(row.to_date) : null,
    }
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      ((error as { code?: string }).code === '23505' || (error as { code?: string }).code === '23P01')
    ) {
      throw new AdminError('CONFLICT', 'Account or meter already has an open assignment', { cause: error })
    }
    throw error
  }
}

/**
 * Atomic meter swap: close old assignment, open new, record swap, status transitions, audit.
 * Caller owns BEGIN/COMMIT.
 */
export async function createMeterSwap(
  client: SqlClient,
  input: {
    accountId: string
    oldMeterId: string
    newMeterId: string
    oldFinalReadingM3: string
    newInitialReadingM3: string
    swapDate: string
    actorEmail: string
    requestId?: string | null
  },
): Promise<MeterSwap> {
  const staff = await resolveStaff(client, input.actorEmail).catch(() => {
    throw new AdminError('VALIDATION_FAILED', `Active staff user not found for ${input.actorEmail}`)
  })
  if (input.oldMeterId === input.newMeterId) {
    throw new AdminError('VALIDATION_FAILED', 'old_meter_id and new_meter_id must differ')
  }

  await lockAccount(client, input.accountId)
  const account = await client.query<{ id: string; property_id: string }>(
    `SELECT id, property_id FROM accounts WHERE id = $1`,
    [input.accountId],
  )
  if (!account.rows[0]) throw new AdminError('NOT_FOUND', 'Account not found')

  const oldMeter = await client.query<{ id: string; dial_digits: number; status: string }>(
    `SELECT id, dial_digits, status FROM meters WHERE id = $1 FOR UPDATE`,
    [input.oldMeterId],
  )
  if (!oldMeter.rows[0]) throw new AdminError('NOT_FOUND', 'Old meter not found')
  const newMeter = await client.query<{ id: string; dial_digits: number; status: string; property_id: string | null }>(
    `SELECT id, dial_digits, status, property_id FROM meters WHERE id = $1 FOR UPDATE`,
    [input.newMeterId],
  )
  if (!newMeter.rows[0]) throw new AdminError('NOT_FOUND', 'New meter not found')
  if (newMeter.rows[0].status !== 'INSTALLED') {
    throw new AdminError('CONFLICT', 'Incoming meter must be INSTALLED')
  }

  const oldFinal = normalizeVolumeM3(input.oldFinalReadingM3, 'old_final_reading_m3')
  const newInitial = normalizeVolumeM3(input.newInitialReadingM3, 'new_initial_reading_m3')
  try {
    assertFitsDials(oldFinal, oldMeter.rows[0].dial_digits, 'old_final_reading_m3')
    assertFitsDials(newInitial, newMeter.rows[0].dial_digits, 'new_initial_reading_m3')
  } catch (error) {
    throw new AdminError(
      'VALIDATION_FAILED',
      error instanceof Error ? error.message : 'invalid reading',
      { cause: error },
    )
  }

  const openOld = await client.query<{ id: string; from_date: Date | string }>(
    `SELECT id, from_date FROM meter_assignments
      WHERE account_id = $1 AND meter_id = $2 AND to_date IS NULL
      FOR UPDATE`,
    [input.accountId, input.oldMeterId],
  )
  if (!openOld.rows[0]) {
    throw new AdminError('CONFLICT', 'Old meter is not the open assignment on this account')
  }
  if (formatDateOnly(openOld.rows[0].from_date) >= input.swapDate) {
    throw new AdminError('VALIDATION_FAILED', 'swap_date must be after the old assignment from_date')
  }

  const openNew = await client.query<{ id: string }>(
    `SELECT id FROM meter_assignments WHERE meter_id = $1 AND to_date IS NULL`,
    [input.newMeterId],
  )
  if (openNew.rows[0]) {
    throw new AdminError('CONFLICT', 'Incoming meter already has an open assignment')
  }

  await client.query(
    `UPDATE meter_assignments SET to_date = $2::date, updated_at = now() WHERE id = $1`,
    [openOld.rows[0].id, input.swapDate],
  )
  await client.query(
    `UPDATE meters SET status = 'REMOVED', updated_at = now() WHERE id = $1`,
    [input.oldMeterId],
  )
  await client.query(
    `UPDATE meters
        SET property_id = coalesce(property_id, $2),
            initial_reading_m3 = $3::numeric,
            installation_date = coalesce(installation_date, $4::date),
            updated_at = now()
      WHERE id = $1`,
    [input.newMeterId, account.rows[0].property_id, newInitial, input.swapDate],
  )
  await client.query(
    `INSERT INTO meter_assignments (account_id, meter_id, from_date)
     VALUES ($1, $2, $3::date)`,
    [input.accountId, input.newMeterId, input.swapDate],
  )

  const swap = await client.query<{
    id: string
    account_id: string
    old_meter_id: string
    new_meter_id: string
    old_final_reading_m3: string
    new_initial_reading_m3: string
    swap_date: Date | string
  }>(
    `INSERT INTO meter_swaps (
       account_id, old_meter_id, new_meter_id, old_final_reading_m3, new_initial_reading_m3, swap_date
     ) VALUES ($1, $2, $3, $4::numeric, $5::numeric, $6::date)
     RETURNING id, account_id, old_meter_id, new_meter_id,
               old_final_reading_m3::text AS old_final_reading_m3,
               new_initial_reading_m3::text AS new_initial_reading_m3,
               swap_date`,
    [input.accountId, input.oldMeterId, input.newMeterId, oldFinal, newInitial, input.swapDate],
  )
  const row = swap.rows[0]!
  await insertAudit(client, {
    staffId: staff.id,
    action: 'meter.swap',
    entityType: 'meter_swap',
    entityId: row.id,
    newValues: {
      account_id: row.account_id,
      old_meter_id: row.old_meter_id,
      new_meter_id: row.new_meter_id,
      swap_date: input.swapDate,
    },
    requestId: input.requestId,
  })

  return {
    id: row.id,
    account_id: row.account_id,
    old_meter_id: row.old_meter_id,
    new_meter_id: row.new_meter_id,
    old_final_reading_m3: normalizeVolumeM3(row.old_final_reading_m3),
    new_initial_reading_m3: normalizeVolumeM3(row.new_initial_reading_m3),
    swap_date: formatDateOnly(row.swap_date),
  }
}
