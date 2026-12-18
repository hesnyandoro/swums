/**
 * B3.03 Customer list, Customer 360, create/update.
 */

import type {
  Account,
  Customer,
  Customer360,
  CustomerMeter,
  InvoiceSummary,
  Notification,
  Payment,
  Property,
  Reading,
} from '@swums/api-contract'
import { accountBalance, formatLedgerMoney, parseLedgerMoney, type SqlClient } from '../ledger'
import { insertAudit, resolveStaff } from './audit'
import { AdminError } from './errors'
import { decodeCursor, encodeCursor, formatDateOnly, formatTimestamp } from './time'

const PHONE_RE = /^\+254[17][0-9]{8}$/

export type ListCustomersQuery = {
  limit?: number
  cursor?: string
  q?: string
}

/** Customer DTO that allows a synthetic anonymised phone when DB phone is null. */
function mapCustomerAllowingSentinel(row: {
  id: string
  name: string
  phone: string | null
  email: string | null
  status: 'ACTIVE' | 'INACTIVE'
}): Customer {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone ?? anonymisedPhone(row.id),
    email: row.email,
    status: row.status,
  }
}

/** Deterministic Kenya MSISDN sentinel that satisfies customers_phone_format. */
export function anonymisedPhone(customerId: string): string {
  const digits = [...customerId.replace(/-/g, '').slice(0, 8)]
    .map((c) => {
      const n = Number.parseInt(c, 16)
      return String(Number.isFinite(n) ? n % 10 : 0)
    })
    .join('')
    .padEnd(8, '0')
    .slice(0, 8)
  return `+2541${digits}`
}

export async function listCustomers(
  client: SqlClient,
  query: ListCustomersQuery,
): Promise<{ items: Customer[]; next_cursor: string | null }> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200)
  const params: unknown[] = []
  const where: string[] = []

  if (query.q?.trim()) {
    params.push(`%${query.q.trim().toLowerCase()}%`)
    where.push(
      `(lower(c.name) LIKE $${params.length} OR lower(coalesce(c.phone, '')) LIKE $${params.length} OR lower(coalesce(c.email, '')) LIKE $${params.length})`,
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
    where.push(`(c.created_at, c.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`)
  }

  params.push(limit + 1)
  const result = await client.query<{
    id: string
    name: string
    phone: string | null
    email: string | null
    status: 'ACTIVE' | 'INACTIVE'
    created_at: Date | string
  }>(
    `SELECT c.id, c.name, c.phone, c.email, c.status, c.created_at
       FROM customers c
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT $${params.length}`,
    params,
  )

  const hasMore = result.rows.length > limit
  const page = hasMore ? result.rows.slice(0, limit) : result.rows
  const last = page[page.length - 1]
  return {
    items: page.map(mapCustomerAllowingSentinel),
    next_cursor: hasMore && last ? encodeCursor(formatTimestamp(last.created_at), last.id) : null,
  }
}

export async function createCustomer(
  client: SqlClient,
  input: {
    name: string
    phone?: string | null
    email?: string | null
    status?: 'ACTIVE' | 'INACTIVE'
    actorEmail: string
    requestId?: string | null
  },
): Promise<Customer> {
  const staff = await resolveStaff(client, input.actorEmail).catch(() => {
    throw new AdminError('VALIDATION_FAILED', `Active staff user not found for ${input.actorEmail}`)
  })
  const name = input.name.trim()
  if (!name) throw new AdminError('VALIDATION_FAILED', 'name is required')
  const phone = input.phone === undefined ? null : input.phone
  if (phone !== null && !PHONE_RE.test(phone)) {
    throw new AdminError('VALIDATION_FAILED', 'phone must be +254[17]XXXXXXXX')
  }
  const email = input.email === undefined ? null : input.email
  const status = input.status ?? 'ACTIVE'

  try {
    const inserted = await client.query<{
      id: string
      name: string
      phone: string | null
      email: string | null
      status: 'ACTIVE' | 'INACTIVE'
    }>(
      `INSERT INTO customers (name, phone, email, status)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, phone, email, status`,
      [name, phone, email, status],
    )
    const row = inserted.rows[0]!
    await insertAudit(client, {
      staffId: staff.id,
      action: 'customer.create',
      entityType: 'customer',
      entityId: row.id,
      newValues: { name: row.name, phone: row.phone ? '***' : null, email: row.email ? '***' : null, status: row.status },
      requestId: input.requestId,
    })
    return mapCustomerAllowingSentinel(row)
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AdminError('CONFLICT', 'Phone or e-mail already in use', { cause: error })
    }
    throw error
  }
}

