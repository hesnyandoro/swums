/**
 * CustomerIdentity link / unlink (B3.01, INV-16, D7).
 *
 * Link: phone on the JWT must match the Customer who owns the submitted
 * account number; partial unique index rejects a second active link for the
 * same Supabase subject. linked_at comes from AsOfClock (never raw Date).
 *
 * Unlink: sets unlinked_at; never deletes the Supabase Auth user. Spec §9.1
 * names admin phone-change / no-ACTIVE-accounts as the callers; tests and
 * future admin APIs share this routine.
 */

import type { Clock } from '../../clock'
import type { ActiveCustomerLink, CustomerLinkLookup } from '../../auth/customer-auth'
import type { SqlClient } from '../ledger/types'
import { PortalError } from './errors'
import { formatPortalTimestamp } from './time'

export const CUSTOMER_IDENTITY_PROVIDER = 'supabase' as const

export type CustomerIdentityRow = {
  id: string
  provider: string
  subject: string
  customer_id: string
  verified_phone: string
  linked_at: Date
  unlinked_at: Date | null
}

export type PortalCustomerDto = {
  id: string
  name: string
  phone: string
  email: string | null
  status: 'ACTIVE' | 'INACTIVE'
}

export type PortalAccountDto = {
  id: string
  account_number: string
  customer_id: string
  property_id: string
  property_address: string
  status: 'ACTIVE' | 'CLOSED'
  tariff_category: string
  opened_on: string
  closed_on: string | null
  opening_balance_date: string | null
}

export type PortalMeDto = {
  customer: PortalCustomerDto
  accounts: PortalAccountDto[]
}

export type LinkResultDto = PortalMeDto & { linked_at: string }

/** Active CustomerIdentity join for portal middleware (INV-16 re-check). */
export async function findActiveCustomerLink(
  client: SqlClient,
  subject: string,
): Promise<ActiveCustomerLink | null> {
  const result = await client.query<{
    customer_id: string
    verified_phone: string
    customer_phone: string | null
    linked_at: Date | string
  }>(
    `SELECT ci.customer_id,
            ci.verified_phone,
            c.phone AS customer_phone,
            ci.linked_at
       FROM customer_identities ci
       JOIN customers c ON c.id = ci.customer_id
      WHERE ci.provider = $1
        AND ci.subject = $2
        AND ci.unlinked_at IS NULL
      LIMIT 1`,
    [CUSTOMER_IDENTITY_PROVIDER, subject],
  )
  const row = result.rows[0]
  if (!row || !row.customer_phone) return null
  return {
    customer_id: row.customer_id,
    verified_phone: row.verified_phone,
    customer_phone: row.customer_phone,
    linked_at: row.linked_at instanceof Date ? row.linked_at : new Date(row.linked_at),
  }
}

/** Postgres-backed CustomerLinkLookup for Worker / integration tests. */
export class PostgresCustomerLinkLookup implements CustomerLinkLookup {
  constructor(private readonly client: SqlClient) {}

  findActiveBySubject(subject: string): Promise<ActiveCustomerLink | null> {
    return findActiveCustomerLink(this.client, subject)
  }
}

export async function loadPortalMe(client: SqlClient, customerId: string): Promise<PortalMeDto> {
  const customer = await client.query<{
    id: string
    name: string
    phone: string | null
    email: string | null
    status: 'ACTIVE' | 'INACTIVE'
  }>(
    `SELECT id, name, phone, email, status
       FROM customers
      WHERE id = $1`,
    [customerId],
  )
  const row = customer.rows[0]
  if (!row || !row.phone) {
    throw new PortalError('NOT_FOUND', 'Customer not found')
  }

  const accounts = await listPortalAccountsForCustomer(client, customerId)
  return {
    customer: {
      id: row.id,
      name: row.name,
      phone: row.phone,
      email: row.email,
      status: row.status,
    },
    accounts,
  }
}

/** D7: every ACTIVE account owned by the linked customer_id. */
export async function listPortalAccountsForCustomer(
  client: SqlClient,
  customerId: string,
): Promise<PortalAccountDto[]> {
  const result = await client.query<{
    id: string
    account_number: string
    customer_id: string
    property_id: string
    property_address: string
    status: 'ACTIVE' | 'CLOSED'
    tariff_category: string
    opened_on: Date | string
    closed_on: Date | string | null
    opening_balance_date: Date | string | null
  }>(
    `SELECT a.id, a.account_number, a.customer_id, a.property_id,
            p.address AS property_address, a.status, a.tariff_category,
            a.opened_on, a.closed_on, a.opening_balance_date
       FROM accounts a
       JOIN properties p ON p.id = a.property_id
      WHERE a.customer_id = $1 AND a.status = 'ACTIVE'
      ORDER BY a.account_number ASC`,
    [customerId],
  )
  return result.rows.map((row) => ({
    id: row.id,
    account_number: row.account_number,
    customer_id: row.customer_id,
    property_id: row.property_id,
    property_address: row.property_address,
    status: row.status,
    tariff_category: row.tariff_category,
    opened_on: toDate(row.opened_on),
    closed_on: row.closed_on ? toDate(row.closed_on) : null,
    opening_balance_date: row.opening_balance_date ? toDate(row.opening_balance_date) : null,
  }))
}

export type LinkAccountInput = {
  subject: string
  verifiedPhone: string
  accountNumber: string
  clock: Clock
  /** Optional request id for audit_log. */
  requestId?: string
}

/**
 * INV-16 link: verify phone owns the account number, insert CustomerIdentity
 * with linked_at = clock.now(), write audit_log. Partial unique index → ALREADY_LINKED.
 */
