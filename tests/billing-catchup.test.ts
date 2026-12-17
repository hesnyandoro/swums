import { describe, expect, it } from 'vitest'
import {
  BillingInputError,
  calculateCatchUpInvoice,
  calculateWaterInvoice,
  catchUpSlices,
  isInRoundWindow,
  readingMonth,
  resolveRoundDate,
  type CatchUpInvoice,
  type TariffInput,
} from '../apps/api/src/modules/billing/index'

// GN 2703 domestic table as stored (spec §7.1): cumulative upper limits, KSh per m³.
const GN2703_DOMESTIC: TariffInput = {
  fixedChargeKes: '0',
  slabs: [
    { slabNo: 1, upperM3: '6', ratePerM3: '120' },
    { slabNo: 2, upperM3: '20', ratePerM3: '135' },
    { slabNo: 3, upperM3: '50', ratePerM3: '152' },
    { slabNo: 4, upperM3: '100', ratePerM3: '157' },
    { slabNo: 5, upperM3: '300', ratePerM3: '162' },
    { slabNo: 6, upperM3: null, ratePerM3: '170' },
  ],
}

function sliceShape(invoice: CatchUpInvoice): [string, string, number][] {
  return invoice.slices.map((s) => [s.startDate, s.endDate, s.days])
}

function water(invoice: CatchUpInvoice): [string, string | null, string][] {
  return invoice.lines.filter((l) => l.lineType === 'WATER').map((l) => [l.description, l.quantityM3, l.amountKes])
}

describe('INV-10 round_date: the nearest 25th inside the 22nd–28th window (spec §7.1, §5)', () => {
  it.each([
    ['2026-12-22', '2026-12-25'],
    ['2026-12-23', '2026-12-25'],
    ['2026-12-25', '2026-12-25'],
    ['2026-12-28', '2026-12-25'],
    ['2027-02-28', '2027-02-25'],
    ['2028-02-22', '2028-02-25'],
  ])('INV-10: reading on %s gets round_date %s automatically', (readingDate, roundDate) => {
    expect(isInRoundWindow(readingDate)).toBe(true)
    expect(resolveRoundDate(readingDate)).toBe(roundDate)
    expect(resolveRoundDate(readingDate, roundDate)).toBe(roundDate)
  })

  it.each(['2026-12-21', '2026-12-29', '2027-01-02', '2028-02-29', '2026-12-31', '2026-12-01'])(
    'INV-10: reading on %s is outside the window, so an admin must assign the round',
    (readingDate) => {
      expect(isInRoundWindow(readingDate)).toBe(false)
      expect(() => resolveRoundDate(readingDate)).toThrow(/admin must assign/)
      expect(() => resolveRoundDate(readingDate, null)).toThrow(BillingInputError)
    },
  )

  it('INV-10: outside the window the admin-assigned round is used, and it must be a 25th', () => {
    expect(resolveRoundDate('2026-12-21', '2026-12-25')).toBe('2026-12-25')
    expect(resolveRoundDate('2027-01-02', '2026-12-25')).toBe('2026-12-25')
    expect(resolveRoundDate('2026-12-29', '2027-01-25')).toBe('2027-01-25')
    expect(() => resolveRoundDate('2027-01-02', '2027-01-01')).toThrow(/must be a 25th/)
  })

  it('INV-10: inside the window an admin cannot assign a different round', () => {
    expect(() => resolveRoundDate('2026-12-23', '2027-01-25')).toThrow(/22nd–28th window/)
  })

  it('INV-10: YYYY-MM is the reading month ending on the round date (22–28 Jan window → 2027-01)', () => {
    expect(readingMonth(resolveRoundDate('2027-01-27'))).toBe('2027-01')
    expect(readingMonth('2026-12-25')).toBe('2026-12')
    expect(() => readingMonth('2027-01-27')).toThrow(/must be a 25th/)
  })

  it.each([['2026-02-29'], ['2026-13-25'], ['2026-12-32'], ['26-12-25'], ['2026-12-25T00:00:00Z'], ['0099-12-25'], ['']])(
    'INV-10: rejects invalid date %j',
    (value) => {
      expect(() => resolveRoundDate(value, '2026-12-25')).toThrow(BillingInputError)
    },
  )

  it('INV-10: rejects a Date object so a time zone cannot move a boundary', () => {
    expect(() => resolveRoundDate(new Date(Date.UTC(2026, 11, 23)) as unknown as string)).toThrow(/ISO date string/)
  })
})