export async function updateCustomer(
  client: SqlClient,
  input: {
    customerId: string
    name?: string
    phone?: string | null
    email?: string | null
    status?: 'ACTIVE' | 'INACTIVE'
    actorEmail: string
    requestId?: string | null
  },
): Promise<Customer> {
  const staff = await resolveStaff(client, input.actorEmail).catch(() => {
    throw new AdminError('VALIDATION_FAILED', `Active staff user not found for ${input.actorEmail}`)
  })
  const existing = await client.query<{
    id: string
    name: string
    phone: string | null
    email: string | null
    status: 'ACTIVE' | 'INACTIVE'
  }>(`SELECT id, name, phone, email, status FROM customers WHERE id = $1 FOR UPDATE`, [input.customerId])
  const row = existing.rows[0]
  if (!row) throw new AdminError('NOT_FOUND', 'Customer not found')

  const next = {
    name: input.name !== undefined ? input.name.trim() : row.name,
    phone: input.phone !== undefined ? input.phone : row.phone,
    email: input.email !== undefined ? input.email : row.email,
    status: input.status ?? row.status,
  }
  if (!next.name) throw new AdminError('VALIDATION_FAILED', 'name is required')
  if (next.phone !== null && !PHONE_RE.test(next.phone)) {
    throw new AdminError('VALIDATION_FAILED', 'phone must be +254[17]XXXXXXXX')
  }

  try {
    const updated = await client.query<{
      id: string
      name: string
      phone: string | null
      email: string | null
      status: 'ACTIVE' | 'INACTIVE'
    }>(
      `UPDATE customers
          SET name = $2, phone = $3, email = $4, status = $5, updated_at = now()
        WHERE id = $1
        RETURNING id, name, phone, email, status`,
      [input.customerId, next.name, next.phone, next.email, next.status],
    )
    const out = updated.rows[0]!
    await insertAudit(client, {
      staffId: staff.id,
      action: 'customer.update',
      entityType: 'customer',
      entityId: out.id,
      oldValues: { name: row.name, phone: '***', email: row.email ? '***' : null, status: row.status },
      newValues: { name: out.name, phone: '***', email: out.email ? '***' : null, status: out.status },
      requestId: input.requestId,
    })
    return mapCustomerAllowingSentinel(out)
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AdminError('CONFLICT', 'Phone or e-mail already in use', { cause: error })
    }
    throw error
  }
}

