import { describe, expect, it } from 'vitest'
import { ROLE_PERMISSIONS, roleHasPermission, STAFF_ROLES } from '../apps/api/src/auth/roles'

describe('B1.10 RBAC permission matrix', () => {
  it('lists every staff_users role', () => {
    expect([...STAFF_ROLES].sort()).toEqual(['ADMIN', 'BILLING_CLERK', 'MANAGER', 'READER', 'SUPPORT'])
  })

  it('gives ADMIN every permission so a single-admin team can operate', () => {
    expect(roleHasPermission('ADMIN', 'billing:approve')).toBe(true)
    expect(roleHasPermission('ADMIN', 'late_fee:force')).toBe(true)
    expect(roleHasPermission('ADMIN', 'reader:sync')).toBe(true)
    expect(roleHasPermission('ADMIN', 'staff:me')).toBe(true)
  })

  it('keeps READER off desk permissions', () => {
    expect(roleHasPermission('READER', 'reader:sync')).toBe(true)
    expect(roleHasPermission('READER', 'staff:me')).toBe(false)
    expect(roleHasPermission('READER', 'billing:run')).toBe(false)
  })

  it('splits clerk, support and manager without granting owner-only actions', () => {
    expect(roleHasPermission('BILLING_CLERK', 'billing:run')).toBe(true)
    expect(roleHasPermission('BILLING_CLERK', 'late_fee:force')).toBe(false)
    expect(roleHasPermission('BILLING_CLERK', 'notifications:manual')).toBe(true)
    expect(roleHasPermission('SUPPORT', 'customers:read')).toBe(true)
    expect(roleHasPermission('SUPPORT', 'settings:write')).toBe(false)
    expect(roleHasPermission('SUPPORT', 'notifications:read')).toBe(true)
    expect(roleHasPermission('SUPPORT', 'notifications:manual')).toBe(false)
    expect(roleHasPermission('MANAGER', 'approvals:decide')).toBe(true)
    expect(roleHasPermission('MANAGER', 'billing:run')).toBe(false)
    expect(roleHasPermission('MANAGER', 'notifications:read')).toBe(true)
  })

  it('covers every role in ROLE_PERMISSIONS', () => {
    for (const role of STAFF_ROLES) {
      expect(ROLE_PERMISSIONS[role].size).toBeGreaterThan(0)
    }
  })
})
