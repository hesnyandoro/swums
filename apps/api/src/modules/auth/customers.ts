/**
 * Customer lookups for Auth hooks (B2.05). Hooks only need phone → active
 * Customer and that customer's account ids (D7: all accounts under one
 * customer). CustomerIdentity link/unlink remains B3.01.
 */

import type { SqlClient } from '../ledger/types'
import { InvalidKenyaMsisdnError, normalizeKenyaMsisdn } from '../payments/phone'

export type ActiveCustomerByPhone = {
  customerId: string
  phone: string
  status: string
  accountIds: string[]
}

export interface CustomerPhoneLookup {
  findActiveByPhone(phone: string): Promise<ActiveCustomerByPhone | null>
}

/** In-memory lookup for hook unit tests (no Postgres). */
export class FakeCustomerPhoneLookup implements CustomerPhoneLookup {
  private readonly byPhone = new Map<string, ActiveCustomerByPhone>()

  set(record: ActiveCustomerByPhone): void {
    this.byPhone.set(record.phone, record)
  }

  clear(): void {
    this.byPhone.clear()
  }

  async findActiveByPhone(phone: string): Promise<ActiveCustomerByPhone | null> {
    let canonical: string
    try {
      canonical = normalizeKenyaMsisdn(phone)
    } catch {
      return null
    }
    const row = this.byPhone.get(canonical)
    if (!row || row.status !== 'ACTIVE') return null
    return row
  }
}

export class PostgresCustomerPhoneLookup implements CustomerPhoneLookup {
  constructor(private readonly client: SqlClient) {}

  async findActiveByPhone(phone: string): Promise<ActiveCustomerByPhone | null> {
    let canonical: string
    try {
      canonical = normalizeKenyaMsisdn(phone)
    } catch (error) {
      if (error instanceof InvalidKenyaMsisdnError) return null
      throw error
    }

    const customer = await this.client.query<{
      id: string
      phone: string
      status: string
    }>(
      `SELECT id, phone, status
         FROM customers
        WHERE phone = $1
        LIMIT 1`,
      [canonical],
    )
    const row = customer.rows[0]
    if (!row || row.status !== 'ACTIVE' || !row.phone) return null

    const accounts = await this.client.query<{ id: string }>(
      `SELECT id
         FROM accounts
        WHERE customer_id = $1 AND status = 'ACTIVE'
        ORDER BY account_number ASC`,
      [row.id],
    )

    return {
      customerId: row.id,
      phone: row.phone,
      status: row.status,
      accountIds: accounts.rows.map((a) => a.id),
    }
  }
}

/**
 * Accept 07… / 01… / 254… / +254… and return canonical +254…, or null when
 * the value cannot be a Kenyan mobile (unknown-phone copy must not leak).
 */
export function tryNormalizeKenyaPhone(input: string): string | null {
  try {
    return normalizeKenyaMsisdn(input)
  } catch {
    return null
  }
}
