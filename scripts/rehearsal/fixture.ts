/**
 * B3.06 — Deterministic masked 50-account dry-run fixture.
 *
 * Synthetic only: names, phones +254700000001…050, plot/meter IDs.
 * Covers zero / arrears / credit opening balances, a multi-account customer
 * (D7), and NUMERIC(12,3) dial readings (D5).
 */

import { ACCOUNT_IMPORT_TEMPLATE } from '../../apps/api/src/modules/account-import'

export const REHEARSAL_ACCOUNT_COUNT = 50
export const REHEARSAL_DEFAULT_SEED = 20_261_218
/** Opening balance / opening reading date T. */
export const REHEARSAL_OPENING_DATE = '2026-11-10'
/** First billed reading round (22–28 window → round_date 25th). */
export const REHEARSAL_READING_DATE = '2026-12-25'
export const REHEARSAL_READING_ROUND = '2026-12-25'
export const REHEARSAL_BILLING_PERIOD = '2026-12'
/** Account numbers DRY-01 and DRY-02 share one customer after merge (D7). */
export const MULTI_ACCOUNT_PRIMARY = 'DRY-01'
export const MULTI_ACCOUNT_SECONDARY = 'DRY-02'
export const MULTI_ACCOUNT_PHONE = '+254700000001'

export type OpeningBalanceKind = 'zero' | 'arrears' | 'credit'

export type MaskedAccountRow = {
  index: number
  accountNumber: string
  customerName: string
  phone: string
  email: string | null
  address: string
  tariffCategory: 'DOMESTIC' | 'COMMERCIAL'
  openingBalanceDate: string
  openingReadingM3: string
  openingBalanceKes: string
  openingBalanceKind: OpeningBalanceKind
  meterSerial: string
  dialDigits: number
  meterMake: string
  meterModel: string
  installationDate: string
  /** True for DRY-01 and DRY-02 (same phone; merged under one customer after import). */
  multiAccountGroup: boolean
  /** Deterministic Dec-round dial reading (3 decimals, above opening). */
  roundReadingM3: string
}

