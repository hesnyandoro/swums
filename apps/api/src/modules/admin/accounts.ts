/**
 * B3.03 account list / detail / create.
 */

import type { Account, AccountDetail, Customer, Meter, Property } from '@swums/api-contract'
import { accountBalance, type SqlClient } from '../ledger'
import { insertAudit, resolveStaff } from './audit'
import { AdminError } from './errors'
import { decodeCursor, encodeCursor, formatDateOnly, formatTimestamp } from './time'

export type ListAccountsQuery = {
  limit?: number
  cursor?: string
  status?: 'ACTIVE' | 'CLOSED'
  q?: string
}

function mapAccount(row: {
  id: string
  account_number: string
  customer_id: string
  property_id: string
  property_address: string
  status: 'ACTIVE' | 'CLOSED'
  tariff_category: Account['tariff_category']
  opened_on: Date | string
  closed_on: Date | string | null
  opening_balance_date: Date | string | null
}): Account {
  return {
    id: row.id,
    account_number: row.account_number,
    customer_id: row.customer_id,
    property_id: row.property_id,
    property_address: row.property_address,
    status: row.status,
    tariff_category: row.tariff_category,
    opened_on: formatDateOnly(row.opened_on),
    closed_on: row.closed_on ? formatDateOnly(row.closed_on) : null,
    opening_balance_date: row.opening_balance_date ? formatDateOnly(row.opening_balance_date) : null,
  }
}

export async function listAccounts(
  client: SqlClient,
  query: ListAccountsQuery,
): Promise<{ items: Account[]; next_cursor: string | null }> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200)
  const params: unknown[] = []
  const where: string[] = []

  if (query.status) {
    params.push(query.status)
    where.push(`a.status = $${params.length}`)
  }
  if (query.q?.trim()) {
    params.push(`%${query.q.trim().toUpperCase()}%`)
    where.push(
      `(upper(a.account_number) LIKE $${params.length} OR upper(p.address) LIKE $${params.length})`,
    )
  }
  if (query.cursor) {
    let cursor: { createdAt: string; id: string }
    try {
      cursor = decodeCursor(query.cursor)
    } catch {
      throw new AdminError('VALIDATION_FAILED', 'Invalid pagination cursor')
    }
    params.push(cursor.createdAt, cursor.id)
    where.push(`(a.created_at, a.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`)
  }

  params.push(limit + 1)
  const result = await client.query<{
    id: string
    account_number: string
    customer_id: string
    property_id: string
    property_address: string
    status: 'ACTIVE' | 'CLOSED'
    tariff_category: Account['tariff_category']
    opened_on: Date | string
    closed_on: Date | string | null
    opening_balance_date: Date | string | null
    created_at: Date | string
  }>(
    `SELECT a.id, a.account_number, a.customer_id, a.property_id, p.address AS property_address,
            a.status, a.tariff_category, a.opened_on, a.closed_on, a.opening_balance_date, a.created_at
       FROM accounts a
       JOIN properties p ON p.id = a.property_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT $${params.length}`,
    params,
  )

  const hasMore = result.rows.length > limit
  const page = hasMore ? result.rows.slice(0, limit) : result.rows
  const last = page[page.length - 1]
  return {
    items: page.map(mapAccount),
    next_cursor: hasMore && last ? encodeCursor(formatTimestamp(last.created_at), last.id) : null,
  }
}

