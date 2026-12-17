/**
 * Deterministic Schema A synthetic dataset (B1.05).
 *
 * 50 accounts, 1 reader, representative properties/meters/assignments/readings,
 * GN 2703 tariffs & slabs, billing settings, and staff roles.
 *
 * Schema B (ledger, payments, invoices — B1.08) layers on later without rewriting
 * these keys: call `buildSchemaADataset` then attach money-core rows by account id.
 */

import {
  GN2703_TARIFFS,
  LAUNCH_BILLING_SETTINGS,
  type GoldenTariff,
} from '../golden/gn2703'
import { createRng, uuidFromKey, type Rng } from '../rng'

export const DEFAULT_SEED = 20_261_205
export const ACCOUNT_COUNT = 50
/** Opening balance / opening reading date T for every synthetic account. */
export const OPENING_BALANCE_DATE = '2026-11-10'
export const ESTATE_LAT = -1.366_5
export const ESTATE_LNG = 36.944_2

export type StaffRole = 'ADMIN' | 'BILLING_CLERK' | 'SUPPORT' | 'MANAGER' | 'READER'

export type SeedStaffUser = {
  id: string
  email: string
  displayName: string
  role: StaffRole
  active: boolean
}

export type SeedCustomer = {
  id: string
  name: string
  phone: string | null
  email: string | null
  language: 'en'
  status: 'ACTIVE'
}

export type SeedProperty = {
  id: string
  address: string
  lrNumber: string
  latitude: string
  longitude: string
  ownerCustomerId: string
}

export type SeedAccount = {
  id: string
  accountNumber: string
  customerId: string
  propertyId: string
  tariffCategory: 'DOMESTIC'
  status: 'ACTIVE'
  openedOn: string
  openingBalanceDate: string
}

export type SeedMeter = {
  id: string
  serialNumber: string
  make: string
  model: string
  installationDate: string
  propertyId: string
  dialDigits: number
  initialReadingM3: string
  status: 'INSTALLED'
}

export type SeedMeterAssignment = {
  id: string
  accountId: string
  meterId: string
  fromDate: string
}

export type SeedMeterReading = {
  id: string
  meterId: string
  readingValue: string
  readingDate: string
  roundDate: string
  status: 'APPROVED'
  source: 'FIELD_APP' | 'ADMIN_ENTRY'
  clientReadingId: string | null
  exceptionCode: 'NONE'
  gpsLatitude: string
  gpsLongitude: string
}

export type SeedTariff = GoldenTariff & { id: string }
export type SeedTariffSlab = {
  id: string
  tariffId: string
  slabNo: number
  upperM3: string | null
  ratePerM3: string
}

export type SeedBillingSettings = {
  id: string
  effectiveFrom: string
  lateFeeKes: string
  depositKes: string
  reconnectionFeeKes: string
  vatEnabled: boolean
  vatRate: string | null
  dueDay: number
  proofDaysBeforeDue: number
  reminderDays: number[]
  lateFeeDay: number
  lateFeeBlockAlertDays: number
  createdBy: string
}

export type SchemaADataset = {
  seed: number
  staffUsers: SeedStaffUser[]
  customers: SeedCustomer[]
  properties: SeedProperty[]
  accounts: SeedAccount[]
  meters: SeedMeter[]
  meterAssignments: SeedMeterAssignment[]
  meterReadings: SeedMeterReading[]
  tariffs: SeedTariff[]
  tariffSlabs: SeedTariffSlab[]
  billingSettings: SeedBillingSettings[]
  /** The single field reader (role READER). */
  reader: SeedStaffUser
}

