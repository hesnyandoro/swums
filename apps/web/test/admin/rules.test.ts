import { describe, expect, it } from 'vitest'
import { adminCopy } from '../../src/admin/copy'
import { reportsCopy } from '../../src/admin/reports-copy'
import { preferRun } from '../../src/admin/api'
import {
  DUMP_GATE_MS,
  approvalDecision,
  assessDumpGate,
  formatVolumeM3,
  noticeBadge,
  parseStatementCsv,
  paymentMatchBadge,
  showsConflict,
  sumShillings,
  visibleDifferences,
} from '../../src/admin/rules'
import type { BillingRun } from '@swums/api-contract'

const now = new Date('2026-12-17T12:00:00+03:00')

function run(status: BillingRun['status']): BillingRun {
  return {
    id: '80000000-0000-4000-8000-000000000001',
    billing_period: '2026-12',
    status,
    initiated_by: 'clerk@example.com',
    approved_by: null,
    created_at: '2027-01-01T06:00:00+03:00',
    posted_at: null,
    dump_override_reason: null,
    counts: { ok: 0, skipped_needs_reading: 0, error: 0 },
  }
}

describe('staff M2 rules', () => {
  it('treats a dump as fresh only inside the last 2 hours', () => {
    expect(assessDumpGate(null, now)).toEqual({ fresh: false, ageMs: null })
    expect(assessDumpGate('not-a-date', now).fresh).toBe(false)
    expect(assessDumpGate(new Date(now.getTime() + 1_000).toISOString(), now).fresh).toBe(false)
    expect(assessDumpGate(new Date(now.getTime() - DUMP_GATE_MS).toISOString(), now).fresh).toBe(true)
    expect(assessDumpGate(new Date(now.getTime() - DUMP_GATE_MS - 1).toISOString(), now).fresh).toBe(false)
  })

  it('lets one admin approve their own run and blocks a second admin who started it', () => {
    expect(approvalDecision({ adminCount: 1, initiatedBy: 'Clerk@Example.com', currentEmail: 'clerk@example.com' })).toEqual({
      mode: 'single',
      allowed: true,
    })
    expect(approvalDecision({ adminCount: 2, initiatedBy: 'clerk@example.com', currentEmail: ' CLERK@example.com ' })).toEqual({
      mode: 'multi',
      allowed: false,
    })
    expect(approvalDecision({ adminCount: 2, initiatedBy: 'clerk@example.com', currentEmail: 'owner@example.com' })).toEqual({
      mode: 'multi',
      allowed: true,
    })
  })

  it('pads meter volumes to 3 decimal places and sums whole shillings', () => {
    expect(formatVolumeM3('1250.000')).toBe('1250.000')
    expect(formatVolumeM3('12.5')).toBe('12.500')
    expect(formatVolumeM3('1')).toBe('1.000')
    expect(formatVolumeM3('1.2345')).toBeNull()
    expect(sumShillings(['3370', '150', 'nope'])).toBe('3520')
  })

  it('drops cash, bank, and till from a statement preview (INV-13)', () => {
    const rows = parseStatementCsv(
      [
        'method,transaction_ref,amount,paid_at',
        'PAYBILL,TX1,3370,2027-01-14',
        'CASH,TXC,100,2027-01-14',
        'BANK,TXB,200,2027-01-14',
        'TILL,TXT,300,2027-01-14',
        'STK_PUSH,TXS,500,2027-01-14',
        'CHEQUE,TXQ,9,2027-01-14',
      ].join('\n'),
    )
    expect(rows.map((row) => row.transaction_ref)).toEqual(['TX1', 'TXS'])
    expect(visibleDifferences([
      { method: 'PAYBILL', transaction_ref: 'TX1' },
      { method: 'CASH', transaction_ref: 'TXC' },
      { method: 'BANK', transaction_ref: 'TXB' },
      { method: 'TILL', transaction_ref: 'TXT' },
      { method: 'STK_PUSH', transaction_ref: 'TXS' },
    ]).map((row) => row.transaction_ref)).toEqual(['TX1', 'TXS'])
  })

  it('uses the green reconciled badge only for a matched Paybill or STK payment', () => {
    const diffs = new Set(['TX-DIFF'])
    expect(paymentMatchBadge('CASH', 'TXC', diffs)).toBeNull()
    expect(paymentMatchBadge('BANK', 'TXB', diffs)).toBeNull()
    expect(paymentMatchBadge('TILL', 'TXT', diffs)).toBeNull()
    expect(paymentMatchBadge('PAYBILL', 'TX1', null)).toBe('AWAITING_STATEMENT')
    expect(paymentMatchBadge('PAYBILL', 'TX-DIFF', diffs)).toBe('NOT_RECONCILED')
    expect(paymentMatchBadge('STK_PUSH', 'TXS', diffs)).toBe('RECONCILED')
    expect(showsConflict({ exception_code: 'DUPLICATE' })).toBe(true)
    expect(showsConflict({ exception_code: 'NONE' })).toBe(false)
  })

  it('maps delivery reports onto the notice badges', () => {
    expect(noticeBadge({ status: 'SENT', dlr_status: 'Success' })).toBe('DELIVERED')
    expect(noticeBadge({ status: 'SENT', dlr_status: 'Failed' })).toBe('FAILED')
    expect(noticeBadge({ status: 'FAILED', dlr_status: null })).toBe('FAILED')
    expect(noticeBadge({ status: 'PENDING', dlr_status: null })).toBe('PENDING')
    expect(noticeBadge({ status: 'SENDING', dlr_status: 'Submitted' })).toBe('SENDING')
    expect(noticeBadge({ status: 'SENT', dlr_status: 'Sent' })).toBe('SENT')
  })

  it('keeps a later billing-run status when the mock list is still behind', () => {
    expect(preferRun(run('CALCULATED'), run('APPROVED'))?.status).toBe('APPROVED')
    expect(preferRun(run('APPROVED'), run('CALCULATED'))?.status).toBe('APPROVED')
    expect(preferRun(run('POSTED'), { ...run('CANCELLED') })?.status).toBe('CANCELLED')
  })

  it('covers every admin string in en-KE and sw-KE', () => {
    for (const catalog of [adminCopy, reportsCopy]) {
      const english = catalog['en-KE']
      const swahili = catalog['sw-KE']
      expect(Object.keys(swahili)).toEqual(Object.keys(english))
      for (const value of Object.values(swahili)) {
        expect(value.trim().length).toBeGreaterThan(0)
      }
    }
    expect(adminCopy['en-KE']['notify.noBackdate'].toLowerCase()).toContain('cannot be back-dated')
    expect(adminCopy['sw-KE']['notify.noBackdate'].length).toBeGreaterThan(10)
    expect(reportsCopy['en-KE']['reports.lede.collections-by-day'].toLowerCase()).toContain('reversed')
    expect(reportsCopy['sw-KE']['reports.id.collections-by-day'].length).toBeGreaterThan(5)
  })
})
