import { describe, expect, it } from 'vitest'
import {
  BillingInputError,
  calculateWaterInvoice,
  parseTariff,
  splitVolumeByDays,
  waterChargeKes,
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

function lineAmounts(invoice: ReturnType<typeof calculateWaterInvoice>, type: string): string[] {
  return invoice.lines.filter((line) => line.lineType === type).map((line) => line.amountKes)
}

describe('INV-09 golden water-charge table (spec §7.1, before rounding)', () => {
  const golden: [string, string][] = [
    ['0', '0.00'],
    ['0.5', '60.00'],
    ['6', '720.00'],
    ['6.001', '720.135'],
    ['6.5', '787.50'],
    ['7', '855.00'],
    ['20', '2610.00'],
    ['25', '3370.00'],
    ['50', '7170.00'],
    ['100', '15020.00'],
    ['300', '47420.00'],
    ['301', '47590.00'],
  ]

  it.each(golden)('INV-09: %s m³ → KSh %s', (consumption, expected) => {
    expect(waterChargeKes(GN2703_DOMESTIC, consumption)).toBe(expected)
  })

  it('INV-09: worked example 25 m³ = 6 × 120 + 14 × 135 + 5 × 152 = 3,370', () => {
    const invoice = calculateWaterInvoice(GN2703_DOMESTIC, '25')
    expect(invoice.lines).toHaveLength(1)
    const [water] = invoice.lines
    expect(water?.lineType).toBe('WATER')
    expect(water?.quantityM3).toBe('25.000')
    expect(water?.blocks?.map((b) => [b.slabNo, b.quantityM3, b.ratePerM3, b.amountKes])).toEqual([
      [1, '6.000', '120.00', '720.00'],
      [2, '14.000', '135.00', '1890.00'],
      [3, '5.000', '152.00', '760.00'],
    ])
    expect(invoice.totalKes).toBe('3370')
    expect(invoice.roundingKes).toBe('0.00')
    expect(lineAmounts(invoice, 'ROUNDING')).toEqual([])
  })
})

describe('INV-09 whole-shilling rounding, half-up, with a ROUNDING line (spec §4, §11 (1) and (2))', () => {
  it('INV-09 §11 (1): 6.001 m³ bills water 720.135, ROUNDING −0.135, total 720', () => {
    const invoice = calculateWaterInvoice(GN2703_DOMESTIC, '6.001')
    expect(lineAmounts(invoice, 'WATER')).toEqual(['720.135'])
    expect(lineAmounts(invoice, 'ROUNDING')).toEqual(['-0.135'])
    expect(invoice.subtotalKes).toBe('720.135')
    expect(invoice.totalKes).toBe('720')
  })

  it('INV-09 §11 (2): 6.5 m³ bills water 787.5, ROUNDING +0.50, total 788 (half rounds up)', () => {
    const invoice = calculateWaterInvoice(GN2703_DOMESTIC, '6.5')
    expect(lineAmounts(invoice, 'WATER')).toEqual(['787.50'])
    expect(lineAmounts(invoice, 'ROUNDING')).toEqual(['0.50'])
    expect(invoice.totalKes).toBe('788')
  })

  it('INV-09: just below and above a half shilling', () => {
    const tariff: TariffInput = { slabs: [{ slabNo: 1, upperM3: null, ratePerM3: '0.99' }] }
    // 0.505 m³ × 0.99 = 0.49995 → 0; 0.506 × 0.99 = 0.50094 → 1
    expect(calculateWaterInvoice(tariff, '0.505').totalKes).toBe('0')
    expect(calculateWaterInvoice(tariff, '0.505').roundingKes).toBe('-0.49995')
    expect(calculateWaterInvoice(tariff, '0.506').totalKes).toBe('1')
    expect(calculateWaterInvoice(tariff, '0.506').roundingKes).toBe('0.49906')
  })

  it('INV-09: lines always add up exactly to the whole-shilling total', () => {
    for (let milli = 0; milli <= 60_000; milli += 137) {
      const consumption = (BigInt(milli) / 1000n).toString() + '.' + String(milli % 1000).padStart(3, '0')
      const invoice = calculateWaterInvoice(GN2703_DOMESTIC, consumption, [{ days: 31 }, { days: 30 }])
      const sum = invoice.lines.reduce((acc, line) => acc + toScaled(line.amountKes), 0n)
      expect(sum).toBe(BigInt(invoice.totalKes) * 100_000n)
      expect(invoice.totalKes).toMatch(/^[0-9]+$/)
    }
  })
})

describe('INV-09 catch-up pricing: one WATER line per slice, rounded once (spec §7.1 golden cases 1–5)', () => {
  it('INV-09 case (1): 50 m³ over 31/30 days → 25.410 + 24.590 m³, KSh 6,740 (not 7,170)', () => {
    const invoice = calculateWaterInvoice(GN2703_DOMESTIC, '50', [
      { days: 31, label: '25 Oct – 25 Nov' },
      { days: 30, label: '25 Nov – 25 Dec' },
    ])
    expect(invoice.lines.map((l) => [l.lineType, l.description, l.quantityM3, l.amountKes])).toEqual([
      ['WATER', '25 Oct – 25 Nov', '25.410', '3432.32'],
      ['WATER', '25 Nov – 25 Dec', '24.590', '3307.68'],
    ])
    expect(invoice.totalKes).toBe('6740')
    expect(calculateWaterInvoice(GN2703_DOMESTIC, '50').totalKes).toBe('7170')
  })

  it('INV-09 case (2): first period 36 m³ over 15/30 days → 12 + 24 m³, KSh 4,748 (not 5,042)', () => {
    const invoice = calculateWaterInvoice(GN2703_DOMESTIC, '36', [{ days: 15 }, { days: 30 }])
    expect(invoice.lines.map((l) => l.quantityM3)).toEqual(['12.000', '24.000'])
    expect(invoice.totalKes).toBe('4748')
    expect(calculateWaterInvoice(GN2703_DOMESTIC, '36').totalKes).toBe('5042')
  })

  it('INV-09 case (3): 23 Nov start, 36 m³ over 2/30 days → 2.250 + 33.750 m³, KSh 4,970', () => {
    const invoice = calculateWaterInvoice(GN2703_DOMESTIC, '36', [{ days: 2 }, { days: 30 }])
    expect(invoice.lines.map((l) => l.quantityM3)).toEqual(['2.250', '33.750'])
    expect(invoice.totalKes).toBe('4970')
  })

  it('INV-09 case (4): 75 m³ over 31/30/31 days → 25.272 + 24.457 + 25.271 m³, KSh 10,110', () => {
    const invoice = calculateWaterInvoice(GN2703_DOMESTIC, '75', [{ days: 31 }, { days: 30 }, { days: 31 }])
    expect(invoice.lines.map((l) => l.quantityM3)).toEqual(['25.272', '24.457', '25.271'])
    expect(invoice.totalKes).toBe('10110')
  })

  it('INV-09 case (5): 10 m³ over 31/28 days → 5.254 + 4.746 m³, KSh 1,200', () => {
    const invoice = calculateWaterInvoice(GN2703_DOMESTIC, '10', [{ days: 31 }, { days: 28 }])
    expect(invoice.lines.map((l) => l.quantityM3)).toEqual(['5.254', '4.746'])
    expect(invoice.totalKes).toBe('1200')
  })

  it('INV-09: pro-rata split rounds half-up to 0.001 m³ and the last slice takes the remainder', () => {
    expect(splitVolumeByDays('50', [31, 30])).toEqual(['25.410', '24.590'])
    // 0.003 × 1/2 = 0.0015 → 0.002 (half-up), remainder 0.001
    expect(splitVolumeByDays('0.003', [1, 1])).toEqual(['0.002', '0.001'])
    expect(splitVolumeByDays('0', [31, 30])).toEqual(['0.000', '0.000'])
    expect(splitVolumeByDays('7', [30])).toEqual(['7.000'])
  })
})

describe('INV-09 slab boundaries: a slab covers volume above its lower limit up to and including its upper', () => {
  const boundaries: [string, string][] = [
    ['0.001', '0.12'],
    ['5.999', '719.88'],
    ['20.001', '2610.152'],
    ['50.001', '7170.157'],
    ['100.001', '15020.162'],
    ['300.001', '47420.17'],
  ]
  it.each(boundaries)('INV-09: %s m³ → KSh %s', (consumption, expected) => {
    expect(waterChargeKes(GN2703_DOMESTIC, consumption)).toBe(expected)
  })

  it('INV-09: zero consumption bills 0 with no ROUNDING line', () => {
    const invoice = calculateWaterInvoice(GN2703_DOMESTIC, '0')
    expect(invoice.lines).toEqual([
      {
        lineType: 'WATER',
        description: 'Water',
        quantityM3: '0.000',
        unitRateKes: null,
        amountKes: '0.00',
        blocks: [],
      },
    ])
    expect(invoice.totalKes).toBe('0')
  })

  it('INV-09: a configured fixed charge is added once per invoice before rounding', () => {
    const invoice = calculateWaterInvoice({ ...GN2703_DOMESTIC, fixedChargeKes: '50.25' }, '6.5', [
      { days: 31 },
      { days: 30 },
    ])
    expect(lineAmounts(invoice, 'FIXED_CHARGE')).toEqual(['50.25'])
    // slices 3.303 + 3.197 m³ stay in slab 1: 780.00 water + 50.25 fixed = 830.25 → 830
    expect(invoice.subtotalKes).toBe('830.25')
    expect(invoice.totalKes).toBe('830')
    expect(lineAmounts(invoice, 'ROUNDING')).toEqual(['-0.25'])
  })
})

describe('INV-09 input guards: decimal strings only, no floats, no negatives', () => {
  const badConsumption: unknown[] = ['-1', '-0.001', '6.0001', '', ' 6', '6,5', '1e3', 'NaN', '6.', '.5', '1234567890']
  it.each(badConsumption)('INV-09: rejects consumption %j', (value) => {
    expect(() => waterChargeKes(GN2703_DOMESTIC, value as string)).toThrow(BillingInputError)
  })

  it('INV-09: rejects a JavaScript number so a float cannot reach the money path', () => {
    expect(() => waterChargeKes(GN2703_DOMESTIC, 6.5 as unknown as string)).toThrow(/decimal string/)
  })

  it('INV-09: rejects invalid slice day counts', () => {
    for (const days of [[], [0], [-1], [1.5], [Number.NaN]]) {
      expect(() => calculateWaterInvoice(GN2703_DOMESTIC, '10', days.map((d) => ({ days: d })))).toThrow(
        BillingInputError,
      )
    }
  })

  it('INV-09: rejects tariffs that publishing would reject', () => {
    const slab = (slabNo: number, upperM3: string | null, ratePerM3 = '1') => ({ slabNo, upperM3, ratePerM3 })
    const bad: TariffInput[] = [
      { slabs: [] },
      { slabs: [slab(1, '6'), slab(3, null)] },
      { slabs: [slab(1, '6'), slab(1, null)] },
      { slabs: [slab(1, '6'), slab(2, '6'), slab(3, null)] },
      { slabs: [slab(1, '6'), slab(2, '5'), slab(3, null)] },
      { slabs: [slab(1, null), slab(2, null)] },
      { slabs: [slab(1, '6')] },
      { slabs: [slab(1, '0'), slab(2, null)] },
      { slabs: [slab(1, null, '-1')] },
      { slabs: [slab(1, null, '1.001')] },
      { slabs: [slab(1, '6.0001'), slab(2, null)] },
      { slabs: [slab(1, null)], fixedChargeKes: '-5' },
    ]
    for (const tariff of bad) {
      expect(() => parseTariff(tariff)).toThrow(BillingInputError)
    }
  })

  it('INV-09: accepts slabs given out of order and a single flat-rate slab', () => {
    const reversed = { slabs: [...GN2703_DOMESTIC.slabs].reverse() }
    expect(waterChargeKes(reversed, '25')).toBe('3370.00')
    expect(waterChargeKes({ slabs: [{ slabNo: 1, upperM3: null, ratePerM3: '152' }] }, '10')).toBe('1520.00')
  })
})

function toScaled(amount: string): bigint {
  const negative = amount.startsWith('-')
  const [integer = '0', fraction = ''] = amount.replace('-', '').split('.')
  const value = BigInt(integer + fraction.padEnd(5, '0'))
  return negative ? -value : value
}