export type MaskedFiftyAccountFixture = {
  seed: number
  accountCount: number
  openingDate: string
  readingDate: string
  readingRound: string
  billingPeriod: string
  multiAccount: {
    primary: string
    secondary: string
    phone: string
  }
  rows: MaskedAccountRow[]
  /** CSV ready for B3.04 preview / confirm. */
  csv: string
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** Phones +254700000001 … +254700000050 (user-requested synthetic range). */
export function syntheticRehearsalPhone(index: number): string {
  if (index < 1 || index > REHEARSAL_ACCOUNT_COUNT) {
    throw new Error(`rehearsal phone index must be 1..${REHEARSAL_ACCOUNT_COUNT}`)
  }
  return `+2547${String(index).padStart(8, '0')}`
}

function openingBalanceFor(index: number): { kes: string; kind: OpeningBalanceKind } {
  // Varied cases: zero, arrears (debit), credit.
  if (index % 5 === 0) return { kes: '0.00', kind: 'zero' }
  if (index % 5 === 1) return { kes: `${(index * 25).toFixed(2)}`, kind: 'arrears' }
  if (index % 5 === 2) return { kes: `-${(index * 10).toFixed(2)}`, kind: 'credit' }
  if (index % 5 === 3) return { kes: `${(50 + index).toFixed(2)}`, kind: 'arrears' }
  return { kes: '0.00', kind: 'zero' }
}

function threeDecimal(whole: number, frac: number): string {
  return `${whole}.${String(frac).padStart(3, '0')}`
}

export function buildMaskedAccountRow(index: number): MaskedAccountRow {
  const n = pad2(index)
  const multiAccountGroup = index === 1 || index === 2
  // D7: both multi-account rows share phone 001; others use their own index.
  const phone = multiAccountGroup ? MULTI_ACCOUNT_PHONE : syntheticRehearsalPhone(index)
  const balance = openingBalanceFor(index)
  const openingWhole = 1000 + index * 11
  const openingFrac = (index * 17) % 1000
  const openingReadingM3 = threeDecimal(openingWhole, openingFrac)
  // ~8–25 m³ consumption with a 3-decimal dial (D5).
  const consumptionWhole = 8 + (index % 18)
  const consumptionFrac = (index * 37) % 1000
  const roundMilli = openingWhole * 1000 + openingFrac + consumptionWhole * 1000 + consumptionFrac
  const roundReadingM3 = threeDecimal(Math.floor(roundMilli / 1000), roundMilli % 1000)

  return {
    index,
    accountNumber: `DRY-${n}`,
    customerName: multiAccountGroup
      ? 'Synthetic Multi-Account Resident 01'
      : `Synthetic Resident ${n}`,
    phone,
    email: index % 9 === 0 ? `dry${n}@example.invalid` : null,
    address: `Plot DRY-${n}, Synthetic Estate Road, Syokimau`,
    tariffCategory: index % 13 === 0 ? 'COMMERCIAL' : 'DOMESTIC',
    openingBalanceDate: REHEARSAL_OPENING_DATE,
    openingReadingM3,
    openingBalanceKes: balance.kes,
    openingBalanceKind: balance.kind,
    meterSerial: `DRY-MTR-${n}`,
    dialDigits: 5,
    meterMake: 'SyntheticMeter',
    meterModel: 'SM-100',
    installationDate: REHEARSAL_OPENING_DATE,
    multiAccountGroup,
    roundReadingM3,
  }
}

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`
  return value
}

export function rowsToAccountImportCsv(rows: readonly MaskedAccountRow[]): string {
  const lines = [ACCOUNT_IMPORT_TEMPLATE.trimEnd()]
  for (const row of rows) {
    lines.push(
      [
        row.accountNumber,
        csvEscape(row.customerName),
        row.phone,
        row.email ?? '',
        csvEscape(row.address),
        row.tariffCategory,
        row.openingBalanceDate,
        row.openingReadingM3,
        row.openingBalanceKes,
        row.meterSerial,
        String(row.dialDigits),
        row.meterMake,
        row.meterModel,
        row.installationDate,
      ].join(','),
    )
  }
  return `${lines.join('\n')}\n`
}

/** Deterministic 50-account masked fixture for dry-run / rehearsal. */
export function buildMaskedFiftyAccountFixture(
  seed: number = REHEARSAL_DEFAULT_SEED,
): MaskedFiftyAccountFixture {
  // Seed is recorded for reproducibility; row values are index-deterministic
  // (no RNG) so the same CSV always hashes the same for B3.04 idempotency.
  void seed
  const rows: MaskedAccountRow[] = []
  for (let i = 1; i <= REHEARSAL_ACCOUNT_COUNT; i += 1) {
    rows.push(buildMaskedAccountRow(i))
  }
  return {
    seed,
    accountCount: REHEARSAL_ACCOUNT_COUNT,
    openingDate: REHEARSAL_OPENING_DATE,
    readingDate: REHEARSAL_READING_DATE,
    readingRound: REHEARSAL_READING_ROUND,
    billingPeriod: REHEARSAL_BILLING_PERIOD,
    multiAccount: {
      primary: MULTI_ACCOUNT_PRIMARY,
      secondary: MULTI_ACCOUNT_SECONDARY,
      phone: MULTI_ACCOUNT_PHONE,
    },
    rows,
    csv: rowsToAccountImportCsv(rows),
  }
}

export function assertFixtureIsFullySynthetic(fixture: MaskedFiftyAccountFixture): void {
  if (fixture.rows.length !== REHEARSAL_ACCOUNT_COUNT) {
    throw new Error(`expected ${REHEARSAL_ACCOUNT_COUNT} rows`)
  }
  const phones = new Set<string>()
  for (const row of fixture.rows) {
    if (!row.customerName.startsWith('Synthetic ')) {
      throw new Error(`non-synthetic name: ${row.customerName}`)
    }
    if (!/^\+2547\d{8}$/.test(row.phone)) {
      throw new Error(`invalid synthetic phone: ${row.phone}`)
    }
    if (!/^DRY-\d{2}$/.test(row.accountNumber)) {
      throw new Error(`unexpected account number: ${row.accountNumber}`)
    }
    if (!/^\d+\.\d{3}$/.test(row.openingReadingM3) || !/^\d+\.\d{3}$/.test(row.roundReadingM3)) {
      throw new Error(`readings must be 3-decimal: ${row.accountNumber}`)
    }
    phones.add(row.phone)
  }
  // 49 unique phones: DRY-01 and DRY-02 share +254700000001.
  if (phones.size !== REHEARSAL_ACCOUNT_COUNT - 1) {
    throw new Error(`expected ${REHEARSAL_ACCOUNT_COUNT - 1} unique phones, got ${phones.size}`)
  }
  const kinds = new Set(fixture.rows.map((r) => r.openingBalanceKind))
  if (!kinds.has('zero') || !kinds.has('arrears') || !kinds.has('credit')) {
    throw new Error('fixture must include zero, arrears, and credit opening balances')
  }
}
