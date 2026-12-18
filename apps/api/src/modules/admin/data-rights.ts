/**
 * B3.03 Kenya DPA data-rights (spec §9.4): ACCESS export, CORRECTION, DELETION (anonymise).
 * Financial/ledger/invoice rows are never deleted or rewritten (INV-01 / INV-02 / INV-05).
 */

import type { DataRightsKind } from '@swums/api-contract'
import { randomUUID } from 'node:crypto'
import type { Clock } from '../../clock'
import type { SqlClient } from '../ledger'
import { insertAudit, resolveStaff } from './audit'
import { anonymisedPhone, getCustomer360 } from './customers'
import { AdminError } from './errors'
import { formatTimestamp } from './time'

export type DataRightsResult = {
  request_id: string
  kind: DataRightsKind
  /** Present for ACCESS — structured personal-data bundle. */
  export?: Record<string, unknown>
}

export async function runCustomerDataRights(
  client: SqlClient,
  input: {
    customerId: string
    kind: DataRightsKind
    reason: string
    correction?: Record<string, string>
    actorEmail: string
    requestId?: string | null
    clock: Clock
  },
): Promise<DataRightsResult> {
  const staff = await resolveStaff(client, input.actorEmail).catch(() => {
    throw new AdminError('VALIDATION_FAILED', `Active staff user not found for ${input.actorEmail}`)
  })
  const reason = input.reason.trim()
  if (reason.length < 3) throw new AdminError('VALIDATION_FAILED', 'reason is required')

  const customer = await client.query<{ id: string }>(`SELECT id FROM customers WHERE id = $1`, [
    input.customerId,
  ])
  if (!customer.rows[0]) throw new AdminError('NOT_FOUND', 'Customer not found')

  const requestId = randomUUID()

  if (input.kind === 'ACCESS') {
    const bundle = await buildAccessExport(client, input.customerId, input.clock)
    await insertAudit(client, {
      staffId: staff.id,
      action: 'data_rights.access',
      entityType: 'customer',
      entityId: input.customerId,
      reason,
      newValues: { request_id: requestId, fields: Object.keys(bundle) },
      requestId: input.requestId,
    })
    return { request_id: requestId, kind: 'ACCESS', export: bundle }
  }

  if (input.kind === 'CORRECTION') {
    if (!input.correction || Object.keys(input.correction).length === 0) {
      throw new AdminError('VALIDATION_FAILED', 'correction fields are required for CORRECTION')
    }
    const allowed = new Set(['name', 'phone', 'email', 'status'])
    const updates: Record<string, string | null> = {}
    for (const [key, value] of Object.entries(input.correction)) {
      if (!allowed.has(key)) {
        throw new AdminError('VALIDATION_FAILED', `Field ${key} cannot be corrected via data-rights`)
      }
      updates[key] = value === '' ? null : value
    }

    const existing = await client.query<{
      name: string
      phone: string | null
      email: string | null
      status: string
    }>(`SELECT name, phone, email, status FROM customers WHERE id = $1 FOR UPDATE`, [input.customerId])
    const row = existing.rows[0]!
    const next = {
      name: updates.name ?? row.name,
      phone: updates.phone !== undefined ? updates.phone : row.phone,
      email: updates.email !== undefined ? updates.email : row.email,
      status: (updates.status as 'ACTIVE' | 'INACTIVE' | undefined) ?? row.status,
    }
    await client.query(
      `UPDATE customers
          SET name = $2, phone = $3, email = $4, status = $5, updated_at = now()
        WHERE id = $1`,
      [input.customerId, next.name, next.phone, next.email, next.status],
    )
    await insertAudit(client, {
      staffId: staff.id,
      action: 'data_rights.correction',
      entityType: 'customer',
      entityId: input.customerId,
      reason,
      oldValues: { fields: Object.keys(updates) },
      newValues: { request_id: requestId, fields: Object.keys(updates) },
      requestId: input.requestId,
    })
    return { request_id: requestId, kind: 'CORRECTION' }
  }

  // DELETION — anonymise PII; keep accounting rows intact.
  const before = await client.query<{
    name: string
    phone: string | null
    email: string | null
    status: string
  }>(`SELECT name, phone, email, status FROM customers WHERE id = $1 FOR UPDATE`, [input.customerId])
  if (!before.rows[0]) throw new AdminError('NOT_FOUND', 'Customer not found')

  const sentinelPhone = anonymisedPhone(input.customerId)
  await client.query(
    `UPDATE customers
        SET name = 'Anonymised Customer',
            phone = $2,
            email = NULL,
            id_number_ciphertext = NULL,
            id_number_hmac = NULL,
            status = 'INACTIVE',
            updated_at = now()
      WHERE id = $1`,
    [input.customerId, sentinelPhone],
  )

  // Redact property addresses owned by / billed for this customer — not ledger.
  await client.query(
    `UPDATE properties
        SET address = 'REDACTED',
            lr_number = NULL,
            latitude = NULL,
            longitude = NULL,
            updated_at = now()
      WHERE owner_customer_id = $1
         OR id IN (SELECT property_id FROM accounts WHERE customer_id = $1)`,
    [input.customerId],
  )

  // Best-effort unlink if CustomerIdentity table exists (B3.01 / 0018 may land later).
  // Use a savepoint so a missing table does not abort the outer transaction.
  await client.query('SAVEPOINT data_rights_unlink')
  try {
    await client.query(
      `UPDATE customer_identities
          SET unlinked_at = now()
        WHERE customer_id = $1 AND unlinked_at IS NULL`,
      [input.customerId],
    )
    await client.query('RELEASE SAVEPOINT data_rights_unlink')
  } catch {
    await client.query('ROLLBACK TO SAVEPOINT data_rights_unlink')
  }

  await insertAudit(client, {
    staffId: staff.id,
    action: 'data_rights.deletion',
    entityType: 'customer',
    entityId: input.customerId,
    reason,
    oldValues: { name: '***', phone: '***', email: before.rows[0].email ? '***' : null },
    newValues: { request_id: requestId, anonymised: true, phone: 'sentinel' },
    requestId: input.requestId,
  })

  return { request_id: requestId, kind: 'DELETION' }
}

async function buildAccessExport(
  client: SqlClient,
  customerId: string,
  clock: Clock,
): Promise<Record<string, unknown>> {
  const detail = await getCustomer360(client, customerId)

  return {
    customer: {
      id: detail.id,
      name: detail.name,
      phone: detail.phone,
      email: detail.email,
      status: detail.status,
    },
    accounts: detail.accounts,
    properties: detail.properties,
    meters: detail.meters,
    recent_readings: detail.recent_readings.map((r) => ({
      id: r.id,
      meter_id: r.meter_id,
      reading_date: r.reading_date,
      reading_value: r.reading_value,
      status: r.status,
    })),
    invoices: detail.invoices,
    payments: detail.payments.map((p) => ({
      id: p.id,
      account_id: p.account_id,
      amount_kes: p.amount_kes,
      method: p.method,
      paid_at: p.paid_at,
      status: p.status,
      transaction_ref: p.transaction_ref,
    })),
    notifications: detail.notifications.map((n) => ({
      id: n.id,
      kind: n.kind,
      channel: n.channel,
      status: n.status,
      delivered_at: n.delivered_at,
      created_at: n.created_at,
    })),
    account_balances: detail.account_balances,
    exported_at: formatTimestamp(clock.now()),
    note: 'Financial ledger and invoice rows are retained under tax rules; this export is personal data held for the customer.',
  }
}
