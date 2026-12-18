import { describe, expect, it } from 'vitest'
import type { BillingSettings } from '@swums/api-contract'
import { HttpError } from '../../src/query'
import { staffErrorKey } from '../../src/admin/errors'
import { m3Copy } from '../../src/admin/m3-copy'
import {
  canApproveRequest,
  canConfirmImport,
  csvOpeningReadingIssues,
  isOverdueReceipt,
  ledgerAmount,
  nextBillingSettings,
  parseStaffVolume,
  tariffPublishDecision,
} from '../../src/admin/rules'

const settings: BillingSettings = {
  id: 'f6000000-0000-4000-8000-000000000001',
  effective_from: '2026-12-01',
  late_fee_kes: '150',
  deposit_kes: '0',
  reconnection_fee_kes: '0',
  vat_enabled: false,
  vat_rate: null,
  due_day: 15,
  proof_days_before_due: 3,
  reminder_days: [12, 15],
  late_fee_day: 16,
  late_fee_block_alert_days: 4,
}

describe('staff M3 rules', () => {
  it('covers every M3 string in en-KE and sw-KE', () => {
    expect(Object.keys(m3Copy['sw-KE'])).toEqual(Object.keys(m3Copy['en-KE']))
    for (const value of Object.values(m3Copy['sw-KE'])) {
      expect(value.trim().length).toBeGreaterThan(0)
    }
  })

  it('accepts D5 volumes up to 3 decimals and 9 whole digits', () => {
    expect(parseStaffVolume('1234.567')).toEqual({ ok: true, value: '1234.567' })
    expect(parseStaffVolume('1200.5')).toEqual({ ok: true, value: '1200.500' })
    expect(parseStaffVolume('0')).toEqual({ ok: true, value: '0.000' })
    expect(parseStaffVolume('1.0001')).toEqual({ ok: false, issue: 'decimal' })
    expect(parseStaffVolume('1234567890')).toEqual({ ok: false, issue: 'whole' })
    expect(parseStaffVolume('')).toEqual({ ok: false, issue: 'empty' })
    expect(parseStaffVolume('01.000')).toEqual({ ok: false, issue: 'precision' })
    expect(parseStaffVolume('-1.000')).toEqual({ ok: false, issue: 'precision' })
  })

  it('pads ledger amounts to 2 decimals and rejects a third', () => {
    expect(ledgerAmount('100.5')).toBe('100.50')
    expect(ledgerAmount('0')).toBe('0.00')
    expect(ledgerAmount('-1500')).toBe('-1500.00')
    expect(ledgerAmount('-0.00')).toBe('0.00')
    expect(ledgerAmount('100.555')).toBeNull()
    expect(ledgerAmount('01')).toBeNull()
  })

  it('keeps a quoted address comma from shifting the opening reading', () => {
    const csv = [
      'account_number,address,opening_reading_m3',
      'H12,"House H12, Example Estate",1200.500',
      'H14,"House H14, Example Estate",1.0001',
    ].join('\n')
    expect(csvOpeningReadingIssues(csv)).toEqual({
      missingHeader: false,
      issues: [{ row: 2, value: '1.0001' }],
    })
    expect(csvOpeningReadingIssues('account_number,address\nH12,House\n')).toEqual({
      missingHeader: true,
      issues: [],
    })
  })

  it('confirms only a clean preview whose CSV still matches', () => {
    expect(canConfirmImport({ valid_count: 50, error_count: 0 }, true)).toBe(true)
    expect(canConfirmImport({ valid_count: 50, error_count: 1 }, true)).toBe(false)
    expect(canConfirmImport({ valid_count: 0, error_count: 0 }, true)).toBe(false)
    expect(canConfirmImport({ valid_count: 50, error_count: 0 }, false)).toBe(false)
    expect(canConfirmImport(null, true)).toBe(false)
  })

  it('treats 48 hours as the stale-receipt threshold', () => {
    expect(isOverdueReceipt(49)).toBe(true)
    expect(isOverdueReceipt(48)).toBe(true)
    expect(isOverdueReceipt(47)).toBe(false)
  })

  it('blocks the drafter from publishing when more than one admin exists', () => {
    expect(
      tariffPublishDecision({
        adminCount: 1,
        draftedBy: 'clerk@example.com',
        currentEmail: 'clerk@example.com',
        status: 'DRAFT',
      }),
    ).toEqual({ visible: true, allowed: true, mode: 'single' })
    expect(
      tariffPublishDecision({
        adminCount: 2,
        draftedBy: 'clerk@example.com',
        currentEmail: 'clerk@example.com',
        status: 'DRAFT',
      }),
    ).toEqual({ visible: true, allowed: false, mode: 'multi' })
    expect(
      tariffPublishDecision({
        adminCount: 2,
        draftedBy: 'clerk@example.com',
        currentEmail: 'owner@example.com',
        status: 'DRAFT',
      }),
    ).toEqual({ visible: true, allowed: true, mode: 'multi' })
    expect(
      tariffPublishDecision({
        adminCount: 2,
        draftedBy: null,
        currentEmail: 'clerk@example.com',
        status: 'DRAFT',
      }),
    ).toEqual({ visible: true, allowed: true, mode: 'unknown' })
    expect(
      tariffPublishDecision({
        adminCount: 2,
        draftedBy: 'clerk@example.com',
        currentEmail: 'owner@example.com',
        status: 'PUBLISHED',
      }).visible,
    ).toBe(false)
  })

  it('saves billing settings as a new effective-dated row', () => {
    const next = nextBillingSettings(settings, {
      effective_from: '2027-02-01',
      late_fee_kes: '200',
      due_day: '10',
    })
    expect(next).toEqual({
      effective_from: '2027-02-01',
      late_fee_kes: '200',
      deposit_kes: '0',
      reconnection_fee_kes: '0',
      vat_enabled: false,
      vat_rate: null,
      due_day: 10,
      proof_days_before_due: 3,
      reminder_days: [12, 15],
      late_fee_day: 16,
      late_fee_block_alert_days: 4,
    })
    expect(next && 'id' in next).toBe(false)
    expect(nextBillingSettings(settings, { effective_from: 'soon', late_fee_kes: '200', due_day: '10' })).toBeNull()
    expect(nextBillingSettings(settings, { effective_from: '2027-02-01', late_fee_kes: '200.50', due_day: '10' })).toBeNull()
  })

  it('lets the requester reject, and approve only when they are not the second-approver conflict', () => {
    expect(canApproveRequest({ adminCount: 1, requestedBy: 'clerk@example.com', currentEmail: 'clerk@example.com' })).toBe(true)
    expect(canApproveRequest({ adminCount: 2, requestedBy: 'clerk@example.com', currentEmail: 'clerk@example.com' })).toBe(false)
    expect(canApproveRequest({ adminCount: 2, requestedBy: 'clerk@example.com', currentEmail: 'owner@example.com' })).toBe(true)
  })

  it('maps staff error codes onto copy keys', () => {
    expect(staffErrorKey(new HttpError(409, 'SAME_APPROVER'))).toBe('action.sameApprover')
    expect(staffErrorKey(new HttpError(403, 'OWNER_ONLY'))).toBe('action.ownerOnly')
    expect(staffErrorKey(new HttpError(409, 'CONFLICT'))).toBe('action.conflict')
    expect(staffErrorKey(new HttpError(409, 'ALREADY_WAIVED'))).toBe('action.conflict')
    expect(staffErrorKey(new Error('nope'))).toBe('action.failed')
  })
})
