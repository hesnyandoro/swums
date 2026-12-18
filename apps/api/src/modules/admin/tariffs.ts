/**
 * B3.03 tariff list / get / publish (immutable once referenced; second-approver).
 */

import type { Tariff, TariffSlab } from '@swums/api-contract'
import { parseTariff } from '../billing/tariff'
import { formatLedgerMoney, parseLedgerMoney, type SqlClient } from '../ledger'
import { countActiveAdmins, insertAudit, resolveStaff } from './audit'
import { AdminError } from './errors'
import { decodeCursor, encodeCursor, formatDateOnly, formatTimestamp } from './time'

export type ListTariffsQuery = {
  limit?: number
  cursor?: string
}

async function loadTariff(client: SqlClient, id: string): Promise<Tariff> {
  const result = await client.query<{
    id: string
    name: string
    version: number
    customer_category: Tariff['customer_category']
    effective_date: Date | string
    expiry_date: Date | string | null
    source: string
    fixed_charge_kes: string
    sewerage_percent: string
    status: Tariff['status']
    published_email: string | null
  }>(
    `SELECT t.id, t.name, t.version, t.customer_category, t.effective_date, t.expiry_date,
            t.source, t.fixed_charge_kes::text AS fixed_charge_kes,
            t.sewerage_percent::text AS sewerage_percent, t.status,
            s.email AS published_email
       FROM tariffs t
       LEFT JOIN staff_users s ON s.id = t.published_by
      WHERE t.id = $1`,
    [id],
  )
  const row = result.rows[0]
  if (!row) throw new AdminError('NOT_FOUND', 'Tariff not found')

  const slabsResult = await client.query<{
    slab_no: number
    upper_m3: string | null
    rate_per_m3: string
  }>(
    `SELECT slab_no, upper_m3::text AS upper_m3, rate_per_m3::text AS rate_per_m3
       FROM tariff_slabs
      WHERE tariff_id = $1
      ORDER BY slab_no ASC`,
    [id],
  )
  const slabs: TariffSlab[] = slabsResult.rows.map((slab) => ({
    slab_no: slab.slab_no,
    upper_m3: slab.upper_m3 === null ? null : normalizeVolume(slab.upper_m3),
    rate_per_m3: normalizeRate(slab.rate_per_m3),
  }))

  return {
    id: row.id,
    name: row.name,
    version: row.version,
    customer_category: row.customer_category,
    effective_date: formatDateOnly(row.effective_date),
    expiry_date: row.expiry_date ? formatDateOnly(row.expiry_date) : null,
    source: row.source,
    fixed_charge: formatLedgerMoney(
      parseLedgerMoney(
        row.fixed_charge_kes.includes('.') ? row.fixed_charge_kes : `${row.fixed_charge_kes}.00`,
        'fixed_charge',
        { allowZero: true },
      ),
    ),
    sewerage_percent: normalizePercent(row.sewerage_percent),
    status: row.status,
    published_by: row.published_email,
    slabs,
  }
}

export async function listTariffs(
  client: SqlClient,
  query: ListTariffsQuery,
): Promise<{ items: Tariff[]; next_cursor: string | null }> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200)
  const params: unknown[] = []
  const where: string[] = []

  if (query.cursor) {
    let cursor: { createdAt: string; id: string }
    try {
      cursor = decodeCursor(query.cursor)
    } catch {
      throw new AdminError('VALIDATION_FAILED', 'Invalid pagination cursor')
    }
    params.push(cursor.createdAt, cursor.id)
    where.push(`(t.created_at, t.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`)
  }

  params.push(limit + 1)
  const ids = await client.query<{ id: string; created_at: Date | string }>(
    `SELECT t.id, t.created_at
       FROM tariffs t
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT $${params.length}`,
    params,
  )
  const hasMore = ids.rows.length > limit
  const page = hasMore ? ids.rows.slice(0, limit) : ids.rows
  const items: Tariff[] = []
  for (const row of page) {
    items.push(await loadTariff(client, row.id))
  }
  const last = page[page.length - 1]
  return {
    items,
    next_cursor: hasMore && last ? encodeCursor(formatTimestamp(last.created_at), last.id) : null,
  }
}

export async function getTariff(client: SqlClient, id: string): Promise<Tariff> {
  return loadTariff(client, id)
}

/**
 * Publish a DRAFT tariff. When more than one ADMIN exists, the staff who created
 * the draft (from audit_log) cannot be the publisher (SAME_APPROVER).
 */