export async function getCustomer360(client: SqlClient, customerId: string): Promise<Customer360> {
  const customerRow = await client.query<{
    id: string
    name: string
    phone: string | null
    email: string | null
    status: 'ACTIVE' | 'INACTIVE'
  }>(`SELECT id, name, phone, email, status FROM customers WHERE id = $1`, [customerId])
  const customer = customerRow.rows[0]
  if (!customer) throw new AdminError('NOT_FOUND', 'Customer not found')

  const accountsResult = await client.query<{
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
  }>(
    `SELECT a.id, a.account_number, a.customer_id, a.property_id, p.address AS property_address,
            a.status, a.tariff_category, a.opened_on, a.closed_on, a.opening_balance_date
       FROM accounts a
       JOIN properties p ON p.id = a.property_id
      WHERE a.customer_id = $1
      ORDER BY a.opened_on DESC, a.id`,
    [customerId],
  )
  const accounts: Account[] = accountsResult.rows.map((row) => ({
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
  }))

  const propertiesResult = await client.query<{
    id: string
    address: string
    lr_number: string | null
    latitude: string | null
    longitude: string | null
  }>(
    `SELECT DISTINCT p.id, p.address, p.lr_number, p.latitude::text AS latitude, p.longitude::text AS longitude
       FROM properties p
       LEFT JOIN accounts a ON a.property_id = p.id
      WHERE p.owner_customer_id = $1 OR a.customer_id = $1
      ORDER BY p.address`,
    [customerId],
  )
  const properties: Property[] = propertiesResult.rows.map((row) => ({
    id: row.id,
    address: row.address,
    lr_number: row.lr_number,
    geo:
      row.latitude !== null && row.longitude !== null
        ? { lat: Number(row.latitude), lng: Number(row.longitude) }
        : null,
  }))

  const accountIds = accounts.map((a) => a.id)
  const account_balances = []
  for (const account of accounts) {
    const balance = await accountBalance(client, account.id)
    account_balances.push({
      account_id: account.id,
      account_number: account.account_number,
      balance,
    })
  }

  const meters: CustomerMeter[] =
    accountIds.length === 0
      ? []
      : (
          await client.query<{
            id: string
            serial_number: string
            make: string | null
            model: string | null
            installation_date: Date | string | null
            property_id: string | null
            dial_digits: number
            initial_reading_m3: string
            status: CustomerMeter['status']
            account_id: string | null
            from_date: Date | string | null
            to_date: Date | string | null
          }>(
            `SELECT m.id, m.serial_number, m.make, m.model, m.installation_date, m.property_id,
                    m.dial_digits, m.initial_reading_m3::text AS initial_reading_m3, m.status,
                    ma.account_id, ma.from_date, ma.to_date
               FROM meters m
               JOIN meter_assignments ma ON ma.meter_id = m.id
              WHERE ma.account_id = ANY($1::uuid[])
              ORDER BY ma.from_date DESC, m.serial_number`,
            [accountIds],
          )
        ).rows.map((row) => ({
          id: row.id,
          serial_number: row.serial_number,
          make: row.make,
          model: row.model,
          installation_date: formatDateOnly(row.installation_date ?? '1970-01-01'),
          property_id: row.property_id ?? accounts[0]!.property_id,
          dial_digits: row.dial_digits,
          initial_reading_m3: normalizeVolume(row.initial_reading_m3),
          status: row.status,
          account_id: row.account_id,
          from_date: row.from_date ? formatDateOnly(row.from_date) : null,
          to_date: row.to_date ? formatDateOnly(row.to_date) : null,
        }))

  const meterIds = [...new Set(meters.map((m) => m.id))]
  const recent_readings: Reading[] =
    meterIds.length === 0
      ? []
      : (
          await client.query<{
            id: string
            meter_id: string
            reading_value: string | null
            reading_date: Date | string
            round_date: Date | string
            consumption_m3: string | null
            status: Reading['status']
            source: Reading['source']
            exception_code: Reading['exception_code']
            flags: string[] | null
            client_reading_id: string | null
            captured_at_device: Date | string | null
            received_at_server: Date | string
            photo_r2_key: string | null
          }>(
            `SELECT id, meter_id, reading_value::text AS reading_value, reading_date, round_date,
                    consumption_m3::text AS consumption_m3, status, source, exception_code, flags,
                    client_reading_id, captured_at_device, received_at_server, photo_r2_key
               FROM meter_readings
              WHERE meter_id = ANY($1::uuid[])
              ORDER BY reading_date DESC, received_at_server DESC
              LIMIT 25`,
            [meterIds],
          )
        ).rows.map((row) => ({
          id: row.id,
          meter_id: row.meter_id,
          reading_value: row.reading_value === null ? null : normalizeVolume(row.reading_value),
          reading_date: formatDateOnly(row.reading_date),
          round_date: formatDateOnly(row.round_date),
          consumption_m3: row.consumption_m3 === null ? null : normalizeVolume(row.consumption_m3),
          status: row.status,
          source: row.source,
          exception_code: row.exception_code,
          flags: (row.flags ?? []).filter(
            (f): f is Reading['flags'][number] =>
              f === 'CLOCK_SKEW' || f === 'GPS_DISTANCE' || f === 'PREVIOUS_MISMATCH' || f === 'PHOTO_PENDING',
          ),
          client_reading_id: row.client_reading_id,
          captured_at_device: row.captured_at_device ? formatTimestamp(row.captured_at_device) : null,
          received_at_server: formatTimestamp(row.received_at_server),
          photo_ref: row.photo_r2_key,
        }))

  const invoices: InvoiceSummary[] =
    accountIds.length === 0
      ? []
      : (
          await client.query<{
            id: string
            invoice_number: string
            account_id: string
            account_number: string
            billing_period: string
            total_amount_kes: string
            due_date: Date | string
            status: InvoiceSummary['status']
            posted_at: Date | string | null
            pdf_r2_key: string | null
            allocated: string
          }>(
            `SELECT i.id, i.invoice_number, i.account_id, a.account_number, i.billing_period,
                    i.total_amount_kes::text AS total_amount_kes, i.due_date, i.status, i.posted_at, i.pdf_r2_key,
                    coalesce((
                      SELECT sum(al.amount_kes)::text
                        FROM ledger_entries le
                        JOIN allocations al ON al.debit_entry_id = le.id
                       WHERE le.entry_type = 'INVOICE'
                         AND le.reference_type = 'INVOICE'
                         AND le.reference_id = i.id
                    ), '0') AS allocated
               FROM invoices i
               JOIN accounts a ON a.id = i.account_id
              WHERE i.account_id = ANY($1::uuid[])
                AND i.status = 'POSTED'
              ORDER BY i.posted_at DESC NULLS LAST, i.id DESC
              LIMIT 25`,
            [accountIds],
          )
        ).rows.map((row) => {
          const total = parseLedgerMoney(
            row.total_amount_kes.includes('.') ? row.total_amount_kes : `${row.total_amount_kes}.00`,
            'total',
            { allowZero: true },
          )
          const allocated = parseLedgerMoney(
            row.allocated.includes('.') ? row.allocated : `${row.allocated}.00`,
            'allocated',
            { allowZero: true },
          )
          let payment_status: InvoiceSummary['payment_status'] = 'UNPAID'
          if (allocated >= total && total > 0n) payment_status = 'PAID'
          else if (allocated > 0n) payment_status = 'PARTIAL'
          return {
            id: row.id,
            invoice_number: row.invoice_number,
            account_id: row.account_id,
            account_number: row.account_number,
            billing_period: row.billing_period,
            total_amount_kes: String(total / 100n),
            due_date: formatDateOnly(row.due_date),
            status: row.status,
            payment_status,
            posted_at: row.posted_at ? formatTimestamp(row.posted_at) : null,
            pdf_available: Boolean(row.pdf_r2_key),
          }
        })

  const payments: Payment[] =
    accountIds.length === 0
      ? []
      : (
          await client.query<{
            id: string
            account_id: string | null
            amount_kes: string
            method: Payment['method']
            transaction_ref: string | null
            paid_at: Date | string
            status: Payment['status']
            review_reason: Payment['review_reason']
            entered_by_email: string | null
            dismissed_at: Date | string | null
            dismissed_by_email: string | null
            dismiss_reason: string | null
          }>(
            `SELECT p.id, p.account_id, p.amount_kes::text AS amount_kes, p.method, p.transaction_ref,
                    p.paid_at, p.status, p.review_reason, e.email AS entered_by_email,
                    p.dismissed_at, d.email AS dismissed_by_email, p.dismiss_reason
               FROM payments p
               LEFT JOIN staff_users e ON e.id = p.entered_by
               LEFT JOIN staff_users d ON d.id = p.dismissed_by
              WHERE p.account_id = ANY($1::uuid[])
              ORDER BY p.paid_at DESC, p.id DESC
              LIMIT 25`,
            [accountIds],
          )
        ).rows.map((row) => ({
          id: row.id,
          account_id: row.account_id,
          amount_kes: wholeShillings(row.amount_kes),
          method: row.method,
          transaction_ref: row.transaction_ref,
          bill_ref: null,
          paid_at: formatTimestamp(row.paid_at),
          status: row.status,
          review_reason: row.review_reason,
          entered_by: row.entered_by_email,
          dismissed_at: row.dismissed_at ? formatTimestamp(row.dismissed_at) : null,
          dismissed_by: row.dismissed_by_email,
          dismiss_reason: row.dismiss_reason,
        }))

  const notifications: Notification[] =
    accountIds.length === 0
      ? []
      : (
          await client.query<{
            id: string
            account_id: string | null
            period: string | null
            kind: Notification['kind']
            channel: Notification['channel']
            status: Notification['status']
            provider_message_id: string | null
            provider_status_code: string | null
            dlr_status: Notification['dlr_status']
            dlr_failure_reason: string | null
            delivered_at: Date | string | null
            cost: string | null
            recorded_by_email: string | null
            recorded_at: Date | string | null
            created_at: Date | string
          }>(
            `SELECT n.id, n.account_id, n.period, n.kind, n.channel, n.status,
                    n.provider_message_id, n.provider_status_code, n.dlr_status, n.dlr_failure_reason,
                    n.delivered_at, n.cost::text AS cost, s.email AS recorded_by_email, n.recorded_at, n.created_at
               FROM notifications n
               LEFT JOIN staff_users s ON s.id = n.recorded_by
              WHERE n.account_id = ANY($1::uuid[])
              ORDER BY n.created_at DESC, n.id DESC
              LIMIT 25`,
            [accountIds],
          )
        ).rows.map((row) => ({
          id: row.id,
          account_id: row.account_id,
          period: row.period,
          kind: row.kind,
          channel: row.channel,
          status: row.status,
          provider_message_id: row.provider_message_id,
          provider_status_code:
            row.provider_status_code === null || row.provider_status_code === ''
              ? null
              : Number(row.provider_status_code),
          dlr_status: row.dlr_status,
          dlr_failure_reason: row.dlr_failure_reason,
          delivered_at: row.delivered_at ? formatTimestamp(row.delivered_at) : null,
          cost: row.cost,
          recorded_by: row.recorded_by_email,
          recorded_at: row.recorded_at ? formatTimestamp(row.recorded_at) : null,
          created_at: formatTimestamp(row.created_at),
        }))

  const auditResult = await client.query<{
    id: string
    occurred_at: Date | string
    actor_kind: 'STAFF' | 'CUSTOMER' | 'SYSTEM'
    actor_email: string | null
    action: string
    entity_type: string
    entity_id: string
    reason: string | null
  }>(
    `SELECT al.id::text AS id, al.occurred_at, al.actor_kind, s.email AS actor_email,
            al.action, al.entity_type, al.entity_id, al.reason
       FROM audit_log al
       LEFT JOIN staff_users s ON s.id = al.actor_staff_id
      WHERE (al.entity_type = 'customer' AND al.entity_id = $1)
         OR (al.entity_type = 'account' AND al.entity_id = ANY($2::text[]))
      ORDER BY al.occurred_at DESC, al.id DESC
      LIMIT 25`,
    [customerId, accountIds],
  )

  return {
    ...mapCustomerAllowingSentinel(customer),
    accounts,
    properties,
    notifications,
    meters,
    recent_readings,
    invoices,
    payments,
    account_balances,
    audit_entries: auditResult.rows.map((row) => ({
      id: row.id,
      occurred_at: formatTimestamp(row.occurred_at),
      actor_kind: row.actor_kind,
      actor: row.actor_email,
      action: row.action,
      entity_type: row.entity_type,
      entity_id: row.entity_id,
      reason: row.reason,
    })),
  }
}

function normalizeVolume(value: string): string {
  const [integer, fraction = ''] = value.split('.')
  return `${integer}.${fraction.padEnd(3, '0').slice(0, 3)}`
}

function wholeShillings(amountKes: string): string {
  const match = /^(0|[1-9]\d*)(?:\.0{1,2})?$/.exec(amountKes)
  if (!match?.[1]) {
    // Fall back: truncate to whole for display if cents somehow present.
    return amountKes.split('.')[0] ?? amountKes
  }
  return match[1]
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === '23505',
  )
}

// silence unused import if tree-shaken differently
void formatLedgerMoney