export function buildSchemaADataset(seed: number = DEFAULT_SEED): SchemaADataset {
  const rng = createRng(seed)
  const staffUsers = buildStaff(seed)
  const reader = staffUsers.find((s) => s.role === 'READER')
  if (!reader) throw new Error('seed: reader staff user missing')

  const customers: SeedCustomer[] = []
  const properties: SeedProperty[] = []
  const accounts: SeedAccount[] = []
  const meters: SeedMeter[] = []
  const meterAssignments: SeedMeterAssignment[] = []
  const meterReadings: SeedMeterReading[] = []

  for (let i = 1; i <= ACCOUNT_COUNT; i++) {
    const n = String(i).padStart(2, '0')
    const customerId = uuidFromKey(`swums:seed:${seed}:customer:${n}`)
    const propertyId = uuidFromKey(`swums:seed:${seed}:property:${n}`)
    const accountId = uuidFromKey(`swums:seed:${seed}:account:${n}`)
    const meterId = uuidFromKey(`swums:seed:${seed}:meter:${n}`)
    const assignmentId = uuidFromKey(`swums:seed:${seed}:assignment:${n}`)

    // A few accounts have no phone (MANUAL notices path).
    const phone = i % 17 === 0 ? null : syntheticPhone(i)
    const email = i % 11 === 0 ? null : `resident${n}@example.invalid`

    customers.push({
      id: customerId,
      name: `Synthetic Resident ${n}`,
      phone,
      email,
      language: 'en',
      status: 'ACTIVE',
    })

    const lat = (ESTATE_LAT + (i - 1) * 0.000_12).toFixed(6)
    const lng = (ESTATE_LNG + ((i - 1) % 10) * 0.000_15).toFixed(6)
    properties.push({
      id: propertyId,
      address: `Plot SYN-${n}, Synthetic Estate Road, Syokimau`,
      lrNumber: `SYN/LR/${n}`,
      latitude: lat,
      longitude: lng,
      ownerCustomerId: customerId,
    })

    accounts.push({
      id: accountId,
      accountNumber: `SYN-${n}`,
      customerId,
      propertyId,
      tariffCategory: 'DOMESTIC',
      status: 'ACTIVE',
      openedOn: OPENING_BALANCE_DATE,
      openingBalanceDate: OPENING_BALANCE_DATE,
    })

    const dialDigits = 5
    const initialWhole = 100 + i * 7 + rng.int(0, 40)
    const initialFrac = rng.int(0, 999)
    const initialReading = `${initialWhole}.${String(initialFrac).padStart(3, '0')}`

    meters.push({
      id: meterId,
      serialNumber: `SYN-MTR-${n}`,
      make: 'SyntheticMeter',
      model: 'SM-100',
      installationDate: OPENING_BALANCE_DATE,
      propertyId,
      dialDigits,
      initialReadingM3: initialReading,
      status: 'INSTALLED',
    })

    meterAssignments.push({
      id: assignmentId,
      accountId,
      meterId,
      fromDate: OPENING_BALANCE_DATE,
    })

    meterReadings.push(
      ...buildReadingsForMeter({
        seed,
        n,
        meterId,
        initialReadingM3: initialReading,
        lat,
        lng,
        rng,
      }),
    )
  }

  const tariffs: SeedTariff[] = []
  const tariffSlabs: SeedTariffSlab[] = []
  for (const tariff of GN2703_TARIFFS) {
    const id = uuidFromKey(`swums:seed:${seed}:tariff:${tariff.key}`)
    tariffs.push({ ...tariff, id })
    for (const slab of tariff.slabs) {
      tariffSlabs.push({
        id: uuidFromKey(`swums:seed:${seed}:tariff-slab:${tariff.key}:${slab.slabNo}`),
        tariffId: id,
        slabNo: slab.slabNo,
        upperM3: slab.upperM3,
        ratePerM3: slab.ratePerM3,
      })
    }
  }

  const admin = staffUsers.find((s) => s.role === 'ADMIN')!
  const billingSettings: SeedBillingSettings[] = [
    {
      id: uuidFromKey(`swums:seed:${seed}:billing-settings:${LAUNCH_BILLING_SETTINGS.key}`),
      effectiveFrom: LAUNCH_BILLING_SETTINGS.effectiveFrom,
      lateFeeKes: LAUNCH_BILLING_SETTINGS.lateFeeKes,
      depositKes: LAUNCH_BILLING_SETTINGS.depositKes,
      reconnectionFeeKes: LAUNCH_BILLING_SETTINGS.reconnectionFeeKes,
      vatEnabled: LAUNCH_BILLING_SETTINGS.vatEnabled,
      vatRate: LAUNCH_BILLING_SETTINGS.vatRate,
      dueDay: LAUNCH_BILLING_SETTINGS.dueDay,
      proofDaysBeforeDue: LAUNCH_BILLING_SETTINGS.proofDaysBeforeDue,
      reminderDays: [...LAUNCH_BILLING_SETTINGS.reminderDays],
      lateFeeDay: LAUNCH_BILLING_SETTINGS.lateFeeDay,
      lateFeeBlockAlertDays: LAUNCH_BILLING_SETTINGS.lateFeeBlockAlertDays,
      createdBy: admin.id,
    },
  ]

  return {
    seed,
    staffUsers,
    customers,
    properties,
    accounts,
    meters,
    meterAssignments,
    meterReadings,
    tariffs,
    tariffSlabs,
    billingSettings,
    reader,
  }
}