export async function publishTariff(
  client: SqlClient,
  input: { tariffId: string; actorEmail: string; requestId?: string | null },
): Promise<Tariff> {
  const staff = await resolveStaff(client, input.actorEmail).catch(() => {
    throw new AdminError('VALIDATION_FAILED', `Active staff user not found for ${input.actorEmail}`)
  })

  const draft = await client.query<{
    id: string
    status: string
    customer_category: string
    effective_date: Date | string
    expiry_date: Date | string | null
  }>(
    `SELECT id, status, customer_category, effective_date, expiry_date
       FROM tariffs WHERE id = $1 FOR UPDATE`,
    [input.tariffId],
  )
  const row = draft.rows[0]
  if (!row) throw new AdminError('NOT_FOUND', 'Tariff not found')
  if (row.status !== 'DRAFT') {
    throw new AdminError('CONFLICT', `Tariff is ${row.status}; only DRAFT can be published`)
  }

  // Reject publish if any invoice already references this id (defence in depth).
  const referenced = await client.query<{ id: string }>(
    `SELECT id FROM invoices WHERE tariff_id = $1 LIMIT 1`,
    [input.tariffId],
  )
  if (referenced.rows[0]) {
    throw new AdminError('CONFLICT', 'Tariff is already referenced by invoices and cannot change')
  }

  const slabs = await client.query<{ slab_no: number; upper_m3: string | null; rate_per_m3: string }>(
    `SELECT slab_no, upper_m3::text AS upper_m3, rate_per_m3::text AS rate_per_m3
       FROM tariff_slabs WHERE tariff_id = $1 ORDER BY slab_no`,
    [input.tariffId],
  )
  try {
    parseTariff({
      slabs: slabs.rows.map((s) => ({
        slabNo: s.slab_no,
        upperM3: s.upper_m3,
        ratePerM3: normalizeRate(s.rate_per_m3),
      })),
    })
  } catch (error) {
    throw new AdminError(
      'VALIDATION_FAILED',
      error instanceof Error ? error.message : 'Tariff slab validation failed',
      { cause: error },
    )
  }

  const adminCount = await countActiveAdmins(client)
  if (adminCount > 1) {
    const creator = await client.query<{ actor_staff_id: string | null }>(
      `SELECT actor_staff_id
         FROM audit_log
        WHERE entity_type = 'tariff'
          AND entity_id = $1
          AND action IN ('tariff.create', 'tariff.update', 'tariff.draft')
        ORDER BY occurred_at ASC, id ASC
        LIMIT 1`,
      [input.tariffId],
    )
    const creatorId = creator.rows[0]?.actor_staff_id
    if (creatorId && creatorId === staff.id) {
      throw new AdminError(
        'SAME_APPROVER',
        'SAME_APPROVER: when more than one admin exists, a different admin must publish',
      )
    }
  }

  // Close the previous open-ended published tariff in the same category if needed.
  const effective = formatDateOnly(row.effective_date)
  const previous = await client.query<{ id: string; effective_date: Date | string }>(
    `SELECT id, effective_date
       FROM tariffs
      WHERE customer_category = $1
        AND status = 'PUBLISHED'
        AND expiry_date IS NULL
        AND id <> $2
      ORDER BY effective_date DESC
      LIMIT 1`,
    [row.customer_category, input.tariffId],
  )
  if (previous.rows[0]) {
    const prevEffective = formatDateOnly(previous.rows[0].effective_date)
    if (prevEffective < effective) {
      // Exclusive end day before new effective_date.
      const day = new Date(`${effective}T00:00:00.000Z`)
      day.setUTCDate(day.getUTCDate() - 1)
      const expiry = day.toISOString().slice(0, 10)
      await client.query(`UPDATE tariffs SET expiry_date = $2::date, updated_at = now() WHERE id = $1`, [
        previous.rows[0].id,
        expiry,
      ])
    }
  }

  try {
    await client.query(
      `UPDATE tariffs
          SET status = 'PUBLISHED',
              published_by = $2,
              published_at = now(),
              updated_at = now()
        WHERE id = $1 AND status = 'DRAFT'`,
      [input.tariffId, staff.id],
    )
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      ((error as { code?: string }).code === '23P01' || (error as { code?: string }).code === '23514')
    ) {
      throw new AdminError('CONFLICT', 'Overlapping published tariff ranges', { cause: error })
    }
    throw error
  }

  await insertAudit(client, {
    staffId: staff.id,
    action: 'tariff.publish',
    entityType: 'tariff',
    entityId: input.tariffId,
    oldValues: { status: 'DRAFT' },
    newValues: { status: 'PUBLISHED', published_by: staff.email },
    requestId: input.requestId,
  })

  return loadTariff(client, input.tariffId)
}

function normalizeVolume(value: string): string {
  const [integer, fraction = ''] = value.split('.')
  return `${integer}.${fraction.padEnd(3, '0').slice(0, 3)}`
}

function normalizeRate(value: string): string {
  const [integer, fraction = ''] = value.split('.')
  return `${integer}.${fraction.padEnd(2, '0').slice(0, 2)}`
}

function normalizePercent(value: string): string {
  const [integer, fraction = ''] = value.split('.')
  if (!fraction) return integer
  return `${integer}.${fraction.slice(0, 2)}`
}