export async function linkPortalAccount(
  client: SqlClient,
  input: LinkAccountInput,
): Promise<LinkResultDto> {
  const existing = await findActiveCustomerLink(client, input.subject)
  if (existing) {
    throw new PortalError('ALREADY_LINKED', 'This sign-in already has an active link')
  }

  const account = await client.query<{
    account_id: string
    customer_id: string
    customer_phone: string | null
    customer_status: string
    account_status: string
  }>(
    `SELECT a.id AS account_id,
            a.customer_id,
            c.phone AS customer_phone,
            c.status AS customer_status,
            a.status AS account_status
       FROM accounts a
       JOIN customers c ON c.id = a.customer_id
      WHERE a.account_number = $1
      LIMIT 1`,
    [input.accountNumber.trim().toUpperCase()],
  )
  const row = account.rows[0]
  if (!row || row.account_status !== 'ACTIVE' || row.customer_status !== 'ACTIVE') {
    throw new PortalError('NOT_FOUND', 'Account not found')
  }
  if (!row.customer_phone || row.customer_phone !== input.verifiedPhone) {
    throw new PortalError('PHONE_MISMATCH', 'Verified phone does not match the customer record')
  }

  const linkedAt = input.clock.now()
  let identityId: string
  try {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO customer_identities (
         provider, subject, customer_id, verified_phone, linked_at
       ) VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [
        CUSTOMER_IDENTITY_PROVIDER,
        input.subject,
        row.customer_id,
        input.verifiedPhone,
        linkedAt.toISOString(),
      ],
    )
    identityId = inserted.rows[0]!.id
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new PortalError('ALREADY_LINKED', 'This sign-in already has an active link')
    }
    throw error
  }

  await client.query(
    `INSERT INTO audit_log (
       actor_kind, actor_customer_id, action, entity_type, entity_id,
       new_values, request_id, occurred_at
     ) VALUES (
       'CUSTOMER', $1, 'identity.link', 'customer_identity', $2,
       $3::jsonb, $4, $5
     )`,
    [
      row.customer_id,
      identityId,
      JSON.stringify({
        subject: input.subject,
        account_number: input.accountNumber.trim().toUpperCase(),
        verified_phone_last3: input.verifiedPhone.slice(-3),
        linked_at: formatPortalTimestamp(linkedAt),
      }),
      input.requestId ?? null,
      linkedAt.toISOString(),
    ],
  )

  const me = await loadPortalMe(client, row.customer_id)
  return { ...me, linked_at: formatPortalTimestamp(linkedAt) }
}

export type UnlinkIdentityInput = {
  /** Unlink the active row for this Supabase subject (resident or test path). */
  subject?: string
  /** Unlink every active row for this customer (admin phone-change path). */
  customerId?: string
  clock: Clock
  reason: string
  /** When set, audit actor is STAFF; otherwise SYSTEM (or CUSTOMER if subject-only). */
  actorStaffId?: string
  actorCustomerId?: string
  requestId?: string
}

/**
 * INV-16 unlink: set unlinked_at on active row(s). Does not touch Auth users.
 * Returns the number of rows unlinked.
 */
export async function unlinkCustomerIdentities(
  client: SqlClient,
  input: UnlinkIdentityInput,
): Promise<number> {
  if (!input.subject && !input.customerId) {
    throw new PortalError('VALIDATION_FAILED', 'subject or customerId is required to unlink')
  }
  const now = input.clock.now()

  const result = await client.query<{ id: string; customer_id: string; subject: string }>(
    `UPDATE customer_identities
        SET unlinked_at = $1
      WHERE unlinked_at IS NULL
        AND provider = $2
        AND ($3::text IS NULL OR subject = $3)
        AND ($4::uuid IS NULL OR customer_id = $4)
      RETURNING id, customer_id, subject`,
    [
      now.toISOString(),
      CUSTOMER_IDENTITY_PROVIDER,
      input.subject ?? null,
      input.customerId ?? null,
    ],
  )

  for (const row of result.rows) {
    const actorKind = input.actorStaffId ? 'STAFF' : input.actorCustomerId ? 'CUSTOMER' : 'SYSTEM'
    await client.query(
      `INSERT INTO audit_log (
         actor_kind, actor_staff_id, actor_customer_id, action, entity_type, entity_id,
         reason, old_values, new_values, request_id, occurred_at
       ) VALUES (
         $1, $2, $3, 'identity.unlink', 'customer_identity', $4,
         $5, $6::jsonb, $7::jsonb, $8, $9
       )`,
      [
        actorKind,
        input.actorStaffId ?? null,
        actorKind === 'CUSTOMER' ? (input.actorCustomerId ?? row.customer_id) : null,
        row.id,
        input.reason,
        JSON.stringify({ subject: row.subject, unlinked_at: null }),
        JSON.stringify({
          subject: row.subject,
          unlinked_at: formatPortalTimestamp(now),
        }),
        input.requestId ?? null,
        now.toISOString(),
      ],
    )
  }

  return result.rows.length
}

export async function updatePortalProfile(
  client: SqlClient,
  customerId: string,
  email: string | null,
  clock: Clock,
): Promise<PortalMeDto> {
  const now = clock.now()
  await client.query(
    `UPDATE customers
        SET email = $2, updated_at = $3
      WHERE id = $1`,
    [customerId, email, now.toISOString()],
  )
  await client.query(
    `INSERT INTO audit_log (
       actor_kind, actor_customer_id, action, entity_type, entity_id,
       new_values, occurred_at
     ) VALUES (
       'CUSTOMER', $1, 'customer.profile_update', 'customer', $1,
       $2::jsonb, $3
     )`,
    [customerId, JSON.stringify({ email }), now.toISOString()],
  )
  return loadPortalMe(client, customerId)
}

function toDate(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10)
  return value.toISOString().slice(0, 10)
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === '23505',
  )
}
