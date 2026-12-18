import { describe, expect, it } from 'vitest'
import { reportFixture } from '../../src/mocks/report-fixtures'
import {
  collectionRate,
  dataRows,
  displayPhone,
  emptyFilters,
  filterProblems,
  filtersFromSearch,
  isStale,
  queryFromFilters,
  searchFromFilters,
  summaryFor,
  sumMoney,
  sumVolume,
} from '../../src/admin/report-query'

describe('report query', () => {
  it('sends only the filters each report reads', () => {
    const filters = {
      ...emptyFilters(),
      from: '2027-01-01',
      to: '2027-01-14',
      method: 'PAYBILL',
      status: 'UNMATCHED',
      tab: 'disconnection' as const,
      period: '2027-01',
      from_period: '2026-11',
      to_period: '2026-12',
      account_number: ' h12 ',
      meter_serial: ' M-100 ',
      customer_category: 'DOMESTIC',
    }

    expect(queryFromFilters('collections-by-day', filters)).toEqual({
      from: '2027-01-01',
      to: '2027-01-14',
      method: 'PAYBILL',
    })
    expect(queryFromFilters('unmatched-payments', filters)).toEqual({
      from: '2027-01-01',
      to: '2027-01-14',
      method: 'PAYBILL',
      status: 'UNMATCHED',
    })
    expect(queryFromFilters('aged-debtors', filters)).toEqual({
      tab: 'disconnection',
      disconnection_eligible: 'true',
    })
    expect(queryFromFilters('aged-debtors', emptyFilters())).toEqual({})
    expect(queryFromFilters('consumption-by-meter', filters)).toEqual({
      from: '2027-01-01',
      to: '2027-01-14',
      period: '2027-01',
      account_number: 'h12',
      meter_serial: 'M-100',
      customer_category: 'DOMESTIC',
    })
    expect(queryFromFilters('revenue-vs-collection', { ...filters, period: '' })).toEqual({
      from: '2027-01-01',
      to: '2027-01-14',
      from_period: '2026-11',
      to_period: '2026-12',
    })
  })

  it('drops invalid dates and builds the disconnection search string', () => {
    const filters = { ...emptyFilters(), from: '14/01/2027', to: '2027-01-14', tab: 'disconnection' as const }
    expect(filterProblems('collections-by-day', filters).from).toBe('date')
    expect(queryFromFilters('collections-by-day', filters)).toEqual({ to: '2027-01-14' })
    expect(searchFromFilters('aged-debtors', filters)).toBe('?tab=disconnection&disconnection_eligible=true')
    expect(filtersFromSearch(new URLSearchParams('tab=disconnection&disconnection_eligible=true')).tab).toBe('disconnection')
    expect(filtersFromSearch(new URLSearchParams('disconnection_eligible=true')).tab).toBe('disconnection')
  })

  it('sums money and volume without floats and flags stale unmatched rows', () => {
    expect(sumMoney(['10.10', '0.05', '-1.00'])).toBe('9.15')
    expect(sumVolume(['1.5', '0.250'])).toBe('1.750')
    expect(collectionRate('18000.00', '15500.00')).toBe('86.11')
    expect(collectionRate('0.00', '0.00')).toBe('0.00')
    expect(collectionRate('0.00', '10.00')).toBeNull()
    expect(displayPhone('+254712345678')).toBe('+2547****5678')
    expect(displayPhone('+2547****0001')).toBe('+2547****0001')
    expect(isStale({ age_hours: '49', stale_over_48h: 'false' })).toBe(true)
    expect(isStale({ age_hours: '48', stale_over_48h: 'false' })).toBe(false)
    expect(isStale({ age_hours: '1', stale_over_48h: 'true' })).toBe(true)
  })

  it('lifts the collections total out of the table rows', () => {
    const rows = reportFixture('collections-by-day')?.rows ?? []
    expect(dataRows('collections-by-day', rows).some((row) => row.day === 'TOTAL')).toBe(false)
    expect(summaryFor('collections-by-day', rows)).toEqual([
      { id: 'count', label: 'count', value: '3', kind: 'count' },
      { id: 'collected', label: 'collected', value: '3870', kind: 'money0' },
    ])
    const revenue = summaryFor('revenue-vs-collection', reportFixture('revenue-vs-collection')?.rows ?? [])
    expect(revenue.find((item) => item.id === 'rate')?.value).toBe('86.11')
    expect(revenue.find((item) => item.id === 'arrears')?.value).toBe('2500.00')
  })
})