export async function getAccountDetail(client: SqlClient, accountId: string): Promise<AccountDetail> {
  const result = await client.query<{
    id: string
    account_number: string
    customer_id: string
    property_id: string
    property_address: string
    status: 'ACTIVE' | 'CLOSED'
    tariff_category: Account['tariff_category']
    opened_on: Date | string
    closed_on: Date | string | null
    opening_balance_date: Date | string | null
    customer_name: string
    customer_phone: string | null
    customer_email: string | null
    customer_status: Customer['status']
    lr_number: string | null
    latitude: string | null
    longitude: string | null
  }>(
    `SELECT a.id, a.account_number, a.customer_id, a.property_id, p.address AS property_address,
            a.status, a.tariff_category, a.opened_on, a.closed_on, a.opening_balance_date,
            c.name AS customer_name, c.phone AS customer_phone, c.email AS customer_email, c.status AS customer_status,
            p.lr_number, p.latitude::text AS latitude, p.longitude::text AS longitude
       FROM accounts a
       JOIN customers c ON c.id = a.customer_id
       JOIN properties p ON p.id = a.property_id
      WHERE a.id = $1`,
    [accountId],
  )
  const row = result.rows[0]
  if (!row) throw new AdminError('NOT_FOUND', 'Account not found')

  const account = mapAccount(row)
  const balance = await accountBalance(client, accountId)
  const customer: Customer = {
    id: row.customer_id,
    name: row.customer_name,
    phone: row.customer_phone ?? `+2541${row.customer_id.replace(/-/g, '').slice(0, 8)}`,
    email: row.customer_email,
    status: row.customer_status,
  }
  const property: Property = {
    id: row.property_id,
    address: row.property_address,
    lr_number: row.lr_number,
    geo:
      row.latitude !== null && row.longitude !== null
        ? { lat: Number(row.latitude), lng: Number(row.longitude) }
        : null,
  }

  const meterRow = await client.query<{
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
    `SELECT m.id, m.serial_number, m.make, m.model, m.installation_date, m.property_id,
            m.dial_digits, m.initial_reading_m3::text AS initial_reading_m3, m.status
       FROM meter_assignments ma
       JOIN meters m ON m.id = ma.meter_id
      WHERE ma.account_id = $1 AND ma.to_date IS NULL
      LIMIT 1`,
    [accountId],
  )
  const m = meterRow.rows[0]
  const current_meter: Meter | null = m
    ? {
        id: m.id,
        serial_number: m.serial_number,
        make: m.make,
        model: m.model,
        installation_date: formatDateOnly(m.installation_date ?? account.opened_on),
        property_id: m.property_id ?? account.property_id,
        dial_digits: m.dial_digits,
        initial_reading_m3: normalizeVolume(m.initial_reading_m3),
        status: m.status,
      }
    : null

  return { ...account, balance, customer, property, current_meter }
}

export async function createAccount(
  client: SqlClient,
  input: {
    account_number: string
    customer_id: string
    property_id?: string
    property?: {
      address: string
      lr_number?: string | null
      geo?: { lat: number; lng: number } | null
    }
    tariff_category?: Account['tariff_category']
    opened_on: string
    opening_balance_date?: string | null
    actorEmail: string
    requestId?: string | null
  },
): Promise<AccountDetail> {
  const staff = await resolveStaff(client, input.actorEmail).catch(() => {
    throw new AdminError('VALIDATION_FAILED', `Active staff user not found for ${input.actorEmail}`)
  })

  const customer = await client.query<{ id: string }>(`SELECT id FROM customers WHERE id = $1`, [
    input.customer_id,
  ])
  if (!customer.rows[0]) throw new AdminError('NOT_FOUND', 'Customer not found')

  let propertyId = input.property_id
  if (!propertyId) {
    if (!input.property?.address?.trim()) {
      throw new AdminError('VALIDATION_FAILED', 'property_id or property.address is required')
    }
    const geo = input.property.geo ?? null
    const created = await client.query<{ id: string }>(
      `INSERT INTO properties (address, lr_number, latitude, longitude, owner_customer_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [
        input.property.address.trim(),
        input.property.lr_number ?? null,
        geo?.lat ?? null,
        geo?.lng ?? null,
        input.customer_id,
      ],
    )
    propertyId = created.rows[0]!.id
  } else {
    const prop = await client.query<{ id: string }>(`SELECT id FROM properties WHERE id = $1`, [
      propertyId,
    ])
    if (!prop.rows[0]) throw new AdminError('NOT_FOUND', 'Property not found')
  }

  const accountNumber = input.account_number.trim().toUpperCase()
  if (!/^[A-Z0-9][A-Z0-9-]{0,19}$/.test(accountNumber)) {
    throw new AdminError('VALIDATION_FAILED', 'account_number format is invalid')
  }

  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO accounts (
         account_number, customer_id, property_id, tariff_category, opened_on, opening_balance_date
       ) VALUES ($1, $2, $3, $4, $5::date, $6::date)
       RETURNING id`,
      [
        accountNumber,
        input.customer_id,
        propertyId,
        input.tariff_category ?? 'DOMESTIC',
        input.opened_on,
        input.opening_balance_date ?? null,
      ],
    )
    const id = inserted.rows[0]!.id
    await insertAudit(client, {
      staffId: staff.id,
      action: 'account.create',
      entityType: 'account',
      entityId: id,
      newValues: {
        account_number: accountNumber,
        customer_id: input.customer_id,
        property_id: propertyId,
      },
      requestId: input.requestId,
    })
    return getAccountDetail(client, id)
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === '23505'
    ) {
      throw new AdminError('CONFLICT', 'Account number already exists', { cause: error })
    }
    throw error
  }
}

function normalizeVolume(value: string): string {
  const [integer, fraction = ''] = value.split('.')
  return `${integer}.${fraction.padEnd(3, '0').slice(0, 3)}`
}