function buildStaff(seed: number): SeedStaffUser[] {
  const rows: Array<Omit<SeedStaffUser, 'id'>> = [
    { email: 'admin@example.invalid', displayName: 'Synthetic Admin', role: 'ADMIN', active: true },
    {
      email: 'billing@example.invalid',
      displayName: 'Synthetic Billing Clerk',
      role: 'BILLING_CLERK',
      active: true,
    },
    { email: 'support@example.invalid', displayName: 'Synthetic Support', role: 'SUPPORT', active: true },
    { email: 'manager@example.invalid', displayName: 'Synthetic Manager', role: 'MANAGER', active: true },
    { email: 'reader@example.invalid', displayName: 'Synthetic Field Reader', role: 'READER', active: true },
  ]
  return rows.map((row) => ({
    ...row,
    id: uuidFromKey(`swums:seed:${seed}:staff:${row.role.toLowerCase()}`),
  }))
}

/** +2547XXXXXXXX — valid against customers_phone_format, never a real resident number. */
function syntheticPhone(index: number): string {
  const body = String(700_000_000 + index).padStart(9, '0')
  return `+254${body}`
}

function buildReadingsForMeter(args: {
  seed: number
  n: string
  meterId: string
  initialReadingM3: string
  lat: string
  lng: string
  rng: Rng
}): SeedMeterReading[] {
  const { seed, n, meterId, initialReadingM3, lat, lng, rng } = args
  const initial = Number(initialReadingM3)
  const novUsage = 8 + rng.int(0, 25) + rng.int(0, 999) / 1000
  const decUsage = 7 + rng.int(0, 30) + rng.int(0, 999) / 1000
  const novValue = (initial + novUsage).toFixed(3)
  const decValue = (initial + novUsage + decUsage).toFixed(3)

  return [
    {
      id: uuidFromKey(`swums:seed:${seed}:reading:${n}:opening`),
      meterId,
      readingValue: Number(initialReadingM3).toFixed(3),
      readingDate: OPENING_BALANCE_DATE,
      // 10 Nov is outside 22–28; admin-assigned round for the prior October window is not used —
      // opening reading anchors T; we assign the November round's 25th for a later billing window
      // only for in-window captures. Opening reading uses admin-assigned 25 Oct for history start.
      roundDate: '2026-10-25',
      status: 'APPROVED',
      source: 'ADMIN_ENTRY',
      clientReadingId: null,
      exceptionCode: 'NONE',
      gpsLatitude: lat,
      gpsLongitude: lng,
    },
    {
      id: uuidFromKey(`swums:seed:${seed}:reading:${n}:2026-11`),
      meterId,
      readingValue: novValue,
      readingDate: '2026-11-25',
      roundDate: '2026-11-25',
      status: 'APPROVED',
      source: 'FIELD_APP',
      clientReadingId: uuidFromKey(`swums:seed:${seed}:client-reading:${n}:2026-11`),
      exceptionCode: 'NONE',
      gpsLatitude: lat,
      gpsLongitude: lng,
    },
    {
      id: uuidFromKey(`swums:seed:${seed}:reading:${n}:2026-12`),
      meterId,
      readingValue: decValue,
      readingDate: '2026-12-24',
      roundDate: '2026-12-25',
      status: 'APPROVED',
      source: 'FIELD_APP',
      clientReadingId: uuidFromKey(`swums:seed:${seed}:client-reading:${n}:2026-12`),
      exceptionCode: 'NONE',
      gpsLatitude: lat,
      gpsLongitude: lng,
    },
  ]
}
