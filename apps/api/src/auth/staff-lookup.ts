import type { StaffRole } from '@swums/api-contract'
import { isStaffRole } from './roles'

export interface StaffUserRecord {
  id: string
  email: string
  role: StaffRole
  active: boolean
}

export interface StaffUserLookup {
  findByEmail(email: string): Promise<StaffUserRecord | null>
}

/** In-memory staff directory for tests and local stubs. */
export class FakeStaffUserLookup implements StaffUserLookup {
  private readonly byEmail = new Map<string, StaffUserRecord>()

  set(record: StaffUserRecord): void {
    this.byEmail.set(record.email.toLowerCase(), { ...record, email: record.email.toLowerCase() })
  }

  async findByEmail(email: string): Promise<StaffUserRecord | null> {
    return this.byEmail.get(email.toLowerCase()) ?? null
  }
}

export function parseStaffRole(role: string): StaffRole | null {
  return isStaffRole(role) ? role : null
}
