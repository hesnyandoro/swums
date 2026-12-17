/**
 * Golden GN 2703 tariff fixtures (spec §7.1).
 * Completely synthetic / public Gazette rates — no resident data.
 *
 * Domestic table as stored (cumulative upper limits, KSh per m³):
 * 6 → 120; 20 → 135; 50 → 152; 100 → 157; 300 → 162; open → 170.
 *
 * Other categories are loaded for later use; launch billing uses DOMESTIC only.
 */

export type GoldenSlab = {
  slabNo: number
  upperM3: string | null
  ratePerM3: string
}

export type GoldenTariff = {
  key: string
  name: string
  version: number
  customerCategory: 'DOMESTIC' | 'MULTI_DWELLING' | 'COMMERCIAL' | 'INSTITUTION'
  effectiveDate: string
  expiryDate: string | null
  source: string
  fixedChargeKes: string
  seweragePercent: string
  slabs: readonly GoldenSlab[]
}

export const GN2703_SOURCE = 'GN 2703'
export const GN2703_EFFECTIVE_DATE = '2024-03-08'
/** Interim: estate keeps billing at expired GN 2703 until a replacement is approved (§7.1). */
export const GN2703_EXPIRY_DATE: string | null = null

export const GN2703_DOMESTIC_SLABS: readonly GoldenSlab[] = [
  { slabNo: 1, upperM3: '6', ratePerM3: '120' },
  { slabNo: 2, upperM3: '20', ratePerM3: '135' },
  { slabNo: 3, upperM3: '50', ratePerM3: '152' },
  { slabNo: 4, upperM3: '100', ratePerM3: '157' },
  { slabNo: 5, upperM3: '300', ratePerM3: '162' },
  { slabNo: 6, upperM3: null, ratePerM3: '170' },
]

/** Golden water-charge table before rounding (spec §7.1 / INV-09). */
export const GN2703_WATER_CHARGE_GOLDEN: readonly { consumptionM3: string; chargeKes: string }[] = [
  { consumptionM3: '0', chargeKes: '0.00' },
  { consumptionM3: '0.5', chargeKes: '60.00' },
  { consumptionM3: '6', chargeKes: '720.00' },
  { consumptionM3: '6.001', chargeKes: '720.135' },
  { consumptionM3: '6.5', chargeKes: '787.50' },
  { consumptionM3: '7', chargeKes: '855.00' },
  { consumptionM3: '20', chargeKes: '2610.00' },
  { consumptionM3: '25', chargeKes: '3370.00' },
  { consumptionM3: '50', chargeKes: '7170.00' },
  { consumptionM3: '100', chargeKes: '15020.00' },
  { consumptionM3: '300', chargeKes: '47420.00' },
  { consumptionM3: '301', chargeKes: '47590.00' },
]

export const GN2703_TARIFFS: readonly GoldenTariff[] = [
  {
    key: 'gn2703-domestic-v1',
    name: 'GN 2703 Domestic (interim)',
    version: 1,
    customerCategory: 'DOMESTIC',
    effectiveDate: GN2703_EFFECTIVE_DATE,
    expiryDate: GN2703_EXPIRY_DATE,
    source: GN2703_SOURCE,
    fixedChargeKes: '0',
    seweragePercent: '0',
    slabs: GN2703_DOMESTIC_SLABS,
  },
  {
    key: 'gn2703-multi-dwelling-v1',
    name: 'GN 2703 Multi-dwelling (flat)',
    version: 1,
    customerCategory: 'MULTI_DWELLING',
    effectiveDate: GN2703_EFFECTIVE_DATE,
    expiryDate: GN2703_EXPIRY_DATE,
    source: GN2703_SOURCE,
    fixedChargeKes: '0',
    seweragePercent: '0',
    slabs: [{ slabNo: 1, upperM3: null, ratePerM3: '152' }],
  },
  {
    key: 'gn2703-commercial-v1',
    name: 'GN 2703 Commercial / Industrial',
    version: 1,
    customerCategory: 'COMMERCIAL',
    effectiveDate: GN2703_EFFECTIVE_DATE,
    expiryDate: GN2703_EXPIRY_DATE,
    source: GN2703_SOURCE,
    fixedChargeKes: '0',
    seweragePercent: '0',
    slabs: [
      { slabNo: 1, upperM3: '50', ratePerM3: '152' },
      { slabNo: 2, upperM3: '100', ratePerM3: '160' },
      { slabNo: 3, upperM3: '300', ratePerM3: '170' },
      { slabNo: 4, upperM3: null, ratePerM3: '180' },
    ],
  },
  {
    key: 'gn2703-institution-v1',
    name: 'GN 2703 Public schools / institutions',
    version: 1,
    customerCategory: 'INSTITUTION',
    effectiveDate: GN2703_EFFECTIVE_DATE,
    expiryDate: GN2703_EXPIRY_DATE,
    source: GN2703_SOURCE,
    fixedChargeKes: '0',
    seweragePercent: '0',
    slabs: [
      { slabNo: 1, upperM3: '600', ratePerM3: '140' },
      { slabNo: 2, upperM3: '1200', ratePerM3: '150' },
      { slabNo: 3, upperM3: null, ratePerM3: '160' },
    ],
  },
]

/** Launch billing settings (spec §7.2 estate decisions). */
export const LAUNCH_BILLING_SETTINGS = {
  key: 'launch-billing-settings',
  effectiveFrom: '2026-12-01',
  lateFeeKes: '150',
  depositKes: '0',
  reconnectionFeeKes: '0',
  vatEnabled: false,
  vatRate: null as string | null,
  dueDay: 15,
  proofDaysBeforeDue: 3,
  reminderDays: [12, 15] as const,
  lateFeeDay: 16,
  lateFeeBlockAlertDays: 4,
} as const