describe('INV-10 golden catch-up cases 1–5 (spec §7.1): one invoice, one WATER line per 25th-to-25th slice', () => {
  it('INV-10 case (1): 25 Oct → reading 23 Dec (round 25 Dec), 50 m³ → 31/30 days, 25.410 + 24.590 m³, KSh 6,740', () => {
    const currentRoundDate = resolveRoundDate('2026-12-23')
    expect(currentRoundDate).toBe('2026-12-25')
    const invoice = calculateCatchUpInvoice(GN2703_DOMESTIC, {
      consumptionM3: '50',
      periodStart: { kind: 'PREVIOUS_READING', roundDate: resolveRoundDate('2026-10-25') },
      currentRoundDate,
    })
    expect(sliceShape(invoice)).toEqual([
      ['2026-10-25', '2026-11-25', 31],
      ['2026-11-25', '2026-12-25', 30],
    ])
    expect(invoice.slices.map((s) => s.periodYyyyMm)).toEqual(['2026-11', '2026-12'])
    expect(water(invoice)).toEqual([
      ['Water 25 Oct 2026 – 25 Nov 2026', '25.410', '3432.32'],
      ['Water 25 Nov 2026 – 25 Dec 2026', '24.590', '3307.68'],
    ])
    expect(invoice.periodYyyyMm).toBe('2026-12')
    expect(invoice.totalKes).toBe('6740')
    // One lumped line is wrong: it pushes the volume into a higher block.
    expect(calculateWaterInvoice(GN2703_DOMESTIC, '50').totalKes).toBe('7170')
    expect(invoice.totalKes).not.toBe('7170')
  })

  it('INV-10 case (2): first period from T = 10 Nov to 25 Dec, 36 m³ → 15/30 days, 12 + 24 m³, KSh 4,748', () => {
    const invoice = calculateCatchUpInvoice(GN2703_DOMESTIC, {
      consumptionM3: '36',
      periodStart: { kind: 'OPENING', openingBalanceDate: '2026-11-10' },
      currentRoundDate: '2026-12-25',
    })
    expect(sliceShape(invoice)).toEqual([
      ['2026-11-10', '2026-11-25', 15],
      ['2026-11-25', '2026-12-25', 30],
    ])
    expect(water(invoice)).toEqual([
      ['Water 10 Nov 2026 – 25 Nov 2026', '12.000', '1530.00'],
      ['Water 25 Nov 2026 – 25 Dec 2026', '24.000', '3218.00'],
    ])
    expect(invoice.totalKes).toBe('4748')
    expect(calculateWaterInvoice(GN2703_DOMESTIC, '36').totalKes).toBe('5042')
  })

  it('INV-10 case (3): opening reading 23 Nov is T (its round_date never replaces T), 36 m³ → 2/30 days, KSh 4,970', () => {
    // The opening reading's own round_date would be 25 Nov; the period still starts at T.
    expect(resolveRoundDate('2026-11-23')).toBe('2026-11-25')
    const invoice = calculateCatchUpInvoice(GN2703_DOMESTIC, {
      consumptionM3: '36',
      periodStart: { kind: 'OPENING', openingBalanceDate: '2026-11-23' },
      currentRoundDate: '2026-12-25',
    })
    expect(sliceShape(invoice)).toEqual([
      ['2026-11-23', '2026-11-25', 2],
      ['2026-11-25', '2026-12-25', 30],
    ])
    expect(water(invoice)).toEqual([
      ['Water 23 Nov 2026 – 25 Nov 2026', '2.250', '270.00'],
      ['Water 25 Nov 2026 – 25 Dec 2026', '33.750', '4700.00'],
    ])
    expect(invoice.totalKes).toBe('4970')
    expect(calculateWaterInvoice(GN2703_DOMESTIC, '36').totalKes).toBe('5042')
  })

  it('INV-10 case (4): 25 Oct → 25 Jan across a year end, 75 m³ → 31/30/31 days, remainder last, KSh 10,110', () => {
    const invoice = calculateCatchUpInvoice(GN2703_DOMESTIC, {
      consumptionM3: '75',
      periodStart: { kind: 'PREVIOUS_READING', roundDate: '2026-10-25' },
      currentRoundDate: resolveRoundDate('2027-01-02', '2027-01-25'),
    })
    expect(sliceShape(invoice)).toEqual([
      ['2026-10-25', '2026-11-25', 31],
      ['2026-11-25', '2026-12-25', 30],
      ['2026-12-25', '2027-01-25', 31],
    ])
    expect(water(invoice).map(([, quantity]) => quantity)).toEqual(['25.272', '24.457', '25.271'])
    expect(invoice.periodYyyyMm).toBe('2027-01')
    expect(invoice.totalKes).toBe('10110')
  })

  it('INV-10 case (5): 25 Jan → 25 Mar 2027 over a short February, 10 m³ → 31/28 days, 5.254 + 4.746 m³, KSh 1,200', () => {
    const invoice = calculateCatchUpInvoice(GN2703_DOMESTIC, {
      consumptionM3: '10',
      periodStart: { kind: 'PREVIOUS_READING', roundDate: '2027-01-25' },
      currentRoundDate: resolveRoundDate('2027-03-22'),
    })
    expect(sliceShape(invoice)).toEqual([
      ['2027-01-25', '2027-02-25', 31],
      ['2027-02-25', '2027-03-25', 28],
    ])
    expect(water(invoice).map(([, quantity]) => quantity)).toEqual(['5.254', '4.746'])
    expect(invoice.totalKes).toBe('1200')
  })
})

