import type { StaffRole } from '@swums/api-contract'

/**
 * Permission matrix for staff roles (spec §9.2, build plan B1.10).
 * Works with a single admin (ADMIN alone can approve) and with multi-role teams.
 * Fine-grained route wiring lands with each owning item; middleware uses these names.
 */
export const STAFF_ROLES = ['ADMIN', 'BILLING_CLERK', 'SUPPORT', 'MANAGER', 'READER'] as const satisfies readonly StaffRole[]

export type Permission =
  | 'staff:me'
  | 'reader:sync'
  | 'customers:read'
  | 'customers:write'
  | 'billing:run'
  | 'billing:approve'
  | 'payments:read'
  | 'payments:write'
  | 'payments:assign'
  | 'readings:review'
  | 'reports:read'
  | 'settings:write'
  | 'approvals:decide'
  | 'late_fee:force'
  | 'dead_letters:manage'
  | 'data_rights:run'
  | 'notifications:read'
  | 'notifications:manual'

const ALL_PERMISSIONS: readonly Permission[] = [
  'staff:me',
  'reader:sync',
  'customers:read',
  'customers:write',
  'billing:run',
  'billing:approve',
  'payments:read',
  'payments:write',
  'payments:assign',
  'readings:review',
  'reports:read',
  'settings:write',
  'approvals:decide',
  'late_fee:force',
  'dead_letters:manage',
  'data_rights:run',
  'notifications:read',
  'notifications:manual',
]

function setOf(...permissions: Permission[]): ReadonlySet<Permission> {
  return new Set(permissions)
}

/**
 * Role → permissions. ADMIN has every permission so a one-person team can run
 * the system; a second approver is required only when more than one ADMIN exists
 * (enforced later in B2.06 / B3.03, not here).
 */
export const ROLE_PERMISSIONS: Record<StaffRole, ReadonlySet<Permission>> = {
  ADMIN: new Set(ALL_PERMISSIONS),
  BILLING_CLERK: setOf(
    'staff:me',
    'customers:read',
    'billing:run',
    'payments:read',
    'payments:write',
    'payments:assign',
    'readings:review',
    'reports:read',
    'notifications:read',
    'notifications:manual',
  ),
  SUPPORT: setOf(
    'staff:me',
    'customers:read',
    'payments:read',
    'payments:assign',
    'reports:read',
    'notifications:read',
  ),
  MANAGER: setOf(
    'staff:me',
    'customers:read',
    'billing:approve',
    'payments:read',
    'reports:read',
    'approvals:decide',
    'settings:write',
    'notifications:read',
  ),
  // Reader is Access-authenticated but only for /read/api/* (spec §8.1, §9.1).
  READER: setOf('reader:sync'),
}

export function roleHasPermission(role: StaffRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission)
}

export function isStaffRole(value: string): value is StaffRole {
  return (STAFF_ROLES as readonly string[]).includes(value)
}