describe('INV-10 slicing rules: boundaries strictly between the period start and the current round date', () => {
  it('INV-10: leap February 2028 has 29 days', () => {
    const slices = catchUpSlices({ kind: 'PREVIOUS_READING', roundDate: '2028-01-25' }, '2028-03-25')
    expect(slices.map((s) => s.days)).toEqual([31, 29])
    const invoice = calculateCatchUpInvoice(GN2703_DOMESTIC, {
      consumptionM3: '10',
      periodStart: { kind: 'PREVIOUS_READING', roundDate: '2028-01-25' },
      currentRoundDate: '2028-03-25',
    })
    // 10 × 31 / 60 = 5.1666… → 5.167; remainder 4.833
    expect(water(invoice).map(([, quantity]) => quantity)).toEqual(['5.167', '4.833'])
    expect(invoice.totalKes).toBe('1200')
  })

  it('INV-10: consecutive rounds give one slice, one WATER line', () => {
    const invoice = calculateCatchUpInvoice(GN2703_DOMESTIC, {
      consumptionM3: '25',
      periodStart: { kind: 'PREVIOUS_READING', roundDate: '2026-11-25' },
      currentRoundDate: '2026-12-25',
    })
    expect(sliceShape(invoice)).toEqual([['2026-11-25', '2026-12-25', 30]])
    expect(invoice.totalKes).toBe('3370')
  })

  it('INV-10: a T on the 25th is not itself a boundary; a T after the 25th starts at the next month', () => {
    expect(catchUpSlices({ kind: 'OPENING', openingBalanceDate: '2026-11-25' }, '2026-12-25').map((s) => s.days)).toEqual([30])
    expect(catchUpSlices({ kind: 'OPENING', openingBalanceDate: '2026-11-26' }, '2026-12-25').map((s) => s.days)).toEqual([29])
    expect(
      catchUpSlices({ kind: 'OPENING', openingBalanceDate: '2026-11-28' }, '2027-01-25').map((s) => [s.startDate, s.days]),
    ).toEqual([
      ['2026-11-28', 27],
      ['2026-12-25', 31],
    ])
  })

  it('INV-10: a first period inside one reading month is one short slice', () => {
    expect(catchUpSlices({ kind: 'OPENING', openingBalanceDate: '2026-12-10' }, '2026-12-25')).toEqual([
      {
        startDate: '2026-12-10',
        endDate: '2026-12-25',
        days: 15,
        periodYyyyMm: '2026-12',
        label: 'Water 10 Dec 2026 – 25 Dec 2026',
      },
    ])
  })

  it('INV-10: a long catch-up gives one line per reading month and the slices add up to the consumption', () => {
    const invoice = calculateCatchUpInvoice(GN2703_DOMESTIC, {
      consumptionM3: '123.457',
      periodStart: { kind: 'PREVIOUS_READING', roundDate: '2026-06-25' },
      currentRoundDate: '2027-06-25',
    })
    expect(invoice.slices).toHaveLength(12)
    expect(invoice.slices.reduce((sum, s) => sum + s.days, 0)).toBe(365)
    const milli = water(invoice).reduce((sum, [, quantity]) => sum + BigInt((quantity ?? '0').replace('.', '')), 0n)
    expect(milli).toBe(123_457n)
    expect(invoice.lines.filter((l) => l.lineType === 'WATER')).toHaveLength(12)
  })

  it('INV-10: rejects a current round date that is not after the period start, or not a 25th', () => {
    expect(() => catchUpSlices({ kind: 'PREVIOUS_READING', roundDate: '2026-12-25' }, '2026-12-25')).toThrow(/after the period start/)
    expect(() => catchUpSlices({ kind: 'OPENING', openingBalanceDate: '2026-12-26' }, '2026-12-25')).toThrow(BillingInputError)
    expect(() => catchUpSlices({ kind: 'OPENING', openingBalanceDate: '2026-11-10' }, '2026-12-23')).toThrow(/must be a 25th/)
    expect(() => catchUpSlices({ kind: 'PREVIOUS_READING', roundDate: '2026-10-23' }, '2026-12-25')).toThrow(/must be a 25th/)
  })

  it('INV-10: is deterministic: same inputs, same invoice', () => {
    const input = {
      consumptionM3: '50',
      periodStart: { kind: 'PREVIOUS_READING', roundDate: '2026-10-25' },
      currentRoundDate: '2026-12-25',
    } as const
    expect(calculateCatchUpInvoice(GN2703_DOMESTIC, input)).toEqual(calculateCatchUpInvoice(GN2703_DOMESTIC, input))
  })
})
